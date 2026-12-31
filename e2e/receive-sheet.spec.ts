/** 총무가 받을 돈의 송금 시트, 초대 링크 공유, Enter 로 칸 옮기기. */
import { expect, test } from '@playwright/test';
import type { Locator } from '@playwright/test';
import {
  addExpense,
  comeBack,
  createRoom,
  expectCleanLayout,
  FAKE_ACCOUNT,
  inviteLink,
  joinRoom,
  newPhone,
  openQuick,
  openSettings,
  openTab,
  storageDump,
  watchErrors,
} from './helpers';

test.use({ viewport: { width: 390, height: 844 } });

/** 두 버튼의 위치와 높이가 같은지 잰다. 올라오는 카드는 애니메이션이 끝날 때까지 다시 잰다. */
const expectSameRow = (left: Locator, right: Locator): Promise<void> =>
  expect(async () => {
    const [a, b] = await Promise.all([left.boundingBox(), right.boundingBox()]);
    if (!a || !b) throw new Error('box');
    expect(Math.abs(a.y - b.y)).toBeLessThan(1);
    expect(Math.abs(a.height - b.height)).toBeLessThan(1);
    expect(a.x + a.width).toBeLessThanOrEqual(b.x);
    // 글자가 두 줄이 되면 버튼이 높아진다.
    expect(b.height).toBeLessThan(56);
  }).toPass();

test('계좌 없는 총무: 송금 시트 위에서 등록하면 새 계좌가 나오고, 받은 돈은 바로 확인 완료다', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await createRoom(page);
  await addExpense(page, '30000', '저녁');
  await openTab(page, '정산 현황');
  await page.getByRole('button', { name: '민수 → 지영 받기 · QR' }).click();
  const pay = page.getByRole('dialog', { name: '민수 → 지영' });
  await expect(pay).toContainText('내 계좌가 아직 없어요.');
  await expect(pay.getByRole('link')).toHaveCount(0);
  await expectCleanLayout(page, '받기 시트 · 계좌 없음');

  const register = pay.getByRole('button', { name: '내 계좌 등록하기' });
  const form = page.getByRole('dialog', { name: '내 계좌 등록' });
  await register.click();
  await form.getByLabel('계좌번호').fill(FAKE_ACCOUNT);
  // 뒤로가기와 Esc 는 겹친 시트만 닫고, 적던 번호는 남지 않는다.
  await page.goBack();
  await expect(form).toBeHidden();
  await expect(pay).toBeVisible();
  await register.click();
  await expect(form.getByLabel('계좌번호')).toHaveValue('');

  await form.getByLabel('은행').selectOption('국민');
  await form.getByLabel('계좌번호').fill(FAKE_ACCOUNT);
  await form.getByLabel('계좌번호').press('Enter');
  await expect(form.getByLabel('예금주')).toBeFocused();
  await page.keyboard.type('김지영');
  await page.keyboard.press('Enter');
  const last = form.getByLabel('카카오페이 송금 링크');
  await expect(last).toBeFocused();
  // 마지막 칸의 Enter 는 저장하지 않고 키보드만 닫는다.
  await page.keyboard.press('Enter');
  await expect(last).not.toBeFocused();
  await expect(form).toBeVisible();
  expect(await storageDump(page)).not.toContain(FAKE_ACCOUNT);
  await form.getByRole('button', { name: '계좌 저장' }).click();
  await expect(form).toBeHidden();

  await expect(pay).toContainText(`국민 ${FAKE_ACCOUNT}`);
  await expect(pay.getByRole('alert')).toContainText('내 것이 맞는지 확인해 주세요.');
  await expect(register).toHaveCount(0);
  await expect(pay.getByRole('button', { name: 'QR 보여주기' })).toBeVisible();
  await expectCleanLayout(page, '받기 시트 · 계좌 있음');
  expect(await storageDump(page)).not.toContain(FAKE_ACCOUNT);

  await pay.getByRole('button', { name: '받았어요' }).click();
  await expect(pay.getByRole('alertdialog', { name: '받았나요?' })).toContainText(
    '민수 님에게 받을 남은 금액 10,000원',
  );
  await pay.getByRole('button', { name: '네, 받았어요' }).click();
  await expect(pay).toBeHidden();
  const record = page.getByRole('listitem', { name: '민수 → 지영 10,000원' });
  await expect(record).toContainText('확인 완료');
  await expect(page.getByRole('button', { name: '받음 확인' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '민수 → 지영 받기 · QR' })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("참여자가 일부를 올렸으면 받기 시트가 '받음 확인'을 누르라고 알린다", async ({
  page,
  browser,
}) => {
  const room = await createRoom(page);
  await addExpense(page, '30000', '저녁');
  const [context, guest] = await newPhone(browser);
  await joinRoom(guest, room, '민수');
  await openTab(guest, '정산 현황');
  await guest.getByRole('button', { name: '민수 → 지영 송금하기' }).click();
  const send = guest.getByRole('dialog', { name: '민수 → 지영' });
  await send.getByRole('button', { name: '송금했어요' }).click();
  await send.getByRole('textbox', { name: '보낸 금액' }).fill('4000');
  await send.getByRole('button', { name: '네, 보냈어요' }).click();
  await expect(send).toBeHidden();
  await context.close();

  await comeBack(page);
  await openTab(page, '정산 현황');
  await expect(page.getByRole('button', { name: '받음 확인' })).toBeVisible();
  await page.getByRole('button', { name: '민수 → 지영 받기 · QR' }).click();
  const pay = page.getByRole('dialog', { name: '민수 → 지영' });
  const note = /이미 4,000원이 확인 대기 중이에요.*새로 기록하지 말고.*'받음 확인'/;
  await expect(pay).toContainText(note);
  await pay.getByRole('button', { name: '받았어요' }).click();
  await expect(pay).toContainText(note);
  await expect(pay.getByRole('textbox', { name: '받은 금액' })).toHaveValue('6,000');
  await expectCleanLayout(page, '받기 시트 · 확인 대기');
});

test('초대 링크 공유: 방 안내와 설정에서 주소만 보내고, 지원하지 않으면 복사만 있다', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const shared: ShareData[] = [];
    Object.assign(window, { shared });
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: (data: ShareData) => {
        shared.push(data);
        return Promise.resolve();
      },
    });
  });
  const room = await createRoom(page);
  const share = page.getByRole('button', { name: '초대 링크 공유' });
  const copy = page.getByRole('button', { name: '초대 링크 복사' });
  await expect(copy).toBeVisible();
  await expect(share).toHaveCount(1);
  // 가장 좁은 화면에서도 복사와 공유는 같은 높이의 한 줄이다.
  const full = page.viewportSize();
  if (!full) throw new Error('viewport');
  await page.setViewportSize({ width: 360, height: full.height });
  await expectSameRow(copy, share);
  await page.setViewportSize(full);
  await share.click();
  await expectCleanLayout(page, '총무 링크 안내');
  await page.getByRole('button', { name: '보관했어요' }).click();
  const settings = await openSettings(page);
  await settings.getByRole('button', { name: '초대 링크 공유' }).click();
  await expectCleanLayout(page, '설정');
  const shared = await page.evaluate(() => (window as unknown as { shared: ShareData[] }).shared);
  const url = `${new URL(page.url()).origin}${inviteLink(room)}`;
  expect(shared).toEqual([{ url }, { url }]);
  expect(JSON.stringify(shared)).not.toContain(room.hostKey);

  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
  });
  await page.reload();
  const again = await openSettings(page);
  await expect(again.getByRole('button', { name: '초대 링크 복사' })).toBeVisible();
  await expect(again.getByRole('button', { name: '초대 링크 공유' })).toHaveCount(0);
  // 공유가 없으면 복사가 한 줄을 다 채운다.
  const alone = again.getByRole('button', { name: '초대 링크 복사' });
  const row = await alone.evaluate((button) => button.parentElement!.clientWidth);
  await expect.poll(async () => (await alone.boundingBox())?.width).toBeCloseTo(row, 0);
});

test('빠른 정산: 차수 → 내용 → 금액 순서로 Enter 를 누르면 지출을 넣는다', async ({ page }) => {
  await openQuick(page);
  const amount = page.getByRole('textbox', { name: '금액', exact: true });
  await page.getByRole('textbox', { name: '차수' }).press('Enter');
  await expect(page.getByRole('textbox', { name: '내용' })).toBeFocused();
  await page.keyboard.type('커피');
  await page.keyboard.press('Enter');
  await expect(amount).toBeFocused();
  // 금액 없이 누르면 까닭을 알리고 금액 칸을 화면에 보인다.
  await page.getByRole('button', { name: '지출 추가' }).click();
  await expect(page.getByRole('alert')).toHaveText('금액을 입력해 주세요.');
  await expect(amount).toBeFocused();
  await expect(amount).toBeInViewport();
  await page.keyboard.type('9000');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main')).toContainText('커피');
  await expect(amount).toHaveValue('');
});

test('지출 시트: 저장이 막히면 접어 둔 직접 지정 칸까지 펼쳐 데려간다', async ({ page }) => {
  await createRoom(page);
  await page.getByRole('button', { name: '지출 추가' }).click();
  const sheet = page.getByRole('dialog', { name: '지출 추가' });
  await sheet.getByRole('textbox', { name: '금액' }).fill('12000');
  await sheet.getByRole('button', { name: /더 보기/ }).click();
  await sheet.getByRole('button', { name: '직접 지정' }).click();
  await sheet.getByRole('textbox', { name: '지영 몫' }).fill('5000');
  await sheet.getByRole('button', { name: /접기/ }).click();
  await sheet.getByRole('button', { name: '추가하기' }).click();
  await expect(sheet.getByRole('alert')).toHaveText('나눈 금액의 합이 지출 금액과 같아야 해요.');
  const share = sheet.getByRole('textbox', { name: '민수 몫' });
  await expect(share).toBeFocused();
  await expect(share).toBeInViewport();
  await page.keyboard.type('4000');
  await page.keyboard.press('Enter');
  await expect(sheet.getByRole('textbox', { name: '수진 몫' })).toBeFocused();
  await page.keyboard.type('3000');
  await page.keyboard.press('Enter');
  await expect(sheet).toBeHidden();
});

test('지출 시트: 금액에서 Enter 는 내용으로 가고, 내용에서 Enter 는 저장한다', async ({ page }) => {
  await createRoom(page);
  await page.getByRole('button', { name: '지출 추가' }).click();
  const sheet = page.getByRole('dialog', { name: '지출 추가' });
  const amount = sheet.getByRole('textbox', { name: '금액' });
  await expect(amount).toHaveAttribute('enterkeyhint', 'next');
  await amount.fill('12000');
  await amount.press('Enter');
  await expect(sheet.getByRole('textbox', { name: '내용' })).toBeFocused();
  await expect(sheet).toBeVisible();
  await page.keyboard.type('커피');
  await page.keyboard.press('Enter');
  await expect(sheet).toBeHidden();
  await expect(page.getByRole('tabpanel')).toContainText('커피');
});
