/** Production 직전 마감: 승인 방의 권한, 참여자·그룹 한 번에 넣기, 보안 헤더, 줄바꿈, 참여자 시점. */
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import writeXlsxFile from 'write-excel-file/node';
import type { RoomView } from '../src/lib/api-types';
import { createToken } from '../src/lib/ids';
import {
  addExpense,
  allowClipboard,
  comeBack,
  confirmIn,
  copyMessage,
  createRoom,
  expenseRow,
  joinRoom,
  lockRoom,
  newPhone,
  openSettings,
  openTab,
  registerHostAccount,
  VERSION_HEADER,
  watchErrors,
  openQuick,
} from './helpers';
import type { Room } from './helpers';

const inviteHeaders = (room: Room) => ({ ...VERSION_HEADER, 'X-Invite-Key': room.inviteKey });

async function roomView(page: Page, room: Room): Promise<RoomView> {
  const reply = await page.request.get(`/api/rooms/${room.roomId}`, {
    headers: inviteHeaders(room),
  });
  return (await reply.json()) as RoomView;
}

async function requireApproval(page: Page): Promise<void> {
  const settings = await openSettings(page);
  await settings.getByRole('switch', { name: /^참여자 지출 총무 승인/ }).click();
  await settings.getByRole('button', { name: '방 설정 저장' }).click();
  await expect(settings.getByText('저장했어요.')).toBeVisible();
  await settings.getByRole('button', { name: '닫기', exact: true }).click();
}

test('승인 방: 참여자는 이 기기에서 올린 대기 지출만 고치고, 나머지는 화면과 서버가 모두 막는다', async ({
  page,
  browser,
}) => {
  const room = await createRoom(page);
  await requireApproval(page);
  await addExpense(page, '30000', '총무 저녁');
  const [contextA, guestA] = await newPhone(browser);
  const [contextB, guestB] = await newPhone(browser);
  await joinRoom(guestA, room, '민수');
  await addExpense(guestA, '9000', '택시');
  await joinRoom(guestB, room, '수진');

  // 다른 사람이 올린 지출과 승인된 지출은 열리지 않는다.
  await expect(expenseRow(guestA, '총무 저녁')).toBeDisabled();
  await expect(expenseRow(guestB, '총무 저녁')).toBeDisabled();
  await expect(expenseRow(guestB, '택시')).toBeDisabled();
  await expect(guestB.getByText('이 기기에서 올린 지출만 고치거나 지울 수 있어요')).toBeVisible();

  // 화면을 거치지 않고 초대 키로 직접 불러도 403 이고 정산은 그대로다.
  const before = await roomView(page, room);
  for (const expense of before.expenses) {
    const url = `/api/rooms/${room.roomId}/expenses/${expense.expense_id}`;
    const headers = () => ({
      ...inviteHeaders(room),
      'X-Op-Id': createToken(),
      'X-Base-Version': String(expense.version),
    });
    const removed = await guestB.request.delete(url, { headers: headers() });
    expect(removed.status()).toBe(403);
    const patched = await guestB.request.patch(url, {
      headers: headers(),
      data: { title: '빼돌리기' },
    });
    expect(patched.status()).toBe(403);
    expect(await removed.json()).toMatchObject({ error: { code: 'EXPENSE_NOT_EDITABLE' } });
  }
  expect((await roomView(page, room)).expenses).toEqual(before.expenses);

  // 내가 올린 대기 지출은 고칠 수 있다. 고치는 사이에 승인되면 까닭을 알리고 막는다.
  await expenseRow(guestA, '택시').click();
  const sheet = guestA.getByRole('dialog', { name: '지출 수정' });
  await sheet.getByRole('textbox', { name: '금액' }).fill('8000');
  await sheet.getByRole('button', { name: '저장하기' }).click();
  await expect(sheet).toBeHidden();
  await expenseRow(guestA, '택시').click();
  await comeBack(page);
  await page.getByRole('button', { name: '승인: 택시' }).click();
  await expect(page.getByText('승인 대기')).toHaveCount(0);
  await sheet.getByRole('textbox', { name: '금액' }).fill('1');
  await sheet.getByRole('button', { name: '저장하기' }).click();
  await expect(sheet.getByRole('button', { name: '저장하기' })).toBeDisabled();
  await expect(sheet.getByRole('button', { name: '이 지출 삭제' })).toHaveCount(0);
  await expect(sheet).toContainText('총무만 고칠 수 있어요');
  await sheet.getByRole('button', { name: '닫기', exact: true }).click();
  await expect(expenseRow(guestA, '택시')).toContainText('8,000원');

  // 아직 대기 중인 내 지출은 지울 수 있다.
  await addExpense(guestA, '3000', '간식');
  await expenseRow(guestA, '간식').click();
  await sheet.getByRole('button', { name: '이 지출 삭제' }).click();
  await confirmIn(sheet, '삭제하기');
  await expect(guestA.getByText('지출을 삭제했어요.')).toBeVisible();
  await expect(expenseRow(guestA, '간식')).toHaveCount(0);
  await contextA.close();
  await contextB.close();
});

test('참여자 시점: 승인 전에는 정산에 없고 확정도 막히며, 승인하면 내 줄만 송금·복사할 수 있다', async ({
  page,
  browser,
  browserName,
}) => {
  const room = await createRoom(page);
  await requireApproval(page);
  await registerHostAccount(page, room);
  await addExpense(page, '30000', '저녁');
  const [context, guest] = await newPhone(browser);
  await allowClipboard(context, browserName);
  await joinRoom(guest, room, '민수');
  await addExpense(guest, '9000', '택시');
  await expect(expenseRow(guest, '택시')).toContainText('승인 대기');
  await openTab(guest, '정산 현황');
  const line = guest.getByRole('listitem', { name: '민수 → 지영', exact: true });
  await expect(line).toContainText('10,000원');

  await comeBack(page);
  await openTab(page, '정산 현황');
  await expect(
    page.getByRole('tabpanel').getByRole('button', { name: '정산 확정하기' }),
  ).toBeDisabled();
  await openTab(page, '지출 내역');
  await page.getByRole('button', { name: '승인: 택시' }).click();
  await expect(page.getByText('승인 대기')).toHaveCount(0);
  await comeBack(guest);
  await expect(line).toContainText('4,000원');

  await expect(guest.getByRole('button', { name: /송금하기$/ })).toHaveCount(1);
  await expect(guest.getByRole('button', { name: /개인 메시지 만들기$/ })).toHaveCount(1);
  const own = guest.getByRole('button', { name: '민수 개인 메시지 만들기' });
  expect(await copyMessage(guest, own)).toContain('민수 님 정산 내역');
  const guestSettings = await openSettings(guest);
  await expect(
    guestSettings.getByRole('button', { name: /(카카오페이 (등록|수정)|관리)$/ }),
  ).toHaveCount(0);
  await expect(guestSettings.getByLabel('참여자 추가')).toHaveCount(0);
  await context.close();
});

test('복사 문구: 1인칭이 없고 새 섹션 제목과 환불 표기를 쓴다', async ({
  page,
  browser,
  context,
  browserName,
}) => {
  await allowClipboard(context, browserName);
  const room = await createRoom(page, ['총무', '민수']);
  await addExpense(page, '30000', '저녁');
  await page.getByRole('button', { name: '지출 추가' }).click();
  const sheet = page.getByRole('dialog', { name: '지출 추가' });
  await sheet.getByRole('textbox', { name: '금액' }).fill('4000');
  await sheet.getByRole('textbox', { name: '내용' }).fill('저녁 취소');
  await sheet.getByRole('button', { name: /외화 · 인분 · 환불/ }).click();
  await sheet.getByRole('switch', { name: /환불·취소된 돈/ }).click();
  await sheet.getByRole('button', { name: '추가하기' }).click();
  await expect(sheet).toBeHidden();
  await openTab(page, '정산 현황');
  const personal = await copyMessage(
    page,
    page.getByRole('button', { name: '민수 개인 메시지 만들기' }),
  );
  expect(personal).toContain('민수 님 정산 내역');
  // 이름이 직함인 '총무'는 붙여 쓴다.
  expect(personal).toContain('■ 보낼 돈 13,000원\n- 총무님: 13,000원');
  expect(personal).toContain('환불');
  const group = await copyMessage(page, page.getByRole('button', { name: '단톡방 메시지 만들기' }));
  expect(group).not.toContain('민수 님 정산 내역');
  for (const text of [personal, group]) {
    expect(text).not.toMatch(/(^|\s)(내가|나는|제가|저는|내 몫|저에게|나에게)/m);
    expect(text).toMatch(/■ /);
    expect(text).not.toContain('총무 님');
    expect(text).not.toContain('총무(총무)');
  }
  // 회비 안내에서도 이름을 되풀이하지 않는다.
  await page.getByRole('button', { name: '회비 · 미리 보낸 돈 적기' }).click();
  const record = page.getByRole('dialog', { name: '회비 · 미리 보낸 돈' });
  await expect(record).toContainText('여행 전에 총무에게 맡긴 돈이에요.');
  await record.getByRole('button', { name: '닫기', exact: true }).click();
  // 보내는 사람의 송금 시트에서도 호칭이 같다. 받을 총무에게는 '내 계좌'다.
  await page.getByRole('button', { name: '민수 → 총무 받기 · QR' }).click();
  await expect(page.getByRole('dialog', { name: '민수 → 총무' })).toContainText('내 계좌가 아직');
  const [phone, guest] = await newPhone(browser);
  await joinRoom(guest, room, '민수');
  await openTab(guest, '정산 현황');
  await guest.getByRole('button', { name: '민수 → 총무 송금하기' }).click();
  await expect(guest.getByRole('dialog', { name: '민수 → 총무' })).toContainText('총무님의 계좌가');
  await phone.close();
});

const chips = (scope: Locator | Page): Locator =>
  scope.getByRole('group', { name: '자주 쓰는 참여자' });

test('자주 쓰는 참여자와 그룹: 저장해 두고 방 만들기와 빠른 정산에서 한 번에 넣는다', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: /여행·모임 정산 방/ }).click();
  await chips(page).getByRole('button', { name: '자주 쓰는 참여자 관리' }).click();
  const sheet = page.getByRole('dialog', { name: '자주 쓰는 참여자' });
  await sheet.getByLabel('저장할 이름').fill('민수, 수진, 준호');
  await sheet.getByRole('button', { name: '추가' }).click();
  await expect(sheet.getByRole('list', { name: '저장한 참여자' })).toContainText('준호');
  await sheet.getByLabel('그룹 이름').fill('점심팀');
  const members = sheet.getByRole('group', { name: '그룹 참여자' });
  await members.getByRole('button', { name: '민수' }).click();
  await members.getByRole('button', { name: '수진' }).click();
  await sheet.getByRole('button', { name: '그룹 저장' }).click();
  await expect(page.getByText('그룹을 저장했어요.')).toBeVisible();
  await sheet.getByRole('button', { name: '닫기', exact: true }).click();

  // 이미 넣은 사람은 건너뛴다.
  await page.getByLabel('방 이름').fill('점심');
  await page.getByLabel('참여자 닉네임').fill('민수');
  await page.getByLabel('참여자 닉네임').press('Enter');
  await chips(page).getByRole('button', { name: '점심팀 그룹 2명 넣기' }).click();
  await expect(chips(page).getByRole('status')).toContainText('1명을 넣었어요.');
  await chips(page).getByRole('button', { name: '준호 넣기' }).click();
  await page.getByRole('button', { name: '방 만들기' }).click();
  await expect(page.getByRole('tablist')).toBeVisible();
  const settings = await openSettings(page);
  for (const name of ['민수', '수진', '준호']) {
    await expect(settings.getByRole('listitem', { name, exact: true })).toHaveCount(1);
  }

  await openQuick(page);
  await chips(page).getByRole('button', { name: '점심팀 그룹 2명 넣기' }).click();
  await expect(page.getByRole('heading', { name: '함께한 사람 3명' })).toBeVisible();
  // 방의 상한(50명)에서 멈춘다.
  await page.evaluate(() => {
    const names = Array.from({ length: 60 }, (_, index) => `친구${index}`);
    localStorage.setItem(
      'dutchday:people:v1',
      JSON.stringify({ names, groups: [{ name: '모두', members: names.slice(0, 50) }] }),
    );
  });
  await page.reload();
  await chips(page).getByRole('button', { name: '모두 그룹 50명 넣기' }).click();
  await expect(page.getByRole('heading', { name: '함께한 사람 50명' })).toBeVisible();
  await expect(chips(page).getByRole('status')).toContainText('47명을 넣었어요.');

  // 모두 지우기는 앱 안에서 묻고 결과를 알린다.
  await page.getByRole('button', { name: '초기화' }).click();
  await confirmIn(page, '모두 지우기');
  await expect(page.getByText('모두 지웠어요.')).toBeVisible();
  // 새 계산은 인원부터 다시 고른다.
  await expect(page.getByRole('group', { name: '인원' })).toContainText('4명');
});

test('보안 헤더: 화면 파일에 CSP 와 프레임 차단이 붙고, 앱은 그 안에서 큰 엑셀까지 읽는다', async ({
  page,
}) => {
  const errors = watchErrors(page);
  for (const path of ['/', '/sw.js', '/manifest.webmanifest']) {
    const headers = (await page.request.get(path)).headers();
    expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(headers['content-security-policy']).toContain("script-src 'self';");
    expect(headers['x-frame-options']).toBe('DENY');
    expect(headers['referrer-policy']).toBe('no-referrer');
    expect(headers['permissions-policy']).toContain('camera=(self)');
    expect(headers['x-content-type-options']).toBe('nosniff');
  }
  await createRoom(page);
  const settings = await openSettings(page);
  await settings.getByRole('button', { name: '엑셀 · CSV 파일로 넣기' }).click();
  const sheet = page.getByRole('dialog', { name: '지출 한꺼번에 넣기' });
  // 압축을 풀면 320KB 를 넘어 따로 워커를 띄우는 크기다.
  const rows = Array.from({ length: 400 }, (_, index) =>
    ['2026-12-22', `지출 ${index} ${createToken().repeat(40)}`, String(1000 + index), '지영'].map(
      (value) => ({ value }),
    ),
  );
  const header = ['날짜', '내용', '금액', '결제자'].map((value) => ({ value }));
  const buffer = await writeXlsxFile([header, ...rows]).toBuffer();
  await sheet.getByLabel('파일 고르기').setInputFiles({
    name: '큰 파일.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer,
  });
  await expect(sheet.getByText(/400줄 중/)).toBeVisible();
  expect(errors).toEqual([]);
});

test('확정한 방: 끝난 송금은 완료로, 확인을 기다리는 송금은 잔액 옆에도 보인다', async ({
  page,
  browser,
}) => {
  const room = await createRoom(page, ['지영', '민수']);
  await addExpense(page, '20000', '저녁');
  await registerHostAccount(page, room);
  await page.reload();
  await lockRoom(page);
  await expect(page.getByText('정산을 확정했어요.')).toBeVisible();

  const [context, guest] = await newPhone(browser);
  await joinRoom(guest, room, '민수');
  await openTab(guest, '정산 현황');
  await guest.getByRole('button', { name: '민수 → 지영 송금하기' }).click();
  const pay = guest.getByRole('dialog', { name: '민수 → 지영' });
  await pay.getByRole('button', { name: '송금했어요' }).click();
  await pay.getByRole('button', { name: '네, 보냈어요' }).click();
  await expect(pay).toBeHidden();
  const balance = guest.getByRole('listitem', { name: '민수 잔액', exact: true });
  await expect(balance).toContainText('확인 대기 10,000원');

  await comeBack(page);
  await openTab(page, '정산 현황');
  await page.getByRole('button', { name: '받음 확인' }).click();
  await expect(page.getByRole('listitem', { name: '민수 → 지영', exact: true })).toContainText(
    '송금 완료',
  );
  await comeBack(guest);
  await expect(balance).toContainText('송금 완료');
  await expect(balance).not.toContainText('확인 대기');
  await context.close();
});
