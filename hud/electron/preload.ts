import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('electron', {
  browser: {
    getState: () => ipcRenderer.invoke('browser:getState'),
    setBounds: (bounds: { x: number; y: number; width: number; height: number }) =>
      ipcRenderer.invoke('browser:setBounds', bounds),
    setVisible: (visible: boolean) => ipcRenderer.invoke('browser:setVisible', visible),
    setPaused: (paused: boolean) => ipcRenderer.invoke('browser:setPaused', paused),
    navigate: (url: string) => ipcRenderer.invoke('browser:navigate', url),
    back: () => ipcRenderer.invoke('browser:back'),
    forward: () => ipcRenderer.invoke('browser:forward'),
    reload: () => ipcRenderer.invoke('browser:reload'),
    snapshot: () => ipcRenderer.invoke('browser:snapshot'),
    act: (params: { ref?: string; action: 'click' | 'fill' | 'type' | 'press'; text?: string; key?: string }) =>
      ipcRenderer.invoke('browser:act', params),
    screenshot: () => ipcRenderer.invoke('browser:screenshot'),
    onState: (cb: (state: unknown) => void) => {
      const handler = (_ev: unknown, state: unknown) => cb(state);
      ipcRenderer.on('browser:state', handler);
      return () => ipcRenderer.removeListener('browser:state', handler);
    },
  },
  // Minimal stubs for existing social channels so SocialMediaPage degrades gracefully
  socialGetUrl: async () => ({ success: false, url: '' }),
});
