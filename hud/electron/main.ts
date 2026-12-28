import { app, BrowserWindow, ipcMain } from 'electron';
import path from 'node:path';
import { BrowserController } from './browser-controller';

let mainWindow: BrowserWindow | null = null;
let browserController: BrowserController | null = null;

function createMainWindow() {
  const win = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1024,
    minHeight: 680,
    backgroundColor: '#080b10',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  browserController = new BrowserController(win, (state) => {
    if (!win.isDestroyed()) {
      win.webContents.send('browser:state', state);
    }
  });

  const targetUrl = process.env.ALETHEIA_HUD_URL?.trim() || 'http://127.0.0.1:3000';
  void win.loadURL(targetUrl);

  win.on('closed', () => {
    browserController?.destroy();
    browserController = null;
    mainWindow = null;
  });

  mainWindow = win;
}

function registerIpc() {
  ipcMain.handle('browser:getState', () => browserController?.getState() ?? null);
  ipcMain.handle('browser:setBounds', (_ev, bounds) => {
    browserController?.setBounds(bounds);
    return true;
  });
  ipcMain.handle('browser:setVisible', (_ev, visible: boolean) => {
    browserController?.setVisible(Boolean(visible));
    return true;
  });
  ipcMain.handle('browser:setPaused', (_ev, paused: boolean) => {
    browserController?.setPausedByUser(Boolean(paused));
    return browserController?.getState() ?? null;
  });
  ipcMain.handle('browser:navigate', (_ev, url: string) => browserController?.navigate(url));
  ipcMain.handle('browser:back', () => browserController?.goBack());
  ipcMain.handle('browser:forward', () => browserController?.goForward());
  ipcMain.handle('browser:reload', () => browserController?.reload());
  ipcMain.handle('browser:snapshot', () => browserController?.snapshot());
  ipcMain.handle('browser:act', (_ev, params) => browserController?.act(params));
  ipcMain.handle('browser:screenshot', () => browserController?.screenshot());
}

app.whenReady().then(() => {
  registerIpc();
  createMainWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
