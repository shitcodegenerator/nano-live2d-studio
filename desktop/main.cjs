const {
  app,
  BrowserWindow,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  screen,
  session,
  shell,
  systemPreferences,
  Tray,
} = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');

// Keep WebGL2 rendering smoothly at 60 FPS even when unfocused / other apps are in foreground!
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('enable-transparent-visuals');
if (process.platform === 'linux') {
  app.commandLine.appendSwitch('disable-gpu-compositing');
}

const isMac = process.platform === 'darwin';
const isWin = process.platform === 'win32';
const HOTKEY_LABEL = isMac ? '⌘⇧L' : 'Ctrl+Shift+L';
const SWAP_HOTKEY_LABEL = isMac ? '⌘⇧S' : 'Ctrl+Shift+S';

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.ico': 'image/x-icon',
};

let mainWin = null;
let tray = null;
let clickThrough = false;
let cursorTimer = null;
let swapAnimTimer = null;
let staticServer = null;
let studioOrigin = 'http://localhost:5173';

function stopSwapAnimation() {
  if (swapAnimTimer) {
    clearInterval(swapAnimTimer);
    swapAnimTimer = null;
  }
}

/**
 * Smoothly glide the floating Desktop Pet between the LEFT and RIGHT edges of its current monitor
 * so it never blocks bottom-right OK/Confirm/Send buttons in other apps!
 */
function swapDesktopSide() {
  if (!mainWin || mainWin.isDestroyed()) return;
  stopSwapAnimation();
  const b = mainWin.getBounds();
  const area = screen.getDisplayMatching(b).workArea;
  const centerX = b.x + b.width * 0.5;
  const areaCenterX = area.x + area.width * 0.5;
  const onRightHalf = centerX >= areaCenterX;
  const edgeMargin = 18;
  const targetX = onRightHalf
    ? Math.round(area.x + edgeMargin)
    : Math.round(area.x + area.width - b.width - edgeMargin);
  const startX = b.x;
  const fixedY = b.y;
  const durationMs = 180;
  const startedAt = Date.now();

  if (Math.abs(targetX - startX) < 4) {
    mainWin.setPosition(targetX, fixedY);
    return;
  }

  swapAnimTimer = setInterval(() => {
    if (!mainWin || mainWin.isDestroyed()) {
      stopSwapAnimation();
      return;
    }
    const rawT = Math.min(1, (Date.now() - startedAt) / durationMs);
    const ease = 1 - Math.pow(1 - rawT, 3); // Cubic ease-out
    const curX = Math.round(startX + (targetX - startX) * ease);
    mainWin.setPosition(curX, fixedY);
    if (rawT >= 1) {
      stopSwapAnimation();
    }
  }, 16);
}

/**
 * Generates a crisp 32x32 Signal-Orange rounded badge Tray icon purely in-memory
 * (works natively on Windows Taskbar Tray, macOS Menu Bar, and Linux AppIndicator with zero external asset failure).
 */
function createTrayIcon() {
  const size = isMac ? 18 : 32;
  const buf = Buffer.alloc(size * size * 4);
  const cx = (size - 1) * 0.5;
  const cy = (size - 1) * 0.5;
  const rOuter = size * 0.44;
  const rInner = size * 0.18;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const dist = Math.hypot(x - cx, y - cy);
      if (dist <= rOuter) {
        const edgeAlpha = Math.max(0, Math.min(1, rOuter - dist + 0.8));
        const isDot = dist <= rInner;
        // Electron nativeImage createFromBitmap uses BGRA on Windows/Linux/macOS
        const r = isDot ? 255 : 234;
        const g = isDot ? 255 : 88;
        const b = isDot ? 255 : 12;
        buf[idx] = b;
        buf[idx + 1] = g;
        buf[idx + 2] = r;
        buf[idx + 3] = Math.round(edgeAlpha * 255);
      }
    }
  }
  return nativeImage.createFromBitmap(buf, { width: size, height: size });
}

function probeUrl(url, timeoutMs = 450) {
  return new Promise((resolve) => {
    try {
      const req = http.get(url, { timeout: timeoutMs }, (res) => {
        res.resume();
        resolve(res.statusCode >= 200 && res.statusCode < 500);
      });
      req.on('timeout', () => {
        req.destroy();
        resolve(false);
      });
      req.on('error', () => resolve(false));
    } catch {
      resolve(false);
    }
  });
}

function startBuiltInStaticServer() {
  return new Promise((resolve, reject) => {
    const distDir = path.resolve(__dirname, '../dist');
    if (!fs.existsSync(distDir)) {
      reject(new Error('dist/ not found. Run `npm run build` or start `npm run dev` first.'));
      return;
    }

    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      let relPath = decodeURIComponent(reqUrl.pathname);
      if (relPath === '/' || !path.extname(relPath)) {
        relPath = '/index.html';
      }
      const absPath = path.normalize(path.join(distDir, relPath));
      if (!absPath.startsWith(distDir) || !fs.existsSync(absPath)) {
        const fallback = path.join(distDir, 'index.html');
        if (fs.existsSync(fallback)) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          fs.createReadStream(fallback).pipe(res);
          return;
        }
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
      const ext = path.extname(absPath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_MAP[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      fs.createReadStream(absPath).pipe(res);
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      staticServer = server;
      resolve(`http://127.0.0.1:${addr.port}`);
    });
    server.on('error', reject);
  });
}

async function resolveTargetUrl() {
  if (process.env.DESKTOP_URL) {
    try {
      studioOrigin = new URL(process.env.DESKTOP_URL).origin;
    } catch {
      // keep default
    }
    return process.env.DESKTOP_URL;
  }

  // If local dev/prod Studio is already running, connect directly so single-cam mocap sync works automatically!
  for (const candidate of ['http://localhost:5173', 'http://localhost:3001']) {
    if (await probeUrl(candidate)) {
      studioOrigin = candidate;
      return `${candidate}/?overlay=1&bg=transparent&desktop=1`;
    }
  }

  // Otherwise launch standalone offline static server from packaged dist/ (double-click Windows .exe / macOS .dmg!)
  const localOrigin = await startBuiltInStaticServer();
  studioOrigin = localOrigin;
  return `${localOrigin}/?overlay=1&bg=transparent&desktop=1`;
}

function getDefaultBounds() {
  const display = screen.getPrimaryDisplay();
  const area = display.workArea;
  const winW = 410;
  const winH = 520;
  return {
    x: Math.round(area.x + area.width - winW - 18),
    y: Math.round(area.y + area.height - winH),
    width: winW,
    height: winH,
  };
}

function updateTrayMenu() {
  if (!tray) return;
  const isVisible = mainWin && !mainWin.isDestroyed() ? mainWin.isVisible() : false;
  const menu = Menu.buildFromTemplate([
    {
      label: 'NanoLive2D 透明桌宠',
      enabled: false,
    },
    { type: 'separator' },
    {
      label: `一键换边 · 左 ⇄ 右 (${SWAP_HOTKEY_LABEL})`,
      click: () => swapDesktopSide(),
    },
    {
      label: clickThrough ? `解锁鼠标拖动 (${HOTKEY_LABEL})` : `锁定鼠标穿透 (${HOTKEY_LABEL})`,
      click: () => setClickThroughState(!clickThrough),
    },
    {
      label: isVisible ? '隐藏桌宠窗口' : '显示桌宠窗口',
      click: () => {
        if (!mainWin || mainWin.isDestroyed()) return;
        if (mainWin.isVisible()) mainWin.hide();
        else mainWin.showInactive();
        updateTrayMenu();
      },
    },
    {
      label: '重置位置与默认大小',
      click: () => {
        if (!mainWin || mainWin.isDestroyed()) return;
        mainWin.setBounds(getDefaultBounds());
        if (clickThrough) setClickThroughState(false);
      },
    },
    {
      label: '在浏览器打开主控制台',
      click: () => {
        void shell.openExternal(studioOrigin);
      },
    },
    { type: 'separator' },
    {
      label: '退出透明桌宠',
      click: () => app.quit(),
    },
  ]);
  tray.setContextMenu(menu);
}

function setClickThroughState(locked) {
  clickThrough = Boolean(locked);
  if (!mainWin || mainWin.isDestroyed()) return;
  // Both Windows 10/11 and macOS support `{ forward: true }` cleanly!
  mainWin.setIgnoreMouseEvents(clickThrough, { forward: true });
  mainWin.webContents.send('desktop:click-through-state', clickThrough);
  updateTrayMenu();
}

function createTray() {
  if (tray) return;
  try {
    tray = new Tray(createTrayIcon());
    tray.setToolTip(`NanoLive2D 透明桌宠 · ${HOTKEY_LABEL} 切换穿透`);
    if (isWin) {
      tray.on('click', () => {
        if (!mainWin || mainWin.isDestroyed()) return;
        if (mainWin.isVisible()) mainWin.focus();
        else mainWin.show();
      });
    }
    updateTrayMenu();
  } catch {
    // Tray optional on headless environments
  }
}

async function createDesktopAvatarWindow() {
  const startBounds = getDefaultBounds();
  const targetUrl = await resolveTargetUrl();

  const windowOpts = {
    width: startBounds.width,
    height: startBounds.height,
    x: startBounds.x,
    y: startBounds.y,
    minWidth: 220,
    minHeight: 280,
    maxWidth: 960,
    maxHeight: 1200,
    transparent: true,
    frame: false,
    hasShadow: false,
    backgroundColor: '#00000000',
    alwaysOnTop: true,
    resizable: true,
    fullscreenable: false,
    skipTaskbar: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  };

  if (isMac) {
    windowOpts.titleBarStyle = 'customButtonsOnHover';
  }

  mainWin = new BrowserWindow(windowOpts);

  // Platform-specific always-on-top level so the transparent avatar stays above slides, IDE, browsers & OBS!
  if (isWin) {
    mainWin.setAlwaysOnTop(true, 'screen-saver');
  } else if (isMac) {
    mainWin.setAlwaysOnTop(true, 'floating', 1);
    mainWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    mainWin.setWindowButtonVisibility(false);
  } else {
    mainWin.setAlwaysOnTop(true, 'floating');
  }

  // Auto-grant microphone & webcam permissions for standalone desktop voice lip-sync & 52-ARKit face tracking
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => {
    return permission === 'media' || permission === 'camera' || permission === 'microphone' || permission === 'mediaKeySystem';
  });
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) => {
    if (permission === 'media' || permission === 'mediaKeySystem') {
      if (isMac && systemPreferences?.askForMediaAccess) {
        const types = Array.isArray(details?.mediaTypes) ? details.mediaTypes : ['video', 'audio'];
        const reqs = [];
        if (types.includes('video')) reqs.push(systemPreferences.askForMediaAccess('camera').catch(() => true));
        if (types.includes('audio')) reqs.push(systemPreferences.askForMediaAccess('microphone').catch(() => true));
        Promise.all(reqs).then(() => callback(true)).catch(() => callback(true));
        return;
      }
      callback(true);
      return;
    }
    callback(false);
  });

  await mainWin.loadURL(targetUrl);

  // Stream global OS cursor position (Windows + macOS + Linux) at 30 Hz ONLY when cursor actually moved
  // (avoids unnecessary IPC wakeups while keeping eye gaze silky responsive!)
  let lastCursorX = -99999;
  let lastCursorY = -99999;
  cursorTimer = setInterval(() => {
    if (!mainWin || mainWin.isDestroyed() || !mainWin.isVisible()) return;
    try {
      const pt = screen.getCursorScreenPoint();
      if (pt.x === lastCursorX && pt.y === lastCursorY) return;
      lastCursorX = pt.x;
      lastCursorY = pt.y;
      const b = mainWin.getBounds();
      const disp = screen.getDisplayMatching(b).workArea;
      const cx = b.x + b.width * 0.5;
      const cy = b.y + b.height * 0.36;
      const nx = Math.max(-1.4, Math.min(1.4, (pt.x - cx) / Math.max(420, disp.width * 0.42)));
      const ny = Math.max(-1.2, Math.min(1.2, (pt.y - cy) / Math.max(360, disp.height * 0.45)));
      mainWin.webContents.send('desktop:cursor', { nx, ny });
    } catch {
      // ignore transient display changes
    }
  }, 33);

  mainWin.on('closed', () => {
    if (cursorTimer) {
      clearInterval(cursorTimer);
      cursorTimer = null;
    }
    mainWin = null;
    updateTrayMenu();
  });

  updateTrayMenu();
}

ipcMain.on('desktop:move-by', (_ev, dx, dy) => {
  if (!mainWin || mainWin.isDestroyed()) return;
  stopSwapAnimation();
  const b = mainWin.getBounds();
  mainWin.setPosition(Math.round(b.x + dx), Math.round(b.y + dy));
});

ipcMain.on('desktop:swap-side', () => {
  swapDesktopSide();
});

ipcMain.on('desktop:resize-by', (_ev, factor) => {
  if (!mainWin || mainWin.isDestroyed()) return;
  const b = mainWin.getBounds();
  const nextW = Math.max(240, Math.min(840, Math.round(b.width * factor)));
  const nextH = Math.round(nextW * (520 / 410));
  const nextX = Math.round(b.x + (b.width - nextW) * 0.5);
  const nextY = Math.round(b.y + (b.height - nextH));
  mainWin.setBounds({ x: nextX, y: nextY, width: nextW, height: nextH });
});

ipcMain.on('desktop:click-through', (_ev, locked) => {
  setClickThroughState(locked);
});

ipcMain.on('desktop:close', () => {
  if (mainWin && !mainWin.isDestroyed()) {
    mainWin.close();
  }
  app.quit();
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWin && !mainWin.isDestroyed()) {
      if (!mainWin.isVisible()) mainWin.show();
      mainWin.focus();
    }
  });

  app.whenReady().then(async () => {
    createTray();
    await createDesktopAvatarWindow();

    // Global hotkeys: click-through lock & one-click swap screen side (Left <-> Right)
    globalShortcut.register('CommandOrControl+Shift+L', () => {
      setClickThroughState(!clickThrough);
    });
    globalShortcut.register('CommandOrControl+Shift+S', () => {
      swapDesktopSide();
    });

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        void createDesktopAvatarWindow();
      }
    });
  });
}

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  stopSwapAnimation();
  if (cursorTimer) clearInterval(cursorTimer);
  if (staticServer) {
    try {
      staticServer.close();
    } catch {
      // ignore
    }
  }
});

app.on('window-all-closed', () => {
  app.quit();
});
