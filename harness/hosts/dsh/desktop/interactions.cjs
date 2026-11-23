/** @param {object|null} view @param {string|boolean|null} pending */
function voiceActions(view, pending) {
  if (!view) return [{label: '尚未连接会话', enabled: false}];
  if (pending === 'start' && view.lifecycle === 'connecting')
    return [{label: '正在连接…', enabled: false}, {label: '取消连接', action: 'stop', enabled: true}];
  if (pending) return [{label: '正在处理…', enabled: false}];
  switch (view.lifecycle) {
    case 'off': return [{label: '开始语音', action: 'start', enabled: true}];
    case 'connecting': return [{label: '正在连接…', enabled: false}, {label: '取消连接', action: 'stop', enabled: true}];
    case 'stopping': return [{label: '正在停止…', enabled: false}];
    case 'on': return [
      {label: view.talkMode === 'open' ? '正在持续聆听' : '切换为持续聆听', action: 'listen', enabled: view.talkMode !== 'open'},
      view.status?.muted
        ? {label: '取消静音', action: 'unmute', enabled: true}
        : {label: '静音麦克风', action: 'mute', enabled: true},
      {label: '停止语音', action: 'stop', enabled: true},
    ];
    default: throw new Error('Unknown voice lifecycle');
  }
}
/** @param {object|null} view @param {string|boolean|null} pending */
function primaryVoiceAction(view, pending) {
  const action = view?.lifecycle === 'off' ? 'start' : 'stop';
  return voiceActions(view, pending).find(item => item.action === action && item.enabled) ?? null;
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
