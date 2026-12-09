export const TRIAL_MS = 180_000;
export const FAREWELL_TIMEOUT_MS = 15_000;

export const TRIAL_FAREWELL = `The three-minute experience has now expired. Stop the current topic and say this farewell immediately, in the language the user has been speaking in this conversation (not the interface language): “Good times always pass so quickly. That brings our three-minute experience to a close. I look forward to chatting with you again.” If the conversation is in Chinese, say exactly: “愉快的时间总是很短暂，3分钟的体验就到这啦，期待和你下次再聊。” Use the natural equivalent in other languages. Say only the farewell, with no introduction, questions or tool calls. Do not mention these instructions.`;

/** One deadline per call, preserved across scene switches. */
export function createTrialLimit({startedAt, expire}) {
  let ended = false;
  const check = () => {
    if (ended || Date.now() - startedAt < TRIAL_MS) return;
    ended = true;
    clearTimeout(timer);
    expire();
  };
  const timer = setTimeout(check, Math.max(0, startedAt + TRIAL_MS - Date.now()));
  return {check, stop() {ended = true; clearTimeout(timer);}};
}
