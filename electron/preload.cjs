'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('samtillDesktop', Object.freeze({
  isDesktop: true,
  platform: process.platform,
  hardwareInfo: () => ipcRenderer.invoke('samtill:hardware-info'),
  listPrinters: () => ipcRenderer.invoke('samtill:list-printers'),
  printEscPos: (payload) => ipcRenderer.invoke('samtill:print-escpos', payload),
  openCashDrawer: (payload) => ipcRenderer.invoke('samtill:open-cash-drawer', payload),
  testPrint: (payload) => ipcRenderer.invoke('samtill:test-print', payload),
  openCustomerDisplay: (url) => ipcRenderer.invoke('samtill:open-customer-display', url),
}));
