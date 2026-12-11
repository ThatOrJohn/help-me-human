import { defineConfig } from 'vite';
import { resolve } from 'node:path';

export default defineConfig({
  build: {
    rollupOptions: {
      input: {
        projector: resolve(import.meta.dirname, 'index.html'),
        player: resolve(import.meta.dirname, 'play.html'),
        ops: resolve(import.meta.dirname, 'ops.html'),
      },
    },
  },
  server: { host: true }, // reachable from phones on the LAN
});
