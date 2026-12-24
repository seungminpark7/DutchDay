import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { pwaOptions } from './pwa.config.ts';

export default defineConfig({
  base: '/',
  plugins: [react(), tailwindcss(), VitePWA(pwaOptions)],
  server: {
    // 로컬 개발: 다른 터미널에서 `npx wrangler dev` 를 띄운다.
    proxy: { '/api': 'http://127.0.0.1:8787' },
  },
});
