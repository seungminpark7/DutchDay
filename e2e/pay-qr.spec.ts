/** 390px: 송금 QR 의 토스 ↔ 카카오페이 전환과 카카오페이만 등록한 사람. */
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { tossUrl } from '../src/lib/banks';
import {
  addExpense,
  createRoom,
  expectCleanLayout,
  FAKE_ACCOUNT,
  openTab,
  PAY_LINK,
  registerHostAccount,
  scanQr,
  watchErrors,
} from './helpers';

test.use({ viewport: { width: 390, height: 844 } });

const GUIDE = '카메라로 찍고 금액을 입력해 주세요.';

/** 지영(총무)이 30,000원을 내고, 민수가 지영에게 보낼 10,000원의 송금 시트를 연다. */
async function openTransfer(page: Page, options?: { withBank: boolean }) {
  const room = await createRoom(page);
  await registerHostAccount(page, room, options);
  await page.reload();
  await addExpense(page, '30000', '저녁');
  await openTab(page, '정산 현황');
  await page.getByRole('button', { name: '민수 → 지영 받기 · QR' }).click();
  const sheet = page.getByRole('dialog', { name: '민수 → 지영' });
  await sheet.getByRole('button', { name: 'QR 보여주기' }).click();
  return sheet;
}

test('계좌와 카카오페이가 있으면 토스와 카카오페이 QR 을 바꿔 보여 준다', async ({ page }) => {
  const errors = watchErrors(page);
  const sheet = await openTransfer(page);
  const toss = sheet.getByRole('img', { name: '토스 송금 QR 코드' });
  const kakao = sheet.getByRole('img', { name: '카카오페이 송금 QR 코드' });
  const tab = (name: string) => sheet.getByRole('button', { name, exact: true });

  await expect(toss).toBeVisible();
  expect(await scanQr(toss)).toBe(tossUrl('국민', FAKE_ACCOUNT, 10_000));
  // 방금 등록한 계좌라도 받는 본인에게는 등록·변경 경고를 보이지 않는다.
  await expect(sheet.getByRole('alert')).toHaveCount(0);
  const box = await toss.boundingBox();

  await tab('카카오페이').click();
  await expect(tab('카카오페이')).toHaveAttribute('aria-pressed', 'true');
  await expect(toss).toHaveCount(0);
  expect(await scanQr(kakao)).toBe(PAY_LINK);
  await expect(sheet).toContainText(GUIDE);
  await expect(sheet).toContainText('10,000원');
  // 두 QR 의 크기와 자리가 같다.
  expect((await kakao.boundingBox())?.width).toBe(box?.width);
  await expectCleanLayout(page, '송금 시트 · 카카오페이 QR');

  await tab('토스').click();
  await expect(toss).toBeVisible();
  await expect(kakao).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('카카오페이 링크만 있는 사람도 QR 을 보여 준다', async ({ page }) => {
  const errors = watchErrors(page);
  const sheet = await openTransfer(page, { withBank: false });
  const kakao = sheet.getByRole('img', { name: '카카오페이 송금 QR 코드' });
  await expect(kakao).toBeVisible();
  expect(await scanQr(kakao)).toBe(PAY_LINK);
  await expect(sheet).toContainText(GUIDE);
  await expect(sheet.getByRole('group', { name: 'QR 종류' })).toHaveCount(0);
  await expect(sheet.getByRole('img', { name: '토스 송금 QR 코드' })).toHaveCount(0);
  await expectCleanLayout(page, '송금 시트 · 카카오페이만');
  expect(errors).toEqual([]);
});
