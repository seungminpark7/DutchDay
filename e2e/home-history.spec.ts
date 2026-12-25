/** 홈으로 돌아온 뒤의 뒤로가기, 그리고 메시지 시트의 뒤로가기. */
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import {
  addExpense,
  confirmIn,
  createRoom,
  inviteLink,
  newPhone,
  openSettings,
  openTab,
} from './helpers';

const home = (page: Page) => page.getByRole('button', { name: /여행·모임 정산 방/ });
const homeLink = (page: Page) => page.getByRole('link', { name: '홈으로' });
const historyState = (page: Page) =>
  page.evaluate(() => (window.history.state ?? {}) as { idx?: number; dutchdaySheet?: number });
const length = (page: Page) => page.evaluate(() => window.history.length);

/**
 * 앱에 들어오기 전 화면. 첫 홈에서의 뒤로가기가 여기에 닿는지 본다. Firefox 는 처음의 빈 탭을
 * 기록에 남기지 않아 빈 탭으로는 확인할 수 없다.
 */
const BEFORE = '/dutchday-logo-header.png';
async function expectNothingBehind(page: Page) {
  await expect(home(page)).toBeVisible();
  await expect.poll(async () => (await historyState(page)).idx).toBe(0);
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`${BEFORE}$`));
}

test('홈에서 방에 들어갔다가 돌아오면 뒤로가기가 방을 다시 열지 않는다', async ({ page }) => {
  await page.goto(BEFORE);
  await createRoom(page);
  const entries = await length(page);
  await homeLink(page).click();
  await expect(home(page)).toBeVisible();
  // 홈을 새로 쌓지 않았다.
  expect(await length(page)).toBe(entries);

  // 최근 방으로 다시 들어갔다 돌아와도 같다.
  await page.getByRole('link', { name: /제주 여행/ }).click();
  await expect(page.getByRole('tablist')).toBeVisible();
  await openTab(page, '정산 현황');
  await openTab(page, '지출 내역');
  // 탭 전환은 엔트리를 쌓지 않는다.
  expect(await length(page)).toBe(entries);
  await homeLink(page).click();
  await expectNothingBehind(page);
});

test('방 링크로 바로 들어왔다가 홈으로 가면 방 기록이 남지 않는다', async ({ page, browser }) => {
  const room = await createRoom(page);
  const [context, guest] = await newPhone(browser);
  await guest.goto(BEFORE);
  await guest.goto(inviteLink(room));
  const names = guest.getByRole('dialog', { name: '내 이름을 골라 주세요' });
  await names.getByRole('button', { name: '닫기', exact: true }).click();
  await expect(names).toBeHidden();
  await expect.poll(async () => (await historyState(guest)).dutchdaySheet ?? 0).toBe(0);
  await homeLink(guest).click();
  await expectNothingBehind(guest);
  await context.close();
});

test('방을 삭제한 뒤 홈에서 뒤로가기를 눌러도 방으로 돌아가지 않는다', async ({ page }) => {
  await page.goto(BEFORE);
  await createRoom(page);
  const settings = await openSettings(page);
  await settings.getByRole('button', { name: '방 즉시 삭제' }).click();
  await confirmIn(settings, '삭제하기');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expectNothingBehind(page);
});

test('빠른 정산을 방으로 저장한 뒤의 뒤로가기는 홈이다', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: /빠른 정산/ }).click();
  await page.getByRole('button', { name: '바로 시작' }).click();
  await page.getByRole('button', { name: '공유 방으로 저장' }).click();
  await expect(page.getByRole('tablist')).toBeVisible();
  await page.goBack();
  await expect(home(page)).toBeVisible();
});

test('메시지 시트는 뒤로가기로 닫히고 방에 남는다', async ({ page }) => {
  await createRoom(page);
  await addExpense(page, '30000', '저녁');
  await openTab(page, '정산 현황');
  const url = page.url();
  await page.getByRole('button', { name: '단톡방 메시지 만들기' }).click();
  const sheet = page.getByRole('dialog', { name: '단톡방 메시지' });
  await expect(sheet).toBeVisible();
  await expect.poll(async () => (await historyState(page)).dutchdaySheet).toBe(1);
  await page.goBack();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole('tabpanel')).toBeVisible();
  expect(page.url()).toBe(url);
});
