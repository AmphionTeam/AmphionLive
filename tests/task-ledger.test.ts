import {expect, it} from 'vitest';
import {
  attributeNotice,
  emptyLedger,
  noteDelegation,
  previousLine,
  withRequest,
} from '../harness/provider/amphionlive1/src/task-ledger.js';

const done = (id: string, text: string) =>
  ({type: 'result', outcome: 'done', delegationId: id, text, openingHeard: false}) as const;

it('names the request on a result only when another request is in play', () => {
  const ledger = emptyLedger();
  noteDelegation(ledger, 'steer', 'Book a table for two.', 'amphionlive-delegation-1');
  const alone = attributeNotice(ledger, done('amphionlive-delegation-1', 'Table at 7.'));
  expect(alone && 'text' in alone && alone.text).toBe('Table at 7.');

  noteDelegation(ledger, 'steer', 'Book a table for two.', 'amphionlive-delegation-2');
  noteDelegation(ledger, 'steer', 'add a high chair', 'amphionlive-delegation-3');
  const steered = attributeNotice(ledger, done('amphionlive-delegation-3', 'Added.'));
  expect(steered && 'text' in steered && steered.text).toBe(withRequest('Book a table for two.', 'Added.'));
});

it('drops a result for a task that was replaced and keeps the new one', () => {
  const ledger = emptyLedger();
  noteDelegation(ledger, 'steer', 'Book a table for two.', 'amphionlive-delegation-1');
  noteDelegation(ledger, 'interrupt', "What is Nvidia's stock price right now?", 'amphionlive-delegation-2');
  expect(attributeNotice(ledger, done('amphionlive-delegation-1', 'Table at 7.'))).toBeUndefined();
  expect(ledger.current?.instructions).toEqual(["What is Nvidia's stock price right now?"]);
  const current = attributeNotice(ledger, done('amphionlive-delegation-2', 'The price is 140.'));
  expect(current && 'text' in current && current.text).toContain('Nvidia');
  expect(current && 'text' in current && current.text).toContain('140');
  expect(attributeNotice(ledger, done('amphionlive-delegation-2', 'The price is 140.'))).toBeUndefined();
  expect(previousLine(ledger)).toContain('140');
});

it('speaks a cancel once and does not speak a late answer of the cancelled task', () => {
  const ledger = emptyLedger();
  noteDelegation(ledger, 'steer', 'Set a reminder for Thursday at 3 pm.', 'amphionlive-delegation-1');
  noteDelegation(ledger, 'cancel', 'Cancel that, please.', 'amphionlive-delegation-2');
  expect(ledger.current).toBeUndefined();
  const stopped = attributeNotice(ledger, {
    type: 'result',
    outcome: 'stopped',
    delegationId: 'amphionlive-delegation-2',
  });
  expect(stopped && stopped.type).toBe('result');
  expect(attributeNotice(ledger, done('amphionlive-delegation-1', 'Reminder set.'))).toBeUndefined();
});
