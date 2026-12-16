import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import electron from 'vite-plugin-electron';
import renderer from 'vite-plugin-electron-renderer';

export default defineConfig({
  plugins: [
    react(),
    electron([
      {
        entry: 'electron/main.ts',
        vite: {
          build: {
            // Bundle the Node-side server code (express, ws, werift, ...) into
            // the main process output so the packaged app only needs Electron
            // itself plus the optional ffmpeg-static binary. Native/optional
            // modules that cannot be bundled stay external.
            rollupOptions: {
              external: [
                'electron',
                'ffmpeg-static',
                'utf-8-validate',
                'bufferutil',
              ],
            },
          },
        },
      },
      {
        entry: 'electron/preload.ts',
        onstart(args) {
          args.reload();
        },
      },
    ]),
    renderer(),
  ],
});
