import {expect, it} from 'vitest';
import {formatVoiceHandoff} from '../model_serving/hosted/conversation.mjs';

const detector = {detect: () => ({language: 'en', isReliable: () => true})};
const monitor = {session_id: 's_1', turns: [{role: 'assistant', text: 'Monitor reply.'}]};
const frame = {
  name: 'delegate',
  session_id: 's_1',
  arguments: {kind: 'task'},
  reply_language: {query: 'Continue?', in_task: true},
};

it('expands structured web history once even when the wire task already has a language hint', () => {
  const prompt = formatVoiceHandoff(
    'bounded wire copy',
    monitor,
    's_1',
    {
      ...frame,
      voice_handoff: {task: 'Continue.', instruction: 'Use the current question language.'},
      voice_context: [
        {role: 'user', content: 'Earlier [paste #3].'},
        {role: 'assistant', content: 'Complete reply.'},
      ],
    },
    detector
  );
  expect(prompt).toContain('Complete reply.');
  expect(prompt).toContain('Detected question language: en');
  expect(prompt).toContain('Earlier \\u005bpaste #3].');
  expect(prompt).not.toMatch(/bounded wire copy|Monitor reply/);
  expect(prompt.split('Recent voice conversation')).toHaveLength(2);
});

it('uses the matching monitor for older gateways and leaves commands and cancellations intact', () => {
  expect(formatVoiceHandoff('Continue.', monitor, 's_1', frame, detector)).toContain(
    'Monitor reply.'
  );
  expect(formatVoiceHandoff('Continue.', monitor, 'other', frame, detector)).toBe('Continue.');
  expect(
    formatVoiceHandoff('Continue.', {...monitor, session_id: 'other'}, 's_1', frame, detector)
  ).not.toContain('Monitor reply.');
  expect(formatVoiceHandoff('/status', monitor, 's_1', frame, detector)).toBe('/status');
  expect(
    formatVoiceHandoff('Stop.', monitor, 's_1', {...frame, arguments: {kind: 'cancel'}}, detector)
  ).toBe('Stop.');
});
