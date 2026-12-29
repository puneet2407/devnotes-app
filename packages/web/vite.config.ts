import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { notices } from '../../scripts/notices.mjs';

// Dev: `pnpm dev` here, with the dashboard server on 7337 (or DEVNOTES_PORT) for the API.
const api = `http://127.0.0.1:${process.env.DEVNOTES_PORT ?? 7337}`;

export default defineConfig({
  plugins: [react(), {
    name: 'notices', apply: 'build',
    generateBundle() {
      const files = [...this.getModuleIds()].filter((id) => id.startsWith('/')).map((id) => id.split('?')[0]!);
      this.emitFile({ type: 'asset', fileName: 'THIRD_PARTY_NOTICES.txt', source: notices(files) });
    },
  }],
  build: { assetsInlineLimit: 0 }, // the server's Content-Security-Policy allows files, not data: fonts
  server: { host: '127.0.0.1', proxy: { '/api': { target: api } } },
  test: { environment: 'jsdom', css: { include: /styles\.css/ } },
});
