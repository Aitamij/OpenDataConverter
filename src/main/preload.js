'use strict';
/** Мост между окном и основным процессом: окну доступны только перечисленные операции. */

const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('odc', {
  appInfo: invoke('app:info'),
  getSettings: invoke('settings:get'),
  saveSettings: invoke('settings:save'),
  chooseBook: invoke('dialog:book'),
  chooseFolder: invoke('dialog:folder'),
  chooseStructureFile: invoke('dialog:structure'),
  saveReport: invoke('dialog:save-report'),
  inspectBook: invoke('book:inspect'),
  loadTemplate: invoke('template:load'),
  saveTemplate: invoke('template:save'),
  check: invoke('job:check'),
  exportKit: invoke('job:export'),
  cancel: invoke('job:cancel'),
  openFolder: invoke('shell:open-folder'),
  copyText: invoke('clipboard:write'),
  confirmReplace: invoke('dialog:confirm-replace'),
  onStage: (handler) => ipcRenderer.on('job:stage', (_event, payload) => handler(payload)),
  onCommit: (handler) => ipcRenderer.on('job:commit', () => handler()),
});
