/**
 * 총무의 '승인 요청 알림'. E2E 서버에는 VAPID 시크릿이 없으므로 켜진 서버는 응답을 바꿔 흉내 낸다.
 * 서버의 저장과 발송은 src/worker/__tests__/push.test.ts 가 확인한다.
 */
import { chromium, expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import {
  createRoom,
  expectCleanLayout,
  expectSwitchesApart,
  joinRoom,
  newPhone,
  openSettings,
  storageDump,
  watchErrors,
} from './helpers';

const GUIDE = '홈 화면에 앱을 추가하면 승인 요청 알림을 받을 수 있어요.';
const PUBLIC_KEY = `B${'A'.repeat(86)}`;
const ENDPOINT = 'https://push.example.com/send/e2e-device';

const section = (page: Page) => page.getByRole('region', { name: '승인 요청 알림' });
const toggle = (page: Page) => section(page).getByRole('switch', { name: /이 기기로 알림 받기/ });

interface Call {
  readonly method: string;
  readonly hostKey: string | undefined;
  readonly body: unknown;
}

/** VAPID 시크릿이 있는 서버처럼 답한다. 구독 요청은 서버로 보내지 않고 모은다. */
async function enableServer(page: Page): Promise<Call[]> {
  const calls: Call[] = [];
  await page.route(/\/api\/rooms\/[\w-]+$/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const json = {
      ...((await response.json()) as object),
      push: { enabled: true, public_key: PUBLIC_KEY },
    };
    return route.fulfill({ response, json });
  });
  await page.route('**/push-subscriptions', async (route) => {
    const request = route.request();
    calls.push({
      method: request.method(),
      hostKey: request.headers()['x-host-key'],
      body: request.postDataJSON(),
    });
    await route.fulfill({
      status: request.method() === 'POST' ? 201 : 200,
      json: { op_id: 'x', replayed: false, entity_id: 'x', entity_version: 1 },
    });
  });
  return calls;
}

/**
 * 엔진마다 푸시 지원이 달라(그리고 시험에서는 푸시 서비스에 붙을 수 없어) 같은 가짜로 바꾼다.
 * 구독은 실제 브라우저처럼 새로고침해도 남는다.
 */
const fakeBrowserPush = (page: Page, answer: NotificationPermission) =>
  page.addInitScript(
    ({ answer, endpoint }) => {
      const KEY = 'e2e-push';
      const read = () => JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, string>;
      const write = (patch: Record<string, string>) =>
        localStorage.setItem(KEY, JSON.stringify({ ...read(), ...patch }));
      const subscription = () => ({
        endpoint,
        options: { applicationServerKey: null },
        getKey: (name: string) => new ArrayBuffer(name === 'auth' ? 16 : 65),
        unsubscribe: () => {
          write({ subscribed: '' });
          return Promise.resolve(true);
        },
      });
      const registration = {
        pushManager: {
          getSubscription: () => Promise.resolve(read().subscribed ? subscription() : null),
          subscribe: () => {
            write({ subscribed: '1' });
            return Promise.resolve(subscription());
          },
        },
      };
      const define = (target: object, name: string, value: unknown) =>
        Object.defineProperty(target, name, { configurable: true, value });
      define(window, 'PushManager', class {});
      define(
        window,
        'Notification',
        class {
          static get permission() {
            return read().permission ?? 'default';
          }
          static requestPermission() {
            write({ permission: answer });
            return Promise.resolve(answer);
          }
        },
      );
      define(navigator.serviceWorker, 'getRegistration', () => Promise.resolve(registration));
      define(navigator.serviceWorker, 'ready', Promise.resolve(registration));
    },
    { answer, endpoint: ENDPOINT },
  );

/** 응답을 바꾸기 전에 만든 방을 새로 읽고 설정을 연다. */
async function reopen(page: Page) {
  await page.reload();
  await expect(page.getByRole('tablist')).toBeVisible();
  return openSettings(page);
}

test('시크릿이 없는 서버에서는 알림 설정을 숨기고 나머지 설정은 그대로다', async ({ page }) => {
  await fakeBrowserPush(page, 'granted');
  await createRoom(page);
  const settings = await openSettings(page);
  await expect(settings.getByRole('region', { name: '참여자와 계좌' })).toBeVisible();
  await expect(section(page)).toHaveCount(0);
  await expect(settings).not.toContainText('승인 요청 알림');
});

test('푸시를 모르는 브라우저에는 홈 화면에 추가하라고 안내한다. 참여자에게는 보이지 않는다', async ({
  page,
  browser,
}) => {
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, 'PushManager');
  });
  const room = await createRoom(page);
  await enableServer(page);
  await reopen(page);
  await expect(section(page)).toContainText(GUIDE);
  await expect(toggle(page)).toHaveCount(0);
  await expectCleanLayout(page, '알림 안내');

  const [context, amy] = await newPhone(browser);
  await fakeBrowserPush(amy, 'granted');
  await joinRoom(amy, room, '민수');
  await openSettings(amy);
  await expect(section(amy)).toHaveCount(0);
  await context.close();
});

test('켜면 이 기기의 구독을 보내고, 새로고침해도 켜져 있으며, 끄면 지운다', async ({ page }) => {
  const errors = watchErrors(page);
  await fakeBrowserPush(page, 'granted');
  const room = await createRoom(page);
  const calls = await enableServer(page);
  const settings = await reopen(page);
  await expect(toggle(page)).toHaveAttribute('aria-checked', 'false');
  await toggle(page).click();
  await expect(toggle(page)).toHaveAttribute('aria-checked', 'true');
  expect(calls).toEqual([
    {
      method: 'POST',
      hostKey: room.hostKey,
      body: { endpoint: ENDPOINT, p256dh: 'A'.repeat(87), auth: 'A'.repeat(22) },
    },
  ]);
  expect(await storageDump(page)).not.toContain(ENDPOINT);
  await toggle(page).scrollIntoViewIfNeeded();
  await expectCleanLayout(page, '알림 켜짐');
  await expectSwitchesApart(settings);

  await reopen(page);
  await expect(toggle(page)).toHaveAttribute('aria-checked', 'true');
  await toggle(page).click();
  await expect(toggle(page)).toHaveAttribute('aria-checked', 'false');
  expect(calls[1]).toEqual({
    method: 'DELETE',
    hostKey: room.hostKey,
    body: { endpoint: ENDPOINT },
  });
  await reopen(page);
  await expect(toggle(page)).toHaveAttribute('aria-checked', 'false');
  expect(errors).toEqual([]);
});

test('알림을 차단하면 브라우저 설정에서 허용하라고 안내한다', async ({ page }) => {
  await fakeBrowserPush(page, 'denied');
  await createRoom(page);
  const calls = await enableServer(page);
  await reopen(page);
  await toggle(page).click();
  await expect(section(page).getByRole('alert')).toContainText('브라우저 설정에서');
  await expect(toggle(page)).toHaveAttribute('aria-checked', 'false');
  expect(calls).toEqual([]);
  await expectCleanLayout(page, '알림 차단됨');
});

test('실제 sw.js 가 푸시를 받아 최소 문구로 알림을 띄운다', async ({
  browserName,
  isMobile,
  baseURL,
}) => {
  // 푸시를 흉내 내는 CDP 는 Chromium 에만 있고, 기본 headless shell 은 알림을 막는다.
  test.skip(browserName !== 'chromium' || !isMobile, 'Chromium 에서 한 번만 확인한다');
  const origin = new URL(baseURL ?? '').origin;
  const browser = await chromium.launch({ channel: 'chromium' });
  try {
    const context = await browser.newContext({ serviceWorkers: 'allow' });
    await context.grantPermissions(['notifications'], { origin });
    const page = await context.newPage();
    const room = await createRoom(page);
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
    const cdp = await context.newCDPSession(page);
    const registration = new Promise<string>((resolve) => {
      cdp.on('ServiceWorker.workerRegistrationUpdated', ({ registrations: [first] }) => {
        if (first) resolve(first.registrationId);
      });
    });
    const failures: string[] = [];
    cdp.on('ServiceWorker.workerErrorReported', ({ errorMessage }) => {
      failures.push(errorMessage.errorMessage);
    });
    await cdp.send('ServiceWorker.enable');
    const registrationId = await registration;
    // 앱을 닫아 둔 휴대폰처럼 멈춘 서비스 워커를 푸시가 깨우게 한다.
    await cdp.send('ServiceWorker.stopAllWorkers');
    const url = `/#/room/${room.roomId}`;
    const title = '지출 승인 요청';
    const body = '방에서 지출을 확인하고 승인해 주세요.';
    const deliver = () =>
      cdp.send('ServiceWorker.deliverPushMessage', {
        origin,
        registrationId,
        data: JSON.stringify({ title, body, url, tag: `expense:${room.roomId}` }),
      });
    const shown = () =>
      page.evaluate(async () => {
        const registration = await navigator.serviceWorker.ready;
        return (await registration.getNotifications()).map((item) => ({
          title: item.title,
          body: item.body,
          data: item.data as unknown,
        }));
      });
    await deliver();
    await expect.poll(shown).toEqual([{ title, body, data: { url } }]);
    // 같은 종류가 이어 오면 하나로 겹친다.
    await deliver();
    await page.waitForTimeout(500);
    expect(await shown()).toHaveLength(1);
    expect(failures).toEqual([]);
    // 알림의 주소는 키 없이도 이 기기에 저장된 방을 연다.
    await page.goto('/');
    await page.goto(url);
    await expect(page.getByRole('tablist')).toBeVisible();
  } finally {
    await browser.close();
  }
});
