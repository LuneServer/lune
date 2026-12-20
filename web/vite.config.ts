import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Lune rejects cookie-authenticated POST/PUT/PATCH/DELETE whose Origin host differs from
// the request Host (CSRF check). Vite's string shorthand rewrites Host to the target
// (changeOrigin: true) but keeps the browser's Origin, so every signed-in mutation
// failed under `npm run dev`. Keep the browser's Host so the two match.
const lune = { target: 'http://localhost:5863', changeOrigin: false };

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('/node_modules/react/') || id.includes('/node_modules/react-dom/') || id.includes('/node_modules/scheduler/')) {
            return 'react-vendor';
          }
          if (id.includes('/node_modules/hls.js/')) {
            return 'hls-vendor';
          }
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
