const { contextBridge, ipcRenderer } = require('electron');

const platform = process.platform;
const shortcutLabel = platform === 'darwin' ? '⌘⇧L' : 'Ctrl+Shift+L';
const swapShortcutLabel = platform === 'darwin' ? '⌘⇧S' : 'Ctrl+Shift+S';

contextBridge.exposeInMainWorld('nanoDesktop', {
  isDesktop: true,
  platform,
  shortcutLabel,
  swapShortcutLabel,
  moveWindowBy: (dx, dy) => ipcRenderer.send('desktop:move-by', dx, dy),
  resizeWindowBy: (factor) => ipcRenderer.send('desktop:resize-by', factor),
  swapScreenSide: () => ipcRenderer.send('desktop:swap-side'),
  setClickThrough: (locked) => ipcRenderer.send('desktop:click-through', locked),
  closeWindow: () => ipcRenderer.send('desktop:close'),
  onGlobalCursor: (cb) => {
    const handler = (_ev, payload) => cb(payload);
    ipcRenderer.on('desktop:cursor', handler);
    return () => ipcRenderer.removeListener('desktop:cursor', handler);
  },
  onClickThroughChanged: (cb) => {
    const handler = (_ev, locked) => cb(Boolean(locked));
    ipcRenderer.on('desktop:click-through-state', handler);
    return () => ipcRenderer.removeListener('desktop:click-through-state', handler);
  },
});
