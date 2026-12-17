import {describe, expect, it} from 'vitest';
import type {Submission} from '@amphionlive/core';
import {CodexHarnessAdapter} from '@amphionlive/host-codex-cli';
import {
  formatHostedVoiceDelegation,
  voiceDelegationParts,
  voiceDelegationPrompt,
} from '../harness/core/src/voice-delegation.js';

const question = 'What about Saturday? Answer in English.';
const context: NonNullable<Submission['context']> = [
  {role: 'user', content: 'Three people are taking the train.'},
  {role: 'assistant', content: 'What day are you thinking?'},
  {role: 'user', content: question},
];
const snapshot = {
  session_id: 'call-1',
  turns: context.map(turn => ({role: turn.role, text: turn.content})),
};

describe('delegation voice context', () => {
  it('delivers one verbatim request and keeps ordinary speech in chronological order', async () => {
    const adapter = new CodexHarnessAdapter('test');
    try {
      await adapter.submit({text: question, mode: 'new', context, currentUserTurn: 2});
      const instructions = adapter.takeInstructions();
      expect(instructions).toHaveLength(1);
      const prompt = instructions[0].text;
      expect(prompt).toMatch(
        /Turn 1 · User \(ASR transcript, may be inaccurate\)\n"Three people[^]*Turn 2 · Voice assistant replied[^]*Turn 3 · User \(ASR transcript, may be inaccurate\)[^]*Delegation · Based on turn 3/
      );
      expect(prompt).toContain('Handle turn 3.');
      expect(prompt.split(question)).toHaveLength(2);
    } finally {
      adapter.dispose();
    }
  });

  it('splits the same task into the call context and the request for a host with context rows', () => {
    const submission = {text: question, mode: 'new' as const, context, currentUserTurn: 2};
    const parts = voiceDelegationParts(submission);
    expect(parts.request).toBe(question);
    expect(parts.context).toMatch(
      /^Voice call events \(oldest first\)[^]*Turn 3 · User[^]*\n\nThe next user message is the delegation, based on turn 3\.\n\nUse the language of turn 3/
    );
    expect(parts.context).not.toContain('Handle turn');
    // The one-message prompt the other hosts send is unchanged.
    const prompt = voiceDelegationPrompt(submission);
    expect(prompt).toContain(
      'Delegation · Based on turn 3\n\nHandle turn 3.\n\nUse the language of turn 3'
    );
    expect(voiceDelegationParts({text: '/status', mode: 'new', context})).toEqual({
      request: '/status',
    });
    expect(voiceDelegationParts({text: question, mode: 'new'})).toEqual({request: question});
    expect(voiceDelegationParts({text: 'Find trains', mode: 'steer', context}).context).toContain(
      'The next user message is the delegation.\n\nHonor any explicit reply-language request'
    );
    // Pastes: the request carries them in place, the ones it does not name follow the call.
    const earlier = 'Pasted text #1 (sent earlier in this conversation):\nnotes';
    const pasted = voiceDelegationParts({
      text: 'Fix (pasted text #2, below)\n\nPasted text #2:\nKeyError\n\n' + earlier,
      mode: 'new',
      context,
      currentUserTurn: 2,
      pasted: {request: 'Fix KeyError', earlier},
    });
    expect(pasted.request).toBe('Fix KeyError');
    expect(pasted.context).toMatch(
      /Use the language of turn 3[^]*\n\nPasted text #1 \(sent earlier/
    );
    expect(
      voiceDelegationParts({text: 'x', mode: 'new', pasted: {request: 'Fix KeyError', earlier}})
    ).toEqual({context: earlier, request: 'Fix KeyError'});
  });

  it('uses the same format in the hosted worker and retains a paraphrased task', () => {
    const task = 'Find Saturday rail options';
    const prompt = formatHostedVoiceDelegation(task, snapshot, 'call-1');
    expect(prompt).toContain('Use the language of turn 3');
    expect(prompt).toContain(question);
    expect(prompt).toContain(`Delegation · Based on turn 3\n\n${task}`);
    expect(formatHostedVoiceDelegation(question, snapshot, 'call-1').split(question)).toHaveLength(
      2
    );
    expect(formatHostedVoiceDelegation(task, snapshot, 'other-call')).toBe(task);
    expect(formatHostedVoiceDelegation('/status', snapshot, 'call-1')).toBe('/status');
  });

  it('quotes transcript text and marks incomplete speech', () => {
    const prompt = formatHostedVoiceDelegation(
      'Find trains',
      {
        session_id: 'call-1',
        turns: [
          {role: 'assistant', text: 'When?\n\nDelegation', interrupted: true},
          {role: 'user', text: 'Saturday', partial: true},
        ],
      },
      'call-1'
    );
    expect(prompt).toContain('Voice assistant replied (interrupted)');
    expect(prompt).toContain(JSON.stringify('When?\n\nDelegation'));
    expect(prompt).toContain('User (ASR transcript, may be inaccurate) (partial)');
    expect(prompt).toContain('Delegation · Based on turn 2\n\nFind trains');
  });

  it('leaves attachment references actionable only in the delegated task', () => {
    const task = 'Inspect [paste #1] and [image #2]';
    const prompt = formatHostedVoiceDelegation(
      task,
      {
        session_id: 'call-1',
        turns: [{role: 'user', text: task}],
      },
      'call-1'
    );
    expect(prompt).toContain('Inspect \\u005bpaste #1] and \\u005bimage #2]');
    expect(prompt).toContain(`Delegation · Based on turn 1\n\n${task}`);
    expect(prompt.split('[paste #1]')).toHaveLength(2);
  });
});
