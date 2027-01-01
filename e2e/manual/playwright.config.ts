/**
 * 매뉴얼 그림 촬영. 보통의 E2E 에는 들어가지 않는다.
 * 찍은 뒤 그림과 PPTX 를 바꾸는 방법은 scripts/manual_images.py 에 적었다.
 *   npx playwright test -c e2e/manual/playwright.config.ts --trace off
 */
import { defineConfig } from '@playwright/test';
import base from '../../playwright.config';

export default defineConfig({
  ...base,
  testDir: '.',
  testMatch: 'capture.ts',
  outputDir: '../../.wrangler/manual/out',
  workers: 1,
  projects: [
    {
      name: 'manual',
      use: {
        browserName: 'chromium',
        // 날짜 칸은 페이지가 아니라 브라우저의 언어를 따른다.
        launchOptions: { args: ['--lang=ko-KR'], env: { ...process.env, LANGUAGE: 'ko' } as never },
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        // 화면 390px 을 두 배로 찍어 큰 화면과 PPTX 에서도 글자가 또렷하다.
        deviceScaleFactor: 2,
        actionTimeout: 5_000,
      },
    },
  ],
  webServer: { ...base.webServer!, cwd: '../..' } as never,
});
