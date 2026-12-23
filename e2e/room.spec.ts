/** 지시된 핵심 시나리오 1~6. */
import { expect, test } from '@playwright/test';
import {
  addExpense,
  allowClipboard,
  comeBack,
  copied,
  createRoom,
  expenseRow,
  FAKE_ACCOUNT,
  inviteLink,
  joinRoom,
  newPhone,
  openSettings,
  openTab,
  storageDump,
  storedRoom,
  VERSION_HEADER,
  confirmIn,
  lockRoom,
} from './helpers';

test('1) 2필드 방 생성 → 총무 키 제거 → 지출 추가·수정·삭제', async ({ page, browser }) => {
  const room = await createRoom(page);
  expect(page.url()).not.toContain('host=');

  await addExpense(page, '30000', '저녁');
  await expect(expenseRow(page, '저녁')).toContainText('30,000원');
  await expect(expenseRow(page, '저녁')).toContainText('지영 결제 · 3명');

  await expenseRow(page, '저녁').click();
  const sheet = page.getByRole('dialog', { name: '지출 수정' });
  const title = sheet.getByRole('textbox', { name: '내용' });
  await title.fill('흑돼지');
  // 한글 조합 중의 Enter 로는 저장하지 않는다.
  await title.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  await expect(sheet).toBeVisible();
  await sheet.getByRole('textbox', { name: '금액' }).fill('36000');
  await sheet.getByRole('button', { name: /더 보기/ }).click();
  await sheet.getByLabel('차수').fill('1차');
  await sheet.getByRole('button', { name: '직접 지정' }).click();
  await sheet.getByRole('textbox', { name: '지영 몫' }).fill('16000');
  await sheet.getByRole('textbox', { name: '민수 몫' }).fill('10000');
  await sheet.getByRole('button', { name: '저장하기' }).click();
  await expect(sheet.getByRole('alert')).toContainText('합이');
  await sheet.getByRole('textbox', { name: '수진 몫' }).fill('10000');
  await sheet.getByRole('button', { name: '저장하기' }).click();
  await expect(sheet).toBeHidden();
  await expect(expenseRow(page, '흑돼지')).toContainText('36,000원');
  await expect(page.getByRole('heading', { name: '1차' })).toBeVisible();

  await expenseRow(page, '흑돼지').click();
  await sheet.getByRole('button', { name: '이 지출 삭제' }).click();
  await confirmIn(sheet, '삭제하기');
  await expect(page.getByText('아직 지출이 없어요.', { exact: false })).toBeVisible();

  // 총무 링크를 그대로 열어도 주소창에서 총무 키는 지워지고, 확인 뒤 저장된다.
  const [context, other] = await newPhone(browser);
  await other.goto(`${inviteLink(room)}&host=${room.hostKey}`);
  await expect(other.getByRole('tablist')).toBeVisible();
  expect(other.url()).not.toContain('host=');
  await expect.poll(async () => (await storedRoom(other, room.roomId))?.hostKey).toBe(room.hostKey);
  await context.close();
});

test('총무 링크 안내: 확인하면 다시 열어도 없고, 지출이 생기면 확인하지 않아도 숨긴다', async ({
  page,
}) => {
  const guide = page.getByRole('heading', { name: '카톡에 내 총무 링크 보관' });
  const reopen = async (): Promise<void> => {
    await page.reload();
    await expect(page.getByRole('tablist')).toBeVisible();
  };

  await createRoom(page);
  await reopen();
  await expect(guide).toBeVisible();
  await page.getByRole('button', { name: '보관했어요' }).click();
  await reopen();
  await expect(guide).toHaveCount(0);

  const room = await createRoom(page);
  await expect(guide).toBeVisible();
  await addExpense(page, '30000', '저녁');
  await expect(guide).toHaveCount(0);
  await expect
    .poll(async () => await storedRoom(page, room.roomId))
    .not.toHaveProperty('showKeyGuide');
  // 지출을 다시 지워도 되살아나지 않는다.
  await expenseRow(page, '저녁').click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('button', { name: '이 지출 삭제' }).click();
  await confirmIn(sheet, '삭제하기');
  await expect(page.getByText('아직 지출이 없어요.', { exact: false })).toBeVisible();
  await expect(guide).toHaveCount(0);
  await reopen();
  await expect(guide).toHaveCount(0);
});

test('2) 초대 키만 가진 참여자: 이름 선택, 총무 전용 액션 비노출·차단', async ({
  page,
  browser,
}) => {
  const room = await createRoom(page);
  const [context, guest] = await newPhone(browser);
  await joinRoom(guest, room, '민수');

  await guest.getByRole('button', { name: '지출 추가' }).click();
  const sheet = guest.getByRole('dialog', { name: '지출 추가' });
  await expect(
    sheet.getByRole('group', { name: '결제한 사람' }).getByRole('button', { name: '민수' }),
  ).toHaveAttribute('aria-pressed', 'true');
  await sheet.getByRole('button', { name: '닫기' }).click();

  const settings = await openSettings(guest);
  await expect(settings.getByRole('button', { name: '초대 링크 복사' })).toBeVisible();
  for (const name of [
    '방 설정 저장',
    '계좌 · 카카오페이 등록',
    '기본 분담 비율',
    '총무 넘기기',
    '삭제',
    '정산 확정하기',
    '총무 링크 다시 보관',
    '초대 링크 새로 만들기',
    '새 방으로 복제',
    '방 즉시 삭제',
  ]) {
    await expect(settings.getByRole('button', { name, exact: true })).toHaveCount(0);
  }

  // 화면을 우회해도 서버가 막는다.
  const forbidden = await guest.request.patch(`/api/rooms/${room.roomId}`, {
    headers: {
      ...VERSION_HEADER,
      'X-Invite-Key': room.inviteKey,
      'X-Op-Id': room.hostKey,
      'X-Base-Version': '1',
    },
    data: { title: '바꿔치기' },
  });
  expect(forbidden.status()).toBe(403);
  await context.close();
});

test('3) 계좌 등록 → 마스킹 → 송금 시트 전체 계좌(no-store, 저장 안 함)', async ({
  page,
  browser,
  browserName,
}) => {
  const room = await createRoom(page);
  await addExpense(page, '30000', '저녁');

  const settings = await openSettings(page);
  const me = settings.getByRole('listitem', { name: '지영' });
  await me.getByRole('button', { name: '계좌 · 카카오페이 등록' }).click();
  await me.getByLabel('은행').selectOption('국민');
  await me.getByLabel('계좌번호').fill(FAKE_ACCOUNT);
  await me.getByLabel('예금주').fill('김지영');
  await me.getByRole('button', { name: '계좌 저장' }).click();
  await expect(me).toContainText('국민 ****0000 · 김지영');
  await expect(me).not.toContainText(FAKE_ACCOUNT);

  const view = await page.request.get(`/api/rooms/${room.roomId}`, {
    headers: { ...VERSION_HEADER, 'X-Invite-Key': room.inviteKey },
  });
  expect(await view.text()).not.toContain(FAKE_ACCOUNT);

  const [context, guest] = await newPhone(browser);
  await allowClipboard(context, browserName);
  await joinRoom(guest, room, '민수');
  await openTab(guest, '정산 현황');
  const response = guest.waitForResponse((r) => r.url().endsWith('/transfer-sheet'));
  await guest.getByRole('button', { name: '민수 → 지영 송금하기' }).click();
  expect((await response).headers()['cache-control']).toBe('no-store');

  const sheet = guest.getByRole('dialog', { name: '민수 → 지영' });
  await expect(sheet).toContainText(`국민 ${FAKE_ACCOUNT}`);
  await expect(sheet).toContainText('예금주 김지영');
  await expect(sheet).toContainText('보내기 전 이름을 확인해 주세요.');
  await expect(sheet.getByRole('alert')).toContainText('등록·변경된 계좌');

  const toss = sheet.getByRole('link', { name: '토스로 송금' });
  await expect(toss).toHaveAttribute(
    'href',
    `supertoss://send?bank=${encodeURIComponent('국민')}&accountNo=0000000000000&amount=10000`,
  );
  await toss.click();
  expect(await copied(guest)).toBe(`국민 ${FAKE_ACCOUNT} 10,000원`);

  // 돌아오면 묻기만 하고, 누르기 전에는 기록하지 않는다.
  await comeBack(guest);
  const ask = sheet.getByRole('alertdialog', { name: '보냈나요?' });
  await expect(ask).toContainText('10,000원');
  await ask.getByRole('button', { name: '아직이요' }).click();
  await expect(sheet.getByRole('button', { name: '계좌번호 복사' })).toBeVisible();

  const dump = await storageDump(guest);
  expect(dump).not.toContain(FAKE_ACCOUNT);
  expect(dump).not.toContain('0000000000000');
  expect(await storageDump(page)).not.toContain(FAKE_ACCOUNT);

  await toss.click();
  await comeBack(guest);
  await ask.getByRole('button', { name: '네, 보냈어요' }).click();
  await expect(sheet).toBeHidden();
  await expect(guest.getByRole('listitem', { name: '민수 → 지영 10,000원' })).toContainText(
    '확인 대기',
  );
  await context.close();
});

test('4) 확정 → 부분 송금해도 남은 금액 불변 → 확인·취소', async ({ page }) => {
  await createRoom(page);
  await addExpense(page, '9000', '택시');

  let settings = await openSettings(page);
  await lockRoom(settings);
  await settings.getByRole('button', { name: '닫기' }).click();

  await expect(page.getByText('정산이 확정돼 지출을 바꿀 수 없어요.')).toBeVisible();
  await expect(page.getByRole('button', { name: '지출 추가' })).toBeDisabled();
  await expect(expenseRow(page, '택시')).toBeDisabled();

  await openTab(page, '정산 현황');
  const status = page.getByLabel('송금 현황');
  const amy = page.getByRole('listitem', { name: '민수 → 지영', exact: true });
  const bob = page.getByRole('listitem', { name: '수진 → 지영', exact: true });
  await expect(status).toContainText('확인 완료0원확인 대기0원남은 금액6,000원');

  await amy.getByRole('button', { name: '민수 → 지영 송금하기' }).click();
  const sheet = page.getByRole('dialog', { name: '민수 → 지영' });
  await sheet.getByRole('button', { name: '송금했어요' }).click();
  await sheet.getByRole('button', { name: '네, 보냈어요' }).click();
  await expect(status).toContainText('확인 완료0원확인 대기3,000원남은 금액3,000원');
  await expect(bob).toContainText('남은 금액 3,000원');

  settings = await openSettings(page);
  await expect(settings.getByRole('button', { name: '확정 해제' })).toBeVisible();
  await settings.getByRole('button', { name: '닫기' }).click();

  const record = page.getByRole('listitem', { name: '민수 → 지영 3,000원' });
  await record.getByRole('button', { name: '받음 확인' }).click();
  await expect(status).toContainText('확인 완료3,000원확인 대기0원남은 금액3,000원');
  await expect(bob).toContainText('남은 금액 3,000원');

  await record.getByRole('button', { name: '기록 취소' }).click();
  await confirmIn(record, '기록 취소하기');
  await expect(record).toContainText('취소됨');
  await expect(status).toContainText('확인 완료0원확인 대기0원남은 금액6,000원');
});

test('5) 틀린 초대 링크를 붙여넣어도 기존 초대 키는 남는다', async ({ page, browser }) => {
  const room = await createRoom(page);
  const [context, guest] = await newPhone(browser);
  await joinRoom(guest, room, '민수');

  const wrong = `/#/room/${room.roomId}?key=${room.hostKey.split('').reverse().join('')}`;
  await guest.goto('/');
  await guest.getByLabel('초대 링크', { exact: true }).fill(`https://dutchday.example${wrong}`);
  await guest.getByRole('button', { name: '들어가기' }).click();
  await expect(guest.getByRole('alert')).toContainText('저장해 둔 링크로 열었어요');
  await expect(guest.getByRole('tablist')).toBeVisible();
  expect((await storedRoom(guest, room.roomId))?.inviteKey).toBe(room.inviteKey);

  // 저장한 키가 없는 휴대폰에서는 거부하고 아무것도 남기지 않는다.
  const [fresh, stranger] = await newPhone(browser);
  await stranger.goto(wrong);
  await expect(stranger.getByRole('alert')).toContainText('초대 링크가 맞지 않아요');
  expect(await storedRoom(stranger, room.roomId)).toBeUndefined();
  await fresh.close();
  await context.close();
});

test('6) 동시에 고치면 409 를 알리고 최신 내용을 보여 준다', async ({ page, browser }) => {
  const room = await createRoom(page);
  await addExpense(page, '10000', '커피');
  const [context, guest] = await newPhone(browser);
  await joinRoom(guest, room, '민수');

  await expenseRow(page, '커피').click();
  const mine = page.getByRole('dialog', { name: '지출 수정' });
  await mine.getByRole('textbox', { name: '금액' }).fill('11000');

  await expenseRow(guest, '커피').click();
  const theirs = guest.getByRole('dialog', { name: '지출 수정' });
  await theirs.getByRole('textbox', { name: '금액' }).fill('12000');
  await theirs.getByRole('button', { name: '저장하기' }).click();
  await expect(theirs).toBeHidden();

  const conflict = page.waitForResponse((r) => r.request().method() === 'PATCH');
  await mine.getByRole('button', { name: '저장하기' }).click();
  expect((await conflict).status()).toBe(409);
  await expect(mine.getByRole('alert')).toContainText('다른 사람이 먼저 고쳤어요');
  await expect(mine.getByRole('textbox', { name: '금액' })).toHaveValue('12,000');

  // 확인하고 다시 저장할 수 있다.
  await mine.getByRole('textbox', { name: '금액' }).fill('13000');
  await mine.getByRole('button', { name: '저장하기' }).click();
  await expect(mine).toBeHidden();

  // 화면에 돌아오면 조용히 최신화한다.
  await comeBack(guest);
  await expect(expenseRow(guest, '커피')).toContainText('13,000원');
  await context.close();
});
