import { resolve } from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  resolve: {
    alias: {
      '@shared': resolve(__dirname, 'src/shared'),
      '@config': resolve(__dirname, 'src/config'),
      '@core': resolve(__dirname, 'src/core'),
      '@input': resolve(__dirname, 'src/input'),
      '@render': resolve(__dirname, 'src/render'),
      '@app': resolve(__dirname, 'src/app')
    }
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
    // Только для локальной разработки и sandbox preview, не для прода!
    // TODO: заменить на явный список хостов при выкладке preview/staging.
    allowedHosts: true
  },
  build: {
    target: 'es2022',
    sourcemap: false
  }
});
