import type { VitePWAOptions } from 'vite-plugin-pwa';

export const pwaOptions: Partial<VitePWAOptions> = {
  // autoUpdate 는 입력 중에 새로고침할 수 있으므로 쓰지 않는다.
  registerType: 'prompt',
  manifest: {
    name: 'DutchDay',
    short_name: 'DutchDay',
    description: '모임·여행 정산을 가볍게',
    lang: 'ko',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#f4f6f8',
    theme_color: '#f4f6f8',
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
  },
  workbox: {
    // 푸시 알림 처리만 더한다. 미리 내려받는 목록에도 들어 있어 이 파일만 바뀌어도 sw.js 가 달라진다.
    importScripts: ['/push-sw.js'],
    globPatterns: ['**/*.{js,css,html,png,webmanifest}'],
    // 화면이 쓰지 않는 심볼 원본은 미리 내려받지 않는다. 홈의 로고는 오프라인에서도 보여야 한다.
    // 매뉴얼의 화면 그림과 PPTX 는 열거나 누를 때만 받는다.
    globIgnores: ['dutchday-symbol-transparent.png', 'manual/**'],
    // HashRouter 라서 화면 주소는 모두 "/" 다. SPA 폴백을 두지 않는다.
    navigateFallback: null,
    runtimeCaching: [
      {
        // API 응답에는 개인정보가 있으므로 절대 캐시하지 않는다. 이 함수는 sw.js 에 그대로 복사된다.
        urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname.startsWith('/api/'),
        handler: 'NetworkOnly',
      },
    ],
  },
};
