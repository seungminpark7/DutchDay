import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { rm } from 'node:fs/promises';
import { defineConfig } from 'vite';
import type { Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { pwaOptions } from './pwa.config.ts';

/** 실기기 시험 페이지는 저장소에 두되(Deploy Spike 가 public/ 을 직접 배포) 앱 산출물에는 넣지 않는다. */
const excludeSpike = (): Plugin => ({
  name: 'dutchday:exclude-spike',
  apply: 'build',
  async writeBundle({ dir = 'dist' }) {
    await rm(`${dir}/spike.html`, { force: true });
  },
});

export default defineConfig({
  base: '/',
  plugins: [react(), tailwindcss(), excludeSpike(), VitePWA(pwaOptions)],
  server: {
    // 로컬 개발: 다른 터미널에서 `npx wrangler dev` 를 띄운다.
    proxy: { '/api': 'http://127.0.0.1:8787' },
  },
});
