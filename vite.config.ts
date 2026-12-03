import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');

  // A model endpoint on another port is a different origin, and the browser
  // refuses the request unless that server sends CORS headers. Proxying keeps
  // every request same-origin, so the app never depends on how the model server
  // happens to be configured.
  const modelTarget = env.VITE_MODEL_PROXY_TARGET;

  return {
    // Relative base so packaged Electron can load assets via file://
    base: './',
    plugins: [react()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, 'src'),
      },
    },
    server: modelTarget
      ? {
          proxy: {
            '/model': {
              target: modelTarget,
              changeOrigin: true,
              rewrite: (p: string) => p.replace(/^\/model/, ''),
            },
          },
        }
      : undefined,
  };
});
