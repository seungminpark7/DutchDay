/** 홈 화면에 추가하기 안내와 홈의 원본 로고. */
import { expect, test } from '@playwright/test';

const LABEL = '홈 화면에 앱처럼 추가하기';
/** WebKit 프로젝트의 기본 UA 는 Mac 이고 터치가 켜져 있어 아이패드로 보일 수 있어 정해 둔다. */
const ANDROID =
  'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36';
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Mobile/15E148 Safari/604.1';

for (const [device, userAgent, order] of [
  ['안드로이드', ANDROID, ['Chrome', '삼성 인터넷', '아이폰 Safari']],
  ['아이폰', IPHONE, ['아이폰 Safari', 'Chrome', '삼성 인터넷']],
] as const) {
  test.describe(device, () => {
    test.use({ userAgent });

    test('설치 창을 띄울 수 없는 브라우저에서는 세 가지 방법을 안내한다', async ({ page }) => {
      // 엔진이 스스로 보내는 이벤트에 흔들리지 않게 막는다.
      await page.addInitScript(() =>
        window.addEventListener('beforeinstallprompt', (event) => event.stopImmediatePropagation()),
      );
      await page.goto('/');
      await page.getByRole('button', { name: LABEL }).click();
      const sheet = page.getByRole('dialog', { name: LABEL });
      await expect(sheet.getByRole('heading', { level: 3 })).toHaveText([...order]);
      await expect(sheet.getByText('‘웹 앱으로 열기’가 켜져 있는지 확인하고')).toBeVisible();
      await sheet.getByRole('button', { name: '닫기', exact: true }).click();
      await expect(sheet).toBeHidden();
    });
  });
}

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
  await expect(page.getByRole('link', { name: /빠른 정산/ })).toBeVisible();
  await expect(page.getByRole('button', { name: LABEL })).toHaveCount(0);
});

test('홈 머리에는 원본 로고 그림을 그대로 보여 준다', async ({ page }) => {
  await page.goto('/');
  const heading = page.getByRole('heading', { level: 1, name: 'DutchDay' });
  const logo = heading.getByRole('img', { name: 'DutchDay' });
  await expect(logo).toBeVisible();
  await expect(logo).toHaveAttribute('src', '/dutchday-logo-header.png');
  // 파일이 실제로 받아졌고 원본 크기 그대로다.
  await expect
    .poll(() => logo.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight]))
    .toEqual([2000, 443]);
  const box = await logo.boundingBox();
  expect(box?.height).toBe(36);
  // 그림에는 색 필터를 걸지 않고, 어두운 바탕은 바깥에서 막는다.
  await expect(logo).toHaveCSS('filter', 'none');
  await expect(heading).toHaveCSS('background-image', /data:image\/png/);
});
