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
const KEY_SHEET = 'AI 인식 · 내 API 키';
const REGISTER = '사용 코드가 없나요? 내 Gemini API 키 등록하기';
const MANAGE = '내 API 키로 인식하고 있어요 · 관리';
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
      const name = `${node.tagName} ${node.textContent?.trim().slice(0, 20) ?? ''}`;
      if (box.right > width + 1 || box.left < -1) return [`넘침 ${name}`];
      const small = Math.min(box.width, box.height) < 43.5;
      return node.matches('button, a[href], input') && small ? [`44px 미만 ${name}`] : [];
    });
  });
  expect.soft(problems, screen).toEqual([]);
  await expectOneLine(page, dialog, screen);
}

async function signUp(page: Page): Promise<string> {
  const username = `k${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`.slice(0, 20);
  await page.goto('/');
  await page.getByRole('button', { name: '로그인', exact: true }).click();
  const sign = page.getByRole('dialog', { name: '로그인' });
  await sign.getByRole('button', { name: '새 계정', exact: true }).click();
  await sign.getByLabel('아이디').fill(username);
  await sign.getByLabel('비밀번호', { exact: true }).fill(PASSWORD);
  await sign.getByLabel('비밀번호 확인', { exact: true }).fill(PASSWORD);
  await sign.getByRole('button', { name: '새 계정 만들기' }).click();
  const panel = page.getByRole('region', { name: '복구 코드' });
  await panel.getByRole('checkbox', { name: '보관했어요' }).check();
  await panel.getByRole('button', { name: '완료' }).click();
  return username;
}

async function signIn(page: Page, username: string): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: '로그인', exact: true }).click();
  const sign = page.getByRole('dialog', { name: '로그인' });
  await sign.getByLabel('아이디').fill(username);
  await sign.getByLabel('비밀번호', { exact: true }).fill(PASSWORD);
  await sign.getByRole('button', { name: '로그인하기' }).click();
  await expect(page.getByRole('button', { name: `내 계정 ${username}` })).toBeVisible();
}

async function openMine(page: Page, username: string, item: string): Promise<Locator> {
  await page.getByRole('button', { name: `내 계정 ${username}` }).click();
  await page.getByRole('button', { name: item, exact: true }).click();
  return page.getByRole('dialog', { name: item });
}

const close = (dialog: Locator): Promise<void> =>
  dialog.getByRole('button', { name: '닫기', exact: true }).click();

test('방: 사용 코드 시트의 버튼으로 내 키를 등록하고 지출 입력으로 돌아와 코드 없이 인식한다', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await createRoom(page);
  await page.route(/\/api\/rooms\/[\w-]+$/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    const on = { ocr_enabled: true, voice_enabled: true, ocr_requires_code: true };
    return route.fulfill({ response, json: { ...((await response.json()) as object), ...on } });
  });
  const sent: (string | undefined)[][] = [];
  await page.route('**/receipt-ocr', async (route) => {
    const headers = route.request().headers();
    sent.push([headers['x-gemini-api-key'], headers['x-ocr-passcode']]);
    await route.fulfill({ json: { draft: DRAFT } });
  });
  const photo = { name: 'r.png', mimeType: 'image/png', buffer: await page.screenshot() };
  await page.reload();
  await page.getByRole('button', { name: '지출 추가' }).click();
  const sheet = page.getByRole('dialog', { name: '지출 추가' });
  const title = sheet.getByRole('textbox', { name: '내용' });
  await title.fill('적던 내용');
  await sheet.getByRole('button', { name: '영수증 촬영' }).click();

  const ask = page.getByRole('dialog', { name: '영수증 자동 인식 (시범 기능)' });
  await expect(ask.getByRole('textbox')).toHaveCount(1);
  await expect(ask).not.toContainText('aistudio');
  await checkLayout(page, ask, '사용 코드 시트');
  await ask.getByRole('button', { name: REGISTER }).click();

  const keys = page.getByRole('dialog', { name: KEY_SHEET });
  await expect(keys).toContainText('이 기기의 브라우저에 저장해요.');
  await expect(keys).toContainText('무료로 Gemini API 키 발급받는 법 (카드 등록 불필요)');
  await expect(keys.getByRole('listitem')).toHaveCount(3);
  await expect(keys.getByRole('link', { name: 'Google AI Studio 열기' })).toHaveAttribute(
    'href',
    'https://aistudio.google.com/apikey',
  );
  await checkLayout(page, keys, '내 API 키 · 등록 전');

  // 뒤로가기는 맨 위 시트만 닫고 사용 코드 시트로 돌아온다.
  await page.goBack();
  await expect(keys).toBeHidden();
  await expect(ask).toBeVisible();
  await ask.getByRole('button', { name: REGISTER }).click();

  await keys.getByLabel('Gemini API 키', { exact: true }).fill(OWN);
  await keys.getByRole('button', { name: '키 저장' }).click();
  await expect(keys.getByRole('region', { name: '등록된 키' })).toContainText(MASKED);
  await expect(keys).not.toContainText(OWN);
  await checkLayout(page, keys, '내 API 키 · 등록 뒤');
  await close(keys);
  await expect(keys).toBeHidden();
  await expect(ask).toBeHidden();
  await expect(sheet).toBeVisible();
  await expect(title).toHaveValue('적던 내용');

  const chooser = page.waitForEvent('filechooser');
  await sheet.getByRole('button', { name: '영수증 촬영' }).click();
  await (await chooser).setFiles(photo);
  await expect(sheet.getByRole('textbox', { name: '금액', exact: true })).toHaveValue('45,000');
  expect(sent).toEqual([[OWN, undefined]]);
  await checkLayout(page, sheet, '지출 추가 · 내 키 사용 중');

  await sheet.getByRole('button', { name: MANAGE }).click();
  await keys.getByRole('button', { name: '키 삭제' }).click();
  await confirmIn(keys, '삭제');
  await expect(keys.getByRole('region', { name: '등록된 키' })).toHaveCount(0);
  await close(keys);
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('button', { name: MANAGE })).toHaveCount(0);
  expect(await storageDump(page)).not.toContain(OWN);
  // 지우면 다시 사용 코드를 묻는다.
  await sheet.getByRole('button', { name: '영수증 촬영' }).click();
  await expect(ask).toBeVisible();
  expect(errors).toEqual([]);
});

test('빠른 정산: 키가 없는 서버에서도 내 키가 있으면 버튼이 나오고, 틀린 키는 알려 준다', async ({
  page,
}) => {
  await page.goto('/');
  await page.evaluate((key) => {
    localStorage.setItem('dutchday:gemini-key:v1', JSON.stringify(key));
  }, OWN);
  await page.reload();
  const message = '등록한 Gemini API 키가 올바르지 않거나 권한이 없어요. 키를 확인해 주세요.';
  await page.route('**/api/ocr/scan', (route) =>
    route.fulfill({ status: 403, json: { error: { code: 'GEMINI_KEY_INVALID', message } } }),
  );
  // 상태 조회는 모킹하지 않는다. 로컬 서버에는 GEMINI_API_KEY 가 없다.
  await openQuick(page);
  const photo = { name: 'r.png', mimeType: 'image/png', buffer: await page.screenshot() };
  await expect(page.getByRole('button', { name: '말로 적기' })).toBeVisible();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '사진 선택' }).click();
  await (await chooser).setFiles(photo);
  await expect(page.getByRole('alert')).toHaveText(message);
  await expectCleanLayout(page, '빠른 정산 · 틀린 내 키');
  await page.getByRole('button', { name: MANAGE }).click();
  const keys = page.getByRole('dialog', { name: KEY_SHEET });
  await keys.getByRole('button', { name: '키 삭제' }).click();
  await confirmIn(keys, '삭제');
  await expect(page.getByRole('button', { name: '사진 선택' })).toHaveCount(0);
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
  await checkLayout(page, defaults, '새 방 기본 설정');
  await close(defaults);
  const mine = page.getByRole('dialog', { name: username });
  await mine.getByRole('button', { name: KEY_SHEET }).click();
  const keys = page.getByRole('dialog', { name: KEY_SHEET });
  await expect(keys).toContainText('다른 기기에서도 그대로 이어져요.');
  await keys.getByLabel('Gemini API 키', { exact: true }).fill(OWN);
  await keys.getByRole('button', { name: '키 저장' }).click();
  await expect(keys).toContainText(MASKED);
  await checkLayout(page, keys, '내 설정 · 내 API 키');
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

test('사용 코드가 필요한 말로 적기에서도 같은 시트로 이어진다', async ({ page }) => {
  await quickStatus(page, true);
  await openQuick(page);
  await page.getByRole('button', { name: '말로 적기' }).click();
  const ask = page.getByRole('dialog', { name: '말로 적기 (시범 기능)' });
  await ask.getByRole('button', { name: REGISTER }).click();
  const keys = page.getByRole('dialog', { name: KEY_SHEET });
  await keys.getByLabel('Gemini API 키', { exact: true }).fill(OWN);
  await keys.getByLabel('Gemini API 키', { exact: true }).press('Enter');
  await expect(keys).toContainText(MASKED);
  await close(keys);
  await expect(ask).toBeHidden();
  await expect(page.getByRole('button', { name: MANAGE })).toBeVisible();
});
