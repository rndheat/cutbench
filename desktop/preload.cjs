const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("cutbench", {
  ping: (url) => ipcRenderer.invoke("pinokio-ping", url),
  enhance: (payload) => ipcRenderer.invoke("pinokio-enhance", payload),
  capture: () => ipcRenderer.invoke("capture-screen"),
  onCaptured: (callback) => {
    const listener = (_event, bytes) => callback(bytes);
    ipcRenderer.on("screen-captured", listener);
    return () => ipcRenderer.removeListener("screen-captured", listener);
  },
});
