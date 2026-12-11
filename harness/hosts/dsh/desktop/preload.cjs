const {contextBridge, ipcRenderer} = require('electron');
contextBridge.exposeInMainWorld('amphionlivePet', {
  subscribe(callback) { ipcRenderer.on('voice-state', (_event, value) => callback(value)); },
  history(callback) { ipcRenderer.on('voice-history', (_event, value) => callback(value)); },
  historyError(callback) { ipcRenderer.on('history-error', (_event, value) => callback(value)); },
  loadHistory(beforeSeq) { ipcRenderer.send('voice-history', beforeSeq); },
  menu() { ipcRenderer.send('pet-menu'); },
  pointer(phase, cursor) { ipcRenderer.send('pet-pointer', phase, cursor); },
  command(action) { ipcRenderer.send('voice-command', action); },
  talk() { ipcRenderer.send('pet-talk'); },
});
