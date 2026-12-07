/*
 * Where calls go — 问答, the account's 服务端 Agent, or the user's own computer — as remembered in this browser.
 *
 * Only the user's own choices are written (rememberMode). The start screen re-renders the mode whenever something
 * loads: the 服务电话 stores (GET /demo/service-calls, which can answer before sign-in is restored), the demo
 * workspaces, the agent list (a gateway without remote delegation falls back to 问答). Those renders change what is
 * shown, never what is remembered, so a reload still comes back to the choice the user made.
 *
 * `pref` is {get(key) -> string, set(key, value)} (an empty value removes the key); `keys` names the stored keys:
 * {mode, execution, serverAgent, serverAgentDefault?}. Without serverAgentDefault there is no one-time default below.
 */

/** The remembered mode after sign-in: {mode: 'qa' | 'delegation', execution: 'server' | 'computer'}. */
export function restoreMode(pref, keys) {
  // 服务端 Agent is on by default. A stored "off" from before 2026-11-19 is cleared once; users who chose their
  // own computer keep it. Turning it off after this is remembered as before.
  if (keys.serverAgentDefault && pref.get(keys.serverAgentDefault) !== '1') {
    if (!(pref.get(keys.mode) === 'delegation' && pref.get(keys.execution) === 'computer')) pref.set(keys.serverAgent, '');
    pref.set(keys.serverAgentDefault, '1');
  }
  const computer = pref.get(keys.mode) === 'delegation' && pref.get(keys.execution) === 'computer';
  return {
    mode: computer || pref.get(keys.serverAgent) !== 'off' ? 'delegation' : 'qa',
    execution: computer ? 'computer' : 'server',
  };
}

/**
 * The user picked a mode (问答, 服务端 Agent, a computer): keep it for the next visit. With the server agent,
 * restoreMode reads on and off from its own key, so that key follows: delegation turned back on from Chat (or by
 * voice) left an earlier "off" there, and every call that ended came back with delegation off.
 */
export function rememberMode(pref, keys, mode, execution) {
  pref.set(keys.mode, mode === 'delegation' ? 'delegation' : '');
  pref.set(keys.execution, execution);
  if (keys.serverAgent && (mode !== 'delegation' || execution === 'server')) {
    pref.set(keys.serverAgent, mode === 'delegation' ? 'on' : 'off');
  }
}
