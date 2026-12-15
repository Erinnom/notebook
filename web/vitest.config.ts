import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    setupFiles: ['test/setup.ts'],
    include: ['test/**/*.test.{ts,tsx}'],
    restoreMocks: true,
    unstubGlobals: true,
    // URL /collab explicite : cohérente entre jsdom (window.location) et le
    // test E2E en environnement node (pas de window → fallback 5173 sinon).
    env: { VITE_COLLAB_URL: 'ws://localhost:3000/collab' },
  },
});