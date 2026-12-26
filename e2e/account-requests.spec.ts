/** 참여자의 계좌 등록·변경 요청과 총무의 승인. */
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import {
  comeBack,
  confirmIn,
  createRoom,
  expectCleanLayout,
  FAKE_ACCOUNT,
  inviteLink,
  joinRoom,
  lockRoom,
  manageMember,
  newPhone,
  openSettings,
  PAY_LINK,
  sheetsSettled,
  storageDump,
  VERSION_HEADER,
  watchErrors,
} from './helpers';
import type { Room } from './helpers';

const LINK = 'https://qr.kakaopay.com/TestLink0001';
const NOTE = '이 기기에서만 취소할 수 있어요. 안 되면 총무에게 거절을 부탁하세요.';

const rowOf = (scope: Page | Locator, name: string) =>
  scope.getByRole('listitem', { name, exact: true });
const requestSheet = (page: Page) => page.getByRole('dialog', { name: /^계좌 (등록|변경) 요청$/ });
const overflow = (page: Page) => page.evaluate(() => document.body.style.overflow);
const sheetDepth = (page: Page) =>
  expect.poll(() =>
    page.evaluate(
      () => (window.history.state as { dutchdaySheet?: number } | null)?.dutchdaySheet ?? 0,
    ),
  );

async function closeSettings(page: Page): Promise<void> {
  const settings = page.getByRole('dialog', { name: '설정' });
  // 알림이 몇 초 동안 닫기 버튼 위에 떠 있어 Escape 로 닫는다.
  await expect(settings.getByRole('alertdialog')).toHaveCount(0);
  await settings.press('Escape');
  await expect(settings).toBeHidden();
  await sheetsSettled(page);
}

async function fillAccount(form: Locator): Promise<void> {
  await form.getByLabel('은행', { exact: true }).selectOption('신한');
  await form.getByLabel('계좌번호', { exact: true }).fill(FAKE_ACCOUNT);
  await form.getByLabel('예금주').fill('김민수');
  await form.getByLabel(/카카오페이 송금 링크/).fill(PAY_LINK);
}

/** 로그인하지 않은 사람은 자기가 총무인 방에서 이 기기에 계좌를 저장해 둔다. */
async function saveOnDevice(page: Page): Promise<void> {
  await createRoom(page, ['민수']);
  const row = await manageMember(await openSettings(page), '민수');
  await row.getByRole('button', { name: '계좌 · 카카오페이 등록' }).click();
  await fillAccount(row);
  await row.getByRole('checkbox', { name: '이 기기에 계좌 저장하기' }).check();
  await row.getByRole('button', { name: '계좌 저장' }).click();
  await expect(row).toContainText('신한');
  await closeSettings(page);
}

/** 계정을 만들어 내 설정에 계좌를 저장한다. */
async function saveInAccount(page: Page, username: string): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: '로그인', exact: true }).click();
  const sign = page.getByRole('dialog', { name: '로그인' });
  await sign.getByRole('button', { name: '새 계정', exact: true }).click();
  await sign.getByLabel('아이디').fill(username);
  await sign.getByLabel('비밀번호', { exact: true }).fill('e2e-password');
  await sign.getByLabel('비밀번호 확인', { exact: true }).fill('e2e-password');
  await sign.getByRole('button', { name: '새 계정 만들기' }).click();
  const code = page.getByRole('region', { name: '복구 코드' });
  await code.getByRole('checkbox', { name: '보관했어요' }).check();
  await code.getByRole('button', { name: '완료' }).click();
  await page.getByRole('button', { name: `내 계정 ${username}` }).click();
  await page.getByRole('button', { name: '내 계좌 · 카카오페이' }).click();
  const accounts = page.getByRole('dialog', { name: '내 계좌 · 카카오페이' });
  await fillAccount(accounts);
  await accounts.getByRole('button', { name: '계좌 저장' }).click();
  await expect(accounts.getByRole('list', { name: '저장한 계좌' })).toBeVisible();
  await accounts.getByRole('button', { name: '닫기', exact: true }).click();
  await expect(accounts).toBeHidden();
  await page
    .getByRole('dialog', { name: username })
    .getByRole('button', { name: '닫기', exact: true })
    .click();
  await sheetsSettled(page);
}

/** 설정을 열어 내 줄의 요청 시트를 연다. */
async function openRequest(page: Page, name: string): Promise<Locator> {
  const settings = await openSettings(page);
  await rowOf(settings, name)
    .getByRole('button', { name: /^계좌 (등록|변경) 요청$/ })
    .click();
  await expect(requestSheet(page)).toBeVisible();
  return requestSheet(page);
}

async function sendLink(page: Page, name: string, link: string): Promise<void> {
  const sheet = await openRequest(page, name);
  await sheet.getByLabel(/카카오페이 송금 링크/).fill(link);
  await sheet.getByRole('button', { name: '총무에게 요청 보내기' }).click();
  await expect(sheet).toBeHidden();
}

const originals = (page: Page, room: Room, headers: Record<string, string>) =>
  page.request.get(`/api/rooms/${room.roomId}/account-requests`, {
    headers: { ...VERSION_HEADER, ...headers },
  });

test('저장한 계좌를 한 번 눌러 요청하고, 취소한 뒤 다시 보내 총무가 원문을 보고 승인한다', async ({
  page,
  browser,
}) => {
  const errors = watchErrors(page);
  const room = await createRoom(page);
  const [context, guest] = await newPhone(browser);
  const guestErrors = watchErrors(guest);
  await saveOnDevice(guest);
  await joinRoom(guest, room, '민수');

  const sheet = await openRequest(guest, '민수');
  await expect(sheet).toHaveAccessibleName('계좌 등록 요청');
  await sheet
    .getByRole('list', { name: '저장한 계좌' })
    .getByRole('button', { name: /불러오기/ })
    .click();
  // 폼만 채운다. 보내기는 직접 누른다.
  await expect(sheet.getByLabel('은행')).toHaveValue('신한');
  await expect(sheet.getByLabel('계좌번호', { exact: true })).toHaveValue(FAKE_ACCOUNT);
  await expect(sheet.getByLabel('예금주')).toHaveValue('김민수');
  await expect(sheet.getByLabel(/카카오페이 송금 링크/)).toHaveValue(PAY_LINK);
  expect((await originals(guest, room, { 'X-Invite-Key': room.inviteKey })).status()).toBe(403);
  // 은행 앱에 다녀와 방을 새로 읽어도 적던 내용이 남는다.
  const reread = guest.waitForResponse((reply) => reply.url().endsWith(`/rooms/${room.roomId}`));
  await comeBack(guest);
  await reread;
  await expect(sheet.getByLabel('계좌번호', { exact: true })).toHaveValue(FAKE_ACCOUNT);
  await sheet.getByRole('button', { name: '총무에게 요청 보내기' }).click();
  await expect(sheet).toBeHidden();

  const mine = rowOf(guest.getByRole('dialog', { name: '설정' }), '민수');
  await expect(mine.getByText('승인 대기')).toBeVisible();
  await expect(mine.getByText(NOTE)).toBeVisible();
  await expect(mine).toContainText('신한');
  await expect(mine).not.toContainText(FAKE_ACCOUNT);
  await mine.getByRole('button', { name: '요청 취소', exact: true }).click();
  await confirmIn(mine, '요청 취소하기');
  await expect(mine.getByText('승인 대기')).toHaveCount(0);
  await expect(mine.getByRole('button', { name: '계좌 등록 요청' })).toBeVisible();
  await closeSettings(guest);

  const again = await openRequest(guest, '민수');
  await again.getByRole('button', { name: /불러오기/ }).click();
  await again.getByRole('button', { name: '총무에게 요청 보내기' }).click();
  await expect(again).toBeHidden();

  // 다른 참여자에게는 요청이 보이지 않는다.
  const [thirdContext, third] = await newPhone(browser);
  await joinRoom(third, room, '수진');
  await expect(rowOf(await openSettings(third), '민수')).not.toContainText('승인 대기');
  await thirdContext.close();

  await comeBack(page);
  await expect(page.getByText('계좌 요청 1건이 승인을 기다려요.')).toBeVisible();
  await page.getByRole('button', { name: '계좌 요청 확인하기' }).click();
  const settings = page.getByRole('dialog', { name: '설정' });
  const row = rowOf(settings, '민수');
  // 확인하기로 열면 참여자와 계좌부터 보인다.
  await expect(settings.getByRole('heading', { name: '참여자와 계좌' })).toBeInViewport();
  const next = row.getByRole('region', { name: '새로 요청한 계좌' });
  await expect(row.getByRole('region', { name: '지금 계좌' })).toContainText(
    '등록된 계좌가 없어요',
  );
  await expect(next).toContainText(FAKE_ACCOUNT);
  await expect(next).toContainText(PAY_LINK);
  await expect(next.getByText('변경', { exact: true })).toHaveCount(4);
  await expect(row).toContainText(
    '초대 링크를 가진 누구나 보낼 수 있어요. 본인에게 확인해 주세요.',
  );
  await row.getByRole('button', { name: '승인', exact: true }).click();
  await expect(row.getByRole('alertdialog')).toContainText(/민수.*0000/);
  await confirmIn(row, '승인하기');
  await expect(row.getByRole('button', { name: '승인', exact: true })).toHaveCount(0);
  await expect(row).toContainText('신한');
  await expect(row).toContainText('카카오페이');
  await closeSettings(page);
  await expect(page.getByText(/^계좌 요청 \d+건/)).toHaveCount(0);
  // 원문은 기기에 남지 않는다.
  expect(await storageDump(page)).not.toContain(FAKE_ACCOUNT);

  await comeBack(guest);
  await expect(mine.getByRole('button', { name: '계좌 변경 요청' })).toBeVisible();
  await expect(mine).toContainText('신한');
  expect([...errors, ...guestErrors]).toEqual([]);
  await context.close();
});

test('확정한 방에서도 요청할 수 있고, 일부만 보내거나 거절해도 나머지 계좌는 그대로다', async ({
  page,
  browser,
}) => {
  const room = await createRoom(page);
  await lockRoom(page);
  const [context, guest] = await newPhone(browser);
  await joinRoom(guest, room, '민수');
  await sendLink(guest, '민수', PAY_LINK);
  await closeSettings(guest);

  await comeBack(page);
  await page.getByRole('button', { name: '계좌 요청 확인하기' }).click();
  const row = rowOf(page.getByRole('dialog', { name: '설정' }), '민수');
  await expect(row).toContainText('카카오페이 링크만 요청했어요. 나머지는 그대로예요.');
  await row.getByRole('button', { name: '승인', exact: true }).click();
  await confirmIn(row, '승인하기');
  await expect(row.getByRole('button', { name: '거절' })).toHaveCount(0);
  await expect(row).toContainText('카카오페이');

  await comeBack(guest);
  await sendLink(guest, '민수', LINK);
  await comeBack(page);
  await expect(row.getByRole('region', { name: '지금 계좌' })).toContainText(PAY_LINK);
  await expect(row.getByRole('region', { name: '새로 요청한 계좌' })).toContainText(LINK);
  await row.getByRole('button', { name: '거절', exact: true }).click();
  await confirmIn(row, '거절하기');
  await expect(row.getByRole('region', { name: '새로 요청한 계좌' })).toHaveCount(0);

  await expect(row).toContainText('카카오페이');
  const left = await originals(page, room, { 'X-Host-Key': room.hostKey });
  expect(((await left.json()) as { requests: unknown[] }).requests).toEqual([]);
  await context.close();
});

test('요청 시트는 설정 위에 겹치고, 뒤로가기 한 번에 하나씩 닫히며 스크롤 잠금이 풀린다', async ({
  page,
  browser,
}) => {
  const room = await createRoom(page);
  const [context, guest] = await newPhone(browser);
  await joinRoom(guest, room, '민수');
  const url = guest.url();
  await openRequest(guest, '민수');
  await sheetDepth(guest).toBe(2);
  expect(await overflow(guest)).toBe('hidden');
  await guest.goBack();
  await expect(requestSheet(guest)).toBeHidden();
  await expect(guest.getByRole('dialog', { name: '설정' })).toBeVisible();
  await sheetDepth(guest).toBe(1);
  expect(await overflow(guest)).toBe('hidden');
  await guest.goBack();
  await expect(guest.getByRole('dialog')).toHaveCount(0);
  await sheetDepth(guest).toBe(0);
  expect(await overflow(guest)).toBe('');
  expect(guest.url()).toBe(url);
  await expect(guest.getByRole('tablist')).toBeVisible();
  await context.close();
});

test('이름을 고르지 않았으면 고르기로 이끌고, 옛 서버에는 기능을 숨긴다', async ({
  page,
  browser,
}) => {
  const room = await createRoom(page);
  const [context, guest] = await newPhone(browser);
  await guest.goto(inviteLink(room));
  const picker = guest.getByRole('dialog', { name: '내 이름을 골라 주세요' });
  await picker.getByRole('button', { name: '건너뛰기' }).click();
  await sheetsSettled(guest);
  const settings = await openSettings(guest);
  await expect(settings.getByRole('button', { name: /계좌 (등록|변경) 요청/ })).toHaveCount(0);
  await settings.getByRole('button', { name: '내 이름 고르기' }).click();
  await picker.getByRole('button', { name: '민수' }).click();
  await expect(picker).toBeHidden();
  await sheetsSettled(guest);
  await openSettings(guest);
  await expect(settings.getByRole('button', { name: '계좌 등록 요청' })).toBeVisible();
  await closeSettings(guest);

  await guest.route(/\/api\/rooms\/[\w-]+$/, async (route) => {
    const response = await route.fetch();
    const json = (await response.json()) as Record<string, unknown>;
    delete json.account_requests;
    return route.fulfill({ response, json });
  });
  await guest.reload();
  await expect(guest.getByRole('tablist')).toBeVisible();
  await openSettings(guest);
  await expect(rowOf(settings, '민수')).toBeVisible();
  await expect(settings.getByRole('button', { name: /계좌 (등록|변경) 요청/ })).toHaveCount(0);
  await context.close();
});

test('390px: 로그인한 계정의 계좌를 불러와 요청하고, 넘치거나 작은 버튼이 없다', async ({
  browser,
}) => {
  const small = { viewport: { width: 390, height: 844 } };
  const context = await browser.newContext(small);
  const page = await context.newPage();
  const long = '이름이아주긴참여자열두자';
  const room = await createRoom(page, ['지영', long]);
  const guestContext = await browser.newContext(small);
  const guest = await guestContext.newPage();
  await saveInAccount(guest, `req${Date.now().toString(36)}`);
  await joinRoom(guest, room, long);
  const sheet = await openRequest(guest, long);
  // expectCleanLayout 은 첫 시트(뒤의 설정)를 재므로 위에 겹친 시트는 따로 잰다.
  const load = sheet.getByRole('button', { name: /불러오기/ });
  const box = await load.boundingBox();
  expect(box?.width).toBeGreaterThan(300);
  expect(box?.height).toBeGreaterThanOrEqual(44);
  expect(
    await sheet.locator('.overflow-y-auto').evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBe(0);
  await load.click();
  await sheet.getByRole('button', { name: '총무에게 요청 보내기' }).click();
  await expect(sheet).toBeHidden();
  await expectCleanLayout(guest, '참여자의 승인 대기');

  await comeBack(page);
  await expect(page.getByRole('button', { name: '계좌 요청 확인하기' })).toBeVisible();
  await expectCleanLayout(page, '총무의 방');
  await page.getByRole('button', { name: '계좌 요청 확인하기' }).click();
  const row = rowOf(page.getByRole('dialog', { name: '설정' }), long);
  await expect(row.getByRole('region', { name: '새로 요청한 계좌' })).toBeVisible();
  await expectCleanLayout(page, '총무의 비교');
  await row.getByRole('button', { name: '승인', exact: true }).click();
  await expectCleanLayout(page, '승인 물음');
  await guestContext.close();
  await context.close();
});
