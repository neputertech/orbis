import { contextBridge, ipcRenderer } from 'electron';
contextBridge.exposeInMainWorld('orbis', {
  invoke: (command: string, payload?: unknown) => ipcRenderer.invoke('orbis:invoke', command, payload),
  onChange: (callback: () => void) => { const listener = () => callback(); ipcRenderer.on('orbis:changed', listener); return () => ipcRenderer.removeListener('orbis:changed', listener); },
  // The workspace denies web permissions (including clipboard writes), so copying goes through the main process.
  copyText: (text: string) => ipcRenderer.invoke('orbis:copy', String(text)),
  window: (action: string) => { if (['minimize', 'maximize', 'close'].includes(action)) ipcRenderer.send('orbis:window', action); },
});
