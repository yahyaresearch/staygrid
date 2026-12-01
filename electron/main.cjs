'use strict';

const { app, BrowserWindow, Menu } = require('electron');
const path = require('node:path');

let mainWindow = null;
let pmsRuntime = null;

async function bootEmbeddedServer() {
  const serverModuleUrl = new URL('../src/http/pms_server.ts', `file://${__filename}`).href;
  const { startPmsServer } = await import(serverModuleUrl);

  const userDataDir = app.getPath('userData');
  const dbPath = process.env.STAYGRID_DB_PATH || path.join(userDataDir, 'staygrid-desktop.db');
  const businessDate = process.env.STAYGRID_BUSINESS_DATE || '2026-12-10';

  pmsRuntime = await startPmsServer({
    port: 0,
    host: '127.0.0.1',
    dbPath,
    businessDate,
    seedDemo: true,
    frontendDir: path.resolve(__dirname, '..', 'frontend'),
  });

  return pmsRuntime.url;
}

function createConciergeWindow(targetUrl) {
  mainWindow = new BrowserWindow({
    width: 1420,
    height: 900,
    minWidth: 960,
    minHeight: 680,
    title: 'StayGrid PMS — Concierge Desk',
    backgroundColor: '#FAF6EF',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const menuTemplate = [
    {
      label: 'Desk',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate));

  mainWindow.loadURL(targetUrl);
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(async () => {
  try {
    const url = await bootEmbeddedServer();
    createConciergeWindow(url);
  } catch (err) {
    console.error('Failed to launch StayGrid Electron desk:', err);
    app.quit();
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && pmsRuntime) {
      createConciergeWindow(pmsRuntime.url);
    }
  });
});

app.on('window-all-closed', async () => {
  if (pmsRuntime) {
    try {
      await pmsRuntime.close();
    } catch (err) {
      console.error('Error closing embedded PMS server:', err);
    }
    pmsRuntime = null;
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
