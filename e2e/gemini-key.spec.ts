/** 내 Gemini API 키 등록과 새 방 기본 설정의 계정 동기화. 외부 API 는 부르지 않는다. */
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import {
  confirmIn,
  createRoom,
  expectCleanLayout,
  newPhone,
  openQuick,
  quickStatus,
  storageDump,
  watchErrors,
} from './helpers';

/** 진짜 키가 아니다. */
const OWN = `AIza${'-own-test-key'.repeat(2)}`;
const MASKED = 'AIza...-key';
const KEY_SHEET = '영수증 · 음성 입력 설정';
const REGISTER = '사용 코드가 없나요? 내 Google API 키 등록하기';
const SIGN_IN_FIRST = '사용 코드가 없나요? 로그인하고 내 Google API 키 등록하기';
const CODE_SHEET = '영수증 자동 인식 (시범 기능)';
const PASSWORD = 'correct-horse-9';
const DRAFT = { total: '45000', currency: 'KRW', merchant: '식당', date: null, items: [] };

/** 글자가 두 줄로 쪼개진 버튼과 링크. 여러 줄 설명이 있는 스위치는 뺀다. */
async function expectOneLine(page: Page, scope: Locator, screen: string): Promise<void> {
  const wrapped = await scope.locator('button:not([role=switch]), a[href]').evaluateAll((nodes) =>
    nodes.flatMap((node) => {
      const boxes: DOMRect[] = [];
      const texts = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      while (texts.nextNode()) {
        const range = document.createRange();
        range.selectNodeContents(texts.currentNode);
        boxes.push(...[...range.getClientRects()].filter((box) => box.width > 0));
      }
      // 어떤 글자가 다른 글자보다 완전히 아래에 있으면 두 줄이다.
      const split =
        Math.max(...boxes.map((box) => box.top)) >= Math.min(...boxes.map((box) => box.bottom)) - 1;
      return boxes.length > 0 && split ? [node.textContent?.trim() ?? ''] : [];
    }),
  );
  expect.soft(wrapped, `${screen}: 버튼 줄바꿈 (${page.viewportSize()?.width}px)`).toEqual([]);
}

async function checkLayout(page: Page, dialog: Locator, screen: string): Promise<void> {
  // expectCleanLayout 은 맨 앞의 시트를 보므로 겹친 시트는 직접 잰다.
  await expectCleanLayout(page, screen);
  const problems = await dialog.evaluate((root) => {
    const width = document.documentElement.clientWidth;
    return [...root.querySelectorAll('*')].flatMap((node) => {
      const box = node.getBoundingClientRect();
      if (box.width === 0) return [];
      // 체크박스는 감싼 label 전체가 눌린다.
      const hit = node.matches('input[type=checkbox]') ? (node.closest('label') ?? node) : node;
      const target = hit.getBoundingClientRect();
      const name = `${node.tagName} ${node.textContent?.trim().slice(0, 20) ?? ''}`;
      if (box.right > width + 1 || box.left < -1) return [`넘침 ${name}`];
      const small = Math.min(target.width, target.height) < 43.5;
      return node.matches('button, a[href], input') && small ? [`44px 미만 ${name}`] : [];
    });
  });
  expect.soft(problems, screen).toEqual([]);
  await expectOneLine(page, dialog, screen);
}

const newName = (): string =>
  `k${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`.slice(0, 20);

/** 열려 있는 로그인 시트에서 새 계정을 만든다. */
async function joinIn(page: Page, username: string): Promise<void> {
  const sign = page.getByRole('dialog', { name: '로그인' });
  await sign.getByRole('button', { name: '새 계정', exact: true }).click();
  await sign.getByLabel('아이디').fill(username);
  await sign.getByLabel('비밀번호', { exact: true }).fill(PASSWORD);
  await sign.getByLabel('비밀번호 확인', { exact: true }).fill(PASSWORD);
  await sign.getByRole('button', { name: '새 계정 만들기' }).click();
  const panel = page.getByRole('region', { name: '복구 코드' });
  await panel.getByRole('checkbox', { name: '보관했어요' }).check();
  await panel.getByRole('button', { name: '완료' }).click();
}

async function signUp(page: Page): Promise<string> {
  const username = newName();
  await page.goto('/');
  await page.getByRole('button', { name: '로그인', exact: true }).click();
  await joinIn(page, username);
  await expect(page.getByRole('button', { name: `내 계정 ${username}` })).toBeVisible();
  return username;
}

/** 열려 있는 로그인 시트에서 로그인한다. */
async function fillSignIn(page: Page, username: string): Promise<void> {
  const sign = page.getByRole('dialog', { name: '로그인' });
  await sign.getByLabel('아이디').fill(username);
  await sign.getByLabel('비밀번호', { exact: true }).fill(PASSWORD);
  await sign.getByRole('button', { name: '로그인하기' }).click();
}

async function signIn(page: Page, username: string): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: '로그인', exact: true }).click();
  await fillSignIn(page, username);
  await expect(page.getByRole('button', { name: `내 계정 ${username}` })).toBeVisible();
}

/** 홈에서 계정 시트를 열고 '내 설정'의 항목을 연다. */
async function openMine(page: Page, username: string, item: string): Promise<Locator> {
  await page.getByRole('button', { name: `내 계정 ${username}` }).click();
  await page.getByRole('button', { name: item, exact: true }).click();
  return page.getByRole('dialog', { name: item });
}

const close = (dialog: Locator): Promise<void> =>
  dialog.getByRole('button', { name: '닫기', exact: true }).click();

async function saveKey(keys: Locator): Promise<void> {
  await keys.getByLabel('Google API 키', { exact: true }).fill(OWN);
  await keys.getByRole('button', { name: '키 저장' }).click();
  await expect(keys.getByRole('region', { name: '등록된 키' })).toContainText(MASKED);
}

/** 영수증 인식 요청에 실린 [내 키, 사용 코드]. */
async function watchScans(page: Page, path: string): Promise<(string | undefined)[][]> {
  const sent: (string | undefined)[][] = [];
  await page.route(path, async (route) => {
    const headers = route.request().headers();
    sent.push([headers['x-gemini-api-key'], headers['x-ocr-passcode']]);
    await route.fulfill({ json: { draft: DRAFT } });
  });
  return sent;
}

const receipt = async (page: Page) => ({
  name: 'r.png',
  mimeType: 'image/png',
  buffer: await page.screenshot(),
});

test('방: 로그인하지 않으면 로그인 시트를 거쳐 키를 등록하고, 로그아웃하면 바로 없어진다', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await createRoom(page);
  const roomUrl = page.url();
  await page.route(/\/api\/rooms\/[\w-]+$/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    const on = { ocr_enabled: true, voice_enabled: true, ocr_requires_code: true };
    return route.fulfill({ response, json: { ...((await response.json()) as object), ...on } });
  });
  const sent = await watchScans(page, '**/receipt-ocr');
  await page.reload();
  await page.getByRole('button', { name: '지출 추가' }).click();
  const sheet = page.getByRole('dialog', { name: '지출 추가' });
  const title = sheet.getByRole('textbox', { name: '내용' });
  await title.fill('적던 내용');
  await sheet.getByRole('button', { name: '영수증 촬영' }).click();

  const ask = page.getByRole('dialog', { name: CODE_SHEET });
  await expect(ask.getByRole('textbox')).toHaveCount(1);
  await expect(ask).not.toContainText('aistudio');
  await expect(ask.getByRole('button', { name: REGISTER })).toHaveCount(0);
  await checkLayout(page, ask, '사용 코드 시트 · 로그인 전');
  await ask.getByRole('button', { name: SIGN_IN_FIRST }).click();

  // 뒤로가기는 로그인 시트만 닫고, 키를 넣는 칸은 어디에도 없다.
  const login = page.getByRole('dialog', { name: '로그인' });
  await expect(login).toBeVisible();
  await expect(page.getByLabel('Google API 키', { exact: true })).toHaveCount(0);
  await checkLayout(page, login, '로그인 시트');
  await page.goBack();
  await expect(login).toBeHidden();
  await expect(ask).toBeVisible();
  expect(await storageDump(page)).not.toContain('gemini');

  await ask.getByRole('button', { name: SIGN_IN_FIRST }).click();
  const username = newName();
  await joinIn(page, username);
  const keys = page.getByRole('dialog', { name: KEY_SHEET });
  await expect(keys).toContainText('계정에 암호화해 저장해요.');
  await expect(keys).not.toContainText('이 기기의 브라우저에 저장');
  await expect(keys).toContainText('무료로 Google API 키 발급받는 법 (카드 등록 불필요)');
  await expect(keys.getByRole('listitem')).toHaveCount(3);
  await expect(keys.getByRole('link', { name: 'Google AI Studio 열기' })).toHaveAttribute(
    'href',
    'https://aistudio.google.com/apikey',
  );
  await checkLayout(page, keys, '입력 설정 · 등록 전');
  await saveKey(keys);
  await expect(keys).not.toContainText(OWN);
  expect(await storageDump(page)).not.toContain(OWN);
  await checkLayout(page, keys, '입력 설정 · 등록 뒤');
  await close(keys);
  await expect(keys).toBeHidden();
  await expect(ask).toBeHidden();
  await expect(sheet).toBeVisible();
  await expect(title).toHaveValue('적던 내용');

  const photo = await receipt(page);
  const chooser = page.waitForEvent('filechooser');
  await sheet.getByRole('button', { name: '영수증 촬영' }).click();
  await (await chooser).setFiles(photo);
  await expect(sheet.getByRole('textbox', { name: '금액', exact: true })).toHaveValue('45,000');
  expect(sent).toEqual([[OWN, undefined]]);
  await expect(sheet).not.toContainText('내 API 키');
  await checkLayout(page, sheet, '지출 추가 · 내 키 사용 중');
  await close(sheet);
  await expect(sheet).toBeHidden();

  await page.goto('/');
  await page.getByRole('button', { name: `내 계정 ${username}` }).click();
  await page
    .getByRole('dialog', { name: username })
    .getByRole('button', { name: '로그아웃', exact: true })
    .click();
  await expect(page.getByRole('button', { name: '로그인', exact: true })).toBeVisible();
  expect(await storageDump(page)).not.toContain(OWN);
  await page.goto(roomUrl);
  await page.getByRole('button', { name: '지출 추가' }).click();
  // 새로고침 없이 돌아와도 키가 남지 않아 다시 사용 코드를 묻는다.
  await sheet.getByRole('button', { name: '영수증 촬영' }).click();
  await expect(ask.getByRole('button', { name: SIGN_IN_FIRST })).toBeVisible();
  expect(sent).toHaveLength(1);
  expect(errors).toEqual([]);
});

test('비로그인: 예전에 이 기기에 적어 둔 키는 지우고 쓰지 않는다', async ({ page }) => {
  await page.goto('/');
  await page.evaluate((key) => {
    localStorage.setItem('dutchday:gemini-key:v1', JSON.stringify(key));
  }, OWN);
  await page.reload();
  // 상태 조회는 모킹하지 않는다. 로컬 서버에는 GEMINI_API_KEY 가 없다.
  await openQuick(page);
  await expect(page.getByRole('button', { name: '사진 선택' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '말로 적기' })).toHaveCount(0);
  expect(await storageDump(page)).not.toContain(OWN);
});

test('빠른 정산: 로그인하면 키가 없는 서버에서도 쓰고, 지우는 곳은 내 설정 하나다', async ({
  page,
}) => {
  const username = await signUp(page);
  const keys = await openMine(page, username, KEY_SHEET);
  await saveKey(keys);
  await close(keys);
  await close(page.getByRole('dialog', { name: username }));
  const message = '등록한 Google API 키가 올바르지 않거나 권한이 없어요. 키를 확인해 주세요.';
  await page.route('**/api/ocr/scan', (route) =>
    route.fulfill({ status: 403, json: { error: { code: 'GEMINI_KEY_INVALID', message } } }),
  );
  await openQuick(page);
  const photo = await receipt(page);
  await expect(page.getByRole('button', { name: '말로 적기' })).toBeVisible();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '사진 선택' }).click();
  await (await chooser).setFiles(photo);
  await expect(page.getByRole('alert')).toHaveText(message);
  await expect(page.getByText('내 API 키로 인식')).toHaveCount(0);
  await expectCleanLayout(page, '빠른 정산 · 틀린 내 키');

  await page.goto('/');
  const again = await openMine(page, username, KEY_SHEET);
  await again.getByRole('button', { name: '키 삭제' }).click();
  await confirmIn(again, '삭제');
  await expect(again.getByRole('region', { name: '등록된 키' })).toHaveCount(0);
  await page.goto('/#/quick');
  await expect(page.getByRole('button', { name: '사진 선택' })).toHaveCount(0);
});

test('말로 적기에서도 로그인 시트를 거쳐 이어지고, 있는 계정의 키를 바로 쓴다', async ({
  page,
  browser,
}) => {
  const username = await signUp(page);
  const keys = await openMine(page, username, KEY_SHEET);
  await saveKey(keys);

  const [context, other] = await newPhone(browser);
  await quickStatus(other, true);
  await openQuick(other);
  await other.getByRole('button', { name: '말로 적기' }).click();
  const ask = other.getByRole('dialog', { name: '말로 적기 (시범 기능)' });
  await ask.getByRole('button', { name: SIGN_IN_FIRST }).click();
  await fillSignIn(other, username);
  const otherKeys = other.getByRole('dialog', { name: KEY_SHEET });
  await expect(otherKeys).toContainText(MASKED);
  await close(otherKeys);
  await expect(ask).toBeHidden();
  await expect(other.getByRole('button', { name: '말로 적기' })).toBeVisible();
  expect(await storageDump(other)).not.toContain(OWN);
  await context.close();
});

test('계정: 내 키와 새 방 기본 설정이 다른 기기로 이어지고, 이 기기를 지우면 사라진다', async ({
  page,
  browser,
}) => {
  const errors = watchErrors(page);
  const username = await signUp(page);
  const defaults = await openMine(page, username, '새 방 기본 설정');
  await expect(defaults).toContainText(
    '계정에 암호화해 저장해요. 다른 기기에서도 그대로 이어져요.',
  );
  await defaults.getByLabel('내 기본 이름').fill('김지영');
  await defaults.getByRole('button', { name: '100원', exact: true }).click();
  await defaults.getByRole('button', { name: '내림', exact: true }).click();
  await defaults.getByRole('switch', { name: /^송금 횟수 줄이기/ }).click();
  await defaults.getByRole('switch', { name: /^참여자 지출 총무 승인/ }).click();
  await defaults.getByRole('switch', { name: /^같은 금액 묶어 보기/ }).click();
  await checkLayout(page, defaults, '새 방 기본 설정');
  await close(defaults);
  const mine = page.getByRole('dialog', { name: username });
  await mine.getByRole('button', { name: KEY_SHEET }).click();
  const keys = page.getByRole('dialog', { name: KEY_SHEET });
  await expect(keys).toContainText('다른 기기에서도 그대로 이어져요.');
  await keys.getByLabel('Google API 키', { exact: true }).fill(OWN);
  await keys.getByRole('button', { name: '키 저장' }).click();
  await expect(keys).toContainText(MASKED);
  await checkLayout(page, keys, '내 설정 · 입력 설정');
  await close(keys);
  await checkLayout(page, mine, '계정 시트');
  await mine.getByRole('button', { name: '동기화', exact: true }).click();
  await expect(mine.getByRole('status')).not.toContainText(/동기화 중|아직/);
  // 로그인한 동안 키는 이 기기에 적지 않는다.
  expect(await storageDump(page)).not.toContain(OWN);

  const [context, other] = await newPhone(browser);
  await signIn(other, username);
  const same = await openMine(other, username, '새 방 기본 설정');
  await expect(same.getByLabel('내 기본 이름')).toHaveValue('김지영');
  for (const name of ['100원', '내림']) {
    await expect(same.getByRole('button', { name, exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  }
  for (const name of [/^송금 횟수 줄이기/, /^참여자 지출 총무 승인/]) {
    await expect(same.getByRole('switch', { name })).toBeChecked();
  }
  await expect(same.getByRole('switch', { name: /^같은 금액 묶어 보기/ })).not.toBeChecked();
  await close(same);
  await other.getByRole('button', { name: KEY_SHEET }).click();
  const otherKeys = other.getByRole('dialog', { name: KEY_SHEET });
  await expect(otherKeys).toContainText(MASKED);
  await otherKeys.getByRole('button', { name: '키 삭제' }).click();
  await confirmIn(otherKeys, '삭제');
  await expect(otherKeys).not.toContainText(MASKED);
  await context.close();

  await page.reload();
  await page.getByRole('button', { name: `내 계정 ${username}` }).click();
  await mine.getByRole('button', { name: '동기화', exact: true }).click();
  await expect(mine.getByRole('status')).not.toContainText(/동기화 중|아직/);
  await mine.getByRole('button', { name: KEY_SHEET }).click();
  await expect(keys).not.toContainText(MASKED);
  await close(keys);
  await mine.getByRole('button', { name: '로그아웃하고 이 기기 데이터 지우기' }).click();
  await confirmIn(mine, '로그아웃하고 지우기');
  await expect(page.getByRole('button', { name: '로그인', exact: true })).toBeVisible();
  expect(await storageDump(page)).not.toContain('김지영');
  expect(errors).toEqual([]);
});
