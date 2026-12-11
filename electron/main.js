// Party Games desktop app (Electron).
// Starts the game server inside the app, then opens the TV screen full screen.
// Phones on the same Wi-Fi join with the QR code shown on the TV.
//   Windows: F11 toggles full screen, Esc leaves it, Alt+F4 quits.
//   Mac:     Ctrl+Cmd+F toggles full screen, Esc leaves it, Cmd+Q quits.
const { app, BrowserWindow, shell, dialog } = require('electron');
const net = require('net');
const path = require('path');

// Sounds play without a click first.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// Only one copy of the app at a time; a second launch just brings the window forward.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let win = null;
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });

  // First free port from 3000 up (another program may already use 3000).
  function freePort(port = 3000) {
    return new Promise((resolve, reject) => {
      const probe = net.createServer();
      probe.once('error', (err) => {
        if (err.code === 'EADDRINUSE' && port < 3050) resolve(freePort(port + 1));
        else reject(err);
      });
      probe.once('listening', () => probe.close(() => resolve(port)));
      probe.listen(port, '0.0.0.0');
    });
  }

  app.whenReady().then(async () => {
    let port;
    try {
      port = await freePort();
    } catch (err) {
      dialog.showErrorBox('Party Games', `Could not start the game server.\n\n${err.message}`);
      app.quit();
      return;
    }
    process.env.PORT = String(port);
    // Played Jeopardy clues are remembered in the user's app data folder.
    process.env.PG_DATA_DIR = path.join(app.getPath('userData'), 'data');
    require('../server.js');

    win = new BrowserWindow({
      title: 'Party Games',
      icon: path.join(__dirname, '..', 'public', 'icons', 'icon-512.png'),
      backgroundColor: '#1b1035',
      fullscreen: true,
      autoHideMenuBar: true,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    if (process.platform !== 'darwin') win.removeMenu(); // the Mac keeps its app menu (Cmd+Q etc.)

    // F11 toggles full screen, Esc leaves it. (The page's own full-screen code is off in the app.)
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      if (input.key === 'F11') {
        win.setFullScreen(!win.isFullScreen());
        event.preventDefault();
      } else if (input.key === 'Escape' && win.isFullScreen()) {
        win.setFullScreen(false);
      }
    });

    // Links to other sites open in the normal browser, never inside the TV window.
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (event, url) => {
      if (!url.startsWith(`http://localhost:${port}/`)) event.preventDefault();
    });

    const load = () => win.loadURL(`http://localhost:${port}/host`).catch(() => setTimeout(load, 300));
    load();
    win.on('closed', () => { win = null; });
  });

  app.on('window-all-closed', () => app.quit());
}
