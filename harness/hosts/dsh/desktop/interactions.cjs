/** @param {object|null} view @param {string|boolean|null} pending @param {(key: string) => string} t */
function voiceActions(view, pending, t) {
  if (!view) return [{label: t('menu.noSession'), enabled: false}];
  if (pending === 'start' && view.lifecycle === 'connecting')
    return [{label: t('menu.connecting'), enabled: false}, {label: t('menu.cancelConnect'), action: 'stop', enabled: true}];
  if (pending) return [{label: t('menu.pending'), enabled: false}];
  switch (view.lifecycle) {
    case 'off': return [{label: t('menu.start'), action: 'start', enabled: true}];
    case 'connecting': return [{label: t('menu.connecting'), enabled: false}, {label: t('menu.cancelConnect'), action: 'stop', enabled: true}];
    case 'stopping': return [{label: t('menu.stopping'), enabled: false}];
    case 'on': return [
      {label: t(view.talkMode === 'open' ? 'menu.listening' : 'menu.listen'), action: 'listen', enabled: view.talkMode !== 'open'},
      view.status?.muted
        ? {label: t('menu.unmute'), action: 'unmute', enabled: true}
        : {label: t('menu.mute'), action: 'mute', enabled: true},
      {label: t('menu.stop'), action: 'stop', enabled: true},
    ];
    default: throw new Error('Unknown voice lifecycle');
  }
}
/** @param {object|null} view @param {string|boolean|null} pending @param {(key: string) => string} t */
function primaryVoiceAction(view, pending, t) {
  const action = view?.lifecycle === 'off' ? 'start' : 'stop';
  return voiceActions(view, pending, t).find(item => item.action === action && item.enabled) ?? null;
}
/** A drag never becomes a click, even when the pointer returns to its origin. */
class PetGesture {
  /** @param {{x:number,y:number}} cursor @param {number[]} position */
  constructor(cursor, position) { this.cursor = cursor; this.position = position; this.moved = false; }
  /** @param {{x:number,y:number}} cursor @returns {number[]|null} */
  move(cursor) {
    const dx = cursor.x - this.cursor.x, dy = cursor.y - this.cursor.y;
    if (Math.hypot(dx, dy) >= 6) this.moved = true;
    return this.moved ? [Math.round(this.position[0] + dx), Math.round(this.position[1] + dy)] : null;
  }
}
/** Missing voice credentials or an unusable frontend configuration: the Voice model sheet fixes these. */
const SETUP_ERROR = new RegExp([
  /ChatGPT voice login (?:is required|expired)/,
  /Realtime API key is missing/,
  /Cannot read AmphionLive JSON configuration/,
  /Unknown (?:AmphionLive )?configuration field/,
  /frontend\.(?:provider|websocketUrl|baseUrl|protocol|transport|apiKeyEnv)\b/,
  /amphionlive-1 needs frontend\.websocketUrl/,
  /AmphionLive-1\.0 server refused the session/,
  /\bnot signed in\b/i,
  /AmphionLive account token/i,
].map(pattern => pattern.source).join('|'));
/** @param {unknown} error */
function isVoiceSetupError(error) {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return SETUP_ERROR.test(message);
}
/**
 * The dialog for a failed action. A setup error offers the Voice model sheet, unless there is
 * no session to open it for.
 * @param {unknown} error @param {(key: string) => string} t @param {{canOpenModelSettings?: boolean}} [options]
 */
function errorDialogPlan(error, t, options = {}) {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  // The host turned the action down (main.cjs marks a 409): nothing failed, it says why.
  if (error?.refused === true)
    return {openModelSettings: false, messageBox: {type: 'info', title: 'AmphionLive', message: t('error.refusedTitle'), detail: raw}};
  if (options.canOpenModelSettings !== false && isVoiceSetupError(raw)) {
    return {
      openModelSettings: true,
      messageBox: {
        type: 'warning', title: 'AmphionLive', message: t('error.setupTitle'),
        detail: /frontend\.provider must be one of/.test(raw)
          ? t('error.provider')
          : `${t('error.setupHint')}\n\n${raw}`,
        buttons: [t('error.openModelSettings'), t('error.close')], defaultId: 0, cancelId: 1,
      },
    };
  }
  return {openModelSettings: false, messageBox: {type: 'error', title: 'AmphionLive', message: t('error.title'), detail: raw}};
}
module.exports = {voiceActions, primaryVoiceAction, PetGesture, isVoiceSetupError, errorDialogPlan};
