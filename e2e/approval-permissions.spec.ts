/** 배포 전 최종 보완: 총무 승인, 참여자 가드, 계좌 저장하기, 엑셀 양식, 정렬과 문구. */
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import {
  addExpense,
  comeBack,
  createRoom,
  expenseRow,
  FAKE_ACCOUNT,
  inviteLink,
  joinRoom,
  newPhone,
  openSettings,
  openTab,
  PAY_LINK,
  registerHostAccount,
  storageDump,
  confirmIn,
  lockRoom,
  manageMember,
} from './helpers';

const box = async (target: Locator) => {
  const rect = await target.boundingBox();
  if (!rect) throw new Error('보이지 않는 요소');
  return { left: Math.round(rect.x), right: Math.round(rect.x + rect.width), top: rect.y };
};

async function turnOnApproval(page: Page): Promise<void> {
  const settings = await openSettings(page);
  const toggle = settings.getByRole('switch', { name: /^참여자 지출 총무 승인/ });
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await toggle.click();
  await settings.getByRole('button', { name: '방 설정 저장' }).click();
  await expect(settings.getByText('저장했어요.')).toBeVisible();
  await settings.getByRole('button', { name: '닫기', exact: true }).click();
}

test('총무 승인: 참여자 지출은 대기 → 확정 막힘 → 승인하면 정산, 거절하면 삭제', async ({
  page,
  browser,
}) => {
  const room = await createRoom(page);
  await turnOnApproval(page);
  await addExpense(page, '30000', '저녁');
  await expect(page.getByText('30,000원').first()).toBeVisible();
  await expect(page.getByText('승인 대기')).toHaveCount(0);

  const [context, guest] = await newPhone(browser);
  await joinRoom(guest, room, '민수');
  await guest.getByRole('button', { name: '지출 추가' }).click();
  const sheet = guest.getByRole('dialog', { name: '지출 추가' });
  await expect(sheet).toContainText('이 방은 총무가 승인한 지출만 정산에 넣어요.');
  await sheet.getByRole('button', { name: '닫기', exact: true }).click();
  await addExpense(guest, '9000', '택시');
  await expect(guest.getByText('저장했어요. 총무가 승인하면 정산에 들어가요.')).toBeVisible();
  await addExpense(guest, '6000', '간식');
  await expect(expenseRow(guest, '택시')).toContainText('승인 대기');
  // 참여자에게는 승인·거절 버튼이 없다.
  await expect(guest.getByRole('button', { name: /^(승인|거절):/ })).toHaveCount(0);

  await comeBack(page);
  await expect(page.getByText('승인 대기 2건은 넣지 않았어요.')).toBeVisible();
  const total = page.getByRole('heading', { name: '총 지출' }).locator('..');
  await expect(total).toContainText('30,000원');
  await openTab(page, '정산 현황');
  await expect(page.getByText('총무 승인을 기다리는 지출 2건')).toBeVisible();
  await expect(page.getByRole('listitem', { name: '민수 → 지영', exact: true })).toContainText(
    '10,000원',
  );
  const panel = page.getByRole('tabpanel');
  await expect(panel.getByText('승인 대기 지출 2건을 지출 내역에서 먼저')).toBeVisible();
  await expect(panel.getByRole('button', { name: '정산 확정하기' })).toBeDisabled();

  await openTab(page, '지출 내역');
  await page.getByRole('button', { name: '승인: 택시' }).click();
  await expect(total).toContainText('39,000원');
  await page.getByRole('button', { name: '거절: 간식' }).click();
  await confirmIn(page, '거절하기');
  await expect(expenseRow(page, '간식')).toHaveCount(0);
  await expect(page.getByText('승인 대기')).toHaveCount(0);
  await lockRoom(page);
  await context.close();
});

test('참여자 가드: 총무 이름은 고를 수 없고, 송금과 개인 메시지는 내 것만 누를 수 있다', async ({
  page,
  browser,
}) => {
  const room = await createRoom(page);
  await addExpense(page, '30000', '저녁');
  await registerHostAccount(page, room);

  const [context, guest] = await newPhone(browser);
  await guest.goto(inviteLink(room));
  const picker = guest.getByRole('dialog', { name: '내 이름을 골라 주세요' });
  await expect(picker.getByRole('button', { name: '민수' })).toBeVisible();
  await expect(picker.getByRole('button', { name: '지영' })).toHaveCount(0);
  await picker.getByRole('button', { name: '건너뛰기' }).click();

  await openTab(guest, '정산 현황');
  const send = guest.getByRole('button', { name: /송금하기$/ });
  const personal = guest.getByRole('button', { name: /개인 메시지 만들기$/ });
  await expect(guest.getByText('송금하려면 먼저 위에서 내 이름을 골라 주세요.')).toBeVisible();
  await expect(send).toHaveCount(0);
  await expect(personal).toHaveCount(0);

  const settings = await openSettings(guest);
  // 계좌는 읽기만 한다.
  await expect(settings.getByRole('listitem', { name: '지영' })).toContainText('국민');
  await expect(
    settings.getByRole('button', { name: /(카카오페이 (등록|수정)|관리)$/ }),
  ).toHaveCount(0);
  await expect(settings.getByRole('switch', { name: /총무 승인/ })).toHaveCount(0);
  await settings.getByRole('button', { name: '내 이름 바꾸기' }).click();
  await expect(picker.getByRole('button', { name: '지영' })).toHaveCount(0);
  await picker.getByRole('button', { name: '민수' }).click();
  await expect(send).toHaveCount(1);
  await expect(send).toHaveAccessibleName('민수 → 지영 송금하기');
  await expect(personal).toHaveCount(1);
  await expect(personal).toHaveAccessibleName('민수 개인 메시지 만들기');
  await context.close();

  // 총무는 모두 할 수 있다.
  await openTab(page, '정산 현황');
  await expect(page.getByRole('button', { name: /받기 · QR$/ })).toHaveCount(2);
  await expect(page.getByRole('button', { name: /개인 메시지 만들기$/ })).toHaveCount(3);
});

test('이 기기에 계좌 저장하기: 켜고 저장할 때만 남고, 불러오면 폼만 채우고, 지울 수 있다', async ({
  page,
}) => {
  const patches: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'PATCH') patches.push(request.url());
  });
  const openForm = async (name: '계좌 · 카카오페이 등록' | '계좌 · 카카오페이 수정') => {
    const settings = await openSettings(page);
    const me = await manageMember(settings, '지영');
    await me.getByRole('button', { name }).click();
    return me;
  };
  const fill = async (form: Locator): Promise<void> => {
    await form.getByLabel('은행').selectOption('국민');
    await form.getByLabel('계좌번호', { exact: true }).fill(FAKE_ACCOUNT);
    await form.getByLabel('예금주').fill('김지영');
    await form.getByLabel('카카오페이 송금 링크 (선택)').fill(PAY_LINK);
  };

  await createRoom(page);
  let form = await openForm('계좌 · 카카오페이 등록');
  const remember = form.getByRole('checkbox', { name: '이 기기에 계좌 저장하기' });
  await expect(remember).not.toBeChecked();
  await expect(form.getByRole('list', { name: '저장한 계좌' })).toHaveCount(0);
  await fill(form);
  await form.getByRole('button', { name: '계좌 저장' }).click();
  await expect(form.getByRole('button', { name: '계좌 · 카카오페이 수정' })).toBeVisible();
  await expect(form).toContainText('카카오페이');
  expect(await storageDump(page)).not.toContain(FAKE_ACCOUNT);

  await form.getByRole('button', { name: '계좌 · 카카오페이 수정' }).click();
  await fill(form);
  await remember.check();
  await form.getByRole('button', { name: '계좌 저장' }).click();
  await expect(form.getByLabel('예금주')).toHaveCount(0);
  const saved = await page.evaluate(() => localStorage.getItem('dutchday:saved-account:v1'));
  expect(JSON.parse(saved ?? 'null')).toMatchObject([
    {
      bank: '국민',
      accountNo: FAKE_ACCOUNT,
      holder: '김지영',
      kakaopayLink: PAY_LINK,
      isDefault: true,
    },
  ]);

  // 다른 방에서 불러온다. 저장을 누르기 전에는 아무것도 보내지 않는다.
  await createRoom(page, undefined, { withoutAccount: true });
  patches.length = 0;
  form = await openForm('계좌 · 카카오페이 등록');
  await form.getByRole('button', { name: '국민 ·0000 불러오기' }).click();
  await expect(form.getByLabel('은행')).toHaveValue('국민');
  await expect(form.getByLabel('계좌번호', { exact: true })).toHaveValue(FAKE_ACCOUNT);
  await expect(form.getByLabel('예금주')).toHaveValue('김지영');
  await expect(form.getByLabel('카카오페이 송금 링크 (선택)')).toHaveValue(PAY_LINK);
  await expect(remember).not.toBeChecked();
  expect(patches).toEqual([]);
  await form.getByRole('button', { name: '국민 ·0000 기기에서 삭제' }).click();
  await confirmIn(form, '지우기');
  await expect(page.getByText('저장한 계좌를 삭제했어요.')).toBeVisible();
  await expect(form.getByRole('list', { name: '저장한 계좌' })).toHaveCount(0);
  expect(await storageDump(page)).not.toContain('saved-account');
  // 이미 채운 폼은 그대로 저장할 수 있고, 켜지 않았으므로 기기에는 남지 않는다.
  await form.getByRole('button', { name: '계좌 저장' }).click();
  await expect(form.getByRole('button', { name: '계좌 · 카카오페이 수정' })).toBeVisible();
  expect(patches).toHaveLength(1);
  expect(await storageDump(page)).not.toContain(FAKE_ACCOUNT);
});

test('일괄 등록 양식을 내려받아 그대로 다시 넣을 수 있다', async ({ page }) => {
  await createRoom(page);
  const settings = await openSettings(page);
  await settings.getByRole('button', { name: '엑셀 · CSV 파일로 넣기' }).click();
  const sheet = page.getByRole('dialog', { name: '지출 한꺼번에 넣기' });
  const requests: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/')) requests.push(request.url());
  });
  const waiting = page.waitForEvent('download');
  await sheet.getByRole('button', { name: '양식 내려받기' }).click();
  const file = await waiting;
  expect(file.suggestedFilename()).toBe('DutchDay_지출_양식.xlsx');
  expect(requests).toEqual([]);
  await sheet.getByLabel('파일 고르기').setInputFiles({
    name: '양식.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: await readFile(await file.path()),
  });
  await expect(sheet.getByText('2줄 중 2건')).toBeVisible();
  const preview = sheet.getByRole('list', { name: '미리보기' });
  await expect(preview).toContainText('(예시) 저녁 식사');
  await expect(preview).toContainText('민수 결제');
});

test('정렬: 계좌 넣기 토글은 화면을 밀지 않고, 회비 시트의 칸과 버튼은 끝선이 같다', async ({
  page,
}) => {
  const room = await createRoom(page);
  await addExpense(page, '30000', '저녁');
  await registerHostAccount(page, room);
  await page.reload();
  await openTab(page, '정산 현황');

  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/transfer-sheet', async (route) => {
    await held;
    await route.continue();
  });
  const toggle = page.getByRole('switch', { name: /^계좌번호 · 카카오페이 링크 넣기/ });
  const compose = page.getByRole('button', { name: '단톡방 메시지 만들기' });
  const table = page.getByRole('button', { name: '표(이미지) 공유' });
  await compose.scrollIntoViewIfNeeded();
  const before = [await box(toggle), await box(compose)];
  await toggle.click();
  await expect(table).toBeDisabled();
  expect([await box(toggle), await box(compose)]).toEqual(before);
  // 계좌를 받기 전에는 시트의 글을 복사할 수 없다.
  await compose.click();
  const message = page.getByRole('dialog', { name: '단톡방 메시지' });
  const copy = message.getByRole('button', { name: '복사', exact: true });
  await expect(message).toContainText('계좌 정보를 불러오는 중…');
  await expect(copy).toBeDisabled();
  release();
  await expect(copy).toBeEnabled();
  await message.getByRole('button', { name: '닫기', exact: true }).click();
  await expect(message).toBeHidden();
  await expect(table).toBeEnabled();
  expect([await box(toggle), await box(compose)]).toEqual(before);

  // 시트를 열어 스크롤바가 사라져도 뒤 화면의 폭이 그대로다.
  const main = page.getByRole('main', { includeHidden: true });
  const width = await box(main);
  await page.getByRole('button', { name: '회비 · 미리 보낸 돈 적기' }).click();
  const after = await box(main);
  expect([after.left, after.right]).toEqual([width.left, width.right]);

  const sheet = page.getByRole('dialog', { name: '회비 · 미리 보낸 돈' });
  await sheet.getByRole('button', { name: '미리 보낸 돈' }).click();
  const [amount, from, to, submit] = [
    await box(sheet.getByRole('textbox', { name: '금액' })),
    await box(sheet.getByLabel('보낸 사람')),
    await box(sheet.getByLabel('받은 사람')),
    await box(sheet.getByRole('button', { name: '기록하기' })),
  ];
  expect([amount.left, amount.right]).toEqual([submit.left, submit.right]);
  expect([from.left, to.right]).toEqual([submit.left, submit.right]);
});

test('첫 화면 문구와 최근 방 지우기 안내', async ({ page }) => {
  await createRoom(page);
  await page.goto('/');
  await expect(page.getByText('모임·여행 정산을 가볍게')).toBeVisible();
  await expect(page.getByRole('link', { name: /빠른 정산/ })).toContainText(
    '식사·회식·모임 바로 나누기',
  );
  await expect(page.getByRole('button', { name: /여행·모임 정산 방/ })).toContainText(
    '링크로 초대해 함께 기록·정산하기',
  );
  await expect(page.getByRole('heading', { name: '초대 링크로 들어가기' })).toBeVisible();
  await expect(page.getByPlaceholder('공유받은 링크를 붙여 넣어 주세요')).toBeVisible();
  await expect(page.getByText('받은 링크', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '최근 정산 방' })).toBeVisible();

  await page.getByRole('button', { name: '제주 여행 목록에서 지우기' }).click();
  await expect(page.getByRole('alertdialog')).toContainText(
    '이 기기의 목록에서 지울까요? 방은 남지만, 총무 링크를 따로 보관하지 않았다면 총무 권한을 되찾을 수 없어요.',
  );
  // 취소하면 그대로다.
  await confirmIn(page, '취소');
  await expect(page.getByRole('link', { name: '제주 여행' })).toBeVisible();
  await page.getByRole('button', { name: '제주 여행 목록에서 지우기' }).click();
  await confirmIn(page, '목록에서 지우기');
  await expect(page.getByText('목록에서 지웠어요.')).toBeVisible();
  await expect(page.getByRole('heading', { name: '최근 정산 방' })).toHaveCount(0);
});
