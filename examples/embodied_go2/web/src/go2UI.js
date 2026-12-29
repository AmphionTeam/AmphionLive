import {zh} from './locale.js';
import {keyboardController as keyboard} from './utils/KeyboardControl.js';

const tr = (cn, en) => (zh ? cn : en);
export function createServices(demo) {
  function get() {
    const m = keyboard.customController?.motion;
    if (!m) throw Error(tr('Go2 未就绪', 'Go2 not ready'));
    m.scan = () => demo.sensorSuite.scanPlanarLidar();
    return m;
  }
  const command =
    (method, avoid) =>
    (...v) => {
      if (demo.params.paused || !demo.rt?.valid)
        throw Error(tr('请先启动实时仿真', 'Start realtime simulation first'));
      return get().submit(method, v, avoid);
    };
  function StopMove() {
    for (const key in keyboard.keyStates) keyboard.keyStates[key] = false;
    return get().stop();
  }
  const sport = {
    Move: command('Move', false),
    StopMove,
    FreeAvoid: on => get().set('enabled', on),
    SpeedLevel: level => {
      if (![-1, 0, 1].includes(level)) throw RangeError('SpeedLevel ∈ {-1,0,1}');
      get().level = level;
      return 0;
    },
  };
  const avoid = {
    Move: command('Move', true),
    StopMove,
    SwitchSet: on => get().set('enabled', on),
    SwitchGet: () => [0, get().enabled],
    UseRemoteCommandFromApi: on => get().set('api', on),
    MoveToIncrementPosition: command('MoveToIncrementPosition', true),
    MoveToAbsolutePosition: command('MoveToAbsolutePosition', true),
  };
  return {
    sport,
    avoid,
    Move: sport.Move,
    StopMove,
    state: () => ({pose: get().pose(), motion: get().info(), clock: {...demo.rt?.metrics}}),
  };
}

export function motionUI(demo) {
  const folder = demo.gui.addFolder(tr('Go2 运动控制', 'Go2 motion'));
  const ui = {
    mode: 'sport',
    x: 0.18,
    y: 0,
    yaw: 0,
    error: '',
    get timing() {
      const c = demo.rt?.metrics;
      if (demo.params.paused) return tr('已暂停', 'Paused');
      if (!c) return tr('准备中', 'Starting');
      if (!c.valid) return tr('超时无效，请重启计时', 'Invalid, restart clock');
      return (c.rtf ?? 0).toFixed(3) + '  /  ' + Math.round(c.peak_lag_s * 1000) + ' ms';
    },
    get status() {
      const status = keyboard.customController?.motion?.status ?? 'idle';
      return (
        this.error ||
        (zh
          ? {
              manual: '键盘接管',
              idle: '待命',
              moving: '速度控制',
              position: '趋近目标',
              expired: '已到期',
              reached: '进入目标容差',
              stalled: '无进展，已停',
              obstacle: '障碍停车',
              no_scan: '无雷达数据，已停',
              stopped: '已下发停止',
            }[status]
          : status)
      );
    },
    send() {
      try {
        const {avoid, sport} = window.go2;
        const args = [this.x, this.y, this.yaw];
        const useAvoid = this.mode !== 'sport';
        avoid.SwitchSet(useAvoid);
        if (useAvoid) avoid.UseRemoteCommandFromApi(true);
        if (useAvoid) avoid[this.mode](...args);
        else sport.Move(...args);
        this.error = '';
      } catch (e) {
        this.error = e.message;
      }
    },
    stop() {
      window.go2.StopMove();
      this.error = '';
    },
    restart() {
      this.stop();
      demo.restartClock();
    },
  };
  folder.add(ui, 'timing').name(tr('RTF / 峰值滞后', 'RTF / peak lag')).listen().disable();
  folder.add(ui, 'status').name(tr('运动状态', 'Motion')).listen().disable();
  folder
    .add(ui, 'mode', {
      [tr('普通速度 · 1 秒', 'Sport · 1 s')]: 'sport',
      [tr('避障速度 · 1 秒', 'Avoid · 1 s')]: 'Move',
      [tr('机身相对位移', 'Relative pose')]: 'MoveToIncrementPosition',
      [tr('世界坐标目标', 'Absolute pose')]: 'MoveToAbsolutePosition',
    })
    .name(tr('指令', 'Command'))
    .onChange(refresh);
  const axes = ['x', 'y', 'yaw'].map(k => folder.add(ui, k));
  const help = document.createElement('div');
  help.style.cssText = 'padding:5px 8px;color:#bbcdda;font-size:12px;line-height:1.4;overflow-wrap:anywhere';
  folder.$children.appendChild(help);
  function refresh() {
    ui.error = '';
    const vel = ['sport', 'Move'].includes(ui.mode);
    const units = vel ? ['m/s', 'm/s', 'rad/s'] : ['m', 'm', 'rad'];
    axes.forEach((a, i) => a.name(['X', 'Y', 'Yaw'][i] + ' (' + units[i] + ')'));
    help.textContent = {
      sport: 'X −2.5…3.8   ·   Y ±1   ·   Yaw ±4',
      Move: 'X ±1.5   ·   Y ±1   ·   Yaw ±1.57',
      MoveToIncrementPosition: 'X ±2   ·   Y ±2   ·   Yaw ±1.57',
      MoveToAbsolutePosition: tr('世界坐标，单位为米和弧度', 'World coordinates, m and rad'),
    }[ui.mode];
  }
  refresh();
  folder.add(ui, 'send').name(tr('发送一次', 'Send once'));
  folder.add(ui, 'stop').name(tr('停止运动', 'StopMove'));
  folder.add(ui, 'restart').name(tr('停止并重新计时', 'Stop and restart clock'));
  folder.open();
}
