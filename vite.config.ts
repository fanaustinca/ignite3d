import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import pkg from './package.json';

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  build: { chunkSizeWarningLimit: 2500 },
  // Live Test sim tests build whole robots from the real catalogue: slow on CI runners
  test: { include: ['src/**/*.test.ts'], testTimeout: 30000 },
} as never);
