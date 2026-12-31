/** 금액 맞춤 설명, 단톡방 메시지의 계좌, 대표 계좌 연동, 확정 위치, 거절 확인. */
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { createToken } from '../src/lib/ids';
import {
  addExpense,
  allowClipboard,
  confirmIn,
  createRoom,
  expectCleanLayout,
  expenseRow,
  FAKE_ACCOUNT,
  joinRoom,
  newPhone,
  openQuick,
  openSettings,
  openTab,
  PAY_LINK,
  sheetsSettled,
  VERSION_HEADER,
  watchErrors,
  manageMember,
} from './helpers';
import type { Room } from './helpers';

const CHECKBOX = '내 대표 계좌 함께 넣기 (국민 ···0000)';
const QUICK_FILL = '대표 계좌 바로 넣기';

/** 로그인하지 않은 사람이 이 기기에 저장해 둔 대표 계좌. */
const saveAccount = (page: Page) =>
  page.addInitScript(
    ([accountNo, kakaopayLink]) => {
      localStorage.setItem(
        'dutchday:saved-account:v1',
        JSON.stringify([{ bank: '국민', accountNo, holder: '김지영', kakaopayLink }]),
      );
    },
    [FAKE_ACCOUNT, PAY_LINK],
  );

/** 총무가 아닌 참여자의 계좌를 화면을 거치지 않고 등록한다. */
async function registerMemberAccount(page: Page, room: Room, index: number): Promise<void> {
  const headers = { ...VERSION_HEADER, 'X-Host-Key': room.hostKey };
  const path = `/api/rooms/${room.roomId}`;
  const view = (await (await page.request.get(path, { headers })).json()) as {
    members: { member_id: string; version: number }[];
  };
  const member = view.members[index]!;
  const reply = await page.request.patch(`${path}/members/${member.member_id}`, {
    headers: { ...headers, 'X-Op-Id': createToken(), 'X-Base-Version': String(member.version) },
    data: {
      bank: { bank_name: '신한', account_no: FAKE_ACCOUNT, account_holder: '박민수' },
      kakaopay_link: PAY_LINK,
    },
  });
  expect(reply.status()).toBe(200);
}

/** 글이 한 줄에 그려졌는지. */
async function expectOneLine(line: Locator): Promise<void> {
  await expect(line).toBeVisible();
  const rows = await line.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
  });
  expect(rows, (await line.textContent()) ?? '').toBe(1);
}

/** WebKit 은 같은 줄의 두 요소도 0.05px 쯤 다르게 잴 때가 있다. 눈에 보이는 어긋남은 1px 부터다. */
const SUBPIXEL = 0.5;

const HINT = /^(1원 단위에서는|가장 가까운|\d+원 미만)/;

test('금액 맞춤 설명은 단위와 방식을 따라간다', async ({ page }) => {
  await createRoom(page);
  const settings = await openSettings(page);
  const hint = settings.getByText(HINT);
  await expect(hint).toHaveText('1원 단위에서는 끝자리 맞춤 없이 정확히 나눠요.');
  for (const unit of ['10원', '100원', '1000원']) {
    await settings.getByRole('button', { name: unit, exact: true }).click();
    for (const mode of ['반올림', '내림', '올림']) {
      await settings.getByRole('button', { name: mode, exact: true }).click();
      await expect(hint).toContainText(unit);
      // 내림·올림은 받는 돈과 보내는 돈을 함께 말해 두 줄까지 쓴다.
      if (mode === '반올림') await expectOneLine(hint);
    }
  }
  await expectCleanLayout(page, '방 설정 · 금액 맞춤');

  await page.goto('/#/quick');
  await openQuick(page);
  await page.getByRole('button', { name: '100원', exact: true }).click();
  await expect(page.getByText(HINT)).toHaveText(
    '가장 가까운 100원 단위로 맞춰요. (예: 1,250원 → 1,300원)',
  );
  await expectOneLine(page.getByText(HINT));
  await expectCleanLayout(page, '빠른 정산 · 금액 맞춤');
});

test('새 방: 대표 계좌가 기본으로 함께 저장되고, 끄면 저장하지 않는다', async ({ page }) => {
  const errors = watchErrors(page);
  await saveAccount(page);
  await page.goto('/');
  await page.getByRole('button', { name: /여행·모임 정산 방/ }).click();
  await expect(page.getByRole('checkbox', { name: CHECKBOX })).toBeChecked();
  await expectCleanLayout(page, '홈 · 새 방');
  await createRoom(page);
  let settings = await openSettings(page);
  let me = await manageMember(settings, '지영');
  await expect(me).toContainText('국민 ****0000 · 김지영 · 카카오페이');
  await expect(me.getByRole('button', { name: QUICK_FILL })).toHaveCount(0);

  await page.goto('/');
  await page.getByRole('button', { name: /여행·모임 정산 방/ }).click();
  await page.getByLabel('방 이름').fill('부산 여행');
  await page.getByLabel('참여자 닉네임').fill('지영');
  await page.getByRole('checkbox', { name: CHECKBOX }).uncheck();
  await page.getByRole('button', { name: '방 만들기' }).click();
  await expect(page.getByRole('tablist')).toBeVisible();
  settings = await openSettings(page);
  me = await manageMember(settings, '지영');
  await expect(me).toContainText('계좌 없음');

  // 한 번 눌러 바로 넣는다.
  await expectCleanLayout(page, '방 설정 · 대표 계좌 바로 넣기');
  await me.getByRole('button', { name: QUICK_FILL }).click();
  await expect(me).toContainText('국민 ****0000 · 김지영 · 카카오페이');
  await expect(me.getByRole('button', { name: QUICK_FILL })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('새 방으로 복사: 내 대표 계좌만 새 총무에게 넣고, 끄면 넣지 않는다', async ({ page }) => {
  const errors = watchErrors(page);
  await saveAccount(page);
  // 원래 방의 총무에게는 계좌를 넣지 않고, 다른 참여자에게만 넣어 둔다.
  const room = await createRoom(page, undefined, { withoutAccount: true });
  await registerMemberAccount(page, room, 1);
  await page.reload();
  let settings = await openSettings(page);
  await expect(await manageMember(settings, '민수')).toContainText('신한 ****0000 · 박민수');

  const copy = async (include: boolean): Promise<void> => {
    await expect(page.getByRole('tablist')).toBeVisible();
    await expect(settings).toContainText('원래 방의 계좌, 카카오페이 링크');
    const checkbox = settings.getByRole('checkbox', { name: CHECKBOX });
    await expect(checkbox).toBeChecked();
    if (!include) await checkbox.uncheck();
    await expectCleanLayout(page, '방 설정 · 새 방으로 복사');
    const before = page.url();
    await settings.getByRole('button', { name: '새 방으로 복사' }).click();
    await expect(page).not.toHaveURL(before);
    await expect(page.getByRole('tablist')).toBeVisible();
    await sheetsSettled(page);
    settings = await openSettings(page);
    const me = await manageMember(settings, '지영');
    if (include) await expect(me).toContainText('국민 ****0000 · 김지영 · 카카오페이');
    else await expect(me).toContainText('계좌 없음');
    await expect(await manageMember(settings, '민수')).toContainText('계좌 없음');
  };

  await copy(true);
  await page.goto(`/#/room/${room.roomId}`);
  await page.reload();
  settings = await openSettings(page);
  await copy(false);
  expect(errors).toEqual([]);
});

test('빠른 정산을 공유 방으로 저장할 때도 대표 계좌를 넣는다', async ({ page }) => {
  await saveAccount(page);
  await openQuick(page);
  await page.getByRole('textbox', { name: '금액' }).fill('12000');
  await page.getByRole('button', { name: '지출 추가' }).click();
  await expect(page.getByRole('checkbox', { name: CHECKBOX })).toBeChecked();
  await expectCleanLayout(page, '빠른 정산 · 공유 방으로 저장');
  await page.getByRole('button', { name: '공유 방으로 저장' }).click();
  await expect(page.getByRole('tablist')).toBeVisible();
  const settings = await openSettings(page);
  await expect(settings.getByRole('listitem').first()).toContainText('국민 ****0000 · 김지영');
});

test('정산 확정은 총무의 정산 현황 맨 아래에 있고 설정과 지출 내역에는 없다', async ({
  page,
  browser,
  browserName,
}) => {
  const room = await createRoom(page);
  await addExpense(page, '30000', '저녁');
  await expect(page.getByRole('button', { name: '정산 확정하기' })).toHaveCount(0);
  const settings = await openSettings(page);
  await expect(settings.getByRole('button', { name: '정산 확정하기' })).toHaveCount(0);
  await expect(settings.getByRole('button', { name: '방 즉시 삭제' })).toBeVisible();
  await settings.getByRole('button', { name: '닫기', exact: true }).click();

  const [context, guest] = await newPhone(browser);
  await allowClipboard(context, browserName);
  await joinRoom(guest, room, '민수');
  await openTab(guest, '정산 현황');
  await expect(guest.getByRole('button', { name: '정산 확정하기' })).toHaveCount(0);
  await context.close();

  await openTab(page, '정산 현황');
  const panel = page.getByRole('tabpanel');
  await expect(panel.getByRole('heading', { level: 2 }).last()).toHaveText('정산 확정');
  await expectCleanLayout(page, '정산 현황 · 확정 전');
  await panel.getByRole('button', { name: '정산 확정하기' }).click();
  await confirmIn(panel, '확정하기');
  await expect(panel).toContainText(/확정된 방이에요\. .+까지 보관한 뒤 삭제돼요\./);
  await expectCleanLayout(page, '정산 현황 · 확정 후');
  await panel.getByRole('button', { name: '확정 풀기' }).click();
  await confirmIn(panel, '풀기');
  await expect(panel.getByRole('button', { name: '정산 확정하기' })).toBeVisible();
});

test('거절을 누르면 두 버튼 줄이 확인 물음으로 바뀌고, 취소하면 돌아온다', async ({
  page,
  browser,
}) => {
  const room = await createRoom(page);
  const settings = await openSettings(page);
  await settings.getByRole('switch', { name: /참여자 지출 총무 승인/ }).click();
  await settings.getByRole('button', { name: '방 설정 저장' }).click();
  await expect(settings.getByText('저장했어요.')).toBeVisible();
  const [context, guest] = await newPhone(browser);
  await joinRoom(guest, room, '민수');
  await addExpense(guest, '9000', '택시');
  await context.close();
  await page.reload();

  const approve = page.getByRole('button', { name: '승인: 택시' });
  const reject = page.getByRole('button', { name: '거절: 택시' });
  // WebKit 은 잴 때마다 움직임을 다시 계산하므로, 카드가 다 떠오른 뒤에 두 버튼을 잰다.
  const rowTop = await approve.evaluate(async (element) => {
    const moving = element.closest('section')!.getAnimations();
    await Promise.all(moving.map((animation) => animation.finished));
    const sibling = element.parentElement!.querySelector('[aria-label^="거절"]')!;
    return sibling.getBoundingClientRect().top - element.getBoundingClientRect().top;
  });
  expect(Math.abs(rowTop)).toBeLessThan(SUBPIXEL);
  const a = await approve.boundingBox();

  await reject.click();
  const ask = page.getByRole('alertdialog', { name: '확인' });
  await expect(ask).toContainText('이 지출을 거절할까요? 목록에서 지워져요.');
  await expect(approve).toHaveCount(0);
  await expect(reject).toHaveCount(0);
  await expectOneLine(ask.getByRole('button', { name: '거절하기' }));
  await expectCleanLayout(page, '지출 내역 · 거절 확인');
  await ask.getByRole('button', { name: '취소' }).click();
  await expect(approve).toBeVisible();
  await expect(reject).toBeFocused();
  expect(Math.abs((await approve.boundingBox())!.width - a!.width)).toBeLessThan(SUBPIXEL);

  await reject.click();
  await confirmIn(page, '거절하기');
  await expect(expenseRow(page, '택시')).toHaveCount(0);
});
