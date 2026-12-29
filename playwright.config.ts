/**
 * E2E: 빌드한 화면 + 로컬 `wrangler dev` + 로컬 D1. 운영·Preview 에는 접속하지 않는다.
 * 브라우저가 없으면 `npx playwright install chromium webkit firefox`.
 * 한 엔진만 돌리려면 `npm run test:e2e -- --project=chromium-mobile`.
 */
import { defineConfig } from '@playwright/test';

const PORT = 8788;
/** 개발용 로컬 D1 을 건드리지 않는 전용 상태 폴더. 실행할 때마다 비운다. */
const STATE = '.wrangler/e2e';

const MOBILE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const DESKTOP = { viewport: { width: 1280, height: 800 } };
/** 시스템 로케일이 비어 있으면 Chromium 이 한글 내려받기 이름을 'download' 로 바꾼다. */
const CHROMIUM = {
  browserName: 'chromium',
  launchOptions: { env: { ...(process.env as Record<string, string>), LANG: 'C.UTF-8' } },
} as const;

export default defineConfig({
  testDir: 'e2e',
  forbidOnly: !!process.env.CI,
  reporter: 'list',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    locale: 'ko-KR',
    timezoneId: 'Asia/Seoul',
    // 요청을 가로채 볼 수 있게 서비스 워커는 끈다. /api/* 는 워커도 캐시하지 않는다.
    serviceWorkers: 'block',
    // 실패한 테스트의 것만 test-results/ 에 남는다. CI 는 실패한 실행에서만 올린다(.github/workflows/e2e.yml).
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'chromium-mobile', use: { ...CHROMIUM, ...MOBILE } },
    { name: 'chromium-desktop', use: { ...CHROMIUM, ...DESKTOP } },
    { name: 'webkit-mobile', use: { browserName: 'webkit', ...MOBILE } },
    // Firefox 는 isMobile 을 지원하지 않는다.
    { name: 'firefox-desktop', use: { browserName: 'firefox', ...DESKTOP } },
  ],
  webServer: {
    command: [
      `node -e "require('fs').rmSync('${STATE}',{recursive:true,force:true})"`,
      'npm run build',
      `npx --no-install wrangler d1 migrations apply DB --local --persist-to ${STATE}`,
      // 개발자의 .dev.vars 에 OCR·푸시 키가 있어도 E2E 는 키 없는 서버로 돌고 외부 API 를 부르지 않는다.
      `npx --no-install wrangler dev --ip 127.0.0.1 --port ${PORT} --persist-to ${STATE} --var GEMINI_API_KEY: --var VAPID_PRIVATE_KEY:`,
    ].join(' && '),
    url: `http://127.0.0.1:${PORT}`,
    timeout: 120_000,
    reuseExistingServer: false,
    env: { CI: 'true', WRANGLER_SEND_METRICS: 'false' },
  },
});
