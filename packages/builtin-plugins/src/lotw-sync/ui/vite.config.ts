import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'path';

export default defineConfig({
  plugins: [react()],
  root: import.meta.dirname,
  base: './',
  build: {
    outDir: resolve(import.meta.dirname, '..', '..', '..', 'dist', 'lotw-sync', 'ui'),
    emptyOutDir: true,
    // The settings page embeds the DXCC and CTY tables from @tx5dr/core to validate the station
    // location offline. It is served from the local station into the plugin iframe, so its size
    // costs no download time.
    chunkSizeWarningLimit: 1024,
    rollupOptions: {
      input: {
        settings: resolve(import.meta.dirname, 'settings.html'),
        'download-wizard': resolve(import.meta.dirname, 'download-wizard.html'),
        'upload-wizard': resolve(import.meta.dirname, 'upload-wizard.html'),
      },
    },
  },
});
