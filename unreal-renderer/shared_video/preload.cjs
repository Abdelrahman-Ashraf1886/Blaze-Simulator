const { contextBridge, ipcRenderer, sharedTexture } = require('electron')

let show
// A VideoFrame may cross the bridge. Electron takes the texture back when both the frame and this import are released.
sharedTexture.setSharedTextureReceiver(async ({ importedSharedTexture }, info) => {
  const frame = importedSharedTexture.getVideoFrame()
  importedSharedTexture.release()
  if (show) show(frame, info)
  else frame.close()
})
contextBridge.exposeInMainWorld('video', {
  onFrame: (callback) => { show = callback },
  onRecord: (callback) => ipcRenderer.on('record', (_event, on) => callback(on)),
  film: (type, bytes) => ipcRenderer.send('film', type, bytes),
  onReset: (callback) => ipcRenderer.on('reset', () => callback()),
  shown: (list) => ipcRenderer.send('shown', list),
  jpeg: () => ipcRenderer.invoke('jpeg'),
  clock: () => ipcRenderer.invoke('clock'),
  mode: () => ipcRenderer.invoke('mode'),
})
