import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';
import { fileURLToPath } from 'node:url';

// The build is committed into packages/core/src/console/web-app so the console runs without a build step.
// Dev: run a console (pnpm console) and `pnpm --filter @ai-studio/console-ui dev`; API calls are proxied to it.
export default defineConfig({
  plugins: [preact()],
  // One studio-floor renderer for both consoles: the legacy console's render.js (no imports, plain canvas).
  resolve: { alias: { '@office': fileURLToPath(new URL('../core/src/console/web/render.js', import.meta.url)) } },
  base: '/studio/',
  build: { outDir: fileURLToPath(new URL('../core/src/console/web-app', import.meta.url)), emptyOutDir: true, assetsDir: 'assets', sourcemap: false },
  server: { fs: { allow: ['..'] }, proxy: { '/studio-api': { target: process.env.CONSOLE ?? 'http://127.0.0.1:3200', changeOrigin: false } } },
});
