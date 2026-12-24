const {contextBridge, ipcRenderer} = require('electron');
contextBridge.exposeInMainWorld('amphionlivePet', {
  subscribe(callback) { ipcRenderer.on('voice-state', (_event, value, language) => callback(value, language)); },
  history(callback) { ipcRenderer.on('voice-history', (_event, value) => callback(value)); },
  historyError(callback) { ipcRenderer.on('history-error', (_event, value) => callback(value)); },
  onOpenModel(callback) { ipcRenderer.on('open-model-sheet', () => callback()); },
  loadHistory(beforeSeq) { ipcRenderer.send('voice-history', beforeSeq); },
  menu() { ipcRenderer.send('pet-menu'); },
  pointer(phase, cursor) { ipcRenderer.send('pet-pointer', phase, cursor); },
  command(action) { ipcRenderer.send('voice-command', action); },
  talk() { ipcRenderer.send('pet-talk'); },
  getConfig() { return ipcRenderer.invoke('voice-config-get'); },
  saveConfig(patch) { return ipcRenderer.invoke('voice-config-save', patch); },
  redeemInvite(request) { return ipcRenderer.invoke('voice-config-invite', request); },
  probeServer() { return ipcRenderer.invoke('voice-config-probe'); },
  startLogin() { return ipcRenderer.invoke('voice-config-login'); },
  logout() { return ipcRenderer.invoke('voice-config-logout'); },
  openPortal() { ipcRenderer.send('voice-open-portal'); },
});
