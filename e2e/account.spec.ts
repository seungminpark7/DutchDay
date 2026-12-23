/** 선택형 로그인: 가입, 합치기, 다른 브라우저에서 이어 쓰기, 로그아웃, 탈퇴. */
import { expect, test } from '@playwright/test';
import type { Browser, BrowserContext, Locator, Page } from '@playwright/test';
import { createRoom, FAKE_ACCOUNT, openSettings, PAY_LINK, storageDump } from './helpers';

const PASSWORD = 'e2e-password';
let sequence = 0;
const newName = (): string => `e2e_${Date.now().toString(36)}_${(sequence += 1)}`;

const open = async (browser: Browser): Promise<{ context: BrowserContext; page: Page }> => {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on('dialog', (dialog) => void dialog.accept());
  return { context, page };
};

async function enter(page: Page, username: string, joining: boolean, password = PASSWORD) {
  await page.goto('/');
  await page.getByRole('button', { name: '로그인', exact: true }).click();
  const sheet = page.getByRole('dialog');
  if (joining) await sheet.getByRole('button', { name: '처음이에요' }).click();
  await sheet.getByLabel('아이디').fill(username);
  await sheet.getByLabel('비밀번호', { exact: true }).fill(password);
  if (joining) await sheet.getByLabel('비밀번호 확인').fill(password);
  await sheet.getByRole('button', { name: joining ? '가입하기' : '로그인하기' }).click();
}

const roomLink = (page: Page) => page.getByRole('link', { name: '제주 여행' });

async function openAccountForm(page: Page, name: string): Promise<Locator> {
  const settings = await openSettings(page);
  const row = settings.getByRole('listitem', { name });
  await row.getByRole('button', { name: '계좌 등록' }).click();
  return row;
}

test('비로그인 방과 계좌를 합치고 다른 브라우저에서 총무로 이어 쓴다', async ({ browser }) => {
  const phone = await open(browser);
  const username = newName();
  await createRoom(phone.page);
  const form = await openAccountForm(phone.page, '지영');
  await form.getByLabel('은행').selectOption('국민');
  await form.getByLabel('계좌번호', { exact: true }).fill(FAKE_ACCOUNT);
  await form.getByLabel('예금주').fill('김지영');
  await form.getByLabel('카카오페이 송금 링크 (선택)').fill(PAY_LINK);
  await form.getByRole('checkbox', { name: '이 기기에 내 계좌 기억하기' }).check();
  await form.getByRole('button', { name: '계좌 저장' }).click();
  await expect(form.getByRole('button', { name: '계좌 수정' })).toBeVisible();

  await enter(phone.page, username, true);
  await expect(phone.page.getByRole('button', { name: `내 계정 ${username}` })).toBeVisible();
  const cookies = await phone.context.cookies();
  const session = cookies.find((cookie) => cookie.name.endsWith('dutchday_session'));
  expect(session).toMatchObject({ httpOnly: true, sameSite: 'Lax' });
  // 비밀번호와 세션은 화면이 읽을 수 있는 곳에 남지 않는다.
  const dump = await storageDump(phone.page);
  expect(dump).not.toContain(PASSWORD);
  expect(dump).not.toContain(session?.value);

  const laptop = await open(browser);
  await enter(laptop.page, username.toUpperCase(), false);
  await expect(roomLink(laptop.page)).toBeVisible();
  await expect(laptop.page.getByRole('listitem').getByText('총무')).toBeVisible();
  expect(await storageDump(laptop.page)).not.toContain(FAKE_ACCOUNT);
  await roomLink(laptop.page).click();
  const other = await openAccountForm(laptop.page, '민수');
  await other.getByRole('button', { name: '저장한 계좌 불러오기' }).click();
  await expect(other.getByLabel('계좌번호', { exact: true })).toHaveValue(FAKE_ACCOUNT);

  // 한쪽에서 목록을 지우면 다른 쪽도 다시 열 때 사라진다. 방은 그대로다.
  await laptop.page.goto('/');
  await laptop.page.getByRole('button', { name: '제주 여행 목록에서 지우기' }).click();
  await expect(roomLink(laptop.page)).toBeHidden();
  await expect
    .poll(async () => {
      await phone.page.reload();
      await phone.page.waitForTimeout(300);
      return roomLink(phone.page).count();
    })
    .toBe(0);
  await phone.context.close();
  await laptop.context.close();
});

test('중복 아이디와 틀린 비밀번호를 알리고, 로그아웃과 탈퇴를 할 수 있다', async ({ browser }) => {
  const { context, page } = await open(browser);
  const username = newName();
  await createRoom(page);
  await enter(page, username, true);
  const mine = page.getByRole('button', { name: `내 계정 ${username}` });
  await expect(mine).toBeVisible();

  const other = await open(browser);
  await enter(other.page, username, true);
  await expect(other.page.getByRole('alert')).toContainText('이미 쓰고 있는 아이디예요');
  await expect(
    other.page.getByText('이메일을 받지 않아 비밀번호를 잊으면 복구할 수 없어요.'),
  ).toBeVisible();
  await enter(other.page, username, false, 'wrong-password');
  await expect(other.page.getByRole('alert')).toContainText('아이디나 비밀번호가 맞지 않아요');
  await other.context.close();

  await mine.click();
  await page.getByRole('button', { name: '로그아웃하고 이 기기 목록 지우기' }).click();
  await expect(page.getByRole('button', { name: '로그인', exact: true })).toBeVisible();
  await expect(roomLink(page)).toBeHidden();

  await enter(page, username, false);
  await expect(roomLink(page)).toBeVisible();
  await mine.click();
  await page.getByRole('button', { name: '로그아웃', exact: true }).click();
  await expect(page.getByRole('button', { name: '로그인', exact: true })).toBeVisible();
  await expect(roomLink(page)).toBeVisible();

  await enter(page, username, false);
  await mine.click();
  await page.getByRole('button', { name: '회원 탈퇴' }).click();
  await expect(page.getByRole('button', { name: '로그인', exact: true })).toBeVisible();
  // 방과 이 기기의 목록은 남고, 계정으로는 더 들어갈 수 없다.
  await roomLink(page).click();
  await expect(page.getByRole('tablist')).toBeVisible();
  await enter(page, username, false);
  await expect(page.getByRole('alert')).toContainText('아이디나 비밀번호가 맞지 않아요');
  await context.close();
});

test('로그인하지 않으면 계정 요청을 하지 않는다', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/account')) requests.push(request.url());
  });
  await createRoom(page);
  await page.goto('/');
  await expect(roomLink(page)).toBeVisible();
  expect(requests).toEqual([]);
  expect(await page.context().cookies()).toEqual([]);
});
