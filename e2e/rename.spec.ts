/** 총무의 참여자 이름 수정. */
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import {
  addExpense,
  confirmIn,
  createRoom,
  expectCleanLayout,
  expenseRow,
  joinRoom,
  lockRoom,
  newPhone,
  openSettings,
  watchErrors,
  manageMember,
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
  const card = await manageMember(settings, from);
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

  const card = await manageMember(settings, '민수');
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
  await expect(theirs.getByRole('button', { name: / (관리|닫기)$/ })).toHaveCount(0);
  await expect(theirs.getByRole('button', { name: '이름 저장' })).toHaveCount(0);
  await context.close();

  await lockRoom(page);
  settings = await openSettings(page);
  await expect(member(settings, '박민수')).toBeVisible();
  // 확정한 방은 이름을 고칠 수 없다. 계좌와 분담 비율은 남는다.
  const lockedCard = await manageMember(settings, '박민수');
  await expect(lockedCard.getByRole('button', { name: '계좌 · 카카오페이 등록' })).toBeVisible();
  for (const name of ['이름 저장', '총무 넘기기', '삭제']) {
    await expect(lockedCard.getByRole('button', { name })).toHaveCount(0);
  }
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

test('참여자 설정은 한 번에 한 사람만 펼쳐진다', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await createRoom(page);
  const settings = await openSettings(page);
  await checkLayout(page, settings, '참여자 접힘');
  await expect(settings.getByLabel('새 이름')).toHaveCount(0);

  const first = await manageMember(settings, '민수');
  for (const name of [
    '이름 저장',
    '계좌 · 카카오페이 등록',
    '기본 분담 비율',
    '총무 넘기기',
    '삭제',
  ]) {
    await expect(first.getByRole('button', { name })).toBeVisible();
  }
  await checkLayout(page, settings, '참여자 펼침');

  const second = await manageMember(settings, '수진');
  await expect(second.getByLabel('새 이름')).toHaveValue('수진');
  await expect(first.getByLabel('새 이름')).toHaveCount(0);
  await expect(settings.getByLabel('새 이름')).toHaveCount(1);

  await second.getByRole('button', { name: '수진 닫기' }).click();
  await expect(settings.getByLabel('새 이름')).toHaveCount(0);
});

test('총무를 넘겨도 나는 새 총무로 옮겨 가지 않는다', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const errors = watchErrors(page);
  const room = await createRoom(page);
  // 내 이름을 고르지 않은 기기로 만든다. 이때는 총무를 나로 본다.
  await page.evaluate((id) => {
    const key = 'dutchday:rooms:v1';
    const list = JSON.parse(localStorage.getItem(key) ?? '[]') as Record<string, unknown>[];
    for (const saved of list) if (saved.roomId === id) delete saved.myMemberId;
    localStorage.setItem(key, JSON.stringify(list));
  }, room.roomId);
  await page.reload();
  let settings = await openSettings(page);
  await expect(member(settings, '지영')).toContainText('나');

  const card = await manageMember(settings, '민수');
  await card.getByRole('button', { name: '총무 넘기기' }).click();
  await checkLayout(page, settings, '총무 넘기기 확인');
  await confirmIn(card, '넘기기');

  // 설정 시트가 닫히고 새 총무 링크를 전달하는 카드가 보인다.
  await expect(settings).toBeHidden();
  await expect(page.getByRole('button', { name: '새 총무 링크 복사' })).toBeVisible();
  await checkLayout(page, page.getByRole('main'), '새 총무 링크 전달');
  settings = await openSettings(page);

  const check = async (): Promise<void> => {
    await expect(member(settings, '민수').getByText('총무', { exact: true })).toBeVisible();
    await expect(member(settings, '민수').getByText('나', { exact: true })).toHaveCount(0);
    await expect(member(settings, '지영').getByText('나', { exact: true })).toBeVisible();
    await expect(member(settings, '지영').getByText('총무', { exact: true })).toHaveCount(0);
  };
  await check();
  await page.reload();
  settings = await openSettings(page);
  await check();
  expect(errors).toEqual([]);
});
