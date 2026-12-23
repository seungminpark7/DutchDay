/** 홈 화면에 추가하기 안내와 강제 다크모드에서 읽히는 로고. */
import { expect, test } from '@playwright/test';

const LABEL = '홈 화면에 앱처럼 추가하기';

test('설치 창을 띄울 수 없는 브라우저에서는 세 가지 방법을 안내한다', async ({ page }) => {
  // 엔진이 스스로 보내는 이벤트에 흔들리지 않게 막는다.
  await page.addInitScript(() =>
    window.addEventListener('beforeinstallprompt', (event) => event.stopImmediatePropagation()),
  );
  await page.goto('/');
  await page.getByRole('button', { name: LABEL }).click();
  const sheet = page.getByRole('dialog', { name: LABEL });
  await expect(sheet.getByRole('heading', { level: 3 })).toHaveText([
    'Chrome',
    '삼성 인터넷',
    '아이폰 Safari',
  ]);
  await sheet.getByRole('button', { name: '닫기' }).click();
  await expect(sheet).toBeHidden();
});

test('설치 이벤트를 받은 브라우저에서는 누르면 바로 설치 창을 띄운다', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => {
    const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt: () => {
        document.title = '설치 창';
        return Promise.resolve({ outcome: 'accepted' });
      },
    });
    window.dispatchEvent(event);
  });
  await page.getByRole('button', { name: LABEL }).click();
  await expect(page).toHaveTitle('설치 창');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event('appinstalled')));
  await expect(page.getByRole('button', { name: LABEL })).toHaveCount(0);
});

test('앱으로 실행 중이면 안내를 숨긴다', async ({ page }) => {
  await page.addInitScript(() =>
    Object.defineProperty(navigator, 'standalone', { configurable: true, value: true }),
  );
  await page.goto('/');
  await expect(page.getByRole('link', { name: /빠른 N빵/ })).toBeVisible();
  await expect(page.getByRole('button', { name: LABEL })).toHaveCount(0);
});

test('로고는 강제 다크모드가 색을 바꾸는 글자로 그린다', async ({ page }) => {
  await page.goto('/');
  const logo = page.getByRole('heading', { level: 1, name: 'DutchDay' });
  await expect(logo).toHaveText('DutchDay');
  await expect(logo.locator('img, svg')).toHaveCount(0);
});
