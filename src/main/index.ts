import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  nativeImage,
  screen,
  session,
  shell,
  Tray,
  WebContentsView,
  type HandlerDetails,
  type Input,
  type WebContents,
} from 'electron';
import fs from 'fs';
import path from 'path';

const APP_ORIGIN = 'https://labs.chaicode.com';
const DASHBOARD_URL = 'https://labs.chaicode.com/dashboard';
const APP_TITLE = 'ChaiCode Labs';
const APP_USER_MODEL_ID = 'com.chaicode.labs.desktop';
const SESSION_PARTITION = 'persist:chaicode-labs';
const BACKGROUND_COLOR = '#09090B';
const OVERLAY_SYMBOL_COLOR = '#E4E4E7';
const TITLEBAR_HEIGHT = 32;
const DEFAULT_WIDTH = 1366;
const DEFAULT_HEIGHT = 850;
const MIN_WIDTH = 1024;
const MIN_HEIGHT = 700;
const ZOOM_STEP = 0.1;
const MIN_ZOOM_FACTOR = 0.5;
const MAX_ZOOM_FACTOR = 2.0;

const ALLOWED_INTERNAL_HOSTS = ['labs.chaicode.com', 'chaicode.com'];
const AUTH_POPUP_HOSTS = [
  'labs.chaicode.com',
  'chaicode.com',
  'accounts.google.com',
  'apis.google.com',
  'oauth2.googleapis.com',
  'api.github.com',
  'appleid.apple.com',
  'login.microsoftonline.com',
  'auth0.com',
  'clerk.com',
  'clerk.accounts.dev',
  'firebaseapp.com',
  'supabase.co',
  'api.razorpay.com',
  'checkout.razorpay.com',
  'js.stripe.com',
  'checkout.stripe.com',
  'hooks.stripe.com',
  'challenges.cloudflare.com',
];

const AUTH_POPUP_HOST_PATHS: Array<{ host: string; pathPrefix: string }> = [
  { host: 'github.com', pathPrefix: '/login' },
  { host: 'github.com', pathPrefix: '/sessions' },
  { host: 'github.com', pathPrefix: '/oauth' },
];

interface WindowState {
  x?: number;
  y?: number;
  width: number;
  height: number;
  isMaximized: boolean;
}

let mainWindow: BrowserWindow | null = null;
let splashView: WebContentsView | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let headersHookAttached = false;
let saveStateTimer: NodeJS.Timeout | null = null;
let lastFailedUrl: string = DASHBOARD_URL;
let cachedInjectCss: string | null = null;
let cachedInjectJs: string | null = null;

function getWindowStatePath(): string {
  return path.join(app.getPath('userData'), 'window-state.json');
}

function getAssetPath(...segments: string[]): string {
  return path.join(app.getAppPath(), 'assets', ...segments);
}

function getRendererPath(filename: string): string {
  return path.join(__dirname, '..', 'renderer', filename);
}

function getPreloadPath(): string {
  return path.join(__dirname, '..', 'preload', 'index.js');
}

function readInjectAsset(kind: 'css' | 'js'): string {
  if (kind === 'css' && cachedInjectCss !== null) return cachedInjectCss;
  if (kind === 'js' && cachedInjectJs !== null) return cachedInjectJs;

  const filePath = getRendererPath(kind === 'css' ? 'inject.css' : 'inject.js');
  const content = fs.readFileSync(filePath, 'utf-8');
  if (kind === 'css') cachedInjectCss = content;
  else cachedInjectJs = content;
  return content;
}

function getChromeMajorVersion(): string {
  const version = process.versions.chrome || '134.0.0.0';
  return version.split('.')[0] || '134';
}

function buildChromeUserAgent(): string {
  const major = getChromeMajorVersion();
  if (process.platform === 'darwin') {
    return `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
  }
  if (process.platform === 'linux') {
    return `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
  }
  return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

function buildSecChUaHeader(): string {
  const major = getChromeMajorVersion();
  return `"Chromium";v="${major}", "Google Chrome";v="${major}", "Not:A-Brand";v="99"`;
}

function getSecChUaPlatform(): string {
  if (process.platform === 'darwin') return '"macOS"';
  if (process.platform === 'linux') return '"Linux"';
  return '"Windows"';
}

function safeParseUrl(rawUrl: string): URL | null {
  try {
    return new URL(rawUrl);
  } catch {
    return null;
  }
}

function matchesHost(hostname: string, domain: string): boolean {
  const host = hostname.toLowerCase();
  const target = domain.toLowerCase();
  return host === target || host.endsWith(`.${target}`);
}

function isInternalHost(rawUrl: string): boolean {
  const parsed = safeParseUrl(rawUrl);
  if (!parsed) return false;
  return ALLOWED_INTERNAL_HOSTS.some((d) => matchesHost(parsed.hostname, d));
}

function isMarketingRootUrl(rawUrl: string): boolean {
  const parsed = safeParseUrl(rawUrl);
  if (!parsed) return false;
  const host = parsed.hostname.toLowerCase();
  if (host !== 'labs.chaicode.com' && host !== 'www.labs.chaicode.com') {
    return false;
  }
  const normalizedPath = parsed.pathname.replace(/\/+$/, '') || '/';
  return normalizedPath === '/';
}

function isAuthPopupUrl(rawUrl: string): boolean {
  const parsed = safeParseUrl(rawUrl);
  if (!parsed) return false;
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;

  if (AUTH_POPUP_HOSTS.some((d) => matchesHost(parsed.hostname, d))) {
    return true;
  }

  for (const rule of AUTH_POPUP_HOST_PATHS) {
    if (matchesHost(parsed.hostname, rule.host) && parsed.pathname.toLowerCase().startsWith(rule.pathPrefix)) {
      return true;
    }
  }

  const lower = parsed.pathname.toLowerCase();
  const query = parsed.search.toLowerCase();
  if (
    lower.includes('/oauth') ||
    lower.includes('/authorize') ||
    query.includes('client_id=') ||
    query.includes('redirect_uri=')
  ) {
    return true;
  }

  return false;
}

function isInlineOfflineUrl(rawUrl: string): boolean {
  return rawUrl.startsWith('data:text/html') && rawUrl.includes('chaicode-offline');
}

function buildSplashDataUrl(): string {
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${APP_TITLE}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 100%;
    height: 100%;
    background: ${BACKGROUND_COLOR};
    color: #FAFAFA;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    user-select: none;
    -webkit-app-region: drag;
  }
  .wrap {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 18px;
  }
  .badge {
    width: 60px;
    height: 60px;
    border-radius: 16px;
    background: linear-gradient(135deg, #F59E0B 0%, #EA580C 100%);
    display: flex;
    align-items: center;
    justify-content: center;
    box-shadow: 0 12px 32px rgba(234, 88, 12, 0.25);
  }
  .badge svg {
    width: 30px;
    height: 30px;
    color: #09090B;
  }
  .title {
    font-size: 17px;
    font-weight: 600;
    letter-spacing: -0.02em;
    color: #F4F4F5;
  }
  .sub {
    font-size: 12px;
    color: #A1A1AA;
    margin-top: -10px;
  }
  .spinner {
    width: 22px;
    height: 22px;
    border: 2px solid rgba(255, 255, 255, 0.12);
    border-top-color: #F59E0B;
    border-radius: 50%;
    animation: spin 0.75s linear infinite;
  }
  @keyframes spin {
    to { transform: rotate(360deg); }
  }
</style>
</head>
<body>
  <div class="wrap">
    <div class="badge">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
        <path d="m8 9-3 3 3 3"/>
        <path d="m16 9 3 3-3 3"/>
        <path d="m14 7-4 10"/>
      </svg>
    </div>
    <div class="title">${APP_TITLE}</div>
    <div class="sub">Loading dashboard&hellip;</div>
    <div class="spinner"></div>
  </div>
</body>
</html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

function buildOfflineDataUrl(failedUrl: string, errorCode: number, reason: string): string {
  const safeTarget = JSON.stringify(failedUrl || DASHBOARD_URL);
  const escapedReason = (reason || 'Unable to reach ChaiCode Labs.').replace(/[&<>"']/g, (ch) => {
    const map: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    };
    return map[ch] ?? ch;
  });

  const html = `<!DOCTYPE html>
<html lang="en" data-platform="${process.platform}">
<head>
<meta charset="utf-8" />
<meta name="chaicode-offline" content="true" />
<title>Offline — ${APP_TITLE}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 100%;
    height: 100%;
    background: ${BACKGROUND_COLOR};
    color: #FAFAFA;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .drag {
    position: fixed;
    top: 0;
    left: 0;
    right: ${process.platform === 'darwin' ? '0' : '140px'};
    height: 32px;
    -webkit-app-region: drag;
  }
  .card {
    max-width: 420px;
    padding: 32px;
    border: 1px solid #27272A;
    border-radius: 16px;
    background: #111114;
    text-align: center;
  }
  h1 { font-size: 20px; font-weight: 600; margin-bottom: 10px; }
  p { font-size: 13px; color: #A1A1AA; line-height: 1.5; margin-bottom: 8px; }
  .code { font-family: ui-monospace, monospace; font-size: 11px; color: #71717A; margin-bottom: 20px; }
  button {
    appearance: none;
    border: 0;
    border-radius: 8px;
    background: #F59E0B;
    color: #09090B;
    font-size: 13px;
    font-weight: 600;
    padding: 10px 20px;
    cursor: pointer;
  }
  button:hover { background: #FBBF24; }
</style>
</head>
<body>
  <div class="drag"></div>
  <div class="card">
    <h1>You&rsquo;re offline</h1>
    <p>${escapedReason}</p>
    <div class="code">Error ${errorCode}</div>
    <button id="retry-btn" type="button">Try again</button>
  </div>
  <script>
    document.getElementById('retry-btn').addEventListener('click', function () {
      if (window.chaicodeDesktop && typeof window.chaicodeDesktop.retry === 'function') {
        window.chaicodeDesktop.retry(${safeTarget});
      } else {
        window.location.href = ${safeTarget};
      }
    });
  </script>
</body>
</html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

function loadWindowState(): WindowState {
  const defaults: WindowState = {
    width: DEFAULT_WIDTH,
    height: DEFAULT_HEIGHT,
    isMaximized: false,
  };

  try {
    const filePath = getWindowStatePath();
    if (!fs.existsSync(filePath)) return defaults;

    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<WindowState>;

    const width =
      typeof parsed.width === 'number' && parsed.width >= MIN_WIDTH
        ? Math.round(parsed.width)
        : DEFAULT_WIDTH;
    const height =
      typeof parsed.height === 'number' && parsed.height >= MIN_HEIGHT
        ? Math.round(parsed.height)
        : DEFAULT_HEIGHT;
    const isMaximized = Boolean(parsed.isMaximized);

    if (typeof parsed.x === 'number' && typeof parsed.y === 'number') {
      const displays = screen.getAllDisplays();
      const visible = displays.some((display) => {
        const b = display.workArea;
        return (
          parsed.x! < b.x + b.width - 80 &&
          parsed.x! + width > b.x + 80 &&
          parsed.y! < b.y + b.height - 60 &&
          parsed.y! + height > b.y + 40
        );
      });

      if (visible) {
        return {
          x: Math.round(parsed.x),
          y: Math.round(parsed.y),
          width,
          height,
          isMaximized,
        };
      }
    }

    return { width, height, isMaximized };
  } catch {
    return defaults;
  }
}

function saveWindowState(win: BrowserWindow): void {
  if (win.isDestroyed()) return;

  try {
    const isMaximized = win.isMaximized();
    const bounds = isMaximized ? win.getNormalBounds() : win.getBounds();
    const state: WindowState = {
      x: bounds.x,
      y: bounds.y,
      width: Math.max(bounds.width, MIN_WIDTH),
      height: Math.max(bounds.height, MIN_HEIGHT),
      isMaximized,
    };

    const filePath = getWindowStatePath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(state, null, 2), 'utf-8');
  } catch {
    // Non-fatal: window state persistence failure should never crash the app.
  }
}

function scheduleSaveWindowState(win: BrowserWindow): void {
  if (saveStateTimer) clearTimeout(saveStateTimer);
  saveStateTimer = setTimeout(() => {
    saveWindowState(win);
    saveStateTimer = null;
  }, 250);
}

function openExternalSafe(rawUrl: string): void {
  const parsed = safeParseUrl(rawUrl);
  if (!parsed) return;
  if (parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:') {
    void shell.openExternal(parsed.toString());
  }
}

function removeInlineSplash(win: BrowserWindow): void {
  if (!splashView) return;
  const view = splashView;
  splashView = null;
  try {
    if (!win.isDestroyed()) {
      win.contentView.removeChildView(view);
    }
  } catch {
    // Already removed
  }
  try {
    if (!view.webContents.isDestroyed()) {
      view.webContents.close();
    }
  } catch {
    // Non-fatal
  }
}

function attachInlineSplash(win: BrowserWindow): void {
  removeInlineSplash(win);

  const view = new WebContentsView({
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const syncBounds = (): void => {
    if (win.isDestroyed() || splashView !== view) return;
    const [width, height] = win.getContentSize();
    view.setBounds({ x: 0, y: 0, width, height });
  };

  view.setBackgroundColor(BACKGROUND_COLOR);
  splashView = view;
  win.contentView.addChildView(view);
  syncBounds();

  win.on('resize', syncBounds);
  void view.webContents.loadURL(buildSplashDataUrl());
}

async function injectEnhancements(win: BrowserWindow): Promise<void> {
  if (win.isDestroyed() || win.webContents.isDestroyed()) return;
  const currentUrl = win.webContents.getURL();
  if (!currentUrl || currentUrl === 'about:blank' || isInlineOfflineUrl(currentUrl)) return;

  try {
    const css = readInjectAsset('css');
    await win.webContents.insertCSS(css, { cssOrigin: 'author' });
  } catch {
    // Ignore transient navigation errors during CSS injection
  }

  try {
    const js = readInjectAsset('js');
    await win.webContents.executeJavaScript(js, true);
  } catch {
    // Ignore transient navigation errors during JS injection
  }
}

function loadOfflinePage(
  win: BrowserWindow,
  failedUrl: string,
  errorCode: number,
  errorDescription: string
): void {
  if (win.isDestroyed()) return;
  lastFailedUrl = failedUrl && !isInlineOfflineUrl(failedUrl) ? failedUrl : DASHBOARD_URL;
  void win.loadURL(buildOfflineDataUrl(lastFailedUrl, errorCode, errorDescription));
}

function attachKeyboardShortcuts(win: BrowserWindow, wc: WebContents): void {
  wc.on('before-input-event', (event, input: Input) => {
    if (input.type !== 'keyDown') return;

    const isMod = process.platform === 'darwin' ? input.meta : input.control;
    const key = input.key.toLowerCase();

    // Ctrl/Cmd + Shift + R: Force Reload (bypass cache)
    if (isMod && input.shift && !input.alt && key === 'r') {
      event.preventDefault();
      if (isInlineOfflineUrl(wc.getURL())) {
        void win.loadURL(lastFailedUrl || DASHBOARD_URL);
      } else {
        wc.reloadIgnoringCache();
      }
      return;
    }

    // Ctrl/Cmd + R or F5: Reload
    if ((isMod && !input.shift && !input.alt && key === 'r') || key === 'f5') {
      event.preventDefault();
      if (isInlineOfflineUrl(wc.getURL())) {
        void win.loadURL(lastFailedUrl || DASHBOARD_URL);
      } else {
        wc.reload();
      }
      return;
    }

    // Alt + Left / Right or Cmd + [ / ]: Back / Forward
    if (
      (input.alt && !isMod && !input.shift && key === 'arrowleft') ||
      (process.platform === 'darwin' && input.meta && !input.shift && !input.alt && key === '[')
    ) {
      event.preventDefault();
      if (wc.navigationHistory.canGoBack()) {
        wc.navigationHistory.goBack();
      }
      return;
    }

    if (
      (input.alt && !isMod && !input.shift && key === 'arrowright') ||
      (process.platform === 'darwin' && input.meta && !input.shift && !input.alt && key === ']')
    ) {
      event.preventDefault();
      if (wc.navigationHistory.canGoForward()) {
        wc.navigationHistory.goForward();
      }
      return;
    }

    // Ctrl/Cmd + Shift + I: Toggle DevTools
    if (isMod && input.shift && !input.alt && key === 'i') {
      event.preventDefault();
      if (wc.isDevToolsOpened()) {
        wc.closeDevTools();
      } else {
        wc.openDevTools({ mode: 'detach' });
      }
      return;
    }

    // Ctrl/Cmd + Plus / =: Zoom In
    if (isMod && !input.alt && (key === '=' || key === '+' || input.code === 'NumpadAdd')) {
      event.preventDefault();
      const next = Math.min(MAX_ZOOM_FACTOR, Number((wc.getZoomFactor() + ZOOM_STEP).toFixed(2)));
      wc.setZoomFactor(next);
      return;
    }

    // Ctrl/Cmd + Minus: Zoom Out
    if (isMod && !input.alt && (key === '-' || key === '_' || input.code === 'NumpadSubtract')) {
      event.preventDefault();
      const next = Math.max(MIN_ZOOM_FACTOR, Number((wc.getZoomFactor() - ZOOM_STEP).toFixed(2)));
      wc.setZoomFactor(next);
      return;
    }

    // Ctrl/Cmd + 0: Reset Zoom
    if (isMod && !input.alt && !input.shift && (key === '0' || input.code === 'Numpad0')) {
      event.preventDefault();
      wc.setZoomFactor(1);
      return;
    }

    // F11: Toggle Fullscreen
    if (key === 'f11' && !isMod && !input.alt && !input.shift) {
      event.preventDefault();
      win.setFullScreen(!win.isFullScreen());
    }
  });
}

function configureWindowOpenHandler(parentWin: BrowserWindow, wc: WebContents, userAgent: string): void {
  wc.setWindowOpenHandler((details: HandlerDetails) => {
    const targetUrl = details.url;

    // Allow Google, GitHub, ChaiCode Labs, and OAuth popups inside a clean modal child window
    if (isAuthPopupUrl(targetUrl)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          parent: parentWin,
          modal: true,
          width: 500,
          height: 680,
          minWidth: 420,
          minHeight: 520,
          backgroundColor: BACKGROUND_COLOR,
          autoHideMenuBar: true,
          title: `Sign in — ${APP_TITLE}`,
          webPreferences: {
            preload: getPreloadPath(),
            partition: SESSION_PARTITION,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      };
    }

    // Unrelated external links open in the user's default system browser
    openExternalSafe(targetUrl);
    return { action: 'deny' };
  });

  wc.on('did-create-window', (childWin) => {
    childWin.webContents.setUserAgent(userAgent);
    childWin.setMenuBarVisibility(false);

    // Automatically close auth modal and load dashboard when OAuth redirects back to labs.chaicode.com
    childWin.webContents.on('did-navigate', (_event, navUrl) => {
      const parsed = safeParseUrl(navUrl);
      if (!parsed || !isInternalHost(navUrl)) return;
      const p = parsed.pathname.toLowerCase();
      const isAuthCallback =
        p.startsWith('/api/auth/') ||
        p.startsWith('/auth/callback') ||
        p.startsWith('/login') ||
        p.startsWith('/signin');
      if (!isAuthCallback) {
        if (!parentWin.isDestroyed()) {
          const dest = isMarketingRootUrl(navUrl) ? DASHBOARD_URL : navUrl;
          void parentWin.loadURL(dest);
        }
        if (!childWin.isDestroyed()) {
          childWin.close();
        }
      }
    });

    // Ensure any further popups from the auth child follow the same policy
    configureWindowOpenHandler(parentWin, childWin.webContents, userAgent);
  });
}

function createTrayIcon(): Electron.NativeImage {
  const iconPath = getAssetPath('icon.png');
  if (fs.existsSync(iconPath)) {
    const image = nativeImage.createFromPath(iconPath);
    if (!image.isEmpty()) {
      return image.resize({ width: 16, height: 16 });
    }
  }
  return nativeImage.createEmpty();
}

function updateTrayMenu(): void {
  if (!tray) return;

  const isPinned = mainWindow && !mainWindow.isDestroyed() ? mainWindow.isAlwaysOnTop() : false;

  const contextMenu = Menu.buildFromTemplate([
    {
      label: `Open ${APP_TITLE}`,
      click: () => showAndFocusMainWindow(),
    },
    {
      label: 'Go to Dashboard',
      click: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          void mainWindow.loadURL(DASHBOARD_URL);
        }
        showAndFocusMainWindow();
      },
    },
    {
      label: 'Reload',
      accelerator: 'CmdOrCtrl+R',
      click: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          if (isInlineOfflineUrl(mainWindow.webContents.getURL())) {
            void mainWindow.loadURL(lastFailedUrl || DASHBOARD_URL);
          } else {
            mainWindow.webContents.reload();
          }
          showAndFocusMainWindow();
        }
      },
    },
    {
      label: 'Always on Top',
      type: 'checkbox',
      checked: isPinned,
      click: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.setAlwaysOnTop(!mainWindow.isAlwaysOnTop());
          updateTrayMenu();
        }
      },
    },
    { type: 'separator' },
    {
      label: 'Quit',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(contextMenu);
}

function createTray(): void {
  if (tray) return;

  try {
    tray = new Tray(createTrayIcon());
    tray.setToolTip(APP_TITLE);
    tray.on('click', () => {
      if (!mainWindow || mainWindow.isDestroyed()) {
        createMainWindow();
        return;
      }
      if (mainWindow.isVisible() && mainWindow.isFocused()) {
        mainWindow.minimize();
      } else {
        showAndFocusMainWindow();
      }
    });
    tray.on('double-click', () => showAndFocusMainWindow());
    updateTrayMenu();
  } catch {
    tray = null;
  }
}

function showAndFocusMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  if (!mainWindow.isVisible()) {
    mainWindow.show();
  }
  mainWindow.focus();
}

function buildMacApplicationMenu(): Menu {
  const getTarget = (): BrowserWindow | null => {
    const focused = BrowserWindow.getFocusedWindow();
    return focused && !focused.isDestroyed() ? focused : mainWindow;
  };

  const navigateHistory = (direction: 'back' | 'forward'): void => {
    const win = getTarget();
    if (!win || win.isDestroyed()) return;
    const wc = win.webContents;
    if (direction === 'back' && wc.navigationHistory.canGoBack()) {
      wc.navigationHistory.goBack();
    } else if (direction === 'forward' && wc.navigationHistory.canGoForward()) {
      wc.navigationHistory.goForward();
    }
  };

  const adjustZoom = (mode: 'in' | 'out' | 'reset'): void => {
    const win = getTarget();
    if (!win || win.isDestroyed()) return;
    const wc = win.webContents;
    if (mode === 'reset') {
      wc.setZoomFactor(1);
    } else if (mode === 'in') {
      wc.setZoomFactor(Math.min(MAX_ZOOM_FACTOR, Number((wc.getZoomFactor() + ZOOM_STEP).toFixed(2))));
    } else {
      wc.setZoomFactor(Math.max(MIN_ZOOM_FACTOR, Number((wc.getZoomFactor() - ZOOM_STEP).toFixed(2))));
    }
  };

  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: APP_TITLE,
      submenu: [
        { role: 'about', label: `About ${APP_TITLE}` },
        { type: 'separator' },
        { role: 'hide', label: `Hide ${APP_TITLE}`, accelerator: 'Cmd+H' },
        { role: 'hideOthers', label: 'Hide Others', accelerator: 'Alt+Cmd+H' },
        { role: 'unhide', label: 'Show All' },
        { type: 'separator' },
        { role: 'quit', label: `Quit ${APP_TITLE}`, accelerator: 'Cmd+Q' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo', accelerator: 'Cmd+Z' },
        { role: 'redo', accelerator: 'Shift+Cmd+Z' },
        { type: 'separator' },
        { role: 'cut', accelerator: 'Cmd+X' },
        { role: 'copy', accelerator: 'Cmd+C' },
        { role: 'paste', accelerator: 'Cmd+V' },
        { role: 'selectAll', accelerator: 'Cmd+A' },
      ],
    },
    {
      label: 'View',
      submenu: [
        {
          label: 'Back',
          accelerator: 'Cmd+[',
          click: () => navigateHistory('back'),
        },
        {
          label: 'Forward',
          accelerator: 'Cmd+]',
          click: () => navigateHistory('forward'),
        },
        {
          label: 'Reload',
          accelerator: 'Cmd+R',
          click: () => {
            const win = getTarget();
            if (!win || win.isDestroyed()) return;
            if (isInlineOfflineUrl(win.webContents.getURL())) {
              void win.loadURL(lastFailedUrl || DASHBOARD_URL);
            } else {
              win.webContents.reload();
            }
          },
        },
        {
          label: 'Force Reload',
          accelerator: 'Shift+Cmd+R',
          click: () => {
            const win = getTarget();
            if (!win || win.isDestroyed()) return;
            if (isInlineOfflineUrl(win.webContents.getURL())) {
              void win.loadURL(lastFailedUrl || DASHBOARD_URL);
            } else {
              win.webContents.reloadIgnoringCache();
            }
          },
        },
        {
          label: 'Dashboard',
          accelerator: 'Shift+Cmd+H',
          click: () => {
            const win = getTarget();
            if (win && !win.isDestroyed()) {
              void win.loadURL(DASHBOARD_URL);
            }
          },
        },
        { type: 'separator' },
        {
          label: 'Actual Size',
          accelerator: 'Cmd+0',
          click: () => adjustZoom('reset'),
        },
        {
          label: 'Zoom In',
          accelerator: 'Cmd+=',
          click: () => adjustZoom('in'),
        },
        {
          label: 'Zoom Out',
          accelerator: 'Cmd+-',
          click: () => adjustZoom('out'),
        },
        { type: 'separator' },
        {
          label: 'Toggle Full Screen',
          accelerator: 'Ctrl+Cmd+F',
          click: () => {
            const win = getTarget();
            if (win && !win.isDestroyed()) {
              win.setFullScreen(!win.isFullScreen());
            }
          },
        },
      ],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize', accelerator: 'Cmd+M' },
        { role: 'zoom' },
        { type: 'separator' },
        { role: 'close', accelerator: 'Cmd+W' },
      ],
    },
  ];

  return Menu.buildFromTemplate(template);
}

function configurePersistentSession(chromeUa: string): Electron.Session {
  const appSession = session.fromPartition(SESSION_PARTITION, { cache: true });
  appSession.setUserAgent(chromeUa);

  if (!headersHookAttached) {
    headersHookAttached = true;
    const secChUa = buildSecChUaHeader();
    const secChUaPlatform = getSecChUaPlatform();

    appSession.webRequest.onBeforeSendHeaders((details, callback) => {
      const headers = { ...details.requestHeaders };
      headers['User-Agent'] = chromeUa;
      headers['Sec-CH-UA'] = secChUa;
      headers['Sec-CH-UA-Platform'] = secChUaPlatform;
      headers['Sec-CH-UA-Mobile'] = '?0';
      delete headers['X-Requested-With'];
      delete headers['x-requested-with'];
      callback({ requestHeaders: headers });
    });

    // Deny WebAuthn/passkey prompts so Google falls back cleanly to password / 2FA sign-in
    appSession.setPermissionRequestHandler((_webContents, permission, callback) => {
      const perm = permission as string;
      if (perm === 'publickey-credentials-get' || perm === 'publickey-credentials-create') {
        return callback(false);
      }
      callback(true);
    });
  }

  return appSession;
}

function prewarmConnections(appSession: Electron.Session): void {
  try {
    appSession.preconnect({ url: APP_ORIGIN, numSockets: 4 });
    appSession.preconnect({ url: 'https://accounts.google.com', numSockets: 2 });
    appSession.preconnect({ url: 'https://github.com', numSockets: 2 });
    void appSession.resolveHost('labs.chaicode.com').catch(() => {});
  } catch {
    // Non-fatal if preconnect is unavailable
  }
}

function createMainWindow(): BrowserWindow {
  const winState = loadWindowState();
  const chromeUa = buildChromeUserAgent();
  configurePersistentSession(chromeUa);

  const iconPath = getAssetPath('icon.png');
  const isMac = process.platform === 'darwin';

  const win = new BrowserWindow({
    x: winState.x,
    y: winState.y,
    width: winState.width,
    height: winState.height,
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    frame: true,
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    ...(isMac
      ? { trafficLightPosition: { x: 14, y: 12 } }
      : {
          titleBarOverlay: {
            color: BACKGROUND_COLOR,
            symbolColor: OVERLAY_SYMBOL_COLOR,
            height: TITLEBAR_HEIGHT,
          },
        }),
    backgroundColor: BACKGROUND_COLOR,
    show: true,
    title: APP_TITLE,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    autoHideMenuBar: true,
    webPreferences: {
      preload: getPreloadPath(),
      partition: SESSION_PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
      backgroundThrottling: false,
    },
  });

  if (winState.isMaximized) {
    win.maximize();
  }

  win.webContents.setUserAgent(chromeUa);
  win.setMenuBarVisibility(false);

  // Render lightweight inline splash overlay while dashboard loads in parallel
  attachInlineSplash(win);

  const dismissSplash = (): void => {
    removeInlineSplash(win);
  };

  win.webContents.once('dom-ready', dismissSplash);
  win.webContents.once('did-fail-load', (_event, errorCode, _desc, _url, isMainFrame) => {
    if (isMainFrame && errorCode !== -3) {
      dismissSplash();
    }
  });
  setTimeout(dismissSplash, 8000);

  // macOS two-finger trackpad back/forward swipe navigation (preserving "/" -> /dashboard lock)
  if (isMac) {
    win.on('swipe', (_event, direction) => {
      if (direction === 'left' && win.webContents.navigationHistory.canGoBack()) {
        const activeIndex = win.webContents.navigationHistory.getActiveIndex();
        const prevEntry = activeIndex > 0 ? win.webContents.navigationHistory.getEntryAtIndex(activeIndex - 1) : null;
        if (prevEntry && isMarketingRootUrl(prevEntry.url)) {
          void win.loadURL(DASHBOARD_URL);
        } else {
          win.webContents.navigationHistory.goBack();
        }
      } else if (direction === 'right' && win.webContents.navigationHistory.canGoForward()) {
        win.webContents.navigationHistory.goForward();
      }
    });
  }

  // Persist window geometry cleanly
  win.on('resize', () => scheduleSaveWindowState(win));
  win.on('move', () => scheduleSaveWindowState(win));
  win.on('maximize', () => scheduleSaveWindowState(win));
  win.on('unmaximize', () => scheduleSaveWindowState(win));
  win.on('close', () => saveWindowState(win));
  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
    splashView = null;
  });

  // External link and OAuth popup handling
  configureWindowOpenHandler(win, win.webContents, chromeUa);

  // Enforce locked entry route: block root marketing homepage "/" and keep OAuth & internal hosts in-app
  win.webContents.on('will-navigate', (event, targetUrl) => {
    if (isMarketingRootUrl(targetUrl)) {
      event.preventDefault();
      void win.loadURL(DASHBOARD_URL);
      return;
    }
    if (isInlineOfflineUrl(targetUrl) || isInternalHost(targetUrl) || isAuthPopupUrl(targetUrl)) {
      return;
    }
    event.preventDefault();
    openExternalSafe(targetUrl);
  });

  // Preserve app branding in taskbar / title
  win.webContents.on('page-title-updated', (event, title) => {
    event.preventDefault();
    win.setTitle(title ? `${title} — ${APP_TITLE}` : APP_TITLE);
  });

  // Inject CSS and SPA guard / header offset JS cleanly
  win.webContents.on('dom-ready', () => {
    void injectEnhancements(win);
  });

  win.webContents.on('did-finish-load', () => {
    void injectEnhancements(win);
  });

  win.webContents.on('did-stop-loading', () => {
    void injectEnhancements(win);
  });

  win.webContents.on('did-navigate', (_event, url) => {
    if (isMarketingRootUrl(url)) {
      void win.loadURL(DASHBOARD_URL);
    }
  });

  win.webContents.on('did-navigate-in-page', (_event, url) => {
    if (isMarketingRootUrl(url)) {
      void win.loadURL(DASHBOARD_URL);
      return;
    }
    void injectEnhancements(win);
  });

  // Friendly inline offline screen when main-frame load fails
  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3 || isInlineOfflineUrl(validatedURL)) return;
    console.error(`[ChaiCode Labs] did-fail-load (${errorCode}): ${errorDescription} -> ${validatedURL}`);
    loadOfflinePage(win, validatedURL, errorCode, errorDescription);
  });

  // Recover cleanly from renderer crashes
  win.webContents.on('render-process-gone', (_event, details) => {
    console.error(`[ChaiCode Labs] render-process-gone: reason=${details.reason}, exitCode=${details.exitCode}`);
    dismissSplash();
    if (!win.isDestroyed()) {
      loadOfflinePage(
        win,
        win.webContents.getURL() || DASHBOARD_URL,
        details.exitCode,
        `Renderer stopped unexpectedly (${details.reason}).`
      );
    }
  });

  win.webContents.on('unresponsive', () => {
    console.warn('[ChaiCode Labs] WebContents became unresponsive');
  });

  attachKeyboardShortcuts(win, win.webContents);

  void win.loadURL(DASHBOARD_URL);
  mainWindow = win;
  updateTrayMenu();
  return win;
}

function registerIpcHandlers(): void {
  const getTargetWindow = (sender: WebContents): BrowserWindow | null => {
    const win = BrowserWindow.fromWebContents(sender);
    return win && !win.isDestroyed() ? win : mainWindow;
  };

  ipcMain.on('chaicode:retry', (event, targetUrl?: string) => {
    const win = getTargetWindow(event.sender);
    if (!win) return;
    const destination =
      typeof targetUrl === 'string' && targetUrl.startsWith('http')
        ? targetUrl
        : lastFailedUrl || DASHBOARD_URL;
    void win.loadURL(destination);
  });

  ipcMain.on('chaicode:open-external', (_event, rawUrl: string) => {
    if (typeof rawUrl === 'string') {
      openExternalSafe(rawUrl);
    }
  });
}

// Enforce single instance
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  // Enable Chromium network & GPU acceleration switches for fast startup and smooth rendering
  app.commandLine.appendSwitch('enable-quic');
  app.commandLine.appendSwitch('enable-gpu-rasterization');
  app.commandLine.appendSwitch('enable-zero-copy');

  // OAuth compatibility and passkey opt-out (avoiding Windows Security passkey dialogs)
  app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled');
  app.commandLine.appendSwitch(
    'disable-features',
    'WebAuthentication,WebAuthnRemoteDesktopSupport'
  );

  app.setName(APP_TITLE);

  if (process.platform === 'win32') {
    app.setAppUserModelId(APP_USER_MODEL_ID);
  }

  app.on('second-instance', () => {
    showAndFocusMainWindow();
  });

  app.on('before-quit', () => {
    isQuitting = true;
    if (mainWindow && !mainWindow.isDestroyed()) {
      saveWindowState(mainWindow);
    }
  });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(process.platform === 'darwin' ? buildMacApplicationMenu() : null);

    // Pre-warm sockets for ChaiCode Labs and OAuth providers
    const chromeUa = buildChromeUserAgent();
    const appSession = configurePersistentSession(chromeUa);
    prewarmConnections(appSession);

    registerIpcHandlers();
    createMainWindow();
    createTray();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createMainWindow();
      } else {
        showAndFocusMainWindow();
      }
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' || isQuitting) {
      app.quit();
    }
  });
}
