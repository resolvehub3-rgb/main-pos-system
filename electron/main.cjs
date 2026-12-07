'use strict';

const { app, BrowserWindow, ipcMain, screen, shell } = require('electron');
const { existsSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const hardware = require('./hardware.cjs');

const MAX_JOB_BYTES = 256 * 1024;
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

function loadDesktopConfig() {
  const configPath = join(__dirname, 'config.json');
  let fileCfg = {};
  try {
    if (existsSync(configPath)) {
      fileCfg = JSON.parse(readFileSync(configPath, 'utf8'));
    }
  } catch {
    fileCfg = {};
  }

  return {
    appUrl: (process.env.SAMTILL_DESKTOP_URL || fileCfg.appUrl || '').trim(),
    defaultEntryPath: (fileCfg.defaultEntryPath || '/app/login').trim(),
    networkPrinterHost: (process.env.PRINT_NETWORK_HOST || fileCfg.networkPrinterHost || '').trim() || undefined,
    networkPrinterPort: Number(process.env.PRINT_NETWORK_PORT || fileCfg.networkPrinterPort || 9100) || 9100,
  };
}

const desktopConfig = loadDesktopConfig();

let mainWindow = null;
let customerWindow = null;

function resolveBundledDistHtml() {
  const candidates = [
    join(__dirname, 'dist', 'index.html'),
    join(__dirname, '..', 'dist', 'index.html'),
  ];
  return candidates.find((p) => existsSync(p)) || null;
}

function isTrustedSender(frameUrl) {
  if (!frameUrl || typeof frameUrl !== 'string') return false;
  try {
    const parsed = new URL(frameUrl);
    if (parsed.protocol === 'file:') return true;
    if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') return true;
    if (desktopConfig.appUrl) {
      const configured = new URL(desktopConfig.appUrl);
      return parsed.origin === configured.origin;
    }
    return false;
  } catch {
    return false;
  }
}

function assertTrustedIpc(event) {
  const frameUrl = event?.senderFrame?.url || '';
  if (!isTrustedSender(frameUrl)) {
    throw new Error('Untrusted origin cannot invoke SamTill desktop hardware.');
  }
}

function createMainWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    autoHideMenuBar: true,
    title: 'SamTill POS',
    backgroundColor: '#102A4C',
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  win.once('ready-to-show', () => {
    win.maximize();
    win.show();
  });

  // Keep external browser links out of the cashier shell, while allowing app & payment redirects.
  win.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        void shell.openExternal(url);
      }
    } catch {
      // Ignore invalid URLs.
    }
    return { action: 'deny' };
  });

  if (desktopConfig.appUrl) {
    const target = `${desktopConfig.appUrl.replace(/\/+$/, '')}${desktopConfig.defaultEntryPath}`;
    void win.loadURL(target);
  } else {
    const distHtml = resolveBundledDistHtml();
    if (distHtml) {
      void win.loadFile(distHtml, { hash: desktopConfig.defaultEntryPath });
    } else {
      void win.loadURL(`http://127.0.0.1:3000${desktopConfig.defaultEntryPath}`);
    }
  }

  win.on('closed', () => {
    mainWindow = null;
    if (customerWindow && !customerWindow.isDestroyed()) {
      customerWindow.close();
    }
  });

  mainWindow = win;
}

function registerIpcHandlers() {
  ipcMain.handle('samtill:hardware-info', async (event) => {
    assertTrustedIpc(event);
    const printers = await hardware.listPrinters().catch(() => []);
    const primary = await hardware.resolvePrinterName().catch(() => undefined);
    return {
      ok: true,
      transport: desktopConfig.networkPrinterHost ? 'desktop-network' : 'desktop-usb',
      printer: desktopConfig.networkPrinterHost
        ? `${desktopConfig.networkPrinterHost}:${desktopConfig.networkPrinterPort}`
        : primary,
      printers,
    };
  });

  ipcMain.handle('samtill:list-printers', async (event) => {
    assertTrustedIpc(event);
    return hardware.listPrinters();
  });

  ipcMain.handle('samtill:print-escpos', async (event, payload) => {
    assertTrustedIpc(event);
    const { dataBase64, printer, copies } = payload || {};
    if (typeof dataBase64 !== 'string' || !dataBase64 || dataBase64.length % 4 !== 0 || !BASE64_RE.test(dataBase64)) {
      throw new Error('Invalid ESC/POS base64 payload.');
    }
    const bytes = Buffer.from(dataBase64, 'base64');
    if (bytes.length === 0 || bytes.length > MAX_JOB_BYTES) {
      throw new Error('Print job payload size out of bounds.');
    }
    return hardware.dispatchRawBytes({
      data: new Uint8Array(bytes),
      printer: typeof printer === 'string' ? printer : undefined,
      copies,
      networkHost: desktopConfig.networkPrinterHost,
      networkPort: desktopConfig.networkPrinterPort,
    });
  });

  ipcMain.handle('samtill:open-cash-drawer', async (event, payload) => {
    assertTrustedIpc(event);
    const { printer, pin } = payload || {};
    return hardware.openCashDrawer({
      printer: typeof printer === 'string' ? printer : undefined,
      pin: pin === 1 ? 1 : 0,
      networkHost: desktopConfig.networkPrinterHost,
      networkPort: desktopConfig.networkPrinterPort,
    });
  });

  ipcMain.handle('samtill:test-print', async (event, payload) => {
    assertTrustedIpc(event);
    const { printer } = payload || {};
    return hardware.printTestPage({
      printer: typeof printer === 'string' ? printer : undefined,
      networkHost: desktopConfig.networkPrinterHost,
      networkPort: desktopConfig.networkPrinterPort,
    });
  });

  ipcMain.handle('samtill:open-customer-display', async (event, rawUrl) => {
    assertTrustedIpc(event);
    if (typeof rawUrl !== 'string' || !isTrustedSender(rawUrl)) {
      throw new Error('Invalid customer display URL.');
    }

    const displays = screen.getAllDisplays();
    const primary = screen.getPrimaryDisplay();
    const secondary = displays.find((d) => d.id !== primary.id) || primary;
    const bounds = secondary.workArea;

    if (customerWindow && !customerWindow.isDestroyed()) {
      customerWindow.show();
      customerWindow.focus();
      return { ok: true, positioned: secondary.id !== primary.id };
    }

    customerWindow = new BrowserWindow({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      autoHideMenuBar: true,
      title: 'SamTill Customer Display',
      backgroundColor: '#102A4C',
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
      },
    });

    if (secondary.id !== primary.id) {
      customerWindow.maximize();
    }
    void customerWindow.loadURL(rawUrl);
    customerWindow.on('closed', () => {
      customerWindow = null;
    });
    return { ok: true, positioned: secondary.id !== primary.id };
  });
}

const singleLock = app.requestSingleInstanceLock();
if (!singleLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    registerIpcHandlers();
    createMainWindow();
    void hardware.refreshPrinters();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
