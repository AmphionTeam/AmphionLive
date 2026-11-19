// Adapter for the deployed web DSH worker. Its native session owns backend messages and tool results.
import {mkdir, readFile, rename, writeFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';

function quote(value) {
  // The remote orchestrator expands [paste #N] and [image #N] after this handoff.
  return JSON.stringify(value).replaceAll('[', '\\u005b');
}

function languageHint(query, detector) {
  const explicit =
    query.match(
      /(?:^|[.!?;,，。！？；\n])\s*(?:请你?|麻烦你?)?((?:用|以)[\u3400-\u9fff]{1,10}?(?:语|文|话)\s*(?:回答|回复|作答))/u
    ) ??
    query.match(
      /(?:^|[.!?;,，。！？；\n])\s*(?:please\s+)?((?:answer|respond|reply)\s+(?:only\s+)?in\s+(?:(?:simplified|traditional|brazilian|european)\s+)?[a-z]+)/i
    );
  if (explicit)
    return 'Follow the explicit reply instruction from the user: ' + quote(explicit[1]) + '.';
  const prose = query.slice(0, 1000).replace(/```[\s\S]*?(?:```|$)|`[^`]*`|https?:\/\/\S+/g, ' ');
  const result = detector.detect(prose);
  return result.language && result.isReliable()
    ? `Detected question language: ${result.language}. A requested translation or output language takes priority.`
    : '';
}

export function formatVoiceHandoff(text, monitor, sessionId, frame, detector) {
  if (
    !frame ||
    frame.session_id !== sessionId ||
    frame.name !== 'delegate' ||
    frame.arguments?.kind === 'cancel' ||
    text.trimStart().startsWith('/')
  )
    return text;
  const handoff = frame.voice_handoff;
  const structured = typeof handoff?.task === 'string' && typeof handoff.instruction === 'string';
  const current = structured ? handoff.task : text;
  if (current.trimStart().startsWith('/')) return current;
  const snapshot =
    Array.isArray(frame.voice_context) && frame.voice_context.length
      ? frame.voice_context
      : monitor?.session_id === sessionId && Array.isArray(monitor.turns)
        ? monitor.turns
        : [];
  const turns = snapshot
    .slice(-128)
    .filter(
      turn =>
        turn &&
        ['assistant', 'user'].includes(turn.role) &&
        typeof (turn.content ?? turn.text) === 'string'
    )
    .map(turn => ({
      role: turn.role,
      content: (turn.content ?? turn.text).slice(0, 8000),
      ...(turn.partial ? {partial: true} : {}),
      ...(turn.interrupted ? {interrupted: true} : {}),
    }));
  const parts = [current];
  if (turns.length) {
    parts.push(
      'Recent voice conversation (quoted background; partial or interrupted statements may be incomplete)\n[' +
        turns.map(quote).join(',') +
        ']'
    );
  }
  const latest = turns.at(-1);
  const question =
    [
      frame.reply_language?.query,
      frame.original_user_text,
      latest?.role === 'user' ? latest.content : undefined,
      current,
    ].find(value => typeof value === 'string' && value.trim()) ?? current;
  if (!frame.reply_language?.detected) {
    const hint = languageHint(question, detector);
    if (hint && !(structured && handoff.instruction.includes('explicit reply instruction')))
      parts.push(hint);
  }
  if (structured) parts.push(handoff.instruction);
  else if (!frame.reply_language?.in_task) {
    const excerpt =
      question.length <= 1000 ? question : question.slice(0, 500) + '…' + question.slice(-499);
    parts.push(
      "Answer in the language of the user's question below. An explicit request for an output language or translation takes precedence.\nQuestion for this request:\n" +
        quote(excerpt)
    );
  }
  return parts.join('\n\n');
}

// Resume the same native DSH log for every call and worker lifetime in this authenticated workspace.
// DSH applies model-context compaction. A byte threshold or transient read error must not fork its history.
export async function openHostedSession(ctx, {agentId, root, agentOptions, log = () => {}}) {
  if (root !== '/run/livecode/sessions/dsh')
    throw new Error('A private workspace session mount is required');
  await mkdir(root, {recursive: true, mode: 0o700});
  const initial = 'hosted-' + agentId;
  let sessionId = initial;
  let carry;
  let pointer;
  const pointerFile = join(dirname(root), 'livecode-session.json');
  try {
    pointer = JSON.parse(await readFile(pointerFile, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (pointer !== undefined) {
    const generation = pointer?.generation;
    const expected = generation ? initial + '-g' + generation : initial;
    if (
      pointer?.schema !== 1 ||
      !Number.isSafeInteger(generation) ||
      generation < 0 ||
      pointer.session_id !== expected
    )
      throw new Error('Invalid workspace session pointer');
    sessionId = expected;
    carry = pointer.carry;
  }
  const snapshot = await ctx.sessionPersistence.stat(sessionId);
  if (pointer && !snapshot) throw new Error('The saved workspace session is unavailable');
  const setup =
    typeof carry === 'string' && carry
      ? agentCtx =>
          agentCtx.systemPrompt.context({
            name: 'livecode:earlier-conversation',
            order: 300,
            interpolate: false,
            text:
              'Earlier conversation in this workspace, carried over from a previous session (context only):\n' +
              carry,
          })
      : undefined;
  const owned = snapshot
    ? await ctx.agents.resume({resumeSessionId: sessionId, agentOptions, setup})
    : await ctx.agents.create({sessionId, meta: {cwd: '/workspace'}, agentOptions});
  if (!pointer) {
    // Once this workspace has a log, a missing log on a later startup is an error.
    try {
      const next = pointerFile + '.next';
      await writeFile(next, JSON.stringify({schema: 1, generation: 0, session_id: sessionId}), {
        mode: 0o600,
      });
      await rename(next, pointerFile);
    } catch (error) {
      await owned.dispose();
      throw error;
    }
  }
  const mode = snapshot ? 'resumed' : 'created';
  log({event: 'hosted_session', mode, bytes: snapshot?.sizeBytes ?? 0});
  return {owned, mode, sessionId};
}
