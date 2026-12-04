const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('cf', {
  init: () => ipcRenderer.invoke('init'),
  cmd: (name, args) => ipcRenderer.invoke('cmd', name, args),
  importDialog: () => ipcRenderer.invoke('dialog:import'),
  exportPathDialog: (name, kind) => ipcRenderer.invoke('dialog:exportPath', name, kind),
  showItem: (p) => ipcRenderer.invoke('shell:showItem', p),
  copy: (t) => ipcRenderer.invoke('clipboard:write', t),
  pathForFile: (file) => (webUtils && webUtils.getPathForFile ? webUtils.getPathForFile(file) : file.path),
  exportBegin: (opts) => ipcRenderer.invoke('export:begin', opts),
  exportFrame: (buf, progress) => ipcRenderer.invoke('export:frame', buf, progress),
  exportEnd: (cancel) => ipcRenderer.invoke('export:end', cancel),
  decodeOpen: (key, opts) => ipcRenderer.invoke('decode:open', key, opts),
  decodeNext: (key) => ipcRenderer.invoke('decode:next', key),
  decodeClose: (key) => ipcRenderer.invoke('decode:close', key),
  openFileDialog: (opts) => ipcRenderer.invoke('dialog:openFile', opts),
  openFolderDialog: (opts) => ipcRenderer.invoke('dialog:openFolder', opts),
  loadLut: (file) => ipcRenderer.invoke('lut:load', file),
  ofxRender: (req) => ipcRenderer.invoke('ofx:render', req),
  on: (channel, fn) => {
    const allowed = ['project', 'activity', 'menu', 'renderer-request', 'export-status', 'export-cancel'];
    if (!allowed.includes(channel)) return;
    ipcRenderer.on(channel, (_e, payload) => fn(payload));
  },
  respond: (id, ok, result, error) => ipcRenderer.send('renderer-response', { id, ok, result, error }),
});
