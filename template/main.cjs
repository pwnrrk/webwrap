'use strict';

const { app, BrowserWindow, Menu, Tray, desktopCapturer, nativeImage, session, shell } = require('electron');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const config = require('./app.json');
const icons = require('./icons.cjs');

const ICON_PATH = path.join(__dirname, 'icon.png');
const PARTITION = `persist:${config.id}`;
const PERMISSIONS = new Set([
  'notifications',
  'media',
  'display-capture',
  'fullscreen',
  'clipboard-read',
  'clipboard-sanitized-write',
  'mediaKeySystem',
  'pointerLock',
]);

// Native Wayland when available; PipeWire capturer is required for screen sharing there.
app.commandLine.appendSwitch('ozone-platform-hint', 'auto');
app.commandLine.appendSwitch('enable-features', 'WebRTCPipeWireCapturer');

// Many sites (Teams, Google sign-in) reject UAs containing the Electron token.
app.userAgentFallback =
  config.userAgent || app.userAgentFallback.replace(/\s(Electron|webwrap-[\w-]+)\/\S+/g, '');

const stateFile = path.join(app.getPath('userData'), 'window-state.json');
const bundledIcon = nativeImage.createFromPath(ICON_PATH);
const ICON_NAMES = config.iconNames ?? [];

// nativeImage only decodes PNG and JPEG, so theme SVGs go through librsvg.
function loadImage(file, size) {
  if (file.endsWith('.png')) return nativeImage.createFromPath(file);
  try {
    const png = execFileSync('rsvg-convert', ['-w', String(size), '-h', String(size), file], { timeout: 5000 });
    return nativeImage.createFromBuffer(png);
  } catch {
    return nativeImage.createEmpty();
  }
}

function themedImage(names, size, theme) {
  const found = icons.findIcon(names, size, theme);
  if (!found) return null;
  const image = loadImage(found.file, size);
  return image.isEmpty() ? null : image;
}

/** Icons for the current theme, falling back to the one installed with the app. */
function loadIcons(theme) {
  const windowIcon = themedImage(ICON_NAMES, 256, theme) ?? bundledIcon;
  const themedTray = themedImage(icons.trayNames(ICON_NAMES), 32, theme);
  return {
    window: windowIcon,
    tray: themedTray ?? windowIcon,
    unread: themedImage(icons.unreadTrayNames(ICON_NAMES), 32, theme),
  };
}

let iconTheme = icons.currentTheme();
let appIcons = loadIcons(iconTheme);
const useTray = config.tray && !appIcons.tray.isEmpty();

let unreadCount = 0;
let win = null;
let tray = null;
let quitting = false;
let saveTimer = null;

function loadState() {
  try {
    return JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  } catch {
    return {};
  }
}

function saveState() {
  if (!win || win.isMinimized() || win.isFullScreen()) return;
  const state = win.isMaximized()
    ? { ...loadState(), maximized: true }
    : { ...win.getBounds(), maximized: false };
  fs.writeFile(stateFile, JSON.stringify(state), () => {});
}

function scheduleSaveState() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveState, 500);
}

const PIP_FRAME = 'webwrap-pip';

// Electron can't host Document Picture-in-Picture (electron/electron#39633), which Teams uses
// for its floating call window, so back requestWindow() with an ordinary popup.
const PIP_SHIM = `(() => {
  const pip = window.documentPictureInPicture;
  if (!pip) return;
  let current = null;
  pip.requestWindow = async ({ width = 360, height = 240 } = {}) => {
    // Like the real API, replace any window that is already open.
    if (current && !current.closed) current.close();
    current = window.open('about:blank', '${PIP_FRAME}', 'popup,width=' + width + ',height=' + height);
    if (!current) throw new DOMException('Could not open the window', 'NotAllowedError');
    return current;
  };
})();`;

function isInternal(url) {
  try {
    const { protocol, hostname } = new URL(url);
    if (protocol === 'about:' || protocol === 'blob:') return true;
    if (protocol !== 'https:' && protocol !== 'http:') return false;
    return config.allowedHosts.some((h) => hostname === h || hostname.endsWith(`.${h}`));
  } catch {
    return false;
  }
}

function openExternal(url) {
  try {
    if (['http:', 'https:', 'mailto:'].includes(new URL(url).protocol)) shell.openExternal(url);
  } catch {
    /* malformed URL: ignore */
  }
}

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

const trayIcon = () => appIcons.tray.resize({ width: 32, height: 32 });

function badgedIcon() {
  const size = 32;
  const img = trayIcon();
  const buf = Buffer.from(img.toBitmap());
  const cx = 23;
  const cy = 23;
  const r = 8;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 > r * r) continue;
      const i = (y * size + x) * 4;
      // toBitmap() is BGRA: paint a red dot
      buf[i] = 0x3c;
      buf[i + 1] = 0x3c;
      buf[i + 2] = 0xe0;
      buf[i + 3] = 0xff;
    }
  }
  return nativeImage.createFromBitmap(buf, { width: size, height: size });
}

function updateTrayImage() {
  if (!tray) return;
  if (unreadCount === 0) tray.setImage(trayIcon());
  else tray.setImage(appIcons.unread?.resize({ width: 32, height: 32 }) ?? badgedIcon());
}

function setUnread(count) {
  unreadCount = count;
  app.setBadgeCount(count);
  if (!tray) return;
  updateTrayImage();
  tray.setToolTip(count > 0 ? `${config.name} (${count})` : config.name);
}

// Matches "(3) Messenger", "[3] ...", "Inbox (3) - ...", and Slack-style leading "*" / "!"
const UNREAD_TITLE = /^[(\[](\d+)[)\]]|^Inbox \((\d+)\)|^([*!•])/;

function unreadFromTitle(title) {
  const m = UNREAD_TITLE.exec(title);
  if (!m) return 0;
  return m[3] ? 1 : Number(m[1] ?? m[2]);
}

function createTray() {
  if (!useTray) return;
  tray = new Tray(trayIcon());
  tray.setToolTip(config.name);
  tray.on('click', () => (win && win.isVisible() && win.isFocused() ? win.hide() : showWindow()));
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: `Show ${config.name}`, click: showWindow },
      { label: 'Reload', click: () => win && win.webContents.reload() },
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() },
    ]),
  );
}

function createWindow() {
  const state = loadState();
  win = new BrowserWindow({
    width: state.width ?? config.width,
    height: state.height ?? config.height,
    x: state.x,
    y: state.y,
    show: false,
    title: config.name,
    icon: appIcons.window.isEmpty() ? undefined : appIcons.window,
    autoHideMenuBar: true,
    webPreferences: {
      partition: PARTITION,
      contextIsolation: true,
      sandbox: true,
      spellcheck: true,
      // Keep chat apps live so notifications and unread counts keep updating while hidden.
      backgroundThrottling: false,
    },
  });

  if (state.maximized) win.maximize();
  win.once('ready-to-show', () => {
    if (!(config.startHidden && useTray)) win.show();
  });

  win.on('resize', scheduleSaveState);
  win.on('move', scheduleSaveState);
  win.on('close', (event) => {
    saveState();
    if (!quitting && useTray) {
      event.preventDefault();
      win.hide();
    }
  });
  win.on('closed', () => {
    win = null;
  });

  win.webContents.on('page-title-updated', (_event, title) => setUnread(unreadFromTitle(title)));
  win.loadURL(config.url);
}

function watchIconTheme() {
  if (ICON_NAMES.length === 0) return;
  let timer = null;
  const refresh = () => {
    const theme = icons.currentTheme();
    if (theme === iconTheme) return;
    iconTheme = theme;
    appIcons = loadIcons(theme);
    updateTrayImage();
    for (const window of BrowserWindow.getAllWindows()) {
      if (!appIcons.window.isEmpty()) window.setIcon(appIcons.window);
    }
  };
  // Polling, because desktops replace these files rather than writing in place.
  for (const file of icons.themeConfigFiles()) {
    fs.watchFile(file, { interval: 3000 }, () => {
      clearTimeout(timer);
      timer = setTimeout(refresh, 500);
    });
  }
}

function setupSession() {
  const ses = session.fromPartition(PARTITION);

  ses.setPermissionRequestHandler((_wc, permission, callback, details) =>
    callback(PERMISSIONS.has(permission) && isInternal(details.requestingUrl)),
  );
  ses.setPermissionCheckHandler(
    (_wc, permission, origin) => PERMISSIONS.has(permission) && isInternal(origin),
  );

  // On Linux/PipeWire, getSources() raises the desktop portal picker and returns the chosen source.
  ses.setDisplayMediaRequestHandler(async (_request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'] });
      callback(sources[0] ? { video: sources[0] } : {});
    } catch {
      callback({});
    }
  });
}

function setupMenu() {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { label: 'File', submenu: [{ label: 'Quit', accelerator: 'CmdOrCtrl+Q', click: () => app.quit() }] },
      { role: 'editMenu' },
      { role: 'viewMenu' },
      { role: 'windowMenu' },
    ]),
  );
}

app.on('web-contents-created', (_event, contents) => {
  if (contents.getType() !== 'window') return;

  contents.on('dom-ready', () => {
    if (isInternal(contents.getURL())) contents.executeJavaScript(PIP_SHIM).catch(() => {});
  });

  contents.setWindowOpenHandler(({ url, frameName }) => {
    if (isInternal(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: { autoHideMenuBar: true, alwaysOnTop: frameName === PIP_FRAME },
      };
    }
    openExternal(url);
    return { action: 'deny' };
  });

  contents.on('will-navigate', (event, url) => {
    if (isInternal(url)) return;
    event.preventDefault();
    openExternal(url);
  });
});

app.on('before-quit', () => {
  quitting = true;
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.whenReady().then(() => {
    setupSession();
    setupMenu();
    createTray();
    createWindow();
    watchIconTheme();
  });
}
