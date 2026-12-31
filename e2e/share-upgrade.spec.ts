/** 표(이미지) 공유, 토스 QR, 한글 금액과 1인당 미리보기, 히어로 카드, 인원 스테퍼, 로그인 시트. */
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { tossUrl } from '../src/lib/banks';
import {
  addExpense,
  createRoom,
  expectCleanLayout,
  FAKE_ACCOUNT,
  joinRoom,
  newPhone,
  openQuick,
  openTab,
  registerHostAccount,
  scanQr as scan,
  watchErrors,
  allowClipboard,
  copyMessage,
  signSheet,
} from './helpers';

/** 390px 휴대폰에서 시트까지 잘리지 않는지 본다. */
test.use({ viewport: { width: 390, height: 844 } });

const natural = (image: Locator): Promise<{ width: number; height: number }> =>
  image.evaluate((element: HTMLImageElement) => ({
    width: element.naturalWidth,
    height: element.naturalHeight,
  }));

async function roomWithExpense(page: Page) {
  const room = await createRoom(page);
  await page.getByRole('button', { name: '보관했어요' }).click();
  await addExpense(page, '30000', '저녁');
  await registerHostAccount(page, room);
  await page.reload();
  await openTab(page, '정산 현황');
  return room;
}

test('정산표 이미지: 미리보기를 만들고 PNG 로 저장한다. 계좌는 고른 때만 넣고 지출 내역은 뺄 수 있다', async ({
  page,
}) => {
  const errors = watchErrors(page);
  // 파일 공유가 없는 브라우저로 고정해 저장 버튼만 확인한다.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: undefined });
  });
  await roomWithExpense(page);

  const open = page.getByRole('button', { name: '표(이미지) 공유' });
  const sheet = page.getByRole('dialog', { name: '정산표 이미지' });
  const preview = sheet.getByRole('img', { name: '정산표 이미지 미리보기' });
  await open.click();
  await expect(preview).toBeVisible();
  await expect(sheet).toContainText('계좌번호는 넣지 않았어요.');
  await expect(sheet.getByRole('button', { name: '단톡방에 공유' })).toHaveCount(0);
  const plain = await natural(preview);
  // 390px 카드를 2배로 그린다.
  expect(plain.width).toBe(780);
  await expectCleanLayout(page, '정산표 이미지');

  // 토글은 바깥 카드에만 있다. '지출 항목 넣기'의 기본값이 켬이라 지출 내역이 든 채로 연다.
  await expect(sheet.getByRole('switch')).toHaveCount(0);
  const items = page.getByRole('switch', { name: /^지출 항목 넣기/ });
  await sheet.getByRole('button', { name: '닫기', exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(items).toBeChecked();
  await items.click();
  await open.click();
  await expect.poll(async () => (await natural(preview)).height).toBeLessThan(plain.height);

  const saving = page.waitForEvent('download');
  await sheet.getByRole('button', { name: '표 저장하기' }).click();
  const download = await saving;
  // WebKit 은 내려받는 이름의 공백을 '_' 로 바꿔 제안한다.
  expect(download.suggestedFilename()).toMatch(/^DutchDay_제주[ _]여행\.png$/);
  const file = await readFile(await download.path());
  expect(file.subarray(1, 4).toString()).toBe('PNG');
  await sheet.getByRole('button', { name: '닫기', exact: true }).click();
  await expect(sheet).toBeHidden();

  await items.click();
  await page.getByRole('switch', { name: /^계좌번호 · 카카오페이 링크 넣기/ }).click();
  await open.click();
  await expect(sheet).toContainText('계좌번호가 들어간 표예요.');
  await expect.poll(async () => (await natural(preview)).height).toBeGreaterThan(plain.height);
  expect(errors).toEqual([]);
});

test('정산표 이미지: 파일 공유를 지원하면 OS 공유 시트로 PNG 를 보낸다', async ({ page }) => {
  await page.addInitScript(() => {
    const shared: string[] = [];
    Object.assign(window, { shared });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true });
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: ({ files = [] }: ShareData) => {
        shared.push(...files.map((file) => `${file.name} ${file.type}`));
        return Promise.resolve();
      },
    });
  });
  await roomWithExpense(page);
  await page.getByRole('button', { name: '표(이미지) 공유' }).click();
  const sheet = page.getByRole('dialog', { name: '정산표 이미지' });
  await sheet.getByRole('button', { name: '단톡방에 공유' }).click();
  await expect(sheet.getByRole('button', { name: '표 저장하기' })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { shared: string[] }).shared)).toEqual([
    'DutchDay_제주 여행.png image/png',
  ]);
});

test('송금 화면: QR 보여주기로 바꾸면 토스 송금 주소가 담긴 QR 이 나온다', async ({ page }) => {
  const errors = watchErrors(page);
  await roomWithExpense(page);
  await page.getByRole('button', { name: '민수 → 지영 받기 · QR' }).click();
  const sheet = page.getByRole('dialog', { name: '민수 → 지영' });
  // 받을 총무의 화면에는 보내는 버튼이 없다.
  await expect(sheet.getByRole('button', { name: '계좌번호 복사' })).toBeVisible();
  await expect(sheet.getByRole('link', { name: '토스로 송금' })).toHaveCount(0);
  await sheet.getByRole('button', { name: 'QR 보여주기' }).click();
  const code = sheet.getByRole('img', { name: '토스 송금 QR 코드' });
  await expect(code).toBeVisible();
  await expect(sheet).toContainText(
    '상대 폰 카메라로 찍으면 토스가 열리고 계좌와 금액이 채워져요.',
  );
  await expect(sheet).toContainText('10,000원');
  await expect(sheet).toContainText('민수: 낸 돈 0원 · 분담 10,000원');
  await expect(sheet.getByRole('link', { name: '토스로 송금' })).toHaveCount(0);
  expect(await scan(code)).toBe(tossUrl('국민', FAKE_ACCOUNT, 10_000));
  await expectCleanLayout(page, '송금 시트 · QR');
  await sheet.getByRole('button', { name: '계좌 · 복사' }).click();
  await expect(code).toHaveCount(0);
  await expect(sheet.getByRole('button', { name: '계좌번호 복사' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('지출 시트: 금액을 한글로 읽어 주고 1인당 금액을 바로 보여 준다', async ({ page }) => {
  await createRoom(page);
  await page.getByRole('button', { name: '보관했어요' }).click();
  await page.getByRole('button', { name: '지출 추가' }).click();
  const sheet = page.getByRole('dialog', { name: '지출 추가' });
  const amount = sheet.getByRole('textbox', { name: '금액' });
  const each = sheet.getByRole('status', { name: '1인당 금액' });
  await expect(each).toHaveCount(0);
  await amount.fill('200000');
  await expect(amount).toHaveAccessibleDescription('20만원');
  await expect(each).toHaveText('3명이 1인당 66,666원 (2명은 66,667원)');
  await sheet
    .getByRole('group', { name: '함께한 사람' })
    .getByRole('button', { name: '수진' })
    .click();
  await expect(each).toHaveText('2명이 1인당 100,000원');
  await amount.fill('12500');
  await expect(amount).toHaveAccessibleDescription('1만 2천 5백원');
  await expectCleanLayout(page, '지출 시트 · 한글 금액');
});

test('정산 현황: 내가 받을 돈과 보낼 돈을 크게 보이고, 송금 목록을 내 것과 친구끼리로 나눈다', async ({
  page,
  browser,
}) => {
  const room = await roomWithExpense(page);
  const mine = page.getByRole('group', { name: '내 정산 요약' });
  await expect(mine).toContainText('내가 받을 돈 20,000원');
  await expect(mine).toContainText('2명에게 받으면 끝나요');
  await expect(page.getByRole('region', { name: '받을 돈' }).getByRole('listitem')).toHaveCount(2);
  await expectCleanLayout(page, '정산 현황 · 총무');

  const [context, guest] = await newPhone(browser);
  await guest.setViewportSize({ width: 390, height: 844 });
  await joinRoom(guest, room, '민수');
  await openTab(guest, '정산 현황');
  const theirs = guest.getByRole('group', { name: '내 정산 요약' });
  await expect(theirs).toContainText('내가 보낼 돈 10,000원');
  await expect(theirs).toContainText('1명에게 보내면 끝나요');
  await expect(guest.getByRole('region', { name: '보낼 돈' })).toContainText('민수 → 지영');
  await expect(guest.getByRole('region', { name: '친구끼리' })).toContainText('수진 → 지영');
  await expectCleanLayout(guest, '정산 현황 · 참여자');
  await context.close();
});

test('빠른 정산: 인원만 고르면 바로 정산하고, 새로고침하면 이어서 한다', async ({ page }) => {
  await page.goto('/#/quick');
  const headcount = page.getByRole('group', { name: '인원' });
  await expect(headcount).toContainText('4명');
  await page.getByRole('button', { name: '인원 늘리기' }).click();
  await expect(headcount).toContainText('5명');
  await expectCleanLayout(page, '빠른 정산 · 인원');
  await page.getByRole('button', { name: '바로 시작' }).click();
  await expect(page.getByRole('heading', { name: '함께한 사람 5명' })).toBeVisible();
  await page.getByRole('textbox', { name: '금액' }).fill('45000');
  await expect(page.getByRole('status', { name: '1인당 금액' })).toHaveText('5명이 1인당 9,000원');
  await expect(page.getByRole('textbox', { name: '금액' })).toHaveAccessibleDescription(
    '4만 5천원',
  );
  await page.getByRole('button', { name: '지출 추가' }).click();
  const mine = page.getByRole('group', { name: '내 정산 요약' });
  await expect(mine).toContainText('내가 받을 돈 36,000원');
  await expect(mine).toContainText('4명에게 받으면 끝나요');
  await page.reload();
  await expect(page.getByRole('heading', { name: '함께한 사람 5명' })).toBeVisible();
  await expect(headcount).toHaveCount(0);
});

test('빠른 정산: 이름 넣기 단계에서 자주 쓰는 참여자를 한 번에 불러온다', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      'dutchday:people:v1',
      JSON.stringify({
        names: ['민수', '수진'],
        groups: [{ name: '점심팀', members: ['민수', '수진'] }],
      }),
    );
  });
  await page.goto('/#/quick');
  await page.getByRole('button', { name: '이름 넣고 시작' }).click();
  await page.getByLabel('내 닉네임 (총무)').fill('지영');
  await page.getByRole('button', { name: '점심팀 그룹 2명 넣기' }).click();
  await expect(page.getByLabel('친구 1 이름')).toHaveValue('민수');
  await expect(page.getByLabel('친구 2 이름')).toHaveValue('수진');
  await page.getByRole('button', { name: '시작하기' }).click();
  await expect(page.getByRole('heading', { name: '함께한 사람 4명' })).toBeVisible();
  for (const name of ['민수', '수진', '친구 3']) {
    await expect(page.getByRole('button', { name: `${name} 빼기` })).toBeVisible();
  }
});

test('빠른 정산: 저장한 계좌가 있으면 QR 을 보여 주고, 표와 요약 글에는 고른 때만 계좌를 넣는다', async ({
  page,
  context,
  browserName,
}) => {
  await allowClipboard(context, browserName);
  const errors = watchErrors(page);
  await page.addInitScript((accountNo) => {
    localStorage.setItem(
      'dutchday:saved-account:v1',
      JSON.stringify([{ bank: '국민', accountNo, holder: '김지영' }]),
    );
  }, FAKE_ACCOUNT);
  await openQuick(page);
  await page.getByLabel('사람 추가').fill('민수');
  await page.getByLabel('사람 추가').press('Enter');
  await page.getByRole('textbox', { name: '금액' }).fill('20000');
  await page.getByRole('button', { name: '지출 추가' }).click();

  await page.getByRole('button', { name: 'QR 보여주기' }).click();
  const qr = page.getByRole('dialog', { name: 'QR 보여주기' });
  await expect(qr).toContainText('민수 → 나');
  expect(await scan(qr.getByRole('img', { name: '토스 송금 QR 코드' }))).toBe(
    tossUrl('국민', FAKE_ACCOUNT, 10_000),
  );
  await expectCleanLayout(page, '빠른 정산 · QR');
  await qr.getByRole('button', { name: '닫기', exact: true }).click();
  await expect(qr).toBeHidden();

  const toggle = page.getByRole('switch', { name: /내 계좌번호 넣기/ });
  await expect(toggle).not.toBeChecked();
  await page.getByRole('button', { name: '표(이미지) 공유' }).click();
  const sheet = page.getByRole('dialog', { name: '정산표 이미지' });
  const preview = sheet.getByRole('img', { name: '정산표 이미지 미리보기' });
  await expect(preview).toBeVisible();
  await expect(sheet).toContainText('계좌번호는 넣지 않았어요.');
  const without = (await natural(preview)).height;
  await sheet.getByRole('button', { name: '닫기', exact: true }).click();
  // 토글은 복사·표 버튼 위에 있고, 켠 때에만 요약 글에도 계좌가 들어간다.
  const copy = page.getByRole('button', { name: '단톡방 메시지 만들기' });
  const toggleBox = await toggle.boundingBox();
  const copyBox = await copy.boundingBox();
  expect(toggleBox!.y + toggleBox!.height).toBeLessThanOrEqual(copyBox!.y);
  await expect(toggle).toContainText('단톡방 메시지와 표(이미지)에 함께 넣어요.');
  // '지출 항목 넣기'는 그 아래, 복사·표 버튼 위에 있다.
  const itemsBox = await page.getByRole('switch', { name: /^지출 항목 넣기/ }).boundingBox();
  expect(toggleBox!.y + toggleBox!.height).toBeLessThanOrEqual(itemsBox!.y);
  expect(itemsBox!.y + itemsBox!.height).toBeLessThanOrEqual(copyBox!.y);
  const plain = await copyMessage(page, copy);
  expect(plain).toContain('민수 → 나');
  expect(plain).not.toContain(FAKE_ACCOUNT);
  await toggle.click();
  expect(await copyMessage(page, copy)).toContain(`- 나: 국민 ${FAKE_ACCOUNT} (예금주 김지영)`);
  await page.getByRole('button', { name: '표(이미지) 공유' }).click();
  await expect(sheet).toContainText('계좌번호가 들어간 표예요.');
  await expect.poll(async () => (await natural(preview)).height).toBeGreaterThan(without);
  expect(errors).toEqual([]);
});

test('로그인 시트의 문구를 정돈했고, 8자 안내는 새 계정에만 있다', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '로그인', exact: true }).click();
  const sheet = signSheet(page);
  await expect(sheet.getByRole('heading', { name: '로그인', exact: true })).toBeVisible();
  await expect(sheet.getByText('8자 이상', { exact: false })).toHaveCount(0);
  await expect(sheet).toContainText('로그인하면 다른 기기에서도 방·계좌·참여자가 이어져요.');
  await expect(sheet.getByRole('group', { name: '로그인 방법' })).toBeVisible();
  await expect(sheet.getByText('로그인 방법', { exact: true })).toHaveCount(0);
  const password = sheet.getByLabel('비밀번호', { exact: true });
  await expect(password).toHaveAttribute('placeholder', '비밀번호 입력');
  await sheet.getByRole('button', { name: '새 계정', exact: true }).click();
  await expect(sheet.getByRole('heading', { name: '새 계정', exact: true })).toBeVisible();
  await expect(password).toHaveAttribute('placeholder', '8자 이상');
  await expect(password).toHaveAccessibleDescription(/^8자 이상으로 정해 주세요/);
  await expectCleanLayout(page, '로그인 시트');
});

test('동작 줄이기를 켜면 시트의 움직임이 없다', async ({ page }) => {
  const animation = async (): Promise<string> => {
    await page.goto('/');
    await page.getByRole('button', { name: '로그인', exact: true }).click();
    return page.getByRole('dialog').evaluate((el) => getComputedStyle(el).animationName);
  };
  expect(await animation()).toBe('sheet');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.reload();
  expect(await animation()).toBe('none');
});
