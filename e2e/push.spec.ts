/**
 * 총무의 '승인 요청 알림'. E2E 서버에는 VAPID 시크릿이 없으므로 켜진 서버는 응답을 바꿔 흉내 낸다.
 * 서버의 저장과 발송은 src/worker/__tests__/push.test.ts 가 확인한다.
 */
import { chromium, expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import {
  createRoom,
  expectCleanLayout,
  expectSwitchesApart,
  FAKE_PUSH_ENDPOINT,
  fakeBrowserPush,
  joinRoom,
  newPhone,
  openSettings,
  sheetsSettled,
  signSheet,
  storageDump,
  storedRoom,
  watchErrors,
} from './helpers';

const GUIDE = '홈 화면에 앱을 추가하면 승인 요청 알림을 받을 수 있어요.';
const PUBLIC_KEY = `B${'A'.repeat(86)}`;
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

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

const card = (page: Page) => page.getByRole('link', { name: /제주 여행/ });
const bell = (page: Page) => page.getByRole('button', { name: /^제주 여행.* 알림$/ });
/** 홈의 해결 방법 시트. */
const alertsSheet = (page: Page) => page.getByRole('dialog', { name: '이 기기 알림 설정' });

/** 벨과 지우기가 카드 오른쪽 끝에 붙어 있되 잘못 누르지 않게 떨어져 있고, 둘 다 손가락으로 누를 만한지. */
async function expectBellApart(page: Page): Promise<void> {
  const left = await bell(page).first().boundingBox();
  const right = await page
    .getByRole('button', { name: /목록에서 지우기$/ })
    .first()
    .boundingBox();
  const panel = await page.locator('section', { has: bell(page) }).boundingBox();
  if (!left || !right || !panel) throw new Error('bell');
  const gap = right.x - (left.x + left.width);
  expect(gap).toBeGreaterThanOrEqual(7.5);
  expect(gap).toBeLessThanOrEqual(28);
  const edge = panel.x + panel.width - (right.x + right.width);
  expect(edge).toBeGreaterThanOrEqual(0);
  expect(edge).toBeLessThanOrEqual(8);
  for (const box of [left, right]) {
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(43.5);
  }
  expect(Math.abs(left.y - right.y)).toBeLessThan(2);
}

/** '최근 정산 방' 제목 줄의 글자와 아래 아이콘들의 오른쪽 끝. 글자는 버튼이 아니라 글자 자체를 잰다. */
const columnEdges = (page: Page) =>
  page.getByRole('heading', { name: '최근 정산 방' }).evaluate((title) => {
    const middle = (box: DOMRect) => box.top + box.height / 2;
    const textBox = (element: Element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getBoundingClientRect();
    };
    const buttons = [...title.parentElement!.querySelectorAll('button')];
    const find = (name: string) => {
      const button = buttons.find((item) => item.textContent?.startsWith(name));
      return button ? textBox(button) : null;
    };
    const bulk = find('전체 켜기') ?? find('전체 끄기');
    const removeAll = find('전체 삭제');
    const icon = (row: Element, label: string) =>
      row.querySelector(`button[aria-label$="${label}"] svg`)!.getBoundingClientRect().right;
    return {
      off: buttons.map((button) =>
        Math.abs(middle(button.getBoundingClientRect()) - middle(title.getBoundingClientRect())),
      ),
      bulk: bulk!.right,
      removeAll: removeAll?.right ?? null,
      removeAllLeft: removeAll?.left ?? null,
      rows: [...title.closest('section')!.querySelectorAll('li')].map((row) => ({
        bell: icon(row, ' 알림'),
        trash: icon(row, '지우기'),
      })),
    };
  });

/** 설정을 닫고, 화면을 새로 읽지 않고 앱 안에서 홈으로 간다. */
async function leaveRoom(page: Page): Promise<void> {
  const settings = page.getByRole('dialog', { name: '설정' });
  await settings.getByRole('button', { name: '닫기' }).click();
  await expect(settings).toBeHidden();
  await sheetsSettled(page);
  await page.getByLabel('홈으로').click();
  await expect(card(page).first()).toBeVisible();
}

/** 응답을 바꾸기 전에 만든 방을 새로 읽고 설정을 연다. */
async function reopen(page: Page) {
  await page.reload();
  await expect(page.getByRole('tablist')).toBeVisible();
  return openSettings(page);
}

// 화면이 뒤에서 방을 다시 읽는 중에 테스트가 끝나면, 가로챈 응답을 읽다가 끊겨 실패한다. 모두 끝낸 뒤 닫는다.
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'wait' }));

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
      body: { endpoint: FAKE_PUSH_ENDPOINT, p256dh: 'A'.repeat(87), auth: 'A'.repeat(22) },
    },
  ]);
  expect(await storageDump(page)).not.toContain(FAKE_PUSH_ENDPOINT);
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
    body: { endpoint: FAKE_PUSH_ENDPOINT },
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

test('방에서 켜고 돌아오면 벨이 켜져 있고, 벨을 한 번 눌러 끄고 켠다', async ({ page }) => {
  const errors = watchErrors(page);
  await fakeBrowserPush(page, 'granted');
  const room = await createRoom(page);
  const calls = await enableServer(page);
  await reopen(page);
  await toggle(page).click();
  await expect(toggle(page)).toHaveAttribute('aria-checked', 'true');

  await leaveRoom(page);
  await expect(bell(page)).toHaveAttribute('aria-pressed', 'true');
  await expectBellApart(page);
  await expectCleanLayout(page, '홈의 알림 켜짐');

  await bell(page).click();
  await expect(bell(page)).toHaveAttribute('aria-pressed', 'false');
  await bell(page).click();
  await expect(bell(page)).toHaveAttribute('aria-pressed', 'true');
  // 벨은 방으로 들어가지도 모달을 열지도 않는다.
  await expect(page.getByRole('tablist')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(calls.map(({ method, hostKey }) => [method, hostKey])).toEqual([
    ['POST', room.hostKey],
    ['DELETE', room.hostKey],
    ['POST', room.hostKey],
  ]);

  await card(page).click();
  await openSettings(page);
  await expect(toggle(page)).toHaveAttribute('aria-checked', 'true');
  expect(errors).toEqual([]);
});

/** 내 설정은 로그인해야 보인다. 새 계정을 만들고 아이디를 돌려준다. 홈에 있어야 한다. */
async function signUp(page: Page): Promise<string> {
  const username = `p${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`.slice(0, 20);
  await page.getByRole('button', { name: '로그인', exact: true }).click();
  const sign = signSheet(page);
  await sign.getByRole('button', { name: '새 계정', exact: true }).click();
  await sign.getByLabel('아이디').fill(username);
  await sign.getByLabel('비밀번호', { exact: true }).fill('correct-horse-9');
  await sign.getByLabel('비밀번호 확인', { exact: true }).fill('correct-horse-9');
  await sign.getByRole('button', { name: '새 계정 만들기' }).click();
  const panel = page.getByRole('region', { name: '복구 코드' });
  await panel.getByRole('checkbox', { name: '보관했어요' }).check();
  await panel.getByRole('button', { name: '완료' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await sheetsSettled(page);
  return username;
}

/** 홈에서 새 방 기본 설정을 연다. */
async function openDefaults(page: Page, username: string) {
  await page.getByRole('button', { name: `내 계정 ${username}` }).click();
  await page.getByRole('button', { name: '새 방 기본 설정' }).click();
  const sheet = page.getByRole('dialog', { name: '새 방 기본 설정' });
  await expect(sheet).toBeVisible();
  return sheet;
}
const deviceSwitch = (sheet: Locator) =>
  sheet.getByRole('switch', { name: /^이 기기에서 알림 받기/ });

test('홈 위쪽에는 계정 버튼만 있다. 새 방 기본 설정에서 켜면 새 방의 알림이 바로 켜진다', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await fakeBrowserPush(page, 'granted');
  const old = await createRoom(page);
  const calls = await enableServer(page);
  await page.goto('/');
  await expect(bell(page)).toHaveAttribute('aria-pressed', 'false');
  const header = page.locator('main > header').getByRole('button');
  await expect(header).toHaveText(['로그인']);
  const username = await signUp(page);
  await expect(header).toHaveText([username]);

  let sheet = await openDefaults(page, username);
  await expect(deviceSwitch(sheet)).toHaveAttribute('aria-checked', 'false');
  // 처음이면 브라우저가 묻고, 허용하면 켜진다. 이미 만든 방은 그대로다.
  await deviceSwitch(sheet).click();
  await expect(deviceSwitch(sheet)).toHaveAttribute('aria-checked', 'true');
  await expectSwitchesApart(sheet);
  await deviceSwitch(sheet).scrollIntoViewIfNeeded();
  await expectCleanLayout(page, '새 방 기본 설정 · 이 기기 알림 켜짐');
  expect(calls).toEqual([]);
  await page.reload();
  await expect(bell(page)).toHaveAttribute('aria-pressed', 'false');

  // 홈의 '방 만들기'.
  const made = await createRoom(page);
  await expect
    .poll(() => calls.map(({ method, hostKey }) => [method, hostKey]))
    .toEqual([['POST', made.hostKey]]);
  await openSettings(page);
  await expect(toggle(page)).toHaveAttribute('aria-checked', 'true');
  await leaveRoom(page);
  await expect(bell(page).nth(0)).toHaveAttribute('aria-pressed', 'true');
  await expect(bell(page).nth(1)).toHaveAttribute('aria-pressed', 'false');

  // 빠른 정산의 '공유 방으로 저장'.
  await page.goto('/#/quick');
  await page.getByRole('button', { name: '바로 시작' }).click();
  await page.getByRole('button', { name: '공유 방으로 저장' }).click();
  await expect(page.getByRole('tablist')).toBeVisible();
  await expect.poll(() => calls.length).toBe(2);
  expect(calls[1]?.method).toBe('POST');
  expect([old.hostKey, made.hostKey]).not.toContain(calls[1]?.hostKey);

  // 끄면 앞으로 만드는 방만 켜지 않는다. 켜 둔 방은 그대로다.
  await page.goto('/');
  await expect(bell(page).nth(0)).toHaveAttribute('aria-pressed', 'true');
  sheet = await openDefaults(page, username);
  await deviceSwitch(sheet).click();
  await expect(deviceSwitch(sheet)).toHaveAttribute('aria-checked', 'false');
  await createRoom(page);
  await page.goto('/');
  await expect(bell(page)).toHaveCount(3);
  await expect(bell(page).nth(0)).toHaveAttribute('aria-pressed', 'false');
  await expect(bell(page).nth(1)).toHaveAttribute('aria-pressed', 'true');
  expect(calls).toHaveLength(2);
  expect(errors).toEqual([]);
});

test("방 설정의 '새 방으로 복사'도 새 방의 알림을 켜고, 로그아웃하면 더는 저절로 켜지 않는다", async ({
  page,
}) => {
  const errors = watchErrors(page);
  await fakeBrowserPush(page, 'granted');
  const calls = await enableServer(page);
  const source = await createRoom(page);
  await page.goto('/');
  const username = await signUp(page);
  await deviceSwitch(await openDefaults(page, username)).click();
  await expect.poll(() => storageDump(page)).toContain('dutchday:push-new-rooms:v1');
  expect(calls).toEqual([]);

  await page.goto(`/#/room/${source.roomId}`);
  await page.reload();
  const settings = await openSettings(page);
  await settings.getByRole('button', { name: '새 방으로 복사' }).click();
  await expect(page).not.toHaveURL(new RegExp(source.roomId));
  await expect(page.getByRole('tablist')).toBeVisible();
  const copyId = /room\/([\w-]+)/.exec(page.url())?.[1] ?? '';
  const copy = await storedRoom(page, copyId);
  await expect
    .poll(() => calls.map(({ method, hostKey }) => [method, hostKey]))
    .toEqual([['POST', copy?.hostKey]]);
  await sheetsSettled(page);
  await openSettings(page);
  await expect(toggle(page)).toHaveAttribute('aria-checked', 'true');
  await leaveRoom(page);

  await page.getByRole('button', { name: `내 계정 ${username}` }).click();
  await page.getByRole('button', { name: '로그아웃', exact: true }).click();
  await expect(page.locator('main > header').getByRole('button')).toHaveText(['로그인']);
  await sheetsSettled(page);
  expect(await storageDump(page)).not.toContain('dutchday:push-new-rooms:v1');
  // 켜 둔 방의 알림은 그대로다.
  await expect(bell(page).nth(0)).toHaveAttribute('aria-pressed', 'true');
  await createRoom(page);
  await page.goto('/');
  await expect(bell(page)).toHaveCount(3);
  await expect(bell(page).nth(0)).toHaveAttribute('aria-pressed', 'false');
  await expect(bell(page).nth(1)).toHaveAttribute('aria-pressed', 'true');
  expect(calls).toHaveLength(1);

  // 다시 로그인해도 꺼져 있다.
  await page.getByRole('button', { name: '로그인', exact: true }).click();
  const sign = signSheet(page);
  await sign.getByLabel('아이디').fill(username);
  await sign.getByLabel('비밀번호', { exact: true }).fill('correct-horse-9');
  await sign.getByRole('button', { name: '로그인하기' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await sheetsSettled(page);
  await expect(deviceSwitch(await openDefaults(page, username))).toHaveAttribute(
    'aria-checked',
    'false',
  );
  expect(errors).toEqual([]);
});

test('새 방 기본 설정: 차단하거나 아이폰 Safari 면 켜지 않고 토글 아래에 해결 방법을 보인다', async ({
  page,
  browser,
}) => {
  await fakeBrowserPush(page, 'denied');
  await page.goto('/');
  let sheet = await openDefaults(page, await signUp(page));
  const guide = (from: Locator) => from.getByRole('region', { name: '알림 안내' });
  await expect(guide(sheet)).toHaveCount(0);
  await deviceSwitch(sheet).click();
  await expect(guide(sheet)).toContainText('브라우저 설정에서');
  await expect(deviceSwitch(sheet)).toHaveAttribute('aria-checked', 'false');
  await expectCleanLayout(page, '새 방 기본 설정 · 알림 차단됨');
  const above = await deviceSwitch(sheet).boundingBox();
  const below = await guide(sheet).boundingBox();
  if (!above || !below) throw new Error('guide');
  expect(below.y - (above.y + above.height)).toBeGreaterThanOrEqual(0);
  expect(below.y - (above.y + above.height)).toBeLessThan(32);

  const context = await browser.newContext({ userAgent: IPHONE });
  const iphone = await context.newPage();
  await iphone.addInitScript(() => {
    Reflect.deleteProperty(window, 'PushManager');
  });
  await iphone.goto('/');
  sheet = await openDefaults(iphone, await signUp(iphone));
  await deviceSwitch(sheet).click();
  await expect(guide(sheet)).toContainText('홈 화면에 추가한 앱으로 열어야');
  await expect(deviceSwitch(sheet)).toHaveAttribute('aria-checked', 'false');
  await context.close();
});

test('새 방의 알림을 켜지 못해도 방으로 들어가고, 켜 둔 뒤 차단하면 꺼져 보인다', async ({
  page,
}) => {
  await fakeBrowserPush(page, 'granted');
  await enableServer(page);
  await page.goto('/');
  const username = await signUp(page);
  const first = deviceSwitch(await openDefaults(page, username));
  await first.click();
  await expect(first).toHaveAttribute('aria-checked', 'true');
  await page.route('**/push-subscriptions', (route) => route.abort());
  // 방 화면이 열리는 것은 createRoom 이 확인한다.
  await createRoom(page);
  await expect(page.getByText(/^이 방의 알림을 켜지 못했어요\./)).toBeVisible();

  await page.evaluate(() => {
    localStorage.setItem('e2e-push', JSON.stringify({ permission: 'denied' }));
  });
  await page.goto('/');
  const sheet = await openDefaults(page, username);
  await expect(deviceSwitch(sheet)).toHaveAttribute('aria-checked', 'false');
  await expect(sheet.getByRole('region', { name: '알림 안내' })).toContainText('브라우저 설정에서');
});

test('최근 정산 방 제목 줄에서 전체 방의 알림을 켜고 끈다', async ({ page }) => {
  const errors = watchErrors(page);
  await fakeBrowserPush(page, 'granted');
  await createRoom(page);
  await createRoom(page);
  await enableServer(page);
  await page.goto('/');
  await expect(bell(page)).toHaveCount(2);
  const bulk = page.getByRole('button', { name: /^전체 (켜기|끄기), 총무인 방의 알림$/ });

  // 기기 알림이 미설정이어도 시트를 거치지 않고, 켜면서 묻는다.
  await expect(bulk).toHaveText('전체 켜기');
  await bulk.click();
  await expect(bulk).toHaveText('전체 끄기');

  await bulk.click();
  await expect(bulk).toHaveText('전체 켜기');
  await bulk.click();
  await expect(bulk).toHaveText('전체 끄기');
  await expect(bell(page).nth(0)).toHaveAttribute('aria-pressed', 'true');
  await expect(bell(page).nth(1)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // 좁은 화면에서도 제목과 한 줄이고, 두 버튼의 끝선이 아래의 벨·휴지통 아이콘과 맞는다.
  for (const width of [360, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    const lines = await columnEdges(page);
    expect(lines.off).toHaveLength(2);
    expect(Math.max(...lines.off)).toBeLessThan(2);
    expect(lines.rows).toHaveLength(2);
    for (const row of lines.rows) {
      expect(Math.abs(row.bell - lines.bulk)).toBeLessThan(1);
      expect(Math.abs(row.trash - lines.removeAll!)).toBeLessThan(1);
    }
    expect(lines.bulk).toBeLessThan(lines.removeAllLeft!);
    await expectCleanLayout(page, `홈 · 전체 제어 ${width}px`);
  }

  // 방이 하나라 '전체 삭제'가 없어도 '전체 켜기'는 벨 위에 있다.
  await page
    .getByRole('button', { name: /목록에서 지우기$/ })
    .first()
    .click();
  await page.getByRole('button', { name: '목록에서 지우기', exact: true }).click();
  await expect(bell(page)).toHaveCount(1);
  const alone = await columnEdges(page);
  expect(alone.removeAll).toBeNull();
  expect(Math.abs(alone.rows[0]!.bell - alone.bulk)).toBeLessThan(1);
  expect(errors).toEqual([]);
});

test('서버가 알림을 끄면 켜 두었던 방에도 벨을 그리지 않는다', async ({ page }) => {
  await fakeBrowserPush(page, 'granted');
  await createRoom(page);
  await enableServer(page);
  await reopen(page);
  await toggle(page).click();
  await expect(toggle(page)).toHaveAttribute('aria-checked', 'true');
  await leaveRoom(page);
  await expect(bell(page)).toBeVisible();

  // 시크릿이 없는 E2E 서버의 실제 응답을 그대로 받는다.
  await page.unrouteAll({ behavior: 'wait' });
  await page.reload();
  await expect(card(page)).toBeVisible();
  await page.getByRole('button', { name: /^전체 켜기/ }).click();
  await expect(page.getByText('지금은 서버에서 알림을 쓸 수 없어요.')).toBeVisible();
  await expect(alertsSheet(page)).toHaveCount(0);
  await expect(bell(page)).toHaveCount(0);
});

test('참여자에게는 벨이 없고, 긴 방 이름에도 카드가 깨지지 않는다', async ({ page, browser }) => {
  await fakeBrowserPush(page, 'granted');
  const room = await createRoom(page);
  await enableServer(page);
  await page.goto('/');
  await expect(bell(page)).toBeVisible();
  // 목록의 이름을 상한까지 늘려 총무 표시와 벨, 지우기가 함께 있는 카드를 본다.
  await page.evaluate(() => {
    const list = JSON.parse(localStorage.getItem('dutchday:rooms:v1') ?? '[]') as {
      title: string;
    }[];
    for (const item of list) item.title = '제주 여행 '.repeat(10);
    localStorage.setItem('dutchday:rooms:v1', JSON.stringify(list));
  });
  await page.reload();
  await expect(bell(page)).toBeVisible();
  await expectBellApart(page);
  await expectCleanLayout(page, '긴 이름의 방 카드');
  const title = card(page).getByText(/^제주 여행/);
  const [link, line, date, badge] = await Promise.all(
    [
      card(page),
      title,
      card(page).getByText(/^\d+월 \d+일/),
      card(page).getByText('총무', { exact: true }),
    ].map((item) => item.boundingBox()),
  );
  if (!link || !line || !date || !badge) throw new Error('card');
  // 긴 이름은 링크 폭을 다 쓰고 말줄임표로 끝난다.
  expect(line.width).toBeGreaterThanOrEqual(link.width - 1);
  expect(await title.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true);
  // 총무 표시는 날짜 줄의 날짜 오른쪽에 한 줄로 있다.
  expect(badge.y).toBeGreaterThanOrEqual(line.y + line.height - 1);
  expect(badge.x).toBeGreaterThanOrEqual(date.x + date.width);
  expect(badge.height).toBeLessThan(32);

  const [context, amy] = await newPhone(browser);
  await fakeBrowserPush(amy, 'granted');
  await joinRoom(amy, room, '민수');
  await amy.goto('/');
  await expect(card(amy)).toBeVisible();
  await expect(bell(amy)).toHaveCount(0);
  await context.close();
});

test('차단했거나 아이폰 Safari 면 벨과 전체 켜기를 누를 때 해결 방법을 알린다', async ({
  page,
  browser,
}) => {
  await fakeBrowserPush(page, 'denied');
  await createRoom(page);
  const calls = await enableServer(page);
  await page.goto('/');
  // 처음 누르면 브라우저가 묻고, 차단하면 바로 안내한다.
  await bell(page).click();
  await expect(alertsSheet(page)).toContainText('브라우저 설정에서');
  await alertsSheet(page).getByRole('button', { name: '닫기' }).click();
  await expect(alertsSheet(page)).toBeHidden();
  await sheetsSettled(page);
  await bell(page).click();
  await expect(alertsSheet(page)).toContainText('브라우저 설정에서');
  await expectCleanLayout(page, '홈의 알림 차단');
  await alertsSheet(page).getByRole('button', { name: '닫기' }).click();
  await expect(alertsSheet(page)).toBeHidden();
  await sheetsSettled(page);
  await page.getByRole('button', { name: /^전체 켜기/ }).click();
  await expect(alertsSheet(page)).toContainText('브라우저 설정에서');
  expect(calls).toEqual([]);

  // 방을 만든 저장소를 아이폰 Safari 로 옮긴 것처럼 연다.
  const context = await browser.newContext({
    storageState: await page.context().storageState(),
    userAgent: IPHONE,
  });
  const iphone = await context.newPage();
  await iphone.addInitScript(() => {
    Reflect.deleteProperty(window, 'PushManager');
  });
  await enableServer(iphone);
  await iphone.goto('/');
  await bell(iphone).click();
  await expect(alertsSheet(iphone)).toContainText('홈 화면에 추가한 앱으로 열어야');
  await expectCleanLayout(iphone, '아이폰 알림 안내');
  await alertsSheet(iphone).getByRole('button', { name: '닫기' }).click();
  await expect(alertsSheet(iphone)).toBeHidden();
  await sheetsSettled(iphone);
  await iphone.getByRole('button', { name: /^전체 켜기/ }).click();
  await expect(alertsSheet(iphone)).toContainText('홈 화면에 추가한 앱으로 열어야');
  await context.close();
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
