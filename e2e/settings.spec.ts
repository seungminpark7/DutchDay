/** 그 밖의 Phase 1-B 흐름: 426 갱신, 카카오톡 배너, 키 재발급·복사·삭제. */
import { expect, test } from '@playwright/test';
import {
  addExpense,
  createRoom,
  expenseRow,
  inviteLink,
  newPhone,
  openSettings,
  openTab,
  storedRoom,
  VERSION_HEADER,
  confirmIn,
} from './helpers';

test('426 을 받으면 작성 중인 지출을 남기고 한 번만 새로고침한다', async ({ page }) => {
  await createRoom(page);
  await page.route('**/expenses', (route) =>
    route.fulfill({ status: 426, body: 'Upgrade Required' }),
  );
  await page.getByRole('button', { name: '지출 추가' }).click();
  const sheet = page.getByRole('dialog', { name: '지출 추가' });
  await sheet.getByRole('textbox', { name: '금액' }).fill('5000');
  await sheet.getByRole('textbox', { name: '내용' }).fill('빙수');

  let loads = 0;
  page.on('load', () => (loads += 1));
  await sheet.getByRole('button', { name: '추가하기' }).click();
  await expect.poll(() => loads).toBe(1);
  await expect(sheet.getByRole('textbox', { name: '금액' })).toHaveValue('5,000');
  await expect(sheet.getByRole('textbox', { name: '내용' })).toHaveValue('빙수');

  // 새로고침해도 여전히 426 이면 반복하지 않고 알려 준다.
  await sheet.getByRole('button', { name: '추가하기' }).click();
  await expect(sheet.getByRole('alert')).toContainText('새 버전이 필요해요');
  expect(loads).toBe(1);

  await page.unroute('**/expenses');
  await sheet.getByRole('button', { name: '추가하기' }).click();
  await expect(sheet).toBeHidden();
  await expect(expenseRow(page, '빙수')).toHaveCount(1);
});

test('카카오톡 인앱에서는 외부 브라우저 배너를 보여 준다', async ({ page, browser }) => {
  const room = await createRoom(page);
  await expect(page.getByRole('link', { name: '다른 브라우저로 열기' })).toHaveCount(0);
  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile KAKAOTALK 25.1.0',
  });
  const kakao = await context.newPage();
  await kakao.goto(`${inviteLink(room)}&host=${room.hostKey}`);
  const open = kakao.getByRole('link', { name: '다른 브라우저로 열기' });
  await expect(open).toBeVisible();
  await expect(kakao.getByText('앱 안의 브라우저에서는 저장이 풀릴 수 있어요')).toBeVisible();
  const href = (await open.getAttribute('href')) ?? '';
  expect(href.startsWith('kakaotalk://web/openExternal?url=')).toBe(true);
  expect(decodeURIComponent(href)).toContain(`host=${room.hostKey}`);
  await context.close();
});

test('총무: 초대 링크 재발급 → 복사 → 방 삭제', async ({ page, browser }) => {
  const room = await createRoom(page);
  await addExpense(page, '30000', '저녁');

  let settings = await openSettings(page);
  await settings.getByRole('button', { name: '초대 링크 새로 만들기' }).click();
  await confirmIn(settings, '새로 만들기');
  await expect(page.getByText('새 링크를 만들었어요.')).toBeAttached();
  await expect
    .poll(async () => (await storedRoom(page, room.roomId))?.inviteKey)
    .not.toBe(room.inviteKey);
  const [context, guest] = await newPhone(browser);
  await guest.goto(inviteLink(room));
  await expect(guest.getByRole('alert')).toContainText('초대 링크가 맞지 않아요');
  await context.close();

  await settings.getByRole('switch', { name: /지출 내역도 함께 복사/ }).click();
  await settings.getByRole('button', { name: '새 방으로 복사' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('제주 여행 복사');
  await expect(expenseRow(page, '저녁')).toBeVisible();
  await openTab(page, '정산 현황');
  await expect(page.getByRole('listitem', { name: '민수 → 지영', exact: true })).toContainText(
    '10,000원',
  );

  settings = await openSettings(page);
  await expect(settings).toContainText('서버 백업에 최대 7일간');
  await expect(settings).not.toContainText(/Cloudflare|D1|Time Travel|복구할 수 있어요/);
  await settings.getByRole('button', { name: '방 즉시 삭제' }).click();
  await confirmIn(settings, '삭제하기');
  await expect(page.getByRole('link', { name: /제주 여행 복사/ })).toHaveCount(0);
  await expect(page.getByRole('link', { name: /^제주 여행/ })).toHaveCount(1);
});

test('설정 저장이 409 면 최신 값을 보여 주며 안내를 남긴다', async ({ page }) => {
  const room = await createRoom(page);
  const settings = await openSettings(page);
  await settings.getByLabel('방 이름', { exact: true }).fill('내가 고친 이름');
  // 다른 기기의 총무가 먼저 바꾼다.
  const other = await page.request.patch(`/api/rooms/${room.roomId}`, {
    headers: {
      ...VERSION_HEADER,
      'X-Host-Key': room.hostKey,
      'X-Op-Id': room.inviteKey,
      'X-Base-Version': '1',
    },
    data: { title: '먼저 고친 이름' },
  });
  expect(other.ok()).toBe(true);
  await settings.getByRole('button', { name: '방 설정 저장' }).click();
  await expect(settings.getByRole('alert')).toContainText('다른 사람이 먼저 바꿨어요');
  await expect(settings.getByLabel('방 이름', { exact: true })).toHaveValue('먼저 고친 이름');
});
