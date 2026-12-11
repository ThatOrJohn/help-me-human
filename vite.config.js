import { defineConfig } from 'vite';
import { resolve } from 'node:path';

export default defineConfig({
  build: {
    rollupOptions: {
      input: {
        player: resolve(import.meta.dirname, 'index.html'),
        projector: resolve(import.meta.dirname, 'projector.html'),
      },
    },
  },
  server: { host: true }, // reachable from phones on the LAN
});
