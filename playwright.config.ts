/**
 * E2E: 빌드한 화면 + 로컬 `wrangler dev` + 로컬 D1. 운영·Preview 에는 접속하지 않는다.
 * 브라우저가 없으면 `npx playwright install chromium`.
 */
import { defineConfig } from '@playwright/test';

const PORT = 8788;
/** 개발용 로컬 D1 을 건드리지 않는 전용 상태 폴더. 실행할 때마다 비운다. */
const STATE = '.wrangler/e2e';

export default defineConfig({
  testDir: 'e2e',
  forbidOnly: !!process.env.CI,
  reporter: 'list',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    browserName: 'chromium',
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    locale: 'ko-KR',
    timezoneId: 'Asia/Seoul',
    // 요청을 가로채 볼 수 있게 서비스 워커는 끈다. /api/* 는 워커도 캐시하지 않는다.
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: [
      `node -e "require('fs').rmSync('${STATE}',{recursive:true,force:true})"`,
      'npm run build',
      `npx --no-install wrangler d1 migrations apply DB --local --persist-to ${STATE}`,
      `npx --no-install wrangler dev --ip 127.0.0.1 --port ${PORT} --persist-to ${STATE}`,
    ].join(' && '),
    url: `http://127.0.0.1:${PORT}`,
    timeout: 120_000,
    reuseExistingServer: false,
    env: { CI: 'true', WRANGLER_SEND_METRICS: 'false' },
  },
});
