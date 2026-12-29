// Translate only user-visible labels. Scene IDs, policy IDs and wire data stay unchanged.
export function useChinese(search) {
  const query = new URLSearchParams(search);
  const lang = query.get('lang');
  return lang ? /^zh(?:-|$)/i.test(lang) : query.get('dev') === '1';
}

export const zh = useChinese(globalThis.location?.search ?? '');
const labels = new Map(
  Object.entries({
    Controls: 'Go2 控制面板',
    Environment: '仿真场景',
    Robot: '机器人',
    'Unitree Go2': '宇树 Go2',
    'SceneSmith House 185 - Mesh': '住宅 185 号',
    'SceneSmith House 186 - Mesh': '住宅 186 号',
    'Go2 Stairs - Mesh': '楼梯',
    'Go2 Race Track - Mesh': '赛道',
    'SceneSmith Two-Story House - Mesh': '双层住宅',
    'Go2 Named Action Yard - Mesh': '动作训练场',
    'Upload Robot Folder': '导入机器人文件夹',
    'Upload 3DGS (.spz)': '导入三维场景 (.spz)',
    'Upload Collision (.xml)': '导入碰撞模型 (.xml)',
    Simulation: '仿真',
    'Pause Simulation': '暂停仿真',
    Reload: '重新加载',
    Reset: '重置姿态',
    'Load Keyframe': '加载关键帧',
    'Noise rate': '噪声频率',
    'Noise scale': '噪声强度',
    Actuators: '关节驱动器',
    Sensors: '传感器',
    Policy: '运动策略',
    Strategy: '策略选择',
    Status: '状态',
    'MoE Rough Terrain': 'MoE 复杂地形',
    'Not Loaded': '未加载',
    Running: '运行中',
    Unavailable: '不可用',
    'Loading...': '正在加载…',
    'Disabling...': '正在停用…',
    'Load / Disable Policy': '加载 / 停用策略',
    'Keyboard Controls': '键盘操作',
    'Move: W/S | Turn: A/D | Sidestep: Q/E': 'W / S 前进、后退　A / D 左转、右转',
    'Stand: Space | Reset pose: X': 'Q / E 左右平移　空格停止　X 重置',
    Close: '关闭',
    Help: '帮助',
    pause: '已暂停',
    'Reload XML': '重新加载模型',
    'Reset simulation': '重置仿真',
    'Reset free camera': '重置自由视角',
    LiDAR: '激光雷达',
    IMU: '惯性测量单元',
    Camera: '相机',
    'Show LiDAR points': '显示雷达点云',
    'Live camera': '预览相机',
    'Live RGBA view': '实时彩色画面',
    'Front RGB-D': '前置 RGB-D',
    Depth: '深度图',
    'Depth (no returns)': '深度图（无有效数据）',
    RGBA: '彩色图',
    'Close sensor preview': '关闭传感器预览',
    'Not captured': '尚未拍摄',
    'Failed to load robot: ': '机器人加载失败　',
    'Failed to load SPZ: ': '场景加载失败　',
    'Failed to load collision XML: ': '碰撞模型加载失败　',
    'Go2 controls': 'Go2 控制面板',
    'Load MoE Rough': '加载 MoE 复杂地形策略',
    Unload: '卸载策略',
    'Health / State': '运行状态与诊断',
    'Native viewer': '原生仿真窗口',
    'Web WASM': '网页仿真',
    'Bridge unavailable': '无法连接仿真服务',
    'Bridge connected': '仿真服务已连接',
    'Bridge disconnected': '仿真服务未连接',
    'MoE Rough loaded': 'MoE 复杂地形策略已加载',
    'ONNX unloaded - scripted gait': '未加载 ONNX，使用预设步态',
    'Loading MoE Rough...': '正在加载策略…',
    'Unloading MoE Rough...': '正在卸载策略…',
  })
);

export function t(text) {
  return zh ? labels.get(text) ?? text : text;
}

export function displayOptions(options) {
  return Object.fromEntries(Object.entries(options).map(([label, id]) => [t(label), id]));
}

export function jointLabel(name) {
  if (!zh) return name;
  const [, leg, joint] = /^(FL|FR|RL|RR)_(hip|thigh|calf)$/.exec(name) ?? [];
  if (!leg) return name;
  return (
    {FL: '左前', FR: '右前', RL: '左后', RR: '右后'}[leg] +
    {hip: '髋关节', thigh: '大腿', calf: '小腿'}[joint]
  );
}

export function sensorText(text) {
  if (!zh) return text;
  return t(text)
    .replace('Simulated 360 degree LiDAR: ', '')
    .replace('undefined: ready', '已就绪')
    .replace('ready', '已就绪')
    .replace('Front RGB-D', '前置')
    .replace('live RGBA view', '实时画面')
    .replace(' + depth', ' 含深度')
    .replace('no returns', '无回波')
    .replace('gyro ', '角速度 ')
    .replace('accel ', '加速度 ')
    .replace('m/s2', 'm/s²');
}
