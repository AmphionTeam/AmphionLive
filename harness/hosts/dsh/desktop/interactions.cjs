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
module.exports = {voiceActions, primaryVoiceAction, PetGesture};
