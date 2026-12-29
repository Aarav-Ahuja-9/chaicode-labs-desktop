(function () {
  'use strict';

  var DASHBOARD_URL = 'https://labs.chaicode.com/dashboard';
  var TITLEBAR_HEIGHT = 32;

  function detectPlatform() {
    if (document.documentElement && document.documentElement.dataset.platform) {
      return document.documentElement.dataset.platform;
    }
    if (window.chaicodeDesktop && window.chaicodeDesktop.platform) {
      return window.chaicodeDesktop.platform;
    }
    var ua = (navigator.userAgent || '').toLowerCase();
    if (ua.indexOf('mac') !== -1) return 'darwin';
    if (ua.indexOf('linux') !== -1) return 'linux';
    return 'win32';
  }

  function ensurePlatformDataset() {
    var platform = detectPlatform();
    if (document.documentElement && document.documentElement.dataset.platform !== platform) {
      document.documentElement.dataset.platform = platform;
    }
    return platform;
  }

  function isMarketingRoot(rawUrl) {
    try {
      var parsed = new URL(rawUrl, window.location.href);
      var host = parsed.hostname.toLowerCase();
      if (host !== 'labs.chaicode.com' && host !== 'www.labs.chaicode.com') {
        return false;
      }
      var normalizedPath = parsed.pathname.replace(/\/+$/, '') || '/';
      return normalizedPath === '/';
    } catch (e) {
      return false;
    }
  }

  function enforceDashboardRoute() {
    if (isMarketingRoot(window.location.href)) {
      window.location.replace(DASHBOARD_URL);
      return true;
    }
    return false;
  }

  function installSpaRouteGuard() {
    if (window.__CHAICODE_ROUTE_GUARD__) return;
    window.__CHAICODE_ROUTE_GUARD__ = true;

    var origPushState = history.pushState;
    var origReplaceState = history.replaceState;

    history.pushState = function (state, title, url) {
      if (url && isMarketingRoot(String(url))) {
        return origReplaceState.call(history, state, title, DASHBOARD_URL);
      }
      var result = origPushState.apply(history, arguments);
      scheduleLayoutCheck();
      return result;
    };

    history.replaceState = function (state, title, url) {
      if (url && isMarketingRoot(String(url))) {
        return origReplaceState.call(history, state, title, DASHBOARD_URL);
      }
      var result = origReplaceState.apply(history, arguments);
      scheduleLayoutCheck();
      return result;
    };

    window.addEventListener('popstate', function () {
      if (!enforceDashboardRoute()) {
        scheduleLayoutCheck();
      }
    });
  }

  function ensureDragBar(platform) {
    if (platform === 'darwin' || !document.body) return;

    if (!document.getElementById('chaicode-drag-bar')) {
      var bar = document.createElement('div');
      bar.id = 'chaicode-drag-bar';
      bar.setAttribute('aria-hidden', 'true');
      document.body.appendChild(bar);
    }

    if (!document.getElementById('chaicode-drag-bar-cap')) {
      var cap = document.createElement('div');
      cap.id = 'chaicode-drag-bar-cap';
      cap.setAttribute('aria-hidden', 'true');
      document.body.appendChild(cap);
    }
  }

  function offsetTopFixedHeaders(platform) {
    if (platform === 'darwin' || !document.body) return;

    var candidates = document.querySelectorAll('header, nav, [data-fixed-header], [class*="sticky"], [class*="fixed"]');
    for (var i = 0; i < candidates.length; i++) {
      var el = candidates[i];
      if (el.id === 'chaicode-drag-bar' || el.id === 'chaicode-drag-bar-cap' || el.id === 'chaicode-offline-banner') {
        continue;
      }

      var style = window.getComputedStyle(el);
      var position = style.position;
      if (position !== 'fixed' && position !== 'sticky') {
        continue;
      }

      if (el.getAttribute('data-chaicode-top-offset') === 'true') {
        continue;
      }

      var rect = el.getBoundingClientRect();
      // Only offset top bars / headers anchored within the upper titlebar strip
      if (rect.height <= 0 || rect.height > 160 || rect.width < 200) {
        continue;
      }

      var topValue = parseFloat(style.top);
      if (isNaN(topValue)) topValue = rect.top;

      if (topValue >= 0 && topValue < TITLEBAR_HEIGHT) {
        el.setAttribute('data-chaicode-top-offset', 'true');
        el.setAttribute('data-chaicode-orig-top', String(topValue));
        el.style.setProperty('top', topValue + TITLEBAR_HEIGHT + 'px', 'important');
      }
    }
  }

  function ensureOfflineBanner() {
    if (!document.body) return;
    var banner = document.getElementById('chaicode-offline-banner');
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'chaicode-offline-banner';
      banner.setAttribute('role', 'status');
      banner.setAttribute('aria-live', 'polite');

      var dot = document.createElement('span');
      dot.className = 'dot';
      var text = document.createElement('span');
      text.textContent = 'Connection lost — waiting to reconnect…';

      banner.appendChild(dot);
      banner.appendChild(text);
      document.body.appendChild(banner);
    }

    if (navigator.onLine === false) {
      banner.classList.add('is-visible');
    } else {
      banner.classList.remove('is-visible');
    }
  }

  function tagMacTopHeader(platform) {
    if (platform !== 'darwin' || !document.body) return;

    var headers = document.querySelectorAll('header, nav');
    for (var i = 0; i < headers.length; i++) {
      var el = headers[i];
      if (el.getAttribute('data-chaicode-mac-top-bar') === 'true') {
        continue;
      }
      // Skip nested headers/navs inside an already-tagged top bar
      if (el.parentElement && el.parentElement.closest('[data-chaicode-mac-top-bar="true"]')) {
        continue;
      }

      var rect = el.getBoundingClientRect();
      if (rect.height <= 0 || rect.height > 120 || rect.width < 240) {
        continue;
      }
      if (rect.top <= 16 && rect.left <= 84) {
        el.setAttribute('data-chaicode-mac-top-bar', 'true');
      }
    }
  }

  function applyLayout() {
    var platform = ensurePlatformDataset();
    if (platform === 'darwin') {
      tagMacTopHeader(platform);
    } else {
      ensureDragBar(platform);
      offsetTopFixedHeaders(platform);
    }
    ensureOfflineBanner();
  }

  var layoutRaf = 0;
  function scheduleLayoutCheck() {
    if (layoutRaf) return;
    layoutRaf = window.requestAnimationFrame(function () {
      layoutRaf = 0;
      applyLayout();
    });
  }

  // Always enforce route lock and re-apply layout idempotently
  enforceDashboardRoute();
  applyLayout();

  if (window.__CHAICODE_INJECT_LOADED__) {
    return;
  }
  window.__CHAICODE_INJECT_LOADED__ = true;

  installSpaRouteGuard();

  window.addEventListener('resize', scheduleLayoutCheck, { passive: true });
  window.addEventListener('load', scheduleLayoutCheck, { passive: true });
  window.addEventListener('offline', ensureOfflineBanner);
  window.addEventListener('online', function () {
    ensureOfflineBanner();
    scheduleLayoutCheck();
  });

  // One delayed pass after SPA hydration finishes without any heavy subtree MutationObserver
  window.setTimeout(scheduleLayoutCheck, 450);
  window.setTimeout(scheduleLayoutCheck, 1500);
})();
