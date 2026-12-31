/** 선택형 로그인: 새 계정, 합치기, 복구 코드, 여러 기기, 저장한 계좌, 로그아웃, 계정 삭제. */
import { expect, test } from '@playwright/test';
import type { Browser, BrowserContext, Locator, Page } from '@playwright/test';
import {
  addExpense,
  allowClipboard,
  confirmIn,
  copied,
  createRoom,
  expectCleanLayout,
  expenseRow,
  FAKE_ACCOUNT,
  openSettings,
  sheetsSettled,
  PAY_LINK,
  storageDump,
  storedRoom,
  VERSION_HEADER,
  watchErrors,
  manageMember,
} from './helpers';

const PASSWORD = 'e2e-password';
const NEW_PASSWORD = 'e2e-password-2';
const MERGE = '이 기기 기록을 계정에 함께 저장';
let sequence = 0;
const newName = (): string => `e2e${Date.now().toString(36)}${(sequence += 1)}`;

const open = async (browser: Browser): Promise<{ context: BrowserContext; page: Page }> => {
  const context = await browser.newContext();
  return { context, page: await context.newPage() };
};

const accountSheet = (page: Page): Locator => page.getByRole('dialog');
const roomLink = (page: Page): Locator => page.getByRole('link', { name: '제주 여행' });
const mine = (page: Page, username: string): Locator =>
  page.getByRole('button', { name: `내 계정 ${username}` });
const signedOut = (page: Page): Locator =>
  page.getByRole('button', { name: '로그인', exact: true });

async function openSignIn(page: Page): Promise<Locator> {
  await page.goto('/');
  await signedOut(page).click();
  return accountSheet(page);
}

/** 로그인 폼을 채워 보낸다. 합치기는 고른 때에만 켠다. */
async function enter(
  page: Page,
  username: string,
  { joining = false, merge = false, password = PASSWORD } = {},
): Promise<Locator> {
  const sheet = await openSignIn(page);
  if (joining) await sheet.getByRole('button', { name: '새 계정', exact: true }).click();
  await sheet.getByLabel('아이디').fill(username);
  await sheet.getByLabel('비밀번호', { exact: true }).fill(password);
  if (joining) await sheet.getByLabel('비밀번호 확인', { exact: true }).fill(password);
  if (merge) await sheet.getByRole('checkbox', { name: MERGE }).check();
  await sheet.getByRole('button', { name: joining ? '새 계정 만들기' : '로그인하기' }).click();
  return sheet;
}

/** 복구 코드를 읽고 보관했다고 확인한다. */
async function keepCode(sheet: Locator): Promise<string> {
  const panel = sheet.getByRole('region', { name: '복구 코드' });
  const code = (await panel.getByText(/^[0-9A-Z]{5}(-[0-9A-Z]+)+$/).textContent()) ?? '';
  await panel.getByRole('checkbox', { name: '보관했어요' }).check();
  await panel.getByRole('button', { name: '완료' }).click();
  return code;
}

async function join(page: Page, username: string, merge = false): Promise<string> {
  const code = await keepCode(await enter(page, username, { joining: true, merge }));
  await expect(accountSheet(page)).toHaveCount(0);
  await expect(mine(page, username)).toBeVisible();
  return code;
}

async function openAccountForm(page: Page, name: string): Promise<Locator> {
  const settings = await openSettings(page);
  const row = await manageMember(settings, name);
  await row.getByRole('button', { name: /^계좌 · 카카오페이 (등록|수정)$/ }).click();
  return row;
}

async function fillAccount(form: Locator, bank: string, link = ''): Promise<void> {
  await form.getByLabel('은행').selectOption(bank);
  await form.getByLabel('계좌번호', { exact: true }).fill(FAKE_ACCOUNT);
  await form.getByLabel('예금주').fill('김지영');
  await form.getByLabel('카카오페이 송금 링크 (선택)').fill(link);
}

test('합치기를 고르면 비로그인 방과 계좌를 다른 브라우저에서 총무로 이어 쓴다', async ({
  browser,
}) => {
  const phone = await open(browser);
  const errors = watchErrors(phone.page);
  const username = newName();
  await createRoom(phone.page);
  const form = await openAccountForm(phone.page, '지영');
  await fillAccount(form, '국민', PAY_LINK);
  await form.getByRole('checkbox', { name: '이 기기에 계좌 저장하기' }).check();
  await form.getByLabel('계좌 별칭 (선택)').fill('모임통장');
  await form.getByRole('button', { name: '계좌 저장' }).click();
  await expect(form.getByRole('button', { name: '계좌 · 카카오페이 수정' })).toBeVisible();
  expect(await storageDump(phone.page)).toContain(FAKE_ACCOUNT);

  await join(phone.page, username, true);
  const cookies = await phone.context.cookies();
  const session = cookies.find((cookie) => cookie.name.endsWith('dutchday_session'));
  expect(session).toMatchObject({ httpOnly: true, sameSite: 'Lax' });
  // 계정으로 옮긴 계좌는 이 기기에서 지워지고, 비밀번호와 세션도 남지 않는다.
  await expect.poll(() => storageDump(phone.page)).not.toContain(FAKE_ACCOUNT);
  const dump = await storageDump(phone.page);
  expect(dump).not.toContain(PASSWORD);
  expect(dump).not.toContain(session?.value);
  await mine(phone.page, username).click();
  await expect(accountSheet(phone.page).getByRole('status')).toHaveText(
    /^동기화 완료 · (오전|오후) \d{1,2}:\d{2}$/,
  );
  await accountSheet(phone.page).getByRole('button', { name: '동기화' }).click();
  await expect(accountSheet(phone.page).getByRole('status')).toHaveText(/^동기화 완료/);

  const laptop = await open(browser);
  await enter(laptop.page, username.toUpperCase());
  await expect(roomLink(laptop.page)).toBeVisible();
  await expect(laptop.page.getByRole('listitem').getByText('총무')).toBeVisible();
  await roomLink(laptop.page).click();
  const other = await openAccountForm(laptop.page, '민수');
  await other.getByRole('button', { name: '모임통장 ·0000 불러오기' }).click();
  await expect(other.getByLabel('계좌번호', { exact: true })).toHaveValue(FAKE_ACCOUNT);
  await expect(other.getByRole('checkbox', { name: '내 계정에 계좌 저장하기' })).toBeVisible();
  // 로그인한 기기에는 계좌를 적지 않는다.
  expect(await storageDump(laptop.page)).not.toContain(FAKE_ACCOUNT);
  await laptop.page.getByRole('button', { name: '닫기', exact: true }).click();
  await expect(accountSheet(laptop.page)).toBeHidden();
  const settings = await openSettings(laptop.page);
  await expect(settings.getByRole('button', { name: '총무 링크 복사 (백업용)' })).toBeVisible();
  await expect(settings).toContainText('총무 링크는 내 계정에 저장돼요.');

  // 한쪽에서 목록을 지우면 다른 쪽도 다시 열 때 사라진다. 방은 그대로다.
  await laptop.page.goto('/');
  await laptop.page.getByRole('button', { name: '제주 여행 목록에서 지우기' }).click();
  await expect(laptop.page.getByRole('alertdialog')).toContainText(
    '계정과 이 기기의 목록에서 지울까요? 방은 남고, 지운 방 보관함에서 30일간 복구할 수 있어요.',
  );
  await confirmIn(laptop.page, '목록에서 지우기');
  await expect(roomLink(laptop.page)).toBeHidden();
  await expect
    .poll(async () => {
      await phone.page.reload();
      await phone.page.waitForTimeout(300);
      return roomLink(phone.page).count();
    })
    .toBe(0);
  expect(errors).toEqual([]);
  await phone.context.close();
  await laptop.context.close();
});

test('공용 기기: 합치기는 꺼져 있고, 켜지 않으면 이 기기의 방이 계정에 가지 않는다', async ({
  browser,
}) => {
  const shared = await open(browser);
  const username = newName();
  // 기기에 아무것도 없으면 묻지 않는다.
  const empty = await openSignIn(shared.page);
  await expect(empty.getByRole('checkbox', { name: MERGE })).toHaveCount(0);

  const room = await createRoom(shared.page);
  const sheet = await openSignIn(shared.page);
  await expect(sheet.getByRole('checkbox', { name: MERGE })).not.toBeChecked();
  await join(shared.page, username);

  const laptop = await open(browser);
  await enter(laptop.page, username);
  await expect(mine(laptop.page, username)).toBeVisible();
  await expect(roomLink(laptop.page)).toHaveCount(0);
  // 합치지 않은 방은 이 기기에만 남고, 총무 링크를 보관하라는 안내도 그대로다.
  await expect(roomLink(shared.page)).toBeVisible();
  await roomLink(shared.page).click();
  await expect(
    shared.page.getByRole('heading', { name: '총무 전용 링크 (나만 보관)' }),
  ).toBeVisible();

  // 나중에 직접 합칠 수 있다.
  await shared.page.goto('/');
  await mine(shared.page, username).click();
  await expect(accountSheet(shared.page)).toContainText('계정에 합치지 않은 최근 방 1개');
  await accountSheet(shared.page).getByRole('button', { name: '계정에 합치기' }).click();
  await expect(shared.page.getByText('계정에 합쳤어요.')).toBeVisible();
  await laptop.page.reload();
  await expect(roomLink(laptop.page)).toBeVisible();
  expect((await storedRoom(laptop.page, room.roomId))?.hostKey).toBe(room.hostKey);
  await shared.context.close();
  await laptop.context.close();
});

test("공용 기기: '합치지 않기'를 누르면 안내만 사라지고 방은 이 기기에 남는다", async ({
  browser,
}) => {
  const shared = await open(browser);
  const username = newName();
  const room = await createRoom(shared.page);
  await openSignIn(shared.page);
  await join(shared.page, username);
  // 이미 홈이다. 닫힌 시트가 히스토리를 되돌리는 중에 옮기면 이동이 취소된다.
  await sheetsSettled(shared.page);
  await mine(shared.page, username).click();
  const sheet = accountSheet(shared.page);
  await expect(sheet).toContainText('계정에 합치지 않은 최근 방 1개');
  await expectCleanLayout(shared.page, '합치지 않은 기록 안내');
  await sheet.getByRole('button', { name: '합치지 않기' }).click();
  await expect(sheet).not.toContainText('계정에 합치지 않은');
  await sheet.getByRole('button', { name: '동기화', exact: true }).click();
  await expect(sheet.getByRole('status').first()).toContainText('동기화');

  // 새로 열어도 다시 권하지 않고, 방은 이 기기에만 그대로 있다.
  await shared.page.reload();
  await expect(roomLink(shared.page)).toBeVisible();
  expect((await storedRoom(shared.page, room.roomId))?.hostKey).toBe(room.hostKey);
  await mine(shared.page, username).click();
  await expect(sheet).toBeVisible();
  await expect(sheet).not.toContainText('계정에 합치지 않은');
  const laptop = await open(browser);
  await enter(laptop.page, username);
  await expect(mine(laptop.page, username)).toBeVisible();
  await expect(roomLink(laptop.page)).toHaveCount(0);
  await shared.context.close();
  await laptop.context.close();
});

test('로그인 쿠키가 응답보다 늦게 보여도 가입하면 바로 로그인 상태가 된다', async ({ page }) => {
  // WebKit 은 Set-Cookie 를 document.cookie 에 수십 ms 늦게 옮긴다. 모든 엔진에서 늘 늦게 보이게 한다.
  await page.addInitScript(() => {
    const native = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie');
    if (!native?.get || !native.set) throw new Error('document.cookie');
    const { get, set } = native;
    let shown = get.call(document) as string;
    Object.defineProperty(document, 'cookie', {
      get: () => {
        const now = get.call(document) as string;
        if (now !== shown) setTimeout(() => (shown = now), 300);
        return shown;
      },
      set: (value: string) => set.call(document, value),
    });
  });
  await page.goto('/#/quick');
  await page.goto('/');
  const name = newName();
  await join(page, name);
  // 시트의 엔트리를 되돌리는 중에 새로고침하면 브라우저가 새로고침을 취소한다.
  await page.waitForFunction(
    () => !(window.history.state as { dutchdaySheet?: number } | null)?.dutchdaySheet,
  );
  expect(new URL(page.url()).hash).not.toBe('#/quick');
  await page.reload();
  await expect(mine(page, name)).toBeVisible();
});

test('로그인한 채 만든 방은 계정에 저장됐다고 알리고 초대 링크를 앞세운다', async ({
  page,
  context,
  browserName,
}) => {
  await allowClipboard(context, browserName);
  await page.goto('/');
  await join(page, newName());
  const room = await createRoom(page);
  await expect(page.getByRole('heading', { name: '방이 만들어졌어요' })).toBeVisible();
  await expect(
    page.getByText(
      '초대 링크를 친구에게 보내 함께 기록해 보세요. 총무 권한은 내 계정에 자동 저장돼요.',
    ),
  ).toBeVisible();
  await expect(page.getByText('총무 링크를 잃으면')).toHaveCount(0);
  await page.getByRole('button', { name: '초대 링크 복사' }).click();
  await expect.poll(() => copied(page)).toContain(room.inviteKey);
  expect(await copied(page)).not.toContain(room.hostKey);
  await page.getByRole('button', { name: '총무 링크 복사 (백업용)' }).click();
  await expect.poll(() => copied(page)).toContain(room.hostKey);

  // 지출을 적어도 확인하기 전에는 남는다.
  const title = page.getByRole('heading', { name: '방이 만들어졌어요' });
  await addExpense(page, '30000', '저녁');
  await expect(expenseRow(page, '저녁')).toBeVisible();
  await expect(title).toBeVisible();

  // 확인한 안내는 동기화한 뒤에 다시 열어도 나오지 않는다.
  await page.getByRole('button', { name: '확인했어요' }).click();
  await expect(title).toHaveCount(0);
  const synced = page.waitForResponse(
    (r) => r.url().endsWith('/api/account') && r.request().method() === 'GET',
  );
  await page.reload();
  await synced;
  await expect(page.getByRole('tablist')).toBeVisible();
  await expect(title).toHaveCount(0);
});

test('복구 코드: 확인 전에는 닫히지 않고, 다시 정하면 모든 기기가 로그아웃되고 코드는 한 번만 쓴다', async ({
  browser,
}) => {
  const phone = await open(browser);
  const laptop = await open(browser);
  const username = newName();
  await createRoom(phone.page);
  const sheet = await enter(phone.page, username, { joining: true, merge: true });
  const panel = sheet.getByRole('region', { name: '복구 코드' });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('button', { name: '완료' })).toBeDisabled();
  await sheet.getByRole('button', { name: '닫기', exact: true }).click();
  await phone.page.keyboard.press('Escape');
  await expect(panel.getByRole('alert')).toContainText('먼저 복구 코드를 보관하고');
  const code = await keepCode(sheet);
  await expect(mine(phone.page, username)).toBeVisible();
  // 한 번 닫으면 다시 볼 수 없고 기기에도 남지 않는다.
  expect(await storageDump(phone.page)).not.toContain(code.replaceAll('-', '').slice(0, 10));

  const form = await openSignIn(laptop.page);
  await form.getByLabel('아이디').fill(username);
  await form.getByRole('button', { name: '비밀번호를 잊으셨나요?' }).click();
  await expect(form.getByLabel('아이디')).toHaveValue(username);
  const reset = async (value: string): Promise<void> => {
    await form.getByLabel('복구 코드').fill(value);
    await form.getByLabel('새 비밀번호', { exact: true }).fill(NEW_PASSWORD);
    await form.getByLabel('새 비밀번호 확인', { exact: true }).fill(NEW_PASSWORD);
    await form.getByRole('button', { name: '비밀번호 다시 정하기' }).click();
  };
  await reset('0'.repeat(26));
  await expect(form.getByRole('alert')).toContainText('맞지 않아요');
  // 소문자로 띄어 적어도 받는다.
  await reset(code.toLowerCase().replaceAll('-', ' '));
  const next = await keepCode(form);
  expect(next).not.toBe(code);
  await expect(form.getByText('새 비밀번호로 로그인해 주세요.')).toBeVisible();
  await expect(form.getByLabel('아이디')).toHaveValue(username);

  // 먼저 로그인해 둔 기기는 로그아웃된다. 방 목록은 남는다.
  await phone.page.reload();
  await expect(signedOut(phone.page)).toBeVisible();
  await expect(roomLink(phone.page)).toBeVisible();

  // 예전 비밀번호로는 안 되고, 새 비밀번호로 들어가면 데이터가 그대로다.
  await form.getByLabel('비밀번호', { exact: true }).fill(PASSWORD);
  await form.getByRole('button', { name: '로그인하기' }).click();
  await expect(form.getByRole('alert')).toContainText('아이디나 비밀번호가 맞지 않아요');
  await form.getByLabel('비밀번호', { exact: true }).fill(NEW_PASSWORD);
  await form.getByRole('button', { name: '로그인하기' }).click();
  await expect(mine(laptop.page, username)).toBeVisible();
  await expect(roomLink(laptop.page)).toBeVisible();
  await phone.context.close();
  await laptop.context.close();
});

test('새 계정의 아이디·비밀번호 규칙과 보기 버튼', async ({ page }) => {
  const sheet = await openSignIn(page);
  await sheet.getByRole('button', { name: '새 계정', exact: true }).click();
  const password = sheet.getByLabel('비밀번호', { exact: true });
  const again = sheet.getByLabel('비밀번호 확인', { exact: true });
  const submit = sheet.getByRole('button', { name: '새 계정 만들기' });
  const username = newName();
  const attempt = async (name: string, value: string, message: string): Promise<void> => {
    await sheet.getByLabel('아이디').fill(name);
    await password.fill(value);
    await again.fill(value);
    await submit.click();
    await expect(sheet.getByRole('alert')).toContainText(message);
  };
  await attempt('1abc', PASSWORD, '영문 소문자로 시작하고');
  await attempt('my_name', PASSWORD, '영문 소문자로 시작하고');
  await attempt(username, 'qwer1234', '너무 흔한 비밀번호');
  await attempt(username, username, '아이디와 같은 비밀번호');

  await password.fill(PASSWORD);
  await expect(password).toHaveAttribute('type', 'password');
  await sheet.getByRole('button', { name: '비밀번호 보기' }).click();
  await expect(password).toHaveAttribute('type', 'text');
  // 보내면 다시 가린다.
  await submit.click();
  await expect(sheet.getByRole('alert')).toContainText('비밀번호가 서로 달라요');
  await expect(password).toHaveAttribute('type', 'password');
  // 닫았다 열어도 가려져 있고 적은 값도 남지 않는다.
  await sheet.getByRole('button', { name: '비밀번호 보기' }).click();
  await sheet.getByRole('button', { name: '닫기', exact: true }).click();
  await expect(sheet).toBeHidden();
  await signedOut(page).click();
  await expect(password).toHaveAttribute('type', 'password');
  await expect(password).toHaveValue('');
});

test('중복 아이디, 틀린 비밀번호, 로그아웃과 기기 비우기', async ({ browser }) => {
  const { context, page } = await open(browser);
  const username = newName();
  await createRoom(page);
  await join(page, username, true);

  const other = await open(browser);
  await enter(other.page, username, { joining: true });
  await expect(accountSheet(other.page).getByRole('alert')).toContainText(
    '이미 쓰고 있는 아이디예요',
  );
  await enter(other.page, username, { password: 'wrong-password' });
  await expect(accountSheet(other.page).getByRole('alert')).toContainText(
    '아이디나 비밀번호가 맞지 않아요',
  );
  await other.context.close();

  const wipe = page.getByRole('button', { name: '로그아웃하고 이 기기 데이터 지우기' });
  await mine(page, username).click();
  await wipe.click();
  await confirmIn(page, '로그아웃하고 지우기');
  await expect(page.getByText('로그아웃하고 이 기기의 데이터를 지웠어요.')).toBeVisible();
  await expect(signedOut(page)).toBeVisible();
  await expect(roomLink(page)).toBeHidden();

  await enter(page, username);
  await expect(roomLink(page)).toBeVisible();
  await mine(page, username).click();
  await page.getByRole('button', { name: '로그아웃', exact: true }).click();
  await expect(signedOut(page)).toBeVisible();
  await expect(roomLink(page)).toBeVisible();

  // 연결이 없어도 공용 기기의 데이터는 바로 지울 수 있고, 연결되면 로그아웃까지 끝낸다.
  await enter(page, username);
  await expect(accountSheet(page)).toHaveCount(0);
  await mine(page, username).click();
  await context.setOffline(true);
  await wipe.click();
  await confirmIn(page, '로그아웃하고 지우기');
  await confirmIn(page, '이 기기 데이터 지금 지우기');
  await expect(signedOut(page)).toBeVisible();
  await expect(roomLink(page)).toBeHidden();
  const ended = page.waitForResponse((r) => r.url().endsWith('/api/account/logout'));
  await context.setOffline(false);
  expect((await ended).status()).toBe(200);
  await expect
    .poll(async () => (await context.cookies()).filter((c) => c.name.includes('dutchday')))
    .toEqual([]);
  await context.close();
});

test('다른 기기 모두 로그아웃, 복구 코드 다시 만들기, 계정 삭제는 비밀번호를 다시 받는다', async ({
  browser,
}) => {
  const { context, page } = await open(browser);
  const username = newName();
  await createRoom(page);
  const first = await join(page, username, true);
  const other = await open(browser);
  await enter(other.page, username);
  await expect(mine(other.page, username)).toBeVisible();

  await mine(page, username).click();
  const sheet = accountSheet(page);
  await sheet.getByRole('button', { name: '다른 기기 모두 로그아웃' }).click();
  await confirmIn(sheet, '모두 로그아웃');
  await expect(page.getByText('다른 기기에서 모두 로그아웃했어요.')).toBeVisible();
  await other.page.reload();
  await expect(signedOut(other.page)).toBeVisible();
  await other.context.close();

  await sheet.getByRole('button', { name: '복구 코드 다시 만들기' }).click();
  const renew = sheet.getByRole('alertdialog', { name: '새 복구 코드를 만들까요?' });
  await renew.getByLabel('비밀번호 다시 입력', { exact: true }).fill('wrong-password');
  await renew.getByRole('button', { name: '새로 만들기' }).click();
  await expect(renew.getByRole('alert')).toContainText('비밀번호');
  await renew.getByLabel('비밀번호 다시 입력', { exact: true }).fill(PASSWORD);
  await renew.getByRole('button', { name: '새로 만들기' }).click();
  expect(await keepCode(sheet)).not.toBe(first);

  await sheet.getByRole('button', { name: '계정 삭제' }).click();
  const remove = sheet.getByRole('alertdialog', { name: '계정을 삭제할까요?' });
  await remove.getByRole('button', { name: '계정 삭제' }).click();
  await expect(remove.getByRole('alert')).toContainText('비밀번호를 입력해 주세요');
  await remove.getByLabel('비밀번호 다시 입력', { exact: true }).fill('wrong-password');
  await remove.getByRole('button', { name: '계정 삭제' }).click();
  await expect(remove.getByRole('alert')).toContainText('비밀번호');
  await expect(mine(page, username)).toBeAttached();
  await remove.getByLabel('비밀번호 다시 입력', { exact: true }).fill(PASSWORD);
  await remove.getByRole('button', { name: '계정 삭제' }).click();
  await expect(page.getByText('계정을 삭제했어요.')).toBeVisible();
  await expect(signedOut(page)).toBeVisible();

  // 방과 이 기기의 목록은 남고, 계정으로는 더 들어갈 수 없다.
  await roomLink(page).click();
  await expect(page.getByRole('tablist')).toBeVisible();
  await enter(page, username);
  await expect(accountSheet(page).getByRole('alert')).toContainText(
    '아이디나 비밀번호가 맞지 않아요',
  );
  await context.close();
});

test('저장한 계좌: 5개까지, 대표가 먼저, 방마다 골라 불러온다', async ({ page }) => {
  const banks = ['국민', '신한', '우리', '하나', '농협'];
  await createRoom(page);
  const store = async (bank: string, main: boolean): Promise<Locator> => {
    const form = await openAccountForm(page, '지영');
    await fillAccount(form, bank);
    await form.getByRole('checkbox', { name: '이 기기에 계좌 저장하기' }).check();
    await form.getByLabel('계좌 별칭 (선택)').fill(`${bank}통장`);
    if (main) await form.getByRole('checkbox', { name: '대표 계좌로 지정' }).check();
    await form.getByRole('button', { name: '계좌 저장' }).click();
    return form;
  };
  for (const bank of banks) {
    const form = await store(bank, bank === '우리');
    await expect(form.getByLabel('예금주')).toHaveCount(0);
    await page.getByRole('button', { name: '닫기', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
  // 여섯 번째는 방에 저장하기 전에 막는다.
  const full = await store('기업', false);
  await expect(full.getByRole('alert')).toContainText('5개까지 저장할 수 있어요');
  await expect(full).toContainText('농협');
  const saved = full.getByRole('list', { name: '저장한 계좌' }).getByRole('listitem');
  await expect(saved).toHaveCount(5);
  await expect(saved.first()).toContainText('우리통장');
  await expect(saved.first()).toContainText('대표 계좌');
  await expect(full.getByText('대표 계좌', { exact: true })).toHaveCount(1);

  await full.getByRole('button', { name: '하나통장 ·0000 대표로 지정' }).click();
  await expect(saved.first()).toContainText('하나통장');
  await expect(full.getByText('대표 계좌', { exact: true })).toHaveCount(1);
  await full.getByRole('button', { name: '하나통장 ·0000 기기에서 삭제' }).click();
  await confirmIn(full, '지우기');
  await expect(saved).toHaveCount(4);
  await expect(full.getByText('대표 계좌', { exact: true })).toHaveCount(1);

  // 다른 방에서 대표가 아닌 계좌를 골라 불러온다.
  await createRoom(page);
  const form = await openAccountForm(page, '지영');
  await form.getByRole('button', { name: '신한통장 ·0000 불러오기' }).click();
  await expect(form.getByLabel('은행')).toHaveValue('신한');
  await form.getByRole('button', { name: '계좌 저장' }).click();
  await expect(form).toContainText('신한 ');
});

test('로그인하지 않으면 계정 요청을 하지 않고, 방이 있으면 한 줄로 안내한다', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/account')) requests.push(request.url());
  });
  await page.goto('/');
  const nudge = page.getByRole('complementary', { name: '로그인 안내' });
  await expect(signedOut(page)).toBeVisible();
  await expect(nudge).toHaveCount(0);
  await createRoom(page);
  await page.goto('/');
  await expect(roomLink(page)).toBeVisible();
  await expect(nudge).toBeVisible();
  expect((await nudge.boundingBox())?.height).toBeLessThan(50);
  await nudge.getByRole('button', { name: '로그인하면' }).click();
  await accountSheet(page).getByRole('button', { name: '닫기', exact: true }).click();
  await nudge.getByRole('button', { name: '로그인 안내 닫기' }).click();
  await page.reload();
  await expect(roomLink(page)).toBeVisible();
  await expect(nudge).toHaveCount(0);
  expect(requests).toEqual([]);
  expect(await page.context().cookies()).toEqual([]);
});

test('새 계정 탭에서 아이디 중복 확인을 누르면 사용 가능·사용 중을 알린다', async ({ browser }) => {
  const taken = newName();
  const first = await open(browser);
  await join(first.page, taken);

  const { context, page } = await open(browser);
  const errors = watchErrors(page);
  const sheet = await openSignIn(page);
  const button = sheet.getByRole('button', { name: '중복 확인' });
  await expect(button).toHaveCount(0);
  await sheet.getByRole('button', { name: '새 계정', exact: true }).click();
  const id = sheet.getByLabel('아이디');
  const result = sheet.getByRole('status');
  await expect(button).toBeDisabled();
  await id.fill('1abc');
  await expect(button).toBeDisabled();

  /** 버튼 글자가 한 줄이고 입력칸 오른쪽에 있다. 레이아웃 검사는 390px 프로젝트에서 뜻이 있다. */
  const layout = async (screen: string): Promise<void> => {
    await expectCleanLayout(page, screen);
    const lines = await button.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
    });
    expect(lines, `${screen}: 버튼 줄바꿈`).toBe(1);
    const inputBox = await id.boundingBox();
    const buttonBox = await button.boundingBox();
    expect(buttonBox?.x ?? 0).toBeGreaterThanOrEqual((inputBox?.x ?? 0) + (inputBox?.width ?? 0));
    expect(buttonBox?.height ?? 0).toBeGreaterThanOrEqual(43.5);
  };

  await id.fill(newName());
  await button.click();
  await expect(result).toHaveText('사용할 수 있는 아이디예요.');
  await layout('사용 가능');

  await id.press('a');
  await expect(result).toHaveText('');

  await id.fill(taken);
  await button.click();
  await expect(result).toHaveText('이미 사용 중인 아이디예요.');
  await layout('사용 중');

  // 중복 확인을 누르지 않아도 가입할 때 서버가 다시 검사한다.
  await id.fill(taken);
  await sheet.getByLabel('비밀번호', { exact: true }).fill(PASSWORD);
  await sheet.getByLabel('비밀번호 확인', { exact: true }).fill(PASSWORD);
  await sheet.getByRole('button', { name: '새 계정 만들기' }).click();
  await expect(sheet.getByRole('alert')).toHaveText(
    '이미 쓰고 있는 아이디예요. 다른 아이디를 골라 주세요.',
  );
  expect(errors).toEqual([]);
  await first.context.close();
  await context.close();
});

test('총무를 넘기고 전달하면 계정에서도 총무 키가 사라지고, 다시 로그인해도 참여자다', async ({
  browser,
  browserName,
}) => {
  const phone = await open(browser);
  await allowClipboard(phone.context, browserName);
  const errors = watchErrors(phone.page);
  const username = newName();
  await join(phone.page, username);
  const room = await createRoom(phone.page);
  /** 계정에 저장된 이 방의 총무 키. */
  const inAccount = async (): Promise<string | undefined> => {
    const reply = await phone.page.request.get('/api/account', { headers: VERSION_HEADER });
    const { rooms } = (await reply.json()) as { rooms: { room_id: string; host_key?: string }[] };
    return rooms.find((item) => item.room_id === room.roomId)?.host_key;
  };
  await expect.poll(inAccount).toBe(room.hostKey);

  const settings = await openSettings(phone.page);
  const row = await manageMember(settings, '민수');
  await row.getByRole('button', { name: '총무 넘기기' }).click();
  await confirmIn(row, '넘기기');
  await phone.page.getByRole('button', { name: '새 총무 링크 복사' }).click();
  await expect(phone.page.getByText('복사했어요.')).toBeVisible();
  // 넘기는 중인 새 키도 계정에 보내지 않는다.
  await expect.poll(inAccount).toBeUndefined();
  await phone.page.getByRole('button', { name: '전달했어요' }).click();
  await expect(phone.page.getByRole('button', { name: '새 총무 링크 복사' })).toHaveCount(0);

  const laptop = await open(browser);
  await enter(laptop.page, username);
  await expect(roomLink(laptop.page)).toBeVisible();
  for (const { page } of [phone, laptop]) {
    await page.goto('/');
    await page.reload();
    await expect(roomLink(page)).toBeVisible();
    await expect(page.getByRole('listitem').getByText('총무', { exact: true })).toHaveCount(0);
  }
  expect(await inAccount()).toBeUndefined();
  expect(errors).toEqual([]);
  await laptop.context.close();
  await phone.context.close();
});
