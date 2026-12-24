/** Independent presentation only. Microphone, provider, and task ownership stay in DSH. */
const {app, BrowserWindow, ipcMain, Menu, Tray, dialog, nativeImage, screen, shell} = require('electron');
const {join} = require('node:path');
const {homedir} = require('node:os');
const {watchFile, unwatchFile} = require('node:fs');
const {visiblePosition, loadPosition, savePosition, positionFiles} = require('./position.cjs');
// The host passes a folder under its DSH_HOME (desktop.ts), so apps on DSH keep separate pets.
const {dir: dataDir, file: positionFile, fallbacks: legacyPositionFiles} =
  positionFiles(process.env.AMPHIONLIVE_DESKTOP_DATA_DIR, homedir());
const {voiceActions, primaryVoiceAction, PetGesture, errorDialogPlan} = require('./interactions.cjs');
const {PetSpeech, bubbleBounds} = require('./bubble.cjs');
const speech = new PetSpeech();
const commands = new Set();
const pendingAction = () => commands.has('stop') ? 'stop' : commands.has('start') ? 'start' : commands.has('listen') ? 'listen' : commands.has('mute') || commands.has('unmute') ? 'mute' : commands.size ? 'settings' : null;
let gesture = null;
let presentation;
let ready = false;
// Hidden from its menu or the tray, the pet stays away until it is shown again or voice starts.
// The host keeps the choice, so a helper restart does not bring the pet back.
const petHidden = () => view?.petHidden === true;
let tray;
let interfaceLanguage = process.env.AMPHIONLIVE_LANGUAGE;
let language;
let t;
// Not "Electron": the name macOS and Windows show for the helper. It must be set before ready.
app.setName('AmphionLive');
// Its Chromium data beside its position, not the "Electron" folder every unnamed Electron app
// shares, nor one shared by the pets of two apps on DSH. Also before ready.
app.setPath('userData', join(dataDir, 'electron'));
function publish() {
  const nextPresentation = view?.externalSurface ? 'external' : view?.uiMode ?? 'pet';
  if (ready && nextPresentation !== presentation) {
    presentation = nextPresentation;
    gesture = null;
    if (presentation === 'pet') {
      if (details && !details.isDestroyed()) details.hide();
      if (!petHidden()) pet.showInactive();
    } else {
      pet.hide();
      if (presentation === 'plain') openDetails();
      else if (details && !details.isDestroyed()) details.hide();
    }
  }
  if (ready && presentation === 'pet') {
    if (petHidden()) { if (pet.isVisible()) pet.hide(); }
    else if (!pet.isVisible()) pet.showInactive();
  }
  const primary = primaryVoiceAction(view, pendingAction(), t);
  const state = view ? {...view, controlPending: commands.size > 0,
    primaryLabel: primary?.label ?? t('menu.pending'), primaryEnabled: primary !== null} : null;
  if (pet && !pet.isDestroyed()) pet.webContents.send('voice-state', state, language);
  if (details && !details.isDestroyed()) details.webContents.send('voice-state', state, language);
  syncBubble();
}
const origin = process.env.AMPHIONLIVE_DESKTOP_ORIGIN;
const token = process.env.AMPHIONLIVE_DESKTOP_TOKEN;
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin ?? '') || !token) {
  throw new Error('Missing private AmphionLive bridge address');
}
delete process.env.AMPHIONLIVE_DESKTOP_TOKEN;
let pet;
let details;
let openModelOnReady = false;
let bubble;
let bubbleReady = false;
function syncBubble() {
  const text = speech.update(view, Date.now());
  if (!bubbleReady || !bubble || bubble.isDestroyed()) return;
  if (presentation !== 'pet' || petHidden() || !text) { bubble.hide(); return; }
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
async function request(path, body, options = {}) {
  const method = options.method ?? (body !== undefined ? 'POST' : 'GET');
  const timeoutMs = options.timeoutMs ?? (body !== undefined ? (['devices', 'voice'].includes(body?.action) ? 600000 : 45000) : 10000);
  const response = await fetch(origin + path, {
    method,
    headers: {authorization: `Bearer ${token}`, ...(body !== undefined ? {'content-type': 'application/json'} : {})},
    ...(body !== undefined ? {body: JSON.stringify(body)} : {}),
    // Devices and voice wait on a DSH question the user answers in their own time.
    signal: AbortSignal.timeout(timeoutMs),
  });
  const value = await response.json();
  if (!response.ok) {
    // 409: the host refused the action and says why; anything else is a failure.
    const error = new Error(value?.error ?? `AmphionLive bridge answered ${response.status}`);
    if (response.status === 409 && value?.refused === true) error.refused = true;
    throw error;
  }
  return value;
}
// The pet's face, cut from its idle video (assets/pet, LICENSE.dsh-pet): the window, taskbar
// and tray icon, instead of Electron's.
const iconPath = join(__dirname, '..', 'assets', 'icon.png');
function windowOptions(width, height) {
  return {
    width, height, show: false, icon: iconPath,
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
  // Like the pet: on every desktop and over a full-screen DSH. It cannot go full screen
  // itself, which would give it a space of its own.
  details = new BrowserWindow({...windowOptions(500, 660), title: t('window.details'),
    alwaysOnTop: true, fullscreenable: false});
  secure(details);
  details.setVisibleOnAllWorkspaces(true, {visibleOnFullScreen: true});
  details.loadFile(join(__dirname, 'pet.html'), {query: {details: '1', lang: language ?? ''}});
  // Inactive: a helper restart must not pull focus, and the talk key, away from DSH.
  details.once('ready-to-show', () => {
    historyAt = 0;
    publish();
    if (presentation === 'plain') details.showInactive();
    if (openModelOnReady) {
      openModelOnReady = false;
      details.show();
      details.webContents.send('open-model-sheet');
    }
  });
  details.on('close', event => {
    if (shuttingDown || presentation !== 'plain') return;
    event.preventDefault();
    void command('mode-pet').catch(report);
  });
}
async function command(action) {
  if (!view) throw new Error('No attached AmphionLive session');
  const modeAction = ['mode-pet', 'mode-plain', 'pet-hide', 'pet-show'].includes(action);
  const setting = ['devices', 'voice', 'record-on', 'record-off'].includes(action);
  if (setting && (commands.size || (['devices', 'voice'].includes(action) && view.lifecycle !== 'off'))) return;
  if (modeAction ? commands.has(action) : !setting && !voiceActions(view, pendingAction(), t).some(item => item.action === action && item.enabled)) return;
  commands.add(action); publish();
  try {
    await request('/command', {sessionId: view.selectedSessionId, action});
    view = (await request('/state')).view;
  } catch (error) {
    // DSH question cancellation is an explicit user action, not a failed voice operation.
    if (!(['devices', 'voice'].includes(action) && error.message === 'the user cancelled ask_user_question')) throw error;
  } finally { commands.delete(action); publish(); }
}
// Not showErrorBox: it blocks the helper, freezing the pet and its polling until dismissed.
function report(error) {
  // A setup error offers the Voice model sheet instead of a dead-end OK.
  const plan = errorDialogPlan(error, t, {canOpenModelSettings: Boolean(view)});
  // With an icon of its own: macOS otherwise shows the app's, which is Electron's.
  void dialog.showMessageBox({...plan.messageBox, icon: iconPath})
    .then(result => { if (plan.openModelSettings && result.response === 0) openModelSettings(); });
}
function openModelSettings() {
  if (presentation === 'plain') {
    if (details && !details.isDestroyed()) {
      details.show();
      details.webContents.send('open-model-sheet');
    } else {
      openModelOnReady = true;
      openDetails();
    }
    return;
  }
  openModelOnReady = true;
  void command('mode-plain')
    .then(() => {
      if (details && !details.isDestroyed() && !details.webContents.isLoading()) {
        openModelOnReady = false;
        details.show();
        details.webContents.send('open-model-sheet');
      }
    })
    .catch(report);
}
/** The pet's and the tray's menu: voice actions, then the presentation. */
function menuTemplate() {
  return [
    ...voiceActions(view, pendingAction(), t).map(item => ({label: item.label, enabled: item.enabled,
      click: () => command(item.action).catch(report)})),
    {type: 'separator'},
    {label: t('menu.model'), click: () => openModelSettings()},
    ...(presentation === 'pet' && petHidden()
      ? [{label: t('menu.show'), click: () => command('pet-show').catch(report)}]
      : []),
    {label: t(presentation === 'plain' ? 'menu.toPet' : 'menu.toWindow'),
      click: () => command(presentation === 'plain' ? 'mode-pet' : 'mode-plain').catch(report)},
    ...(presentation === 'pet' && !petHidden() && view?.lifecycle === 'off'
      ? [{label: t('menu.hide'), click: () => command('pet-hide').catch(report)}]
      : []),
  ];
}
/** Brings back what the presentation shows: the pet, hidden or not, or the voice window. */
function reveal() {
  if (presentation === 'plain') { openDetails(); return; }
  if (presentation !== 'pet') return;
  if (petHidden()) void command('pet-show').catch(report);
  else pet.showInactive();
}
/**
 * The always-there way back to a hidden pet: the Windows notification area, or the macOS
 * menu bar. Its menu is built when opened, so it matches the voice state at that moment.
 */
function createTray() {
  // The menu bar's 18 points, the notification area's 16 pixels, each also at twice the
  // size, so Retina and high-DPI screens get a sharp face.
  const source = nativeImage.createFromPath(iconPath);
  const size = process.platform === 'darwin' ? 18 : 16;
  const image = nativeImage.createEmpty();
  for (const scaleFactor of [1, 2])
    image.addRepresentation({scaleFactor, buffer: source.resize({width: size * scaleFactor, quality: 'best'}).toPNG()});
  tray = new Tray(image);
  tray.setToolTip(t('tray.tooltip'));
  const menu = () => tray.popUpContextMenu(Menu.buildFromTemplate(menuTemplate()));
  // macOS opens a menu-bar item's menu on click; Windows and Linux reveal on click and
  // keep the menu on right-click.
  tray.on('click', process.platform === 'darwin' ? menu : reveal);
  tray.on('right-click', menu);
}
function placePet(position) {
  const safe = visiblePosition(position, pet.getSize(), screen.getAllDisplays().map(display => display.workArea));
  pet.setPosition(...safe);
  return safe;
}
function loadSaved() {
  try {
    for (const file of [positionFile, ...legacyPositionFiles]) {
      const position = loadPosition(file);
      if (position) return position;
    }
    return undefined;
  }
  catch (error) { report(error); return undefined; }
}
function rememberPosition() {
  try { savePosition(positionFile, placePet(pet.getPosition())); }
  catch (error) { report(error); }
}
app.whenReady().then(async () => {
  const {petLanguage, petMessages} = await import('./messages.mjs');
  language = petLanguage(interfaceLanguage);
  t = petMessages(language);
  // Re-read settings after changes in DSH too. Keep config I/O off the 150 ms state poll.
  let watchedPath;
  let revision = 0;
  const refreshLanguage = () => readConfig().catch(() => undefined);
  function applyConfig(config) {
    if (!config || shuttingDown) return;
    revision++;
    if (config.configPath && watchedPath !== config.configPath) {
      if (watchedPath) unwatchFile(watchedPath, refreshLanguage);
      watchedPath = config.configPath;
      watchFile(watchedPath, {persistent: false, interval: 1000}, refreshLanguage);
    }
    interfaceLanguage = config.interfaceLanguage ?? interfaceLanguage;
    const next = petLanguage(config.promptLanguage || interfaceLanguage);
    if (next === language) return;
    language = next;
    t = petMessages(language);
    tray?.setToolTip(t('tray.tooltip'));
    if (details && !details.isDestroyed()) details.setTitle(t('window.details'));
    publish();
  }
  async function readConfig() {
    const current = ++revision;
    const {config} = await request('/config');
    if (current === revision) applyConfig(config);
    return config;
  }
  app.once('before-quit', () => {
    if (watchedPath) unwatchFile(watchedPath, refreshLanguage);
  });
  void refreshLanguage();
  app.dock?.hide();
  // Its own taskbar group on Windows, not Electron's.
  if (process.platform === 'win32') app.setAppUserModelId('com.amphionteam.amphionlive.desktop');
  pet = new BrowserWindow({...windowOptions(220, 260), frame: false, transparent: true,
    alwaysOnTop: true, skipTaskbar: true, resizable: false, hasShadow: false,
    // showInactive keeps DSH focused; the first macOS click must still reach the pet.
    acceptFirstMouse: true});
  secure(pet);
  pet.webContents.on('render-process-gone', () => app.exit(1));
  placePet(loadSaved() ?? pet.getPosition());
  for (const event of ['display-added', 'display-removed', 'display-metrics-changed'])
    // Display changes only move the pet into view; the saved place is the user's, so a
    // monitor that comes back gets the pet back.
    screen.on(event, () => { gesture = null; placePet(loadSaved() ?? pet.getPosition()); });
  pet.setVisibleOnAllWorkspaces(true, {visibleOnFullScreen: true});
  pet.loadFile(join(__dirname, 'pet.html'), {query: {lang: language ?? ''}});
  bubble = new BrowserWindow({...windowOptions(320, 180), frame: false, transparent: true,
    alwaysOnTop: true, skipTaskbar: true, resizable: false, focusable: false, hasShadow: false});
  secure(bubble);
  bubble.setIgnoreMouseEvents(true);
  bubble.setVisibleOnAllWorkspaces(true, {visibleOnFullScreen: true});
  bubble.loadFile(join(__dirname, 'pet.html'), {query: {bubble: '1', lang: language ?? ''}});
  bubble.once('ready-to-show', () => { bubbleReady = true; syncBubble(); });
  bubble.webContents.on('render-process-gone', () => app.exit(1));
  pet.on('move', syncBubble);
  pet.once('ready-to-show', () => {
    ready = true;
    publish();
    process.stdout.write('amphionlive-desktop-ready\n');
  });
  ipcMain.on('pet-menu', event => {
    if (event.sender !== pet.webContents && event.sender !== details?.webContents) return;
    Menu.buildFromTemplate(menuTemplate()).popup({window: pet});
  });
  createTray();
  ipcMain.on('voice-command', (event, action) => {
    if (event.sender !== details?.webContents || !['start', 'stop', 'mode-pet', 'devices', 'voice', 'record-on', 'record-off'].includes(action)) return;
    void command(action).catch(report);
  });
  ipcMain.on('voice-history', (event, beforeSeq) => {
    if (event.sender !== details?.webContents) return;
    if (beforeSeq !== undefined && (!Number.isSafeInteger(beforeSeq) || beforeSeq < 0)) return;
    void updateHistory(beforeSeq).catch(report);
  });
  const requireDetails = event => {
    if (event.sender !== details?.webContents) throw new Error('Forbidden');
  };
  ipcMain.handle('voice-config-get', async event => {
    requireDetails(event);
    return readConfig();
  });
  ipcMain.handle('voice-config-save', async (event, patch) => {
    requireDetails(event);
    const {config} = await request('/config', patch ?? {});
    applyConfig(config);
    return config;
  });
  ipcMain.handle('voice-config-invite', async (event, body) => {
    requireDetails(event);
    const result = await request('/config/invite', body ?? {});
    applyConfig(result.config);
    return result;
  });
  ipcMain.handle('voice-config-probe', async event => {
    requireDetails(event);
    return request('/config/probe', {}, {method: 'POST', timeoutMs: 15000});
  });
  ipcMain.handle('voice-config-login', async event => {
    requireDetails(event);
    return request('/config/login', {}, {method: 'POST', timeoutMs: 20000});
  });
  ipcMain.handle('voice-config-logout', async event => {
    requireDetails(event);
    const {config} = await request('/config/logout', {}, {method: 'POST', timeoutMs: 15000});
    applyConfig(config);
    return config;
  });
  ipcMain.on('voice-open-portal', event => {
    if (event.sender !== details?.webContents) return;
    void shell.openExternal('https://amphionlive.github.io/');
  });
  const talk = () => {
    const primary = primaryVoiceAction(view, pendingAction(), t);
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
      console.error('AmphionLive desktop disconnected:', error.message);
      app.quit();
      return;
    }
    if (!shuttingDown) timer = setTimeout(poll, 150);
  }
  void poll();
});
app.on('before-quit', () => { shuttingDown = true; clearTimeout(timer); tray?.destroy(); });
app.on('window-all-closed', () => app.quit());
