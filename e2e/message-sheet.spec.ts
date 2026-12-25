/** 전달 메시지 시트: 390px 에서 열기 → 수정 → 복사, 받는 사람 바꾸기, 공유 버튼. */
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import {
  addExpense,
  allowClipboard,
  copied,
  createRoom,
  expectCleanLayout,
  openTab,
} from './helpers';

test.use({ viewport: { width: 390, height: 844 } });

test.beforeEach(async ({ context, browserName }) => {
  await allowClipboard(context, browserName);
});

/** 공유 지원 여부를 정한다. 엔진마다 다르므로 테스트가 직접 고정한다. 페이지를 열기 전에 부른다. */
const stubShare = (page: Page, supported: boolean) =>
  page.addInitScript((on) => {
    const calls: ShareData[] = [];
    Object.assign(window, { shareCalls: calls });
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: on
        ? (data: ShareData) => {
            calls.push(data);
            return Promise.reject(new DOMException('cancelled', 'AbortError'));
          }
        : undefined,
    });
  }, supported);

async function setUp(page: Page): Promise<void> {
  await createRoom(page);
  // 화면보다 긴 글이 되게 지출을 몇 건 넣는다.
  for (const title of ['아침', '점심', '저녁', '카페']) await addExpense(page, '30000', title);
  await openTab(page, '정산 현황');
}

test('단톡방 메시지를 고쳐서 복사하고 원래대로 되돌린다', async ({ page }) => {
  await stubShare(page, false);
  await setUp(page);
  await page.getByRole('button', { name: '단톡방 메시지 만들기' }).click();
  const sheet = page.getByRole('dialog', { name: '단톡방 메시지' });
  const box = sheet.getByRole('textbox', { name: '보낼 메시지' });
  const copy = sheet.getByRole('button', { name: '복사', exact: true });
  await expect(box).toHaveValue(/제주 여행/);
  const original = await box.inputValue();
  // 긴 글은 시트 본문이 스크롤하고, 아래 버튼은 화면 안에 남는다. 글칸 안에는 스크롤이 없다.
  await expect(copy).toBeInViewport({ ratio: 1 });
  expect(await box.evaluate((area) => area.scrollHeight - area.clientHeight)).toBeLessThanOrEqual(
    1,
  );
  await expect(sheet.getByRole('button', { name: '공유' })).toHaveCount(0);
  await expectCleanLayout(page, '단톡방 메시지');

  await expect(sheet.getByRole('button', { name: '원래대로' })).toHaveCount(0);
  const edited = `다들 고생했어!\n${original}`;
  await box.fill(edited);
  await copy.click();
  await expect(sheet.getByText('복사했어요.')).toBeVisible();
  expect(await copied(page)).toBe(edited);
  await expect(copy).toBeInViewport({ ratio: 1 });

  await sheet.getByRole('button', { name: '원래대로' }).click();
  await expect(box).toHaveValue(original);
  await box.fill('   ');
  await expect(copy).toBeDisabled();
});

test('개인 메시지: 시트에서 받는 사람을 바꾸고, 고친 글을 공유한다', async ({ page }) => {
  await stubShare(page, true);
  await setUp(page);
  await page.getByRole('button', { name: '민수 개인 메시지 만들기' }).click();
  const sheet = page.getByRole('dialog', { name: /에게 보낼 메시지$/ });
  const box = sheet.getByRole('textbox', { name: '보낼 메시지' });
  await expect(sheet).toHaveAccessibleName('민수에게 보낼 메시지');
  await expect(box).toHaveValue(/민수 님 정산 내역/);
  await sheet
    .getByRole('group', { name: '받는 사람' })
    .getByRole('button', { name: '수진' })
    .click();
  await expect(sheet).toHaveAccessibleName('수진에게 보낼 메시지');
  await expect(box).toHaveValue(/수진 님 정산 내역/);
  await expectCleanLayout(page, '개인 메시지');

  await box.fill('수진아 확인 부탁해');
  const share = sheet.getByRole('button', { name: '공유' });
  await expect(share).toBeInViewport({ ratio: 1 });
  await share.click();
  const calls = () =>
    page.evaluate(() => (window as unknown as { shareCalls: ShareData[] }).shareCalls);
  expect(await calls()).toEqual([{ text: '수진아 확인 부탁해' }]);
  // 공유 시트를 닫은 것은 알리지 않는다.
  await expect(sheet.getByText('공유하지 못했어요', { exact: false })).toHaveCount(0);
});
