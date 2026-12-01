// Gives the page a tiny, safe API for its settings file and local party email scraper.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('vizApp', {
  loadSettings: () => ipcRenderer.sendSync('settings:load'),
  saveSettings: json => ipcRenderer.send('settings:save', json),
  settingsPath: () => ipcRenderer.sendSync('settings:path'),
  revealSettings: () => ipcRenderer.send('settings:reveal'),
  listFaces: () => ipcRenderer.sendSync('faces:list'),
  partyState: () => ipcRenderer.invoke('party:state'),
  savePartyConfig: cfg => ipcRenderer.invoke('party:config', cfg),
  popPartyMember: () => ipcRenderer.invoke('party:pop'),
  wipeParty: () => ipcRenderer.invoke('party:wipe'),
});
