import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Dev : proxy /api et /collab vers le serveur Fastify+Hocuspocus (:3000).
// Prod : le server sert la SPA et proxifie déjà tout (même origine, cf. Caddyfile).
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: false,
    proxy: {
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true,
      },
      '/collab': {
        target: 'http://localhost:3000',
        changeOrigin: true,
        ws: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
});