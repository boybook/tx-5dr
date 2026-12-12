import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'path';
import { readFileSync } from 'fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { Plugin, ProxyOptions } from 'vite';

// Keep CI/local builds quiet until we intentionally refresh the browserslist DB.
process.env.BROWSERSLIST_IGNORE_OLD_DATA = 'true';
const DEFAULT_WEB_PORT = 8076;
const configuredWebPort = Number(process.env.WEB_PORT || process.env.TX5DR_WEB_DEV_PORT || DEFAULT_WEB_PORT);
const backendTarget = process.env.TX5DR_BACKEND_TARGET || `http://localhost:${process.env.PORT || 4000}`;

const hostBuildVersion = (() => {
  try {
    const raw = readFileSync(resolve(__dirname, '../server/src/generated/buildInfo.json'), 'utf8');
    return JSON.parse(raw).version as string;
  } catch {
    return 'unknown';
  }
})();

function createProxyOptions(target: string, options?: { rewrite?: (path: string) => string }): ProxyOptions {
  return {
    target,
    changeOrigin: true,
    secure: false,
    ws: true,
    rewrite: options?.rewrite,
    configure: (proxy) => {
      proxy.on('error', (err: any, _req: any, res: any) => {
        const isBackendOffline = ['ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'ETIMEDOUT', 'ECONNRESET'].includes(err?.code);
        const canWriteHead = res && typeof res.writeHead === 'function';
        const canEnd = res && typeof res.end === 'function';

        if (canWriteHead && !res.headersSent) {
          try {
            res.writeHead(isBackendOffline ? 503 : 502, {
              'Content-Type': 'application/json; charset=utf-8',
              'x-proxy-error': isBackendOffline ? 'backend_offline' : 'proxy_error',
            });
            res.end(JSON.stringify({
              success: false,
              code: isBackendOffline ? 'BACKEND_OFFLINE' : 'PROXY_ERROR',
              message: isBackendOffline
                ? 'Backend server unavailable (dev proxy)'
                : `Proxy error: ${err?.message || 'unknown error'}`,
            }));
          } catch {
            try { canEnd && res.end(); } catch {}
          }
        } else if (canEnd) {
          try { res.end(); } catch {}
        } else {
          console.log('[proxy] error (cannot write response):', err?.code || '', err?.message || err);
        }
      });
      proxy.on('proxyReq', (proxyReq, req, _res) => {
        console.log('[proxy] ->', req.method, req.url, proxyReq.getHeader('host') + proxyReq.path);
      });
      proxy.on('proxyRes', (proxyRes, req, _res) => {
        console.log('[proxy] <-', req.method, req.url, proxyRes.statusCode);
      });
    },
  };
}

/**
 * In dev, workspace packages (core, contracts, ...) run `tsc --watch` next to Vite, and tsc
 * rewrites every file it emits when it starts, with the same content. Vite would take each
 * rewrite as an edit and hot-update most of the app while the page is still starting up.
 * That leaves old and new module instances mixed: authStore.ts re-runs and creates a new
 * context while the mounted AuthProvider still provides the old one, so useAuth throws
 * until the page is reloaded. A file whose content did not change needs no update.
 */
function skipUnchangedRewrites(): Plugin {
  const served = new Map<string, string>();
  const digest = (content: string) => createHash('sha1').update(content).digest('hex');
  return {
    name: 'tx5dr:skip-unchanged-rewrites',
    apply: 'serve',
    enforce: 'pre',
    async transform(_code, id) {
      const file = id.split('?')[0];
      if (!path.isAbsolute(file) || file.includes('/node_modules/.vite/')) return;
      try {
        served.set(file, digest(await fs.readFile(file, 'utf8')));
      } catch {
        // A virtual module or a file that is gone: nothing to compare later.
      }
    },
    async hotUpdate({ type, file, read }) {
      if (type !== 'update') return;
      const previous = served.get(file);
      const current = digest(await read());
      served.set(file, current);
      if (previous === current) return [];
    },
  };
}

export default defineConfig({
  plugins: [skipUnchangedRewrites(), react()],
  base: './', // 使用相对路径，支持 Electron 生产环境
  build: {
    // Known large chunks: the shared core (every UI locale, zod, React; ~1.58 MB, the
    // CJK locales count double in UTF-8), the lazily loaded three.js (~1.32 MB) and the
    // Spectrum chunk with the Maidenhead grid region table (~1.01 MB). The limit sits
    // just above them, so a new oversized chunk still warns.
    chunkSizeWarningLimit: 1700,
    rollupOptions: {
      onwarn(warning, warn) {
        // zod 4 ships a JSDoc comment where Rollup expects a /* @__PURE__ */ annotation
        // (zod/v4/core/regexes.js). Rollup just drops the comment; nothing to fix on our side.
        if (warning.code === 'INVALID_ANNOTATION' && warning.id?.includes('/node_modules/zod/')) return;
        warn(warning);
      },
      output: {
        // three.js (with its WebGPU/TSL builds that three-globe needs) is ~1.3 MB on its
        // own; a separate chunk keeps it cacheable apart from the logbook globe code.
        // Only the lazily loaded globe imports it.
        manualChunks(id) {
          if (id.includes('/node_modules/three/')) return 'three';
          return undefined;
        },
      },
      input: {
        main: resolve(__dirname, 'index.html'),
        logbook: resolve(__dirname, 'logbook.html'),
        pluginPage: resolve(__dirname, 'plugin-page.html'),
        spectrum: resolve(__dirname, 'spectrum.html'),
        liveMap: resolve(__dirname, 'livemap.html'),
        about: resolve(__dirname, 'about.html'),
        stationManager: resolve(__dirname, 'station-manager.html'),
      },
    },
  },
  define: {
    global: 'globalThis',
    'import.meta.env.PACKAGE_VERSION': JSON.stringify(hostBuildVersion),
  },
  server: {
    port: Number.isFinite(configuredWebPort) ? configuredWebPort : DEFAULT_WEB_PORT,
    host: '0.0.0.0',
    strictPort: false,
    allowedHosts: true,
    proxy: {
      '/api': createProxyOptions(backendTarget),
    },
  },
}); 
