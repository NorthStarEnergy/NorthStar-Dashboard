const {contextBridge, ipcRenderer} = require('electron');
contextBridge.exposeInMainWorld('development', {
  models: () => ipcRenderer.invoke('northstar:development-models'),
  run: request => ipcRenderer.invoke('northstar:develop', request),
  onOutput: callback => ipcRenderer.on('northstar:development-output', (_, text) => callback(text))
});
