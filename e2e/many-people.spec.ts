/** 390px: 29명 빠른 정산과 10명 방에서 인원 입력, 목록 접기, 한 줄 넘기기, 같은 금액 묶어 보기. */
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import {
  addExpense,
  allowClipboard,
  copyMessage,
  createRoom,
  expectCleanLayout,
  openTab,
  watchErrors,
} from './helpers';

test.use({ viewport: { width: 390, height: 844 } });
test.beforeEach(({ context, browserName }) => allowClipboard(context, browserName));

/** 옆으로 넘기는 칩 줄. 한 줄이고, 화면 폭을 넘지 않으며, 끝까지 넘길 수 있다. */
async function expectOneRow(group: Locator, lastChip: string): Promise<void> {
  const row = group.locator('.overflow-x-auto');
  // 앞의 조작 뒤 화면이 어디까지 내려와 있는지는 브라우저마다 다르다. 줄을 먼저 화면 안에 둔다.
  await row.scrollIntoViewIfNeeded();
  await expect(row).toBeInViewport({ ratio: 1 });
  const box = await row.boundingBox();
  expect(box!.height).toBeLessThan(70);
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  expect(await row.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
  const last = group.getByRole('button', { name: lastChip, exact: true });
  await expect(last).not.toBeInViewport({ ratio: 0.9 });
  await row.evaluate((element) => {
    element.scrollLeft = element.scrollWidth;
  });
  await expect(last).toBeInViewport({ ratio: 0.9 });
  await row.evaluate((element) => {
    element.scrollLeft = 0;
  });
}

/** PNG 안의 글자는 화면에서 읽을 수 없어, 캔버스에 그린 것을 그림마다 모아 둔다. */
const recordCards = (page: Page) =>
  page.addInitScript(() => {
    const store = window as unknown as { card: string[] };
    let drawing: string[] = [];
    const canvas = CanvasRenderingContext2D.prototype;
    const fillText = Object.getOwnPropertyDescriptor(canvas, 'fillText')!
      .value as CanvasRenderingContext2D['fillText'];
    canvas.fillText = function (this: CanvasRenderingContext2D, text, x, y) {
      drawing.push(text.replaceAll('\u00a0', ' '));
      fillText.call(this, text, x, y);
    };
    const element = HTMLCanvasElement.prototype;
    const toDataURL = Object.getOwnPropertyDescriptor(element, 'toDataURL')!
      .value as HTMLCanvasElement['toDataURL'];
    element.toDataURL = function (this: HTMLCanvasElement, type) {
      store.card = drawing;
      drawing = [];
      return toDataURL.call(this, type);
    };
  });
/** 마지막으로 만든 PNG 의 '참여자별 분담' 아래 글자. */
const cardSection = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const { card } = window as unknown as { card: string[] };
    const rest = card.slice(card.indexOf('참여자별 분담') + 1);
    // 지출 내역을 넣었으면 그 앞까지다.
    const end = rest.indexOf('지출 내역');
    return rest.slice(0, end < 0 ? -1 : end);
  });
const GROUPED = [
  ...['나', '받을 돈 965,440원', '분담 34,480원'],
  ...['나 제외 28명', '보낼 돈 각 34,480원', '분담 각 34,480원'],
];

const naturalHeight = (image: Locator) =>
  image.evaluate((element) => (element as HTMLImageElement).naturalHeight);

test('29명 빠른 정산: 인원 입력부터 정산표와 단톡방 메시지까지', async ({ page }) => {
  const errors = watchErrors(page);
  await recordCards(page);
  await page.goto('/#/quick');

  // 1. 숫자를 눌러 바로 적는다.
  const headcount = page.getByRole('group', { name: '인원' });
  const input = page.getByRole('textbox', { name: '인원 직접 입력' });
  await expect(input).toHaveAttribute('inputmode', 'numeric');
  await input.click();
  await input.fill('99');
  await expect(headcount).toContainText('50명으로 맞췄어요.');
  await expectCleanLayout(page, '인원 · 범위 밖');
  await input.fill('');
  await input.press('Enter');
  await expect(input).toHaveValue('4');
  // 누르면 빈 칸이라 지금 인원 뒤에 붙지 않는다. 적지 않고 나가면 그대로다.
  await input.click();
  await expect(input).toHaveValue('');
  await expect(input).toHaveAttribute('placeholder', '4');
  await input.blur();
  await expect(input).toHaveValue('4');
  await input.click();
  await page.keyboard.type('28');
  await page.getByRole('button', { name: '인원 늘리기' }).click();
  await expect(input).toHaveValue('29');
  await input.click();
  await page.keyboard.type('29');
  await expect(headcount).toContainText('29명');
  await page.getByRole('button', { name: '바로 시작' }).click();
  await expect(page.getByRole('heading', { name: '함께한 사람 29명' })).toBeVisible();

  // 2. 참여자는 접혀 있고, 접힌 채로도 사람을 추가할 수 있다.
  const chips = page.getByRole('button', { name: /^친구 \d+ 빼기$/ });
  await expect(chips).toHaveCount(6);
  await expectCleanLayout(page, '29명 · 접힘');
  await page.getByRole('button', { name: '참여자 29명 모두 보기' }).click();
  await expect(chips).toHaveCount(28);
  await expectCleanLayout(page, '29명 · 펼침');
  await page.getByRole('button', { name: '접기', exact: true }).click();
  await expect(chips).toHaveCount(6);

  // 3. 빈 닉네임은 알리고 입력 칸으로 돌아간다.
  const adder = page.getByRole('textbox', { name: '사람 추가' });
  await page.getByRole('button', { name: '추가', exact: true }).click();
  await expect(page.getByText('닉네임을 입력해 주세요.')).toBeVisible();
  await expect(adder).toBeFocused();
  await expectCleanLayout(page, '빈 닉네임 안내');
  await adder.fill('민수');
  await expect(page.getByText('닉네임을 입력해 주세요.')).toHaveCount(0);
  await adder.fill('');

  // 4. 결제한 사람과 함께한 사람은 한 줄이다.
  const payers = page.getByRole('group', { name: '결제한 사람' });
  const people = page.getByRole('group', { name: '함께한 사람' });
  await expectOneRow(payers, '친구 28');
  await expectOneRow(people, '친구 28');
  await people.getByRole('button', { name: '친구 2', exact: true }).click();
  await expect(people).toContainText('빠진 사람: 친구 2');
  await people.getByRole('button', { name: '펼쳐 보기' }).click();
  await expect(people.getByRole('button', { name: '친구 28', exact: true })).toBeVisible();
  expect((await people.boundingBox())!.height).toBeGreaterThan(200);
  await expectCleanLayout(page, '함께한 사람 · 펼침');
  await people.getByRole('button', { name: '친구 2', exact: true }).click();
  await expect(people).not.toContainText('빠진 사람:');
  await people.getByRole('button', { name: '접기' }).click();
  await expectOneRow(people, '친구 28');

  // 5. 29명으로 나누어떨어져 한 사람에 34,480원이다.
  await page.getByRole('textbox', { name: '금액' }).fill('999920');
  await page.getByRole('button', { name: '지출 추가' }).click();
  const opener = page.getByRole('button', { name: '단톡방 메시지 만들기' });
  const summary = '■ 보낼 돈\n- 나 제외 28명 → 나  각 34,480원\n\n';
  expect(await copyMessage(page, opener)).toContain(summary);

  const image = page.getByRole('dialog', { name: '정산표 이미지' });
  const preview = image.getByRole('img', { name: '정산표 이미지 미리보기' });
  const toggle = image.getByRole('switch', { name: /^같은 금액 묶어 보기/ });
  await page.getByRole('button', { name: '표(이미지) 공유' }).click();
  await expect(preview).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await expectCleanLayout(page, '29명 · 정산표');
  // 6. 참여자별 분담도 묶인다.
  expect(await cardSection(page)).toEqual(GROUPED);
  const short = await naturalHeight(preview);
  await toggle.click();
  // 송금 28줄과 참여자 29명이 모두 펼쳐진다. 그림은 2배 해상도다.
  await expect.poll(() => naturalHeight(preview)).toBeGreaterThan(short + 3400);
  const full = await cardSection(page);
  expect(full).toHaveLength(29 * 3);
  expect(full).toContain('친구 28');
  await image.getByRole('button', { name: '닫기' }).click();
  await expect(image).toBeHidden();

  const all = Array.from({ length: 28 }, (_, index) => `- 친구 ${index + 1} → 나: 34,480원`);
  expect(await copyMessage(page, opener)).toContain(`■ 보낼 돈\n${all.join('\n')}\n`);

  // 7. 새로고침해도 끈 채로 열린다. 메시지 시트에서 켜면 정산표도 따른다.
  await page.reload();
  await page.getByRole('button', { name: '표(이미지) 공유' }).click();
  await expect(preview).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  expect(await cardSection(page)).toEqual(full);
  await image.getByRole('button', { name: '닫기' }).click();
  await expect(image).toBeHidden();
  await opener.click();
  const message = page.getByRole('dialog', { name: '단톡방 메시지' });
  const messageToggle = message.getByRole('switch', { name: /^같은 금액 묶어 보기/ });
  await expect(messageToggle).toHaveAttribute('aria-checked', 'false');
  await expectCleanLayout(page, '29명 · 단톡방 메시지');
  await messageToggle.click();
  await expect(message.getByRole('textbox', { name: '보낼 메시지' })).toHaveValue(
    /나 제외 28명 → 나 {2}각 34,480원/,
  );
  await message.getByRole('button', { name: '닫기' }).click();
  await expect(message).toBeHidden();
  await page.reload();
  await page.getByRole('button', { name: '표(이미지) 공유' }).click();
  await expect(preview).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  expect(await cardSection(page)).toEqual(GROUPED);
  expect(errors).toEqual([]);
});

test('10명 방: 지출 시트와 단톡방 메시지에도 같은 방식을 쓴다', async ({ page }) => {
  const errors = watchErrors(page);
  const names = ['승민', '민수', '수진', '지훈', '유리', '태형', '서연', '하준', '도윤', '예린'];
  await createRoom(page, names);
  await page.getByRole('button', { name: '지출 추가' }).click();
  const sheet = page.getByRole('dialog', { name: '지출 추가' });
  await expectOneRow(sheet.getByRole('group', { name: '결제한 사람' }), '예린');
  await expectOneRow(sheet.getByRole('group', { name: '함께한 사람' }), '예린');
  await expectCleanLayout(page, '10명 방 · 지출 추가');
  await sheet.getByRole('button', { name: '닫기' }).click();
  await expect(sheet).toBeHidden();
  await addExpense(page, '350000', '저녁');
  await openTab(page, '정산 현황');
  const text = await copyMessage(page, page.getByRole('button', { name: '단톡방 메시지 만들기' }));
  expect(text).toContain(
    `■ 보낼 돈\n- 승민에게 각 35,000원 (9명)\n  ${names.slice(1).join(', ')}\n`,
  );
  await expectCleanLayout(page, '10명 방 · 정산 현황');
  expect(errors).toEqual([]);
});
