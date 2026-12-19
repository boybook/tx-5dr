(function () {
  if (window.__TX5DR_BRIDGE_INITIALIZED__) return;
  window.__TX5DR_BRIDGE_INITIALIZED__ = true;

  const BOOT = __TX5DR_BRIDGE_BOOT__;
  const SHELL_CAPS = ['appInfo', 'startupLogs', 'stations', 'stationManagement', 'externalLinks'];
  const isShellPage = (() => {
    try {
      const u = new URL(window.location.href);
      if (u.protocol === 'tauri:' || u.hostname === 'tauri.localhost') return true;
      if ((u.protocol === 'http:' || u.protocol === 'https:') &&
          (u.hostname === '127.0.0.1' || u.hostname === 'localhost') &&
          (u.pathname.endsWith('/loading.html') || u.pathname.endsWith('/station-manager.html'))) {
        return true;
      }
      return false;
    } catch (_) {
      return false;
    }
  })();
  const effectiveKind = isShellPage ? 'shell' : BOOT.kind;
  const granted = new Set(isShellPage ? SHELL_CAPS : (BOOT.capabilities || []));
  const has = (cap) => granted.has(cap);

  function invoke(cmd, args) {
    if (!window.__TAURI_INTERNALS__ || typeof window.__TAURI_INTERNALS__.invoke !== 'function') {
      return Promise.reject(new Error('desktop_bridge_unavailable'));
    }
    return window.__TAURI_INTERNALS__.invoke(cmd, args || {});
  }

  function listen(eventName, callback) {
    let unlistenFn = null;
    let disposed = false;
    const ready = window.__TAURI__?.event?.listen
      ? window.__TAURI__.event.listen(eventName, (event) => callback(event.payload))
      : Promise.resolve(() => {});
    ready.then((fn) => {
      if (disposed) {
        try { fn(); } catch (_) {}
      } else {
        unlistenFn = fn;
      }
    }).catch(() => {});
    return () => {
      disposed = true;
      if (unlistenFn) {
        try { unlistenFn(); } catch (_) {}
        unlistenFn = null;
      }
    };
  }

  // Interactive shortcut recording state (renderer capture-phase listener).
  let recordingActionId = null;
  const recordedListeners = new Set();
  const cancelledListeners = new Set();

  function isModifierKey(code, key) {
    return (
      code.startsWith('Shift') ||
      code.startsWith('Control') ||
      code.startsWith('Alt') ||
      code.startsWith('Meta') ||
      key === 'Shift' ||
      key === 'Control' ||
      key === 'Alt' ||
      key === 'Meta'
    );
  }

  function keyFromCode(code, fallbackKey) {
    if (/^Key[A-Z]$/.test(code)) return code.slice(3);
    if (/^Digit[0-9]$/.test(code)) return code.slice(5);
    if (/^Numpad[0-9]$/.test(code)) return code.slice(6);
    if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
    const map = {
      Space: 'Space',
      Escape: 'Escape',
      Tab: 'Tab',
      Enter: 'Enter',
      Backspace: 'Backspace',
      Delete: 'Delete',
      ArrowUp: 'ArrowUp',
      ArrowDown: 'ArrowDown',
      ArrowLeft: 'ArrowLeft',
      ArrowRight: 'ArrowRight',
      Backquote: '`',
      Minus: '-',
      Equal: '=',
      BracketLeft: '[',
      BracketRight: ']',
      Backslash: '\\',
      Semicolon: ';',
      Quote: "'",
      Comma: ',',
      Period: '.',
      Slash: '/',
      Home: 'Home',
      End: 'End',
      PageUp: 'PageUp',
      PageDown: 'PageDown',
    };
    if (map[code]) return map[code];
    if (fallbackKey === ' ') return 'Space';
    return typeof fallbackKey === 'string' && fallbackKey.length === 1
      ? fallbackKey.toUpperCase()
      : code;
  }

  function formatBinding(e) {
    const parts = [];
    if (e.ctrlKey) parts.push('Ctrl');
    if (e.metaKey) parts.push('Meta');
    if (e.altKey) parts.push('Alt');
    if (e.shiftKey) parts.push('Shift');
    const keyLabel = keyFromCode(e.code || '', e.key);
    parts.push(keyLabel);
    return {
      code: e.code,
      key: keyLabel,
      altKey: Boolean(e.altKey),
      ctrlKey: Boolean(e.ctrlKey),
      metaKey: Boolean(e.metaKey),
      shiftKey: Boolean(e.shiftKey),
      enabled: true,
      label: parts.join('+'),
    };
  }

  window.addEventListener(
    'keydown',
    (e) => {
      if (!recordingActionId) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      if (e.repeat) return;
      const actionId = recordingActionId;
      if (e.key === 'Escape' && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
        recordingActionId = null;
        void invoke('bridge_shortcuts_stop_recording').catch(() => {});
        cancelledListeners.forEach((cb) => cb({ actionId }));
        return;
      }
      if (isModifierKey(e.code, e.key)) return;
      if (!e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) return;
      const binding = formatBinding(e);
      recordingActionId = null;
      void invoke('bridge_shortcuts_stop_recording').catch(() => {});
      recordedListeners.forEach((cb) => cb({ actionId, binding }));
    },
    true,
  );

  // Page zoom factor, pushed in by the Rust side (zoom.rs) after each page load and
  // zoom change. Page zoom resizes the CSS viewport, so listeners re-read on `resize`.
  let pageZoomFactor = 1;
  Object.defineProperty(window, '__TX5DR_SET_PAGE_ZOOM__', {
    value: (factor) => {
      if (typeof factor !== 'number' || !Number.isFinite(factor) || factor <= 0) return;
      if (factor === pageZoomFactor) return;
      pageZoomFactor = factor;
      window.dispatchEvent(new Event('resize'));
    },
    writable: false,
    configurable: false,
  });

  // Native window corner radius in points, pushed in by window_corners.rs (macOS)
  // after each page load and when the window enters or leaves full screen.
  // Null elsewhere. Listeners re-read on `resize`, as for the zoom factor.
  let windowCornerRadius = null;
  Object.defineProperty(window, '__TX5DR_SET_WINDOW_CORNER_RADIUS__', {
    value: (radius) => {
      if (typeof radius !== 'number' || !Number.isFinite(radius) || radius < 0) return;
      if (radius === windowCornerRadius) return;
      windowCornerRadius = radius;
      window.dispatchEvent(new Event('resize'));
    },
    writable: false,
    configurable: false,
  });

  // Under page zoom, WebKit (macOS/Linux) lays out a subframe whose document
  // loaded while the frame had no renderer (display:none on the iframe or an
  // ancestor, as a loading placeholder does) at 1/zoom of its box: once shown,
  // its right and bottom part stay blank. Re-applying the zoom re-propagates it
  // to every subframe, so when an iframe starts rendering under a zoom other
  // than 1, ask the shell to refresh it. Windows (WebView2) zooms natively and
  // never pushes a factor, so this stays idle there.
  if (typeof ResizeObserver === 'function' && typeof MutationObserver === 'function') {
    const renderedFrames = new WeakMap();
    let zoomRefreshQueued = false;
    const queueZoomRefresh = () => {
      if (zoomRefreshQueued || pageZoomFactor === 1) return;
      zoomRefreshQueued = true;
      setTimeout(() => {
        zoomRefreshQueued = false;
        if (pageZoomFactor !== 1) void invoke('bridge_window_zoom', { action: 'refresh' }).catch(() => {});
      }, 50);
    };
    const frameObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const rendered = entry.contentRect.width > 0 && entry.contentRect.height > 0;
        const wasRendered = renderedFrames.get(entry.target) === true;
        renderedFrames.set(entry.target, rendered);
        if (rendered && !wasRendered) queueZoomRefresh();
      }
    });
    const forEachFrame = (node, fn) => {
      if (node.nodeType !== 1) return;
      if (node.tagName === 'IFRAME') fn(node);
      node.querySelectorAll('iframe').forEach(fn);
    };
    new MutationObserver((records) => {
      for (const record of records) {
        record.addedNodes.forEach((node) => forEachFrame(node, (frame) => frameObserver.observe(frame)));
        record.removedNodes.forEach((node) => forEachFrame(node, (frame) => frameObserver.unobserve(frame)));
      }
    }).observe(document, { childList: true, subtree: true });
  }

  // Linux has no application menu, so the zoom accelerators live here. Keyboard
  // only: Ctrl+wheel is how a trackpad pinch arrives and belongs to the page.
  if (BOOT.zoomKeys) {
    const ZOOM_KEYS = {
      Equal: 'in',
      NumpadAdd: 'in',
      Minus: 'out',
      NumpadSubtract: 'out',
      Digit0: 'reset',
      Numpad0: 'reset',
    };
    window.addEventListener('keydown', (e) => {
      if (e.defaultPrevented || !e.ctrlKey || e.altKey || e.metaKey) return;
      const action = ZOOM_KEYS[e.code];
      if (!action) return;
      e.preventDefault();
      void invoke('bridge_window_zoom', { action }).catch(() => {});
    });
  }

  const api = {};

  if (effectiveKind !== 'shell' && BOOT.version > 0) {
    api.bridge = Object.freeze({
      version: BOOT.version,
      kind: effectiveKind,
      capabilities: Object.freeze([...granted]),
    });
  }

  if (has('selectPath') || has('saveFile')) {
    api.fs = {
      ...(has('selectPath')
        ? {
            selectFile: (options) => invoke('bridge_fs_select_file', { options: options || null }),
            selectDirectory: (options) => invoke('bridge_fs_select_directory', { options: options || null }),
          }
        : {}),
      ...(has('saveFile')
        ? {
            saveFile: (options) =>
              invoke('bridge_fs_save_file', {
                options: {
                  title: options?.title ?? null,
                  defaultName: options?.defaultName ?? 'download.bin',
                  filters: options?.filters ?? null,
                  data: Array.from(options?.data instanceof Uint8Array ? options.data : []),
                },
              }),
          }
        : {}),
    };
  }

  if (has('appInfo') || has('appLifecycle')) {
    api.app = {
      ...(has('appInfo')
        ? {
            getVersion: () => invoke('bridge_app_get_version'),
            getBuildInfo: () => invoke('bridge_app_get_build_info'),
          }
        : {}),
      ...(has('appLifecycle')
        ? {
            ft8Activity: (action, snapshot) => invoke("bridge_ft8_activity", { action, snapshot }),
            quit: () => invoke('bridge_app_quit'),
            restart: () => invoke('bridge_app_restart'),
          }
        : {}),
    };
  }

  if (has('desktopUpdates')) {
    api.updater = {
      getStatus: () => invoke('bridge_updater_get_status'),
      check: () => invoke('bridge_updater_check'),
      setChannel: (channel) => invoke('bridge_updater_set_channel', { channel }),
      download: (request) => invoke('bridge_updater_download', { request }),
      installAndRestart: (request) => invoke('bridge_updater_install_and_restart', { request }),
      openDownload: (url) => invoke('bridge_updater_open_download', { url: url || null }),
      onStatus: (cb) => listen('tx5dr:updater-status', cb),
    };
  }

  if (has('startupLogs')) {
    api.startupLogs = {
      openFolder: () => invoke('bridge_startup_logs_open_folder'),
      runAction: (actionId) => invoke('bridge_startup_logs_run_action', { actionId }),
      subscribe: async (cb) => {
        const dispose = listen('tx5dr:startup-logs', cb);
        try {
          const snapshot = await invoke('bridge_startup_logs_snapshot');
          cb(snapshot);
        } catch (err) {
          dispose();
          throw err;
        }
        return async () => {
          dispose();
        };
      },
    };
  }

  if (effectiveKind !== 'shell') {
    api.window = {
      ...(has('windows')
        ? {
            openAbout: () => invoke('bridge_window_open_about'),
            openLogbookWindow: (queryString) => invoke('bridge_window_open_logbook', { queryString }),
            openLiveMapWindow: (queryString) => invoke('bridge_window_open_live_map', { queryString }),
            openPluginPageWindow: (queryString) => invoke('bridge_window_open_plugin_page', { queryString }),
            openSpectrumWindow: () => invoke('bridge_window_open_spectrum'),
            onSpectrumWindowClosed: (cb) => listen('tx5dr:spectrum-window-closed', () => cb()),
          }
        : {}),
      getZoomFactor: () => pageZoomFactor,
      getCornerRadius: () => windowCornerRadius,
    };
  }

  if (has('externalLinks') || has('openAppDirectory')) {
    api.shell = {
      ...(has('externalLinks')
        ? {
            openExternal: (url) => invoke('bridge_shell_open_external', { url }),
          }
        : {}),
      ...(has('openAppDirectory')
        ? {
            openPath: (targetPath) => invoke('bridge_shell_open_path', { path: targetPath }),
          }
        : {}),
    };
  }

  if (has('closeBehavior')) {
    api.config = {
      get: (key) => invoke('bridge_config_get', { key }),
      set: (key, value) => invoke('bridge_config_set', { key, value }),
      getAll: () => invoke('bridge_config_get_all'),
    };
  }

  if (has('shortcuts')) {
    api.shortcuts = {
      getConfig: () => invoke('bridge_shortcuts_get_config'),
      getToggles: () => invoke('bridge_shortcuts_get_toggles'),
      ...(has('shortcutSettings')
        ? {
            setConfig: (config) => invoke('bridge_shortcuts_set_config', { config }),
            setToggles: (toggles) => invoke('bridge_shortcuts_set_toggles', { toggles }),
            register: (config) => invoke('bridge_shortcuts_register', { config: config ?? null }),
            startRecording: async (actionId) => {
              recordingActionId = actionId;
              await invoke('bridge_shortcuts_start_recording', { actionId });
            },
            stopRecording: async () => {
              recordingActionId = null;
              await invoke('bridge_shortcuts_stop_recording');
            },
          }
        : {}),
      onCommand: (cb) => listen('tx5dr:shortcut-command', cb),
      onRecorded: (cb) => {
        recordedListeners.add(cb);
        return () => recordedListeners.delete(cb);
      },
      onRecordingCancelled: (cb) => {
        cancelledListeners.add(cb);
        return () => cancelledListeners.delete(cb);
      },
    };
  }

  if (has('desktopHttps')) {
    api.https = {
      getStatus: () => invoke('bridge_https_get_status'),
      getShareUrls: () => invoke('bridge_https_get_share_urls'),
      generateSelfSigned: () => invoke('bridge_https_generate_self_signed'),
      importPemCertificate: (certPath, keyPath) => invoke('bridge_https_import_pem', { certPath, keyPath }),
      applySettings: (update) => invoke('bridge_https_apply_settings', { update }),
      disable: () => invoke('bridge_https_disable'),
    };
  }

  if (has('desktopRemoteAccess')) {
    api.remoteAccess = {
      getPreset: () => invoke('bridge_remote_access_get_preset'),
      applyPreset: (preset) => invoke('bridge_remote_access_apply_preset', { preset }),
    };
  }

  if (has('stations') || has('stationManagement')) {
    api.stations = {
      openManager: () => invoke('bridge_stations_open_manager'),
      ...(effectiveKind !== 'shell'
        ? {
            getCurrent: () => invoke('bridge_stations_get_current'),
          }
        : {}),
      ...(has('stationManagement')
        ? {
            getState: () => invoke('bridge_stations_get_state'),
            subscribe: async (cb) => {
              const dispose = listen('tx5dr:stations-state', cb);
              try {
                const snapshot = await invoke('bridge_stations_subscribe');
                cb(snapshot);
              } catch (err) {
                dispose();
                throw err;
              }
              return async () => {
                dispose();
                await invoke('bridge_stations_unsubscribe').catch(() => {});
              };
            },
            probe: (url) => invoke('bridge_stations_probe', { url }),
            save: (input) => invoke('bridge_stations_save', { input }),
            remove: (id) => invoke('bridge_stations_remove', { id }),
            connect: (id) => invoke('bridge_stations_connect', { id }),
            trustCertificate: (id, fingerprint256) =>
              invoke('bridge_stations_trust_certificate', { id, fingerprint256 }),
          }
        : {}),
    };
  }

  Object.defineProperty(window, 'electronAPI', {
    value: api,
    writable: false,
    configurable: false,
  });
})();
