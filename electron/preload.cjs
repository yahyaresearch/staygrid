'use strict';

const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('staygridDesktop', {
  platform: process.platform,
  runtime: 'electron',
  nodeVersion: process.versions.node,
  printDeskView: () => {
    if (typeof window !== 'undefined' && typeof window.print === 'function') {
      window.print();
    }
  },
});
