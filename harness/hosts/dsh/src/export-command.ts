import type {Context} from '@deepseek-ai/cordis';
import type {
  DshAgent,
  DshCommandResult,
  DshSession,
  DshSessionQuery,
  DshUserQuestions,
} from './dsh-types.js';
import type {AmphionLiveExportJournal} from './export-log.js';
import {hasAmphionLiveSession} from './export-log.js';
import {freezeDshSessionAsync} from './session-log.js';

interface ListedSession {
  id: string;
  label: string;
  snapshot?: DshSession;
  error?: unknown;
}

interface ExportCommandOptions {
  outDir?: string;
  journal?: AmphionLiveExportJournal;
  notify(message: string, level: 'info' | 'warning' | 'error'): Promise<void>;
}

/** Uses cold query observations; exporting never resumes an agent. */
export async function runDshExport(
  ctx: Context,
  agent: DshAgent,
  target: string,
  signal: AbortSignal,
  options: ExportCommandOptions
): Promise<DshCommandResult> {
  const {defaultExportDir, NotAmphionLiveSessionError, writeDshAmphionLiveExport} = await import(
    './export.js'
  );
  const outDir = options.outDir ?? defaultExportDir();
  const query = ctx.get('sessionQuery') as DshSessionQuery | undefined;
  const snapshots = new Map<string, DshSession>();
  const read = async (id: string): Promise<DshSession> => {
    signal.throwIfAborted();
    await options.journal?.flush(id);
    signal.throwIfAborted();
    const live = id === agent.session.id ? agent.session : ctx.sessions.get?.(id);
    if (live) return freezeDshSessionAsync(live);
    if (!query)
      throw new Error(
        'Saved-session export is unavailable in this DSH host. Use /live export current.'
      );
    const observation = await query.observeSession(id, {signal, projectionMode: 'none'});
    try {
      signal.throwIfAborted();
      const rawEvents = observation.data?.readEvents
        ? await observation.data.readEvents()
        : observation.events;
      signal.throwIfAborted();
      const events = structuredClone([...rawEvents]);
      const header = structuredClone(observation.header);
      return {
        id: header.id,
        header,
        snapshotEvents: () => events,
        readEvents: async () => events,
        append: () => {
          throw new Error('An export snapshot is read-only');
        },
      };
    } finally {
      observation.dispose();
    }
  };
  const result = async (
    text: string,
    kind: 'success' | 'error' = 'success',
    level: 'info' | 'warning' | 'error' = kind === 'error' ? 'error' : 'info'
  ): Promise<DshCommandResult> => {
    await options.notify(text, level);
    return {kind, text};
  };
  try {
    let selected: string[];
    if (target && target.toLowerCase() !== 'all') {
      selected = [target.toLowerCase() === 'current' ? agent.session.id : target];
    } else {
      signal.throwIfAborted();
      await options.notify('Scanning DSH sessions for AmphionLive voice…', 'info');
      const records = query
        ? await query.listSessions(signal)
        : (ctx.sessions.list?.() ?? []).map(session => ({
            header: {id: session.id, ...session.header},
          }));
      const listed: ListedSession[] = [];
      const ids = new Set<string>();
      for (const record of [
        {header: {id: agent.session.id, ...agent.session.header}},
        ...records,
      ]) {
        const id = record.header.id;
        if (ids.has(id)) continue;
        ids.add(id);
        signal.throwIfAborted();
        const header: Readonly<Record<string, unknown>> = record.header;
        const cwd = typeof header.cwd === 'string' ? header.cwd : '';
        const entry: ListedSession = {id, label: `${cwd || 'DSH session'} · ${id}`};
        try {
          entry.snapshot = await read(id);
          snapshots.set(id, entry.snapshot);
        } catch (error) {
          signal.throwIfAborted();
          entry.error = error;
        }
        listed.push(entry);
      }
      if (target.toLowerCase() === 'all') {
        // Include unreadable candidates so the batch summary reports failures.
        selected = listed.map(session => session.id);
      } else {
        const eligible = listed.filter(
          session => session.snapshot && hasAmphionLiveSession(session.snapshot.snapshotEvents())
        );
        if (eligible.length === 0) return result('No AmphionLive sessions to export.');
        const questions = ctx.get('userQuestions') as DshUserQuestions | undefined;
        if (!questions)
          return result(
            'The session picker is unavailable. Use /live export current, all, or a session ID.',
            'error'
          );
        const allLabel = 'All AmphionLive sessions';
        const answer = await questions.ask({
          agent,
          signal,
          questions: [
            {
              id: 'live-export-session',
              question: 'Export a AmphionLive session',
              options: [{label: allLabel}, ...eligible.map(session => ({label: session.label}))],
            },
          ],
        });
        signal.throwIfAborted();
        const label = answer.answers.find(item => item.id === 'live-export-session')?.selected[0];
        selected =
          label === allLabel
            ? eligible.map(session => session.id)
            : eligible.filter(session => session.label === label).map(session => session.id);
        if (selected.length === 0) return result('AmphionLive export cancelled.');
      }
    }
    let written = 0;
    let skipped = 0;
    const failures: string[] = [];
    const warnings: string[] = [];
    const paths: string[] = [];
    for (const id of selected) {
      signal.throwIfAborted();
      try {
        const snapshot = snapshots.get(id) ?? (await read(id));
        signal.throwIfAborted();
        const exported = await writeDshAmphionLiveExport(snapshot, outDir, {
          warnings: options.journal?.getErrors(id).map(error => `Model capture failed: ${error}`),
        });
        paths.push(exported.path);
        written++;
        warnings.push(...exported.warnings.map(warning => `${id}: ${warning}`));
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof NotAmphionLiveSessionError) skipped++;
        else failures.push(`${id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const text = [
      selected.length === 1 && written === 1
        ? `AmphionLive session exported to ${paths[0]}`
        : `AmphionLive export: ${written} written, ${skipped} skipped, ${failures.length} failed. Output: ${outDir}`,
      ...failures,
      ...(warnings.length ? [`Export notes:\n${[...new Set(warnings)].join('\n')}`] : []),
    ].join('\n');
    return result(
      text,
      failures.length ? 'error' : 'success',
      failures.length ? 'error' : warnings.length ? 'warning' : 'info'
    );
  } catch (error) {
    if (signal.aborted) return result('AmphionLive export cancelled.');
    return result(
      `AmphionLive export failed: ${error instanceof Error ? error.message : String(error)}`,
      'error'
    );
  }
}
