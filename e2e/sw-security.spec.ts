/**
 * 실제 sw.js 를 등록한 상태의 검증. 다른 spec 은 요청을 가로채려고 서비스 워커를 끈다.
 * 응답은 모킹하지 않는다. 426 도 실제 서버가 보낸다.
 */
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import {
  createRoom,
  expenseRow,
  addExpense,
  openTab,
  registerHostAccount,
  FAKE_ACCOUNT,
  watchErrors,
} from './helpers';

test.use({ serviceWorkers: 'allow' });

/** 서비스 워커를 설치하고, 새로고침해 화면을 맡게 한다. */
async function control(page: Page): Promise<void> {
  await page.goto('/');
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  await expect.poll(() => controller(page)).toContain('/sw.js');
}

const controller = (page: Page): Promise<string> =>
  page.evaluate(() => navigator.serviceWorker.controller?.scriptURL ?? '');

/** Cache Storage 의 모든 캐시에 든 모든 요청 주소. */
const cachedUrls = (page: Page): Promise<string[]> =>
  page.evaluate(async () => {
    const urls: string[] = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) urls.push(request.url);
    }
    return urls;
  });

async function expectNoApiCache(page: Page): Promise<void> {
  const urls = await cachedUrls(page);
  // 화면 파일은 캐시돼 있어야 '0건' 이 의미가 있다.
  expect(urls.some((url) => url.includes('/index.html'))).toBe(true);
  expect(urls.some((url) => /\/assets\/.+\.js/.test(url))).toBe(true);
  expect(urls.filter((url) => new URL(url).pathname.startsWith('/api'))).toEqual([]);
}

test('방 조회와 송금 시트를 불러도 Cache Storage 에 /api/* 가 남지 않는다', async ({ page }) => {
  await control(page);
  const room = await createRoom(page);
  await addExpense(page, '30000', '저녁');
  await registerHostAccount(page, room);

  const view = page.waitForResponse((r) => r.url().endsWith(`/api/rooms/${room.roomId}`));
  await page.reload();
  expect((await view).status()).toBe(200);
  await openTab(page, '정산 현황');
  const sheet = page.waitForResponse((r) => r.url().endsWith('/transfer-sheet'));
  await page.getByRole('button', { name: '민수 → 지영 받기 · QR' }).click();
  expect((await sheet).status()).toBe(200);
  await expect(page.getByRole('dialog', { name: '민수 → 지영' })).toContainText(FAKE_ACCOUNT);

  // 위 두 요청은 서비스 워커가 화면을 맡은 상태에서 나갔다.
  expect(await controller(page)).toContain('/sw.js');
  await expectNoApiCache(page);
});

test('서버가 426 을 주면 작성 중인 지출을 남기고 한 번만 새로고침한다', async ({ page }) => {
  // 표시를 켠 동안만 지출 저장이 옛 화면(X-Client-Version: 1)인 척한다.
  await page.addInitScript(() => {
    const real = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const old =
        window.sessionStorage.getItem('e2e-old-client') !== null &&
        init?.method === 'POST' &&
        typeof input === 'string' &&
        input.endsWith('/expenses');
      if (!old) return real(input, init);
      const headers = new Headers(init.headers);
      headers.set('X-Client-Version', '1');
      return real(input, { ...init, headers });
    };
  });
  await control(page);
  await createRoom(page);
  await page.getByRole('button', { name: '지출 추가' }).click();
  const sheet = page.getByRole('dialog', { name: '지출 추가' });
  await sheet.getByRole('textbox', { name: '금액' }).fill('5000');
  await sheet.getByRole('textbox', { name: '내용' }).fill('빙수');
  await page.evaluate(() => window.sessionStorage.setItem('e2e-old-client', '1'));

  let loads = 0;
  page.on('load', () => (loads += 1));
  const save = sheet.getByRole('button', { name: '추가하기' });
  const rejected = page.waitForResponse((r) => r.request().method() === 'POST');
  await save.click();
  expect((await rejected).status()).toBe(426);
  await expect.poll(() => loads).toBe(1);
  await expect(sheet.getByRole('textbox', { name: '금액' })).toHaveValue('5,000');
  await expect(sheet.getByRole('textbox', { name: '내용' })).toHaveValue('빙수');

  // 새로고침해도 여전히 426 이면 반복하지 않고 알려 준다.
  await save.click();
  await expect(sheet.getByRole('alert')).toContainText('새 버전이 필요해요');
  await page.waitForTimeout(1500);
  expect(loads).toBe(1);

  await page.evaluate(() => window.sessionStorage.removeItem('e2e-old-client'));
  await save.click();
  await expect(sheet).toBeHidden();
  await expect(expenseRow(page, '빙수')).toHaveCount(1);
  expect(await controller(page)).toContain('/sw.js');
  await expectNoApiCache(page);
});

test('390px: 새 버전 안내의 업데이트 버튼은 한 줄이고, 누르면 새 버전으로 바뀐다', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await control(page);
  // 주소가 다른 서비스 워커를 등록해 새 버전이 설치를 마치고 기다리는 상태를 만든다.
  await page.addInitScript(() => {
    const container = navigator.serviceWorker;
    const real = container.register.bind(container);
    container.register = (url, options) => real(`${String(url)}?next`, options);
  });
  await page.reload();
  const banner = page.getByRole('status').filter({ hasText: '새 버전이 있어요' });
  await expect(banner).toBeVisible();
  const button = banner.getByRole('button', { name: '업데이트' });
  const lines = await button.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
  });
  expect(lines).toBe(1);
  expect((await button.boundingBox())?.height).toBeLessThan(50);
  // 안내 글도 가로로 넘치지 않는다.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const reloaded = page.waitForEvent('load');
  await button.click();
  await reloaded;
  await expect.poll(() => controller(page)).toContain('/sw.js?next');
});

test('푸시 알림 처리를 더한 sw.js 가 그대로 등록되고, 그 파일에는 캐시와 요청 처리가 없다', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await control(page);
  const worker = await page.request.get('/sw.js');
  expect(worker.headers()['content-security-policy']).toContain("script-src 'self'");
  const text = await worker.text();
  expect(text).toContain('importScripts("/push-sw.js")');
  expect(text).toContain('NetworkOnly');
  expect(text).toContain('SKIP_WAITING');
  const handler = await page.request.get('/push-sw.js');
  expect(handler.headers()['content-type']).toContain('javascript');
  expect(await handler.text()).not.toMatch(/\bcaches\b|\bfetch\b|skipWaiting/);
  await expectNoApiCache(page);
  expect(errors).toEqual([]);
});
