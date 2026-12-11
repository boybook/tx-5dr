import { configDefaults, defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config';

export default mergeConfig(viteConfig, defineConfig({
  test: {
    exclude: [...configDefaults.exclude, 'dist/**'],
    // Node 25+ Web Storage globals shadow jsdom's localStorage; jsdom lacks
    // CSS.escape, which react-aria overlays call (see each file).
    setupFiles: ['./src/test/setupStorage.ts', './src/test/setupDom.ts'],
  },
}));
