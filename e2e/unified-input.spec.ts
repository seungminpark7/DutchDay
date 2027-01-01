/** 빠른 정산과 정산 방의 지출 입력 통일, 지출 시트의 버튼 자리, 통화 바꾸기, 입력하던 지출을 넣고 저장. */
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import {
  createRoom,
  expectCleanLayout,
  expenseRow,
  openTab,
  sheetsSettled,
  watchErrors,
} from './helpers';

const order = (scope: Locator) =>
  scope
    .locator('input[data-field]')
    .evaluateAll((inputs) =>
      inputs.map((input) => [
        (input as HTMLInputElement).dataset.field,
        input.getAttribute('enterkeyhint'),
      ]),
    );

async function openQuickPage(page: Page): Promise<void> {
  await page.goto('/#/quick');
  await page.getByRole('button', { name: '바로 시작' }).click();
}

async function openAdd(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: '지출 추가' }).click();
  return page.getByRole('dialog', { name: '지출 추가' });
}

async function top(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error('화면에 없다');
  return box;
}

test('빠른 정산과 정산 방: 금액 → 내용 순서와 키보드 글자가 같고, Tab 도 그대로 옮긴다', async ({
  page,
}) => {
  // 카드가 올라오는 동안 상자를 하나씩 재면 같은 줄의 높이가 1px 남짓 어긋난다.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openQuickPage(page);
  const main = page.getByRole('main');
  const amount = page.getByRole('textbox', { name: '금액' });
  const title = page.getByRole('textbox', { name: '내용' });
  const round = page.getByRole('textbox', { name: '차수' });
  expect(await order(main)).toEqual([
    ['amount', 'next'],
    ['title', 'done'],
    ['roundLabel', 'done'],
  ]);
  // 1행은 금액, 2행은 넓은 내용과 96px 차수다.
  const [first, left, right] = [await top(amount), await top(title), await top(round)];
  expect(first.y + first.height).toBeLessThanOrEqual(left.y);
  expect(Math.abs(left.y - right.y)).toBeLessThanOrEqual(1);
  expect(left.x + left.width).toBeLessThanOrEqual(right.x);
  expect(Math.round(right.width)).toBe(96);
  expect(left.width).toBeGreaterThan(right.width);
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expectCleanLayout(page, `빠른 정산 입력 ${width}px`);
  }
  await amount.focus();
  await page.keyboard.press('Tab');
  await expect(title).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(round).toBeFocused();
  await amount.fill('5000');
  await round.fill('뒤풀이');
  await round.press('Enter');
  await expect(page.getByRole('button', { name: /뒤풀이.*수정$/ })).toBeVisible();

  await createRoom(page);
  const sheet = await openAdd(page);
  expect(await order(sheet)).toEqual([
    ['amount', 'next'],
    ['title', 'done'],
  ]);
  await sheet.getByRole('textbox', { name: '금액' }).focus();
  await page.keyboard.press('Tab');
  await expect(sheet.getByRole('textbox', { name: '내용' })).toBeFocused();
});

test('지출 시트: 키보드로 좁아져도 버튼이 내용 칸을 가리지 않고, 끝까지 내리면 나온다', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await createRoom(page);
  const sheet = await openAdd(page);
  // iPhone 에서 숫자 키패드가 올라왔을 때 남는 높이쯤이다.
  await page.setViewportSize({ width: 390, height: 420 });
  const title = sheet.getByRole('textbox', { name: '내용' });
  const add = sheet.getByRole('button', { name: '추가하기' });
  await sheet.getByRole('textbox', { name: '금액' }).fill('30000');
  await sheet.getByRole('textbox', { name: '금액' }).press('Enter');
  await expect(title).toBeFocused();
  await expect(title).toBeInViewport({ ratio: 1 });
  // 내용 칸의 한가운데를 다른 것이 덮지 않는다.
  expect(
    await title.evaluate((input) => {
      const { left, top, width, height } = input.getBoundingClientRect();
      return document.elementFromPoint(left + width / 2, top + height / 2) === input;
    }),
  ).toBe(true);
  await expect(add).not.toBeInViewport();
  await add.scrollIntoViewIfNeeded();
  await expect(add).toBeInViewport({ ratio: 1 });
  await expectCleanLayout(page, '지출 시트 맨 아래');
  await add.click();
  await expect(sheet).toBeHidden();

  // 고치는 시트에는 삭제까지 본문 끝에 있다.
  await expenseRow(page, '30,000원').click();
  const edit = page.getByRole('dialog', { name: '지출 수정' });
  const remove = edit.getByRole('button', { name: '이 지출 삭제' });
  await expect(remove).not.toBeInViewport();
  await remove.scrollIntoViewIfNeeded();
  await expect(remove).toBeInViewport({ ratio: 1 });
  expect((await top(edit.getByRole('button', { name: '저장하기' }))).y).toBeLessThan(
    (await top(remove)).y,
  );
});

test('지출 시트: 저장이 막힌 까닭이 화면 밖이면 그 글로 데려간다', async ({ page }) => {
  await createRoom(page);
  await page.setViewportSize({ width: 390, height: 420 });
  const sheet = await openAdd(page);
  await sheet.getByRole('textbox', { name: '금액' }).fill('30000');
  await page.route('**/api/rooms/*/expenses', (route) => route.abort());
  await sheet.getByRole('textbox', { name: '내용' }).press('Enter');
  await expect(sheet.getByRole('alert')).toBeInViewport();
});

test('외화: 원화 금액이 옮겨 가지 않고 환율로 가며, 고치려고 열 때는 초점을 두지 않는다', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await createRoom(page);
  const sheet = await openAdd(page);
  await sheet.getByRole('textbox', { name: '금액' }).fill('10000000');
  await sheet.getByRole('textbox', { name: '내용' }).fill('숙소');
  await sheet.getByRole('button', { name: /더 보기/ }).click();
  const currency = sheet.getByLabel('통화', { exact: true });
  await currency.selectOption('USD');
  const rate = sheet.getByRole('textbox', { name: /^환율/ });
  await expect(rate).toBeFocused();
  await expect(sheet.getByLabel('현지 금액 (USD)')).toHaveValue('');
  await page.keyboard.type('1400');
  // 현지 금액이 비었으니 Enter 는 그 칸으로 데려간다.
  await page.keyboard.press('Enter');
  await expect(sheet.getByLabel('현지 금액 (USD)')).toBeFocused();
  await page.keyboard.type('100');
  await expect(sheet).toContainText('환산 금액 140,000원');
  await currency.selectOption('');
  await expect(sheet.getByRole('textbox', { name: '금액' })).toHaveValue('140,000');
  await currency.selectOption('USD');
  await rate.fill('1400');
  await sheet.getByLabel('현지 금액 (USD)').fill('100');
  await sheet.getByRole('button', { name: '추가하기' }).click();
  await expect(sheet).toBeHidden();

  await expenseRow(page, '숙소').click();
  const edit = page.getByRole('dialog', { name: '지출 수정' });
  await expect(edit.getByRole('textbox', { name: /^환율/ })).toHaveValue('1,400');
  await expect(edit).toBeFocused();
  expect(errors).toEqual([]);
});

test('빠른 정산: 입력하던 지출을 목록에 넣고 바로 공유 방으로 저장한다', async ({ page }) => {
  const errors = watchErrors(page);
  await openQuickPage(page);
  await page.getByRole('textbox', { name: '금액' }).fill('40000');
  await page.getByRole('textbox', { name: '내용' }).fill('저녁');
  await page.getByRole('button', { name: '공유 방으로 저장' }).click();
  const ask = page.getByRole('alertdialog');
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    for (const name of ['취소', '그대로 저장', '지출 추가 후 저장']) {
      await expect(ask.getByRole('button', { name })).toBeVisible();
    }
    await expectCleanLayout(page, `공유 방 저장 확인 ${width}px`);
  }
  await ask.getByRole('button', { name: '지출 추가 후 저장' }).click();
  await expect(page.getByRole('tablist')).toBeVisible();
  await expect(expenseRow(page, '저녁')).toContainText('40,000원');
  await openTab(page, '정산 현황');
  expect(errors).toEqual([]);
});

test('빠른 정산: 넣을 수 없는 지출이면 방을 만들지 않고 고칠 칸으로 데려간다', async ({ page }) => {
  await openQuickPage(page);
  const created: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST') created.push(request.url());
  });
  await page.getByRole('textbox', { name: '금액' }).fill('40000');
  await page.getByRole('button', { name: '직접 지정' }).click();
  await page.getByRole('textbox', { name: '나', exact: true }).fill('10000');
  await page.getByRole('button', { name: '공유 방으로 저장' }).click();
  await page.getByRole('button', { name: '지출 추가 후 저장' }).click();
  await expect(page.getByRole('alert')).toHaveText('나눈 금액의 합이 지출 금액과 같아야 해요.');
  const wrong = page.getByRole('textbox', { name: '친구 1', exact: true });
  await expect(wrong).toBeFocused();
  await expect(wrong).toBeInViewport();
  await sheetsSettled(page);
  expect(page.url()).toContain('#/quick');
  expect(created).toEqual([]);
});
