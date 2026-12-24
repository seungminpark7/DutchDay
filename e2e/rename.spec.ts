/** 총무의 참여자 이름 수정. */
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import {
  addExpense,
  createRoom,
  expectCleanLayout,
  expenseRow,
  joinRoom,
  lockRoom,
  newPhone,
  openSettings,
  watchErrors,
} from './helpers';

/** 참여자 카드의 버튼 글이 모두 한 줄인지. 설명이 함께 든 설정 토글은 원래 두 줄이라 보지 않는다. */
async function expectOneLineButtons(scope: Locator): Promise<void> {
  const wrapped = await scope.locator('li[aria-label] button').evaluateAll((buttons) =>
    buttons
      .filter((button) => {
        const range = document.createRange();
        range.selectNodeContents(button);
        const rects = [...range.getClientRects()].filter((rect) => rect.width > 0);
        // 아이콘과 글의 높이가 달라 줄 간격의 절반보다 벌어진 것만 다른 줄로 본다.
        const tops = rects.map((rect) => rect.top + rect.height / 2);
        return tops.length > 0 && Math.max(...tops) - Math.min(...tops) > 12;
      })
      .map((button) => button.textContent ?? ''),
  );
  expect(wrapped, '줄바꿈된 버튼').toEqual([]);
}

async function rename(settings: Locator, from: string, to: string): Promise<void> {
  const card = settings.getByRole('listitem', { name: from, exact: true });
  await card.getByRole('button', { name: '이름 수정' }).click();
  await card.getByLabel('새 이름').fill(to);
  await card.getByRole('button', { name: '이름 저장' }).click();
}

const member = (settings: Locator, name: string): Locator =>
  settings.getByRole('listitem', { name, exact: true });

const checkLayout = async (page: Page, settings: Locator, screen: string): Promise<void> => {
  await expectCleanLayout(page, screen);
  await expectOneLineButtons(settings);
};

test('총무가 자기와 참여자의 이름을 고치면 지출에도 바뀐 이름이 보인다', async ({
  page,
  browser,
}) => {
  const errors = watchErrors(page);
  const room = await createRoom(page);
  await addExpense(page, '30000', '저녁');
  let settings = await openSettings(page);

  const card = member(settings, '민수');
  await card.getByRole('button', { name: '이름 수정' }).click();
  const input = card.getByLabel('새 이름');
  await expect(input).toHaveValue('민수');
  await checkLayout(page, settings, '이름 수정');

  await input.fill('   ');
  await card.getByRole('button', { name: '이름 저장' }).click();
  await expect(card).toContainText('이름을 입력해 주세요.');
  await input.fill('수진');
  await card.getByRole('button', { name: '이름 저장' }).click();
  await expect(card).toContainText('같은 이름이 이미 있어요.');
  await input.fill('박민수');
  await input.press('Enter');
  await expect(member(settings, '박민수')).toBeVisible();
  await rename(settings, '지영', '김지영');
  await expect(member(settings, '김지영')).toContainText('총무');
  await checkLayout(page, settings, '이름 수정 뒤');

  await page.reload();
  await expect(expenseRow(page, '저녁')).toContainText('김지영');

  const [context, friend] = await newPhone(browser);
  await joinRoom(friend, room, '박민수');
  const theirs = await openSettings(friend);
  await expect(member(theirs, '김지영')).toBeVisible();
  await expect(theirs.getByRole('button', { name: '이름 수정' })).toHaveCount(0);
  await context.close();

  await lockRoom(page);
  settings = await openSettings(page);
  await expect(member(settings, '박민수')).toBeVisible();
  await expect(settings.getByRole('button', { name: '이름 수정' })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("빠른 정산에서 저장한 방의 '친구 1'을 실제 이름으로 바꾼다", async ({ page }) => {
  await page.goto('/#/quick');
  await page.getByRole('button', { name: '바로 시작' }).click();
  await page.getByRole('button', { name: '공유 방으로 저장' }).click();
  await expect(page.getByRole('tablist')).toBeVisible();
  const settings = await openSettings(page);
  await rename(settings, '친구 1', '열두글자까지늘린긴이름이에요참');
  await expect(member(settings, '열두글자까지늘린긴이름이에요참')).toBeVisible();
  await checkLayout(page, settings, '긴 이름');
});
