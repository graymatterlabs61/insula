import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: { '/api': { target: 'http://127.0.0.1:7471', changeOrigin: false, headers: { host: 'localhost:7471' } } },
  },
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
});
