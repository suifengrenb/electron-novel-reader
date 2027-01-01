const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("electronAPI", {
  isElectron: true,
  fetchUrl: (url, options) => ipcRenderer.invoke("fetch-url", url, options),
  saveFile: (defaultName, content) => ipcRenderer.invoke("save-file", defaultName, content),
  readClipboard: () => ipcRenderer.invoke("read-clipboard")
});
