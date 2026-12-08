import {afterEach, describe, expect, it, vi} from 'vitest';
// @ts-expect-error browser JavaScript module
import {createTrialLimit, TRIAL_FAREWELL} from '../harness/hosts/public-web/trial-limit.js';
afterEach(() => vi.useRealTimers());
function setup() {
  vi.useFakeTimers(); vi.setSystemTime(1_000_000);
  const expire = vi.fn();
  const limit = createTrialLimit({startedAt: Date.now(), expire});
  return {limit, expire};
}
describe('public two-minute experience', () => {
  it('starts the farewell only at 120 seconds, once across repeated ready/status checks', () => {
    const {limit, expire} = setup();
    vi.advanceTimersByTime(119_999); expect(expire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1); expect(expire).toHaveBeenCalledTimes(1);
    limit.check(); limit.check(); expect(expire).toHaveBeenCalledTimes(1);
  });
  it('handles a suspended tab resuming past the original deadline', () => {
    const {limit, expire} = setup();
    vi.setSystemTime(Date.now() + 130_000); limit.check();
    expect(expire).toHaveBeenCalledTimes(1);
  });
  it('cancels the deadline when the user hangs up early', () => {
    const {limit, expire} = setup();
    limit.stop(); vi.advanceTimersByTime(130_000); limit.check();
    expect(expire).not.toHaveBeenCalled();
  });
  it('requests the expired wording in the conversation language', () => {
    expect(TRIAL_FAREWELL).toContain('愉快的时间总是很短暂，2分钟的体验就到这啦，期待和你下次再聊。');
    expect(TRIAL_FAREWELL).not.toContain('就要到期');
    expect(TRIAL_FAREWELL).toContain('not the interface language');
  });
});
