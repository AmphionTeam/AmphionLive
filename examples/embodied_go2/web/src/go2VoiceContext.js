// Pose-dependent part of the speech library. All positions are world-frame,
// angles are radians. A new request never inherits a stale absolute target.
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const dirs = [
  ['back', 'forward'],
  ['strafe_right', 'strafe_left'],
  ['right', 'left'],
];
export function resolveVoice(request, prior, pose) {
  if (request.op === 'move') return request;
  if (!prior) throw Error('没有可参考的动作，请说明方向和动作');
  const {axis, sign} = prior;
  if ((request.scope === 'turn' && axis !== 2) || (request.scope === 'move' && axis === 2))
    throw Error('请明确新的移动或转向方向');
  function relative(s, amount) {
    if (!Number.isFinite(amount) || amount <= 0 || amount > (axis === 2 ? 1.57 : 2))
      throw Error('超出单次动作范围');
    return {op: 'move', direction: dirs[axis][s > 0 ? 1 : 0], axis, sign: s, amount, pace: 0};
  }
  switch (request.op) {
    case 'relative':
      return relative(request.reverse ? -sign : sign, axis === 2 ? request.angle : request.distance);
    case 'side_hint':
      if (!axis) throw Error('要转向还是平移？');
      return relative(request.sign, axis === 2 ? request.angle : request.distance);
    case 'repeat':
      if (!prior.completed || !prior.amount) throw Error('请先完成动作，或明确新的目标');
      return relative(sign, prior.amount);
    case 'total': {
      if (axis !== 2 || !prior.start || (request.sign && request.sign !== sign))
        throw Error('请明确本次转向的总角度和方向');
      const goalYaw = wrap(prior.start[2] + sign * request.angle);
      const delta = wrap(goalYaw - pose[2]);
      if (Math.abs(delta) <= 0.012) return {op: 'reached'};
      const cmd = relative(Math.sign(delta), Math.abs(delta));
      cmd.start = prior.start.slice();
      cmd.goal = [pose[0], pose[1], goalYaw];
      if (delta * sign < 0)
        return {
          op: 'confirming',
          cmd,
          label:
            '已超过目标，要向' +
            (delta > 0 ? '左' : '右') +
            '回转约 ' +
            Math.round((Math.abs(delta) * 180) / Math.PI) +
            '° 吗？说“确认回转”或“取消”',
        };
      return cmd;
    }
    default:
      throw Error('无法执行该指令');
  }
}
