/** Independent presentation only. Microphone, provider, and task ownership stay in DSH. */
const {app, BrowserWindow, ipcMain, Menu, dialog, screen} = require('electron');
const {join} = require('node:path');
const {homedir} = require('node:os');
const {visiblePosition, loadPosition, savePosition} = require('./position.cjs');
const positionFile = join(homedir(), '.dsh', 'livecode-desktop', 'position.json');
const {voiceActions, primaryVoiceAction, PetGesture} = require('./interactions.cjs');
const {PetSpeech, bubbleBounds} = require('./bubble.cjs');
const speech = new PetSpeech();
const commands = new Set();
const pendingAction = () => commands.has('stop') ? 'stop' : commands.has('start') ? 'start' : commands.has('listen') ? 'listen' : commands.size ? 'settings' : null;
let gesture = null;
let presentation;
let ready = false;
function publish() {
  const nextPresentation = view?.externalSurface ? 'external' : view?.uiMode ?? 'pet';
  if (ready && nextPresentation !== presentation) {
    presentation = nextPresentation;
    gesture = null;
    if (presentation === 'pet') {
      if (details && !details.isDestroyed()) details.hide();
      pet.showInactive();
    } else {
      pet.hide();
      if (presentation === 'plain') openDetails();
      else if (details && !details.isDestroyed()) details.hide();
    }
  }
  const primary = primaryVoiceAction(view, pendingAction());
  const state = view ? {...view, controlPending: commands.size > 0,
    primaryLabel: primary?.label ?? '正在处理…', primaryEnabled: primary !== null} : null;
  if (pet && !pet.isDestroyed()) pet.webContents.send('voice-state', state);
  if (details && !details.isDestroyed()) details.webContents.send('voice-state', state);
  syncBubble();
}
const origin = process.env.LIVECODE_DESKTOP_ORIGIN;
const token = process.env.LIVECODE_DESKTOP_TOKEN;
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin ?? '') || !token) {
  throw new Error('Missing private LiveCode bridge address');
}
delete process.env.LIVECODE_DESKTOP_TOKEN;
let pet;
let details;
let bubble;
let bubbleReady = false;
function syncBubble() {
  const text = speech.update(view, Date.now());
  if (!bubbleReady || !bubble || bubble.isDestroyed()) return;
  if (presentation !== 'pet' || !text) { bubble.hide(); return; }
  const bounds = bubbleBounds(pet.getBounds(), screen.getDisplayMatching(pet.getBounds()).workArea);
  const {below, tail, ...rect} = bounds;
  bubble.setBounds(rect);
  bubble.webContents.send('voice-state', {bubbleText: text, below, tail});
  if (!bubble.isVisible()) bubble.showInactive();
}
let view = null;
let timer;
let historyAt = 0;
let historyBusy = false;
let historySession;
async function updateHistory(beforeSeq) {
  if (!view || !details || details.isDestroyed() || presentation !== 'plain' || historyBusy) return;
  historyBusy = true;
  const sessionId = view.selectedSessionId;
  try {
    const result = await request(`/history?sessionId=${encodeURIComponent(sessionId)}${beforeSeq === undefined ? '' : `&beforeSeq=${beforeSeq}`}`);
    if (view?.selectedSessionId === sessionId && details && !details.isDestroyed())
      details.webContents.send('voice-history', {...result, older: beforeSeq !== undefined});
    historyAt = Date.now();
    historySession = sessionId;
  } finally { historyBusy = false; }
}
let shuttingDown = false;
async function request(path, body) {
  const response = await fetch(origin + path, {
    method: body ? 'POST' : 'GET',
    headers: {authorization: `Bearer ${token}`},
    ...(body ? {body: JSON.stringify(body)} : {}),
    signal: AbortSignal.timeout(body ? 45000 : 5000),
  });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error);
  return value;
}
function windowOptions(width, height) {
  return {
    width, height, show: false,
    webPreferences: {preload: join(__dirname, 'preload.cjs'), contextIsolation: true,
      nodeIntegration: false, sandbox: true, backgroundThrottling: false},
  };
}
function secure(window) {
  window.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
  window.webContents.on('will-navigate', event => event.preventDefault());
}
function openDetails() {
  if (details && !details.isDestroyed()) { details.show(); return; }
  details = new BrowserWindow({...windowOptions(500, 660), title: 'LiveCode details',
    alwaysOnTop: true});
  secure(details);
  details.loadFile(join(__dirname, 'pet.html'), {query: {details: '1'}});
  details.once('ready-to-show', () => { historyAt = 0; publish(); if (presentation === 'plain') details.show(); });
  details.on('close', event => {
    if (shuttingDown || presentation !== 'plain') return;
    event.preventDefault();
    void command('mode-pet').catch(report);
  });
}
async function command(action) {
  if (!view) throw new Error('No attached LiveCode session');
  const modeAction = action === 'mode-pet' || action === 'mode-plain';
  const setting = ['devices', 'voice', 'record-on', 'record-off'].includes(action);
  if (setting && (commands.size || (['devices', 'voice'].includes(action) && view.lifecycle !== 'off'))) return;
  if (modeAction ? commands.has(action) : !setting && !voiceActions(view, pendingAction()).some(item => item.action === action && item.enabled)) return;
  commands.add(action); publish();
  try {
    await request('/command', {sessionId: view.selectedSessionId, action});
    view = (await request('/state')).view;
  } catch (error) {
    // DSH question cancellation is an explicit user action, not a failed voice operation.
    if (!(['devices', 'voice'].includes(action) && error.message === 'the user cancelled ask_user_question')) throw error;
  } finally { commands.delete(action); publish(); }
}
function report(error) { dialog.showErrorBox('LiveCode', error.message); }
function placePet(position) {
  const safe = visiblePosition(position, pet.getSize(), screen.getAllDisplays().map(display => display.workArea));
  pet.setPosition(...safe);
  return safe;
}
function rememberPosition() {
  try { savePosition(positionFile, placePet(pet.getPosition())); }
  catch (error) { report(error); }
}
app.whenReady().then(() => {
  app.dock?.hide();
  pet = new BrowserWindow({...windowOptions(220, 260), frame: false, transparent: true,
    alwaysOnTop: true, skipTaskbar: true, resizable: false, hasShadow: false,
    // showInactive keeps DSH focused; the first macOS click must still reach the pet.
    acceptFirstMouse: true});
  secure(pet);
  pet.webContents.on('render-process-gone', () => app.exit(1));
  try { placePet(loadPosition(positionFile) ?? pet.getPosition()); }
  catch (error) { report(error); placePet(pet.getPosition()); }
  for (const event of ['display-added', 'display-removed', 'display-metrics-changed'])
    screen.on(event, () => { gesture = null; rememberPosition(); });
  pet.setVisibleOnAllWorkspaces(true, {visibleOnFullScreen: true});
  pet.loadFile(join(__dirname, 'pet.html'));
  bubble = new BrowserWindow({...windowOptions(320, 180), frame: false, transparent: true,
    alwaysOnTop: true, skipTaskbar: true, resizable: false, focusable: false, hasShadow: false});
  secure(bubble);
  bubble.setIgnoreMouseEvents(true);
  bubble.setVisibleOnAllWorkspaces(true, {visibleOnFullScreen: true});
  bubble.loadFile(join(__dirname, 'pet.html'), {query: {bubble: '1'}});
  bubble.once('ready-to-show', () => { bubbleReady = true; syncBubble(); });
  bubble.webContents.on('render-process-gone', () => app.exit(1));
  pet.on('move', syncBubble);
  pet.once('ready-to-show', () => {
    ready = true;
    publish();
    process.stdout.write('livecode-desktop-ready\n');
  });
  ipcMain.on('pet-menu', event => {
    if (event.sender !== pet.webContents && event.sender !== details?.webContents) return;
    Menu.buildFromTemplate([
      ...voiceActions(view, pendingAction()).map(item => ({label: item.label, enabled: item.enabled,
        click: () => command(item.action).catch(report)})),
      {type: 'separator'},
      {label: presentation === 'plain' ? '切换为桌宠' : '切换为语音窗口',
        click: () => command(presentation === 'plain' ? 'mode-pet' : 'mode-plain').catch(report)},
    ]).popup({window: pet});
  });
  ipcMain.on('voice-command', (event, action) => {
    if (event.sender !== details?.webContents || !['start', 'stop', 'mode-pet', 'devices', 'voice', 'record-on', 'record-off'].includes(action)) return;
    void command(action).catch(report);
  });
  ipcMain.on('voice-history', (event, beforeSeq) => {
    if (event.sender !== details?.webContents) return;
    if (beforeSeq !== undefined && (!Number.isSafeInteger(beforeSeq) || beforeSeq < 0)) return;
    void updateHistory(beforeSeq).catch(report);
  });
  const talk = () => {
    const primary = primaryVoiceAction(view, pendingAction());
    if (primary) void command(primary.action).catch(report);
  };
  ipcMain.on('pet-talk', event => { if (event.sender === pet.webContents) talk(); });
  ipcMain.on('pet-pointer', (event, phase, cursor) => {
    if (event.sender !== pet.webContents) return;
    if (phase === 'cancel') { gesture = null; return; }
    if (!cursor || !Number.isFinite(cursor.x) || !Number.isFinite(cursor.y))
      throw new Error('Invalid pet pointer coordinates');
    if (phase === 'down') gesture = new PetGesture(cursor, pet.getPosition());
    else if ((phase === 'move' || phase === 'up') && gesture) {
      const position = gesture.move(cursor);
      if (position) placePet(position);
      if (phase === 'up') {
        const clicked = !gesture.moved;
        gesture = null;
        if (!clicked) rememberPosition();
        if (clicked) talk();
      }
    }
  });
  pet.on('blur', () => { if (gesture?.moved) rememberPosition(); gesture = null; });
  async function poll() {
    try {
      const next = (await request('/state')).view;
      view = next;
      publish();
      if (presentation === 'plain' && (historySession !== view?.selectedSessionId || Date.now() - historyAt > 1000))
        void updateHistory().catch(error => { historyAt = Date.now(); if (details && !details.isDestroyed()) details.webContents.send('history-error', error.message); });
    } catch (error) {
      // The owning host has gone away. Do not leave an apparently listening orphan pet.
      console.error('LiveCode desktop disconnected:', error.message);
      app.quit();
      return;
    }
    if (!shuttingDown) timer = setTimeout(poll, 150);
  }
  void poll();
});
app.on('before-quit', () => { shuttingDown = true; clearTimeout(timer); });
app.on('window-all-closed', () => app.quit());
