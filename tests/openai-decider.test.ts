import {expect, it} from 'vitest';
import {OpenAiRouteDecider, parseOpinion} from '../harness/provider/amphionlive1/src/openai-decider.js';
import {deciderFromEnv} from '../harness/provider/amphionlive1/src/route-decider.js';

it('is off unless the transport, the URL and the model are all set', () => {
  expect(deciderFromEnv({})).toBeUndefined();
  expect(deciderFromEnv({AMPHIONLIVE_DECISION_TRANSPORT: 'openai', AMPHIONLIVE_DECISION_URL: 'http://h/v1'})).toBeUndefined();
  expect(deciderFromEnv({AMPHIONLIVE_DECISION_TRANSPORT: 'rules', AMPHIONLIVE_DECISION_URL: 'http://h/v1', AMPHIONLIVE_DECISION_MODEL: 'm'})).toBeUndefined();
  expect(
    deciderFromEnv({AMPHIONLIVE_DECISION_TRANSPORT: 'OpenAI', AMPHIONLIVE_DECISION_URL: 'http://h/v1', AMPHIONLIVE_DECISION_MODEL: 'm'})?.name
  ).toBe('decider m');
  expect(deciderFromEnv({AMPHIONLIVE_DECISION_TRANSPORT: 'jev', AMPHIONLIVE_DECISION_API_KEY: 'k'})?.name).toBe('jev');
});

it('asks a chat endpoint with a JSON schema and reads the answer', async () => {
  let url = '';
  let body: {model?: string; messages?: {content: string}[]; response_format?: {type?: string}} = {};
  let headers: Record<string, string> = {};
  const decider = new OpenAiRouteDecider('http://gpu.test/v1/', 'qwen', 'secret', 1000, async (u, init) => {
    url = u;
    headers = init.headers;
    body = JSON.parse(init.body);
    return new Response(JSON.stringify({choices: [{message: {content: '{"choice":"cancel","confidence":0.92}'}}]}));
  });
  expect(await decider.decide('Cancel that.', ['Book a table.'], 'Set a reminder (done)')).toEqual({choice: 'cancel', confidence: 0.92});
  expect(url).toBe('http://gpu.test/v1/chat/completions');
  expect(headers.authorization).toBe('Bearer secret');
  expect(body.model).toBe('qwen');
  expect(body.response_format?.type).toBe('json_schema');
  expect(body.messages?.[1]?.content).toContain('Book a table.');
  expect(body.messages?.[1]?.content).toContain('Set a reminder (done)');
  expect(JSON.stringify(body)).not.toContain('secret');
});

it('abstains on an error, a bad answer or a timeout', async () => {
  const reply = (content: string, status = 200) => async () =>
    new Response(JSON.stringify({choices: [{message: {content}}]}), {status});
  expect(await new OpenAiRouteDecider('http://h/v1', 'm', undefined, 1000, reply('{}', 500)).decide('x', [])).toBeUndefined();
  expect(await new OpenAiRouteDecider('http://h/v1', 'm', undefined, 1000, reply('{"choice":"later","confidence":1}')).decide('x', [])).toBeUndefined();
  const slow = new OpenAiRouteDecider('http://h/v1', 'm', undefined, 20, (_url, init) =>
    new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))))
  );
  const started = Date.now();
  expect(await slow.decide('x', [])).toBeUndefined();
  expect(Date.now() - started).toBeLessThan(500);
});

it('parses an answer wrapped in prose or a fence and clamps the confidence', () => {
  expect(parseOpinion('```json\n{"choice": "drop", "confidence": 0.8}\n```')).toEqual({choice: 'drop', confidence: 0.8});
  expect(parseOpinion('{"choice":"steer","confidence":"1.4"}')).toEqual({choice: 'steer', confidence: 1});
  expect(parseOpinion('no json')).toBeUndefined();
  expect(parseOpinion(undefined)).toBeUndefined();
});
