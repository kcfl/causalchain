import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const apiTarget = env.CAUSALCHAIN_API_TARGET || 'http://127.0.0.1:8000';
  const investigatorTarget = env.CAUSALCHAIN_INVESTIGATOR_TARGET || 'http://127.0.0.1:8002';

  const proxy = {
    '/api/v2/investigations': {
      target: investigatorTarget,
      changeOrigin: true,
    },
    '/api/v1/investigations': {
      target: investigatorTarget,
      changeOrigin: true,
    },
    '/api': {
      target: apiTarget,
      changeOrigin: true,
    },
    '/health': {
      target: apiTarget,
      changeOrigin: true,
    },
  };

  return {
    plugins: [react()],
    server: {
      host: '127.0.0.1',
      port: 5173,
      strictPort: true,
      proxy,
    },
    preview: {
      host: '127.0.0.1',
      port: 4173,
      strictPort: true,
      proxy,
    },
    build: {
      target: 'es2022',
      sourcemap: false,
    },
  };
});
