import { contextBridge, ipcRenderer, webFrame } from 'electron';

export interface ChaiCodeDesktopAPI {
  platform: NodeJS.Platform;
  isMac: boolean;
  retry: (targetUrl?: string) => void;
  openExternal: (url: string) => void;
}

function applyPlatformAttribute(): void {
  if (document.documentElement) {
    document.documentElement.dataset.platform = process.platform;
  }
}

applyPlatformAttribute();
document.addEventListener('DOMContentLoaded', applyPlatformAttribute, { once: true });

// Inject standard desktop Chrome environment patch into the main world before page scripts run
void webFrame.executeJavaScriptInIsolatedWorld(0, [
  {
    code: `
      (function () {
        try {
          if (document.documentElement) {
            document.documentElement.dataset.platform = ${JSON.stringify(process.platform)};
          }
        } catch (e) {}

        try {
          // 1. Hide navigator.webdriver
          Object.defineProperty(navigator, 'webdriver', {
            get: function () { return undefined; },
            configurable: true,
          });
        } catch (e) {}

        try {
          // 2. Ensure realistic window.chrome runtime object exists
          if (!window.chrome || typeof window.chrome !== 'object') {
            Object.defineProperty(window, 'chrome', {
              value: {
                runtime: {},
                loadTimes: function () {},
                csi: function () {},
                app: {},
              },
              configurable: true,
              writable: true,
            });
          } else {
            if (!window.chrome.runtime) window.chrome.runtime = {};
            if (typeof window.chrome.loadTimes !== 'function') window.chrome.loadTimes = function () {};
            if (typeof window.chrome.csi !== 'function') window.chrome.csi = function () {};
            if (!window.chrome.app) window.chrome.app = {};
          }
        } catch (e) {}

        try {
          // 3. Reject WebAuthn/passkey prompts immediately so Google falls back to password/2FA
          var rejectPasskey = function () {
            return Promise.reject(new DOMException('Passkeys are disabled in ChaiCode Labs Desktop.', 'NotAllowedError'));
          };
          if (navigator.credentials) {
            try {
              Object.defineProperty(navigator.credentials, 'get', {
                value: rejectPasskey,
                configurable: true,
                writable: true,
              });
            } catch (e) {}
            try {
              Object.defineProperty(navigator.credentials, 'create', {
                value: rejectPasskey,
                configurable: true,
                writable: true,
              });
            } catch (e) {}
          }
          if (typeof CredentialsContainer !== 'undefined' && CredentialsContainer.prototype) {
            try {
              Object.defineProperty(CredentialsContainer.prototype, 'get', {
                value: rejectPasskey,
                configurable: true,
                writable: true,
              });
            } catch (e) {}
            try {
              Object.defineProperty(CredentialsContainer.prototype, 'create', {
                value: rejectPasskey,
                configurable: true,
                writable: true,
              });
            } catch (e) {}
          }
        } catch (e) {}
      })();
    `,
  },
]);

const api: ChaiCodeDesktopAPI = {
  platform: process.platform,
  isMac: process.platform === 'darwin',
  retry: (targetUrl?: string) => ipcRenderer.send('chaicode:retry', targetUrl),
  openExternal: (url: string) => ipcRenderer.send('chaicode:open-external', url),
};

contextBridge.exposeInMainWorld('chaicodeDesktop', api);
