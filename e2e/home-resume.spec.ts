/** 홈에서 빠른 정산에 다시 들어올 때의 선택 시트, 닉네임 칩, 금액 칸의 플레이스홀더. */
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { createRoom, expectCleanLayout, openQuick, watchErrors } from './helpers';

const card = (page: Page) => page.getByRole('link', { name: /빠른 정산/ });
const sheet = (page: Page) => page.getByRole('dialog', { name: '하던 정산이 있어요' });
const heading = (page: Page) => page.getByRole('heading', { name: '함께한 사람 4명' });

test('홈에서 빠른 정산에 다시 들어오면 이어서 할지 새로 시작할지 묻는다', async ({ page }) => {
  const errors = watchErrors(page);

  // 지출도 함께할 사람도 없으면 묻지 않는다.
  await openQuick(page);
  await page.getByRole('link', { name: '홈으로' }).click();
  await card(page).click();
  await expect(page).toHaveURL(/#\/quick$/);
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // 혼자인 초안은 위저드로 다시 열린다. 4명으로 만든다.
  await page.getByRole('button', { name: '바로 시작' }).click();

  await page.getByRole('textbox', { name: '금액' }).fill('12000');
  await page.getByRole('button', { name: '지출 추가' }).click();
  // 새로고침과 주소로 바로 들어온 때도 묻지 않는다.
  await page.reload();
  await expect(heading(page)).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.getByRole('link', { name: '홈으로' }).click();
  await card(page).click();
  await expect(sheet(page)).toContainText('4명 · 지출 1건 · 총 12,000원');
  await expect(sheet(page)).toContainText('이어서 계산할까요, 새로 시작할까요?');
  await expectCleanLayout(page, '홈 · 하던 정산');
  await sheet(page).getByRole('button', { name: '닫기', exact: true }).click();
  await expect(sheet(page)).toHaveCount(0);
  await expect(card(page)).toBeVisible();

  await card(page).click();
  await sheet(page).getByRole('button', { name: '이어서 하기' }).click();
  await expect(page).toHaveURL(/#\/quick$/);
  await expect(heading(page)).toBeVisible();

  await page.getByRole('link', { name: '홈으로' }).click();
  await card(page).click();
  await sheet(page).getByRole('button', { name: '지우고 새로 시작' }).click();
  await expect(page).toHaveURL(/#\/quick$/);
  await expect(page.getByRole('group', { name: '인원' })).toBeVisible();

  expect(errors).toEqual([]);
});

test('지출 없이 친구만 넣어도 홈에서 다시 들어올 때 묻는다', async ({ page }) => {
  const errors = watchErrors(page);

  await page.goto('/#/quick');
  await page.getByRole('button', { name: '바로 시작' }).click();
  await expect(heading(page)).toBeVisible();
  // 새로고침한 때는 묻지 않는다.
  await page.reload();
  await expect(heading(page)).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.getByRole('link', { name: '홈으로' }).click();
  await expect(card(page)).toContainText('하던 계산 이어서 하기');
  await card(page).click();
  await expect(sheet(page)).toContainText('4명 · 아직 지출 없음');
  await expectCleanLayout(page, '홈 · 참여자만 있는 정산');
  await sheet(page).getByRole('button', { name: '이어서 하기' }).click();
  await expect(heading(page)).toBeVisible();

  await page.getByRole('link', { name: '홈으로' }).click();
  await card(page).click();
  await sheet(page).getByRole('button', { name: '지우고 새로 시작' }).click();
  await expect(page).toHaveURL(/#\/quick$/);
  await expect(page.getByRole('group', { name: '인원' })).toBeVisible();

  expect(errors).toEqual([]);
});

test("닉네임이 '나'인 총무는 '나 (총무)'로 적는다", async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /여행·모임 정산 방/ }).click();
  await page.getByLabel('참여자 닉네임').fill('나');
  await page.getByRole('button', { name: '추가', exact: true }).click();
  await expect(page.getByRole('button', { name: '나 빼기' })).toHaveText('나 (총무) ✕');
});

test("지출 추가의 빈 금액 칸은 '0' 뒤에 커서 자리를 남긴다", async ({ page }) => {
  await createRoom(page);
  await page
    .getByRole('button', { name: /지출 추가/ })
    .first()
    .click();
  const amount = page.getByRole('textbox', { name: '금액' });
  // 영수증·음성 버튼을 키보드가 가리지 않게, 열 때는 금액에 초점을 두지 않는다.
  await expect(page.getByRole('dialog', { name: '지출 추가' })).toBeFocused();
  await amount.click();
  await expect(amount).toBeFocused();
  const gap = await amount.evaluate((input) =>
    parseFloat(getComputedStyle(input, '::placeholder').letterSpacing),
  );
  expect(gap).toBeGreaterThanOrEqual(2);
});
