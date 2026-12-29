import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, root, 'CAUSALCHAIN_');
  const api = env.CAUSALCHAIN_API_TARGET || 'http://127.0.0.1:8000';
  const investigator = env.CAUSALCHAIN_INVESTIGATOR_TARGET || 'http://127.0.0.1:8002';
  const scanner = env.CAUSALCHAIN_SCANNER_TARGET || 'http://127.0.0.1:8001';
  const proxy = {
    '^/scanner/api/v1/shipments(?:/[A-Za-z0-9_-]+/events)?$': {
      target: scanner,
      rewrite: (url: string) => url.slice('/scanner'.length),
    },
    '/api/v1/investigations': investigator,
    '/api/v2/investigations': investigator,
    '/api': api,
    '/health': api,
  };
  return {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: { '@': path.resolve(root, 'src') },
      dedupe: ['react', 'react-dom', 'react-router'],
    },
    server: {
      host: '127.0.0.1', port: 5180, strictPort: true, proxy,
      fs: { allow: [root, path.resolve(root, '../web/src')] },
    },
    preview: { host: '127.0.0.1', port: 4180, strictPort: true, proxy },
  };
});
