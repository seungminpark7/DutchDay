/** 지출 입력의 좁은 화면 배치: 날짜·차수 칸, 영수증·말로 적기 버튼 한 줄. */
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { createRoom, expectCleanLayout, openQuick, quickStatus, roomStatus } from './helpers';

const WIDTHS = [360, 390];
const BUTTONS = ['영수증 촬영', '사진 선택', '말로 적기'];

async function box(locator: Locator) {
  const found = await locator.boundingBox();
  if (!found) throw new Error('화면에 없다');
  return { ...found, right: found.x + found.width };
}

async function expectOneRow(page: Page, scope: Page | Locator, screen: string): Promise<void> {
  const buttons = BUTTONS.map((name) => scope.getByRole('button', { name }));
  const boxes = [];
  for (const button of buttons) {
    await expect(button).toBeVisible();
    boxes.push(await box(button));
    // 글자가 한 줄이고 버튼을 넘지 않는다.
    const wrapped = await button.evaluate((element) => {
      const range = document.createRange();
      const tops = new Set<number>();
      for (const node of element.childNodes) {
        if (node.nodeType !== Node.TEXT_NODE) continue;
        range.selectNodeContents(node);
        for (const rect of range.getClientRects()) tops.add(Math.round(rect.top));
      }
      return tops.size > 1 || element.scrollWidth > element.clientWidth;
    });
    expect(wrapped, `${screen}: 줄바꿈`).toBe(false);
  }
  for (const [index, current] of boxes.entries()) {
    expect(Math.abs(current.y - (boxes[0]?.y ?? 0)), `${screen}: 같은 줄`).toBeLessThan(0.5);
    expect(current.height).toBeGreaterThanOrEqual(43.5);
    expect(current.width).toBeGreaterThanOrEqual(43.5);
    const next = boxes[index + 1];
    if (next) expect(current.right).toBeLessThanOrEqual(next.x);
  }
  expect(Math.round(boxes[2]?.width ?? 0)).toBe(44);
  expect(Math.round(boxes[2]?.height ?? 0)).toBe(44);
  await expectCleanLayout(page, screen);
}

for (const width of WIDTHS) {
  test.describe(`${width}px`, () => {
    test.use({ viewport: { width, height: 844 } });
    // 올라오는 중인 시트를 재면 버튼마다 다른 순간의 위치가 나온다.
    test.beforeEach(({ page }) => page.emulateMedia({ reducedMotion: 'reduce' }));

    test('정산 방: 버튼 셋은 한 줄이고, 날짜 칸은 차수 칸을 덮지 않는다', async ({ page }) => {
      await roomStatus(page);
      await createRoom(page);
      await page.reload();
      await page.getByRole('button', { name: '지출 추가' }).click();
      const sheet = page.getByRole('dialog', { name: '지출 추가' });
      await expectOneRow(page, sheet, `지출 추가 ${width}px`);

      await sheet.getByText('외화 · 인분 · 환불 · 날짜').click();
      const date = sheet.getByLabel('날짜', { exact: true });
      const round = sheet.getByRole('textbox', { name: '차수' });
      // 값이 없는 날짜 칸도 눌리지 않아야 한다.
      for (const value of ['2026-12-31', '']) {
        await date.fill(value);
        const [left, right] = [await box(date), await box(round)];
        expect(left.right).toBeLessThanOrEqual(right.x);
        expect(Math.abs(left.height - right.height)).toBeLessThanOrEqual(2);
        expect(Math.abs(left.y - right.y)).toBeLessThanOrEqual(1);
        await expectCleanLayout(page, `날짜·차수 ${width}px`);
      }
    });

    test('빠른 정산: 버튼 셋은 한 줄이다', async ({ page }) => {
      await quickStatus(page, false);
      await openQuick(page);
      await expectOneRow(page, page, `빠른 정산 ${width}px`);
    });
  });
}
