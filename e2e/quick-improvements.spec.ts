/** 빠른 정산의 이름 바로 고치기·영수증 인식·지출 없이 저장, 설정의 버튼 구성과 바뀐 문구. */
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import {
  createRoom,
  expectCleanLayout,
  openQuick,
  openSettings,
  openTab,
  VERSION_HEADER,
  watchErrors,
  manageMember,
  openGuide,
} from './helpers';

const DRAFT = { total: '45000', currency: 'KRW', merchant: '흑돼지 식당', date: null, items: [] };

async function quickWithFriends(page: Page): Promise<void> {
  await page.goto('/#/quick');
  await page.getByRole('button', { name: '바로 시작' }).click();
}

test('빠른 정산: 친구 이름을 눌러 바로 고치면 넣어 둔 지출에도 반영된다', async ({ page }) => {
  const errors = watchErrors(page);
  await quickWithFriends(page);
  await page.getByRole('textbox', { name: '금액' }).fill('40000');
  await page.getByRole('textbox', { name: '내용' }).fill('저녁');
  await page
    .getByRole('group', { name: '결제한 사람' })
    .getByRole('button', { name: '친구 1' })
    .click();
  await page.getByRole('button', { name: '지출 추가' }).click();
  await expect(page.getByText('친구 1 결제 · 4명 · 균등')).toBeVisible();

  await page.getByRole('button', { name: '친구 1 이름 바꾸기' }).click();
  const input = page.getByRole('textbox', { name: '친구 1 새 이름' });
  await expect(input).toBeFocused();
  await expectCleanLayout(page, '빠른 정산 · 이름 고치기');
  await input.fill('친구 2');
  await input.press('Enter');
  await expect(page.getByRole('alert')).toHaveText('같은 이름이 이미 있어요.');
  await input.fill('지영');
  await input.press('Enter');
  await expect(page.getByRole('button', { name: '지영 이름 바꾸기' })).toBeFocused();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByText('지영 결제 · 4명 · 균등')).toBeVisible();
  await expect(page.getByText('나 → 지영')).toBeVisible();

  // 새로고침해도 남고, X 는 그대로 빼기다.
  await page.reload();
  await expect(page.getByText('지영 결제 · 4명 · 균등')).toBeVisible();
  await page.getByRole('button', { name: '친구 3 빼기' }).click();
  await expect(page.getByRole('heading', { name: '함께한 사람 3명' })).toBeVisible();
  await expectCleanLayout(page, '빠른 정산 · 이름 고친 뒤');
  expect(errors).toEqual([]);
});

test("빠른 정산: Enter 로 넣으면 첫 칸인 '금액'으로, 버튼이나 수정이면 키보드를 닫는다", async ({
  page,
}) => {
  await quickWithFriends(page);
  const amount = page.getByRole('textbox', { name: '금액' });
  const title = page.getByRole('textbox', { name: '내용' });
  const typing = () => page.evaluate(() => document.activeElement instanceof HTMLInputElement);
  await amount.fill('40000');
  await amount.press('Enter');
  await expect(title).toBeFocused();
  await title.fill('저녁');
  await title.press('Enter');
  await expect(amount).toBeFocused();
  await expect(amount).toHaveValue('');
  await expect(amount).toBeInViewport();
  await page.keyboard.type('12000');
  await page.keyboard.press('Enter');
  await expect(title).toBeFocused();
  await page.keyboard.type('coffee');
  await page.getByRole('button', { name: '지출 추가' }).click();
  await expect(page.getByText('2차 · coffee')).toBeVisible();
  expect(await typing()).toBe(false);

  await page.getByRole('button', { name: /수정$/ }).first().click();
  await title.fill('저녁 식사');
  await title.press('Enter');
  await expect(page.getByRole('button', { name: '지출 추가' })).toBeVisible();
  expect(await typing()).toBe(false);
});

test('빠른 정산: 지출이 없어도 참여자와 방 이름으로 공유 방을 만든다', async ({ page }) => {
  await quickWithFriends(page);
  await page.getByRole('button', { name: '친구 1 이름 바꾸기' }).click();
  await page.getByRole('textbox', { name: '친구 1 새 이름' }).fill('민수');
  await page.getByRole('textbox', { name: '친구 1 새 이름' }).press('Enter');
  await expect(page.getByRole('heading', { name: '정산 결과' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '공유 방으로 저장' })).toBeVisible();
  await page.getByLabel('방 이름').fill('제주 여행');
  await page.getByRole('button', { name: '공유 방으로 저장' }).click();
  await expect(page.getByRole('tablist')).toBeVisible();
  await expect(page.getByRole('heading', { name: '제주 여행' })).toBeVisible();
  await expect(page.getByText('아직 지출이 없어요.')).toBeVisible();
  await expect(page.getByText('0건 · 4명')).toBeVisible();
  const settings = await openSettings(page);
  for (const name of ['나', '민수', '친구 2', '친구 3']) {
    await expect(settings.getByRole('listitem', { name, exact: true })).toBeVisible();
  }
});

test('빠른 정산: 인식을 켜지 않은 서버에는 영수증 버튼이 없고 scan 은 503', async ({ page }) => {
  const status = page.waitForResponse('**/api/ocr/status');
  await openQuick(page);
  expect(await (await status).json()).toEqual({
    ocr_enabled: false,
    voice_enabled: false,
    ocr_requires_code: false,
  });
  await expect(page.getByRole('button', { name: '지출 추가' })).toBeVisible();
  await expect(page.getByRole('button', { name: '영수증 촬영' })).toHaveCount(0);
  const reply = await page.request.post('/api/ocr/scan', {
    headers: { ...VERSION_HEADER, 'Content-Type': 'image/jpeg' },
    data: Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  });
  expect(reply.status()).toBe(503);
  expect(await reply.json()).toMatchObject({ error: { code: 'OCR_DISABLED' } });
});

test('빠른 정산: 사용 코드를 확인한 뒤 영수증으로 내용과 금액을 채우고 고쳐 넣는다', async ({
  page,
}) => {
  // 로컬 서버에는 GEMINI_API_KEY 가 없다. 상태·코드 확인·인식 응답을 모킹한다.
  await page.route('**/api/ocr/status', (route) =>
    route.fulfill({ json: { ocr_enabled: true, ocr_requires_code: true } }),
  );
  await page.route('**/api/ocr/verify', (route) =>
    route.fulfill({ json: { ok: route.request().headers()['x-ocr-passcode'] === 'right-code' } }),
  );
  const uploads: string[] = [];
  await page.route('**/api/ocr/scan', async (route) => {
    const headers = route.request().headers();
    uploads.push(`${headers['x-ocr-passcode']} ${headers['content-type']}`);
    await route.fulfill({ json: { draft: DRAFT } });
  });
  await openQuick(page);
  const photo = { name: 'r.png', mimeType: 'image/png', buffer: await page.screenshot() };
  await expect(page.getByRole('button', { name: '사진 선택' })).toBeVisible();
  await openGuide(page);
  await expect(
    page.getByText('사진·음성은 인식을 위해 Google AI로 전송되며, DutchDay에는 저장되지 않아요.'),
  ).toBeVisible();
  await expectCleanLayout(page, '빠른 정산 · 영수증 버튼');

  await page.getByRole('button', { name: '영수증 촬영' }).click();
  const ask = page.getByRole('dialog', { name: '영수증 자동 인식 (시범 기능)' });
  const code = ask.getByPlaceholder('사용 코드 입력');
  await code.fill('wrong');
  await ask.getByRole('button', { name: '확인' }).click();
  await expect(ask.getByRole('alert')).toHaveText('코드가 맞지 않아요. 다시 확인해 주세요.');
  await code.fill('right-code');
  const chooser = page.waitForEvent('filechooser');
  await code.press('Enter');
  await (await chooser).setFiles(photo);

  const amount = page.getByRole('textbox', { name: '금액' });
  await expect(amount).toHaveValue('45,000');
  await expect(page.getByRole('textbox', { name: '내용' })).toHaveValue('흑돼지 식당');
  await expect(page.getByText('자동 인식 결과입니다. 금액을 꼭 확인해 주세요')).toBeVisible();
  expect(uploads).toHaveLength(1);
  expect(uploads[0]).toMatch(/^right-code image\/(webp|jpeg)$/);
  // 인식만으로는 넣지 않는다.
  await expect(page.getByRole('heading', { name: /^지출 \d+건$/ })).toHaveCount(0);
  await amount.fill('46000');
  await page.getByRole('button', { name: '지출 추가' }).click();
  await expect(page.getByRole('heading', { name: '지출 1건' })).toBeVisible();
  await expect(page.getByText('자동 인식 결과입니다.')).toHaveCount(0);
  await expect(amount).toHaveValue('');
});

test('설정: 송금 수단과 분담 비율을 나누고, 이름이 나인 사람에게 나 배지를 겹치지 않는다', async ({
  page,
}) => {
  await createRoom(page, ['나', '민수']);
  const settings = await openSettings(page);
  const me = settings.getByRole('listitem', { name: '나', exact: true });
  await expect(me.getByText('총무', { exact: true })).toBeVisible();
  await expect(me.getByText('나', { exact: true })).toHaveCount(1);

  await manageMember(settings, '나');
  await me.getByRole('button', { name: '기본 분담 비율' }).click();
  await expect(me).toContainText(
    '이미 적은 지출은 바뀌지 않고, 앞으로 추가하는 새 지출부터 적용돼요.',
  );
  await expect(me.getByLabel('카카오페이 송금 링크 (선택)')).toHaveCount(0);
  await expectCleanLayout(page, '설정 · 분담 비율');
  await me.getByLabel('새 지출의 기본 인분').selectOption({ label: '2인분' });
  await me.getByRole('button', { name: '저장', exact: true }).click();
  await expect(me).toContainText('기본 2인분');

  await me.getByRole('button', { name: '계좌 · 카카오페이 등록' }).click();
  for (const label of ['은행', '계좌번호', '예금주', '카카오페이 송금 링크 (선택)']) {
    await expect(me.getByLabel(label, { exact: true })).toBeVisible();
  }
  await expect(me.getByLabel('카카오페이 송금 링크 (선택)')).toHaveCount(1);
  await expect(me.getByLabel('새 지출의 기본 인분')).toHaveCount(0);
  await expectCleanLayout(page, '설정 · 계좌와 카카오페이');
});

test('바뀐 문구: 환불·취소된 돈, 통화, 송금 횟수 줄이기', async ({ page }) => {
  const toggle = async (scope: Page | ReturnType<Page['getByRole']>) => {
    const control = scope.getByRole('switch', { name: /^송금 횟수 줄이기/ });
    await expect(control).toContainText(
      '켜면 친구끼리 직접 보내 송금 횟수를 줄여요. 끄면 총무 한 명에게 모아서 정산해요.',
    );
  };
  await quickWithFriends(page);
  await toggle(page);

  await createRoom(page);
  await page.getByRole('button', { name: '지출 추가' }).click();
  const sheet = page.getByRole('dialog', { name: '지출 추가' });
  await sheet.getByRole('button', { name: /더 보기/ }).click();
  await expect(sheet.getByLabel('통화', { exact: true })).toBeVisible();
  const refund = sheet.getByRole('switch', { name: /^환불·취소된 돈 \(지출에서 빼기\)/ });
  await expect(refund).toContainText(
    '보증금 환급·부분 취소처럼 돌려받은 돈일 때 켜세요. 총 지출에서 빼서 각자 부담을 줄여요.',
  );
  await sheet.getByRole('textbox', { name: '금액' }).fill('1000');
  await sheet.getByRole('button', { name: '추가하기' }).click();
  await expect(sheet).toBeHidden();

  await openTab(page, '정산 현황');
  await toggle(page);
  const settings = await openSettings(page);
  await toggle(settings);
  await expect(page.getByText('이체 줄이기')).toHaveCount(0);
});
