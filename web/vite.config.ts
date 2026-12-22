import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Lune rejects cookie-authenticated POST/PUT/PATCH/DELETE whose Origin host differs from
// the request Host (CSRF check). Vite's string shorthand rewrites Host to the target
// (changeOrigin: true) but keeps the browser's Origin, so every signed-in mutation
// failed under `npm run dev`. Keep the browser's Host so the two match.
const lune = { target: 'http://localhost:5863', changeOrigin: false };

type ModuleLookup = (id: string) => { isEntry: boolean; importers: readonly string[] } | null;

// Everything the first page always needs goes in one file. Left alone, Rollup gives each small
// module shared with a later page its own file, and more than 20 of them on the first page used up
// the server's burst allowance for people who aren't signed in, so sign-in could fail to load.
function isStartupModule(id: string, getModuleInfo: ModuleLookup): boolean {
  const seen = new Set<string>();
  const queue = [id];
  while (queue.length > 0) {
    const current = queue.pop()!;
    if (seen.has(current)) continue;
    seen.add(current);
    const info = getModuleInfo(current);
    if (info?.isEntry) return true;
    queue.push(...(info?.importers ?? []));
  }
  return false;
}

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id, { getModuleInfo }) {
          if (id.includes('/node_modules/react/') || id.includes('/node_modules/react-dom/') || id.includes('/node_modules/scheduler/')) {
            return 'react-vendor';
          }
          if (id.includes('/node_modules/hls.js/')) {
            return 'hls-vendor';
          }
          if (isStartupModule(id, getModuleInfo)) return 'startup';
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': lune,
      '/stream': lune,
      '/healthz': lune,
      '/openapi.json': lune,
    },
  },
});
