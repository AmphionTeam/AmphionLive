import {expect, it} from 'vitest';
import {
  delegationText,
  routeDelegation,
  type RouteDecider,
  type RouteOpinion,
} from '../harness/provider/amphionlive1/src/delegation-route.js';

const decider = (answer: RouteOpinion | undefined | Error): RouteDecider & {asked: number} => {
  const it = {
    name: 'test',
    asked: 0,
    async decide() {
      it.asked += 1;
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
  return it;
};

it('steers every non-empty delegation without a decider, stop phrases included (#26)', () => {
  expect(routeDelegation('Book a table for two.', [])).toBe('steer');
  expect(routeDelegation('Cancel that, please.', ['Book a table for two.'])).toBe('steer');
  expect(routeDelegation("What is Nvidia's stock price?", ['Book a table for two.'])).toBe('steer');
  expect(routeDelegation('interrupt:', [])).toBe('steer');
  expect(routeDelegation('   ', [])).toBe('drop');
});

it('changes a steer only on a confident answer', async () => {
  const running = ['Book a table for two at seven.'];
  expect(await routeDelegation('Cancel that.', running, decider({choice: 'cancel', confidence: 0.9}))).toBe('cancel');
  expect(await routeDelegation('Cancel that.', running, decider({choice: 'cancel', confidence: 0.6}))).toBe('steer');
  expect(await routeDelegation('Check the weather.', running, decider({choice: 'interrupt', confidence: 0.8}))).toBe('interrupt');
  expect(await routeDelegation('Check the weather.', running, decider({choice: 'interrupt', confidence: 0.7}))).toBe('steer');
  expect(await routeDelegation('Thanks!', running, decider({choice: 'drop', confidence: 0.8}))).toBe('drop');
  expect(await routeDelegation('Make it four people.', running, decider({choice: 'steer', confidence: 0.9}))).toBe('steer');
});

it('reads a decider answer against what is running', async () => {
  // New work while a task runs replaces it; with nothing running there is nothing to stop or replace.
  expect(await routeDelegation('Check the weather.', ['Book a table.'], decider({choice: 'task', confidence: 0.9}))).toBe('interrupt');
  expect(await routeDelegation('Check the weather.', [], decider({choice: 'task', confidence: 0.9}))).toBe('steer');
  expect(await routeDelegation('Stop.', [], decider({choice: 'cancel', confidence: 0.95}))).toBe('steer');
  expect(await routeDelegation('Hi there.', [], decider({choice: 'drop', confidence: 0.9}))).toBe('steer');
});

it('keeps the steer when the decider is silent or fails, and never asks about an empty body', async () => {
  const silent = decider(undefined);
  expect(await routeDelegation('Cancel that.', ['Book a table.'], silent)).toBe('steer');
  expect(await routeDelegation('Cancel that.', ['Book a table.'], decider(new Error('down')))).toBe('steer');
  const asked = decider({choice: 'cancel', confidence: 1});
  expect(await routeDelegation('  ', ['Book a table.'], asked)).toBe('drop');
  expect(asked.asked).toBe(0);
});

it('keeps the heard words when the model invents a different code', () => {
  expect(
    delegationText('My order number is W4802, where is it?', ['My order number is W4082. Where is it?'])
  ).toBe('My order number is W4082. Where is it?');
  expect(delegationText('Find order W4082.', ['Find order W4082 please'])).toBe('Find order W4082.');
  expect(delegationText('Book a table for two.', ['short'])).toBe('Book a table for two.');
});

it('keeps the paste and image references a delegation names', () => {
  // The number in [paste #1] is not a code the model made up (the DSH call of 2026-12-03 lost its paste this way).
  const heard = ["okay uh so I've got two more reminders in my Apple note here I will paste them here"];
  const modelText = "Okay, so I've got two more reminders in my Apple Note here, I'll paste them here.\n\n[paste #1]";
  expect(delegationText(modelText, heard)).toBe(modelText);
  // A made-up code still brings the transcript back, with the references the model wrote.
  expect(delegationText('Ship order W4802 with [paste #2] and [image #1]', ['ship order W4082 with this'])).toBe(
    'ship order W4082 with this\n\n[paste #2] [image #1]'
  );
});
