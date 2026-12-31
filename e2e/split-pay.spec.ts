/** 분할 결제(정산 방, 빠른 정산, 방 이관), 최근 정산 방의 처음 연 날짜, 정산표 이미지의 잔액 0 문구. */
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import {
  createRoom,
  expectCleanLayout,
  expenseRow,
  lockRoom,
  openTab,
  storedRoom,
  VERSION_HEADER,
  watchErrors,
} from './helpers';
import type { Room } from './helpers';

/** 390px 휴대폰에서 잘리지 않는지 본다. */
test.use({ viewport: { width: 390, height: 844 } });

const payerGroup = (scope: Page | Locator): Locator =>
  scope.getByRole('group', { name: '결제한 사람' });
const payStatus = (scope: Page | Locator): Locator =>
  scope.getByRole('status', { name: '결제 금액 확인' });

/** 결제 금액 칸은 모두 같은 자리에서 같은 너비다. */
async function expectAlignedAmounts(scope: Page | Locator): Promise<void> {
  const inputs = scope.getByRole('textbox', { name: /결제 금액$/ });
  const boxes = await inputs.evaluateAll((list) =>
    list.map((input) => {
      const { x, width } = input.getBoundingClientRect();
      return `${x} ${width}`;
    }),
  );
  expect(boxes.length).toBeGreaterThan(1);
  expect(new Set(boxes).size).toBe(1);
}

/** 멤버 순서대로 적은 순잔액. */
async function balances(page: Page, room: Room): Promise<number[]> {
  const reply = await page.request.get(`/api/rooms/${room.roomId}`, {
    headers: { ...VERSION_HEADER, 'X-Host-Key': room.hostKey },
  });
  const view = (await reply.json()) as {
    members: { member_id: string }[];
    settlement: { balances: { member_id: string; net_krw: number }[] };
  };
  const nets = new Map(view.settlement.balances.map((row) => [row.member_id, row.net_krw]));
  return view.members.map((member) => nets.get(member.member_id) ?? NaN);
}

/** 정산표 이미지에 그린 글자를 모은다. 페이지를 열기 전에 부른다. */
async function recordCanvas(page: Page): Promise<() => Promise<string[]>> {
  await page.addInitScript(() => {
    const drawn: string[] = [];
    Object.assign(window, { drawn });
    const draw = Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype, 'fillText')
      ?.value as CanvasRenderingContext2D['fillText'];
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y) {
      drawn.push(text);
      draw.call(this, text, x, y);
    };
  });
  return () => page.evaluate(() => (window as unknown as { drawn: string[] }).drawn);
}

test('정산 방: 분할 결제를 입력하고, 고치고, 한 명 결제로 되돌린다', async ({ page }) => {
  const errors = watchErrors(page);
  const room = await createRoom(page);
  await page.getByRole('button', { name: '지출 추가' }).click();
  const add = page.getByRole('dialog', { name: '지출 추가' });
  await add.getByRole('textbox', { name: '금액', exact: true }).fill('120000');
  await add.getByRole('textbox', { name: '내용' }).fill('저녁');
  await payerGroup(add).getByRole('button', { name: '분할 결제' }).click();
  await payerGroup(add).getByRole('button', { name: '민수' }).click();
  await add.getByRole('textbox', { name: '지영 결제 금액' }).fill('70000');
  await expect(payStatus(add)).toHaveText('남은 금액 50,000원');
  // 합계가 맞지 않으면 보내지 않는다.
  await add.getByRole('textbox', { name: '민수 결제 금액' }).fill('60000');
  await expect(payStatus(add)).toHaveText('초과 금액 10,000원');
  await add.getByRole('button', { name: '추가하기' }).click();
  await expect(add.getByRole('alert')).toContainText('합이 지출 금액과 같아야');
  await add.getByRole('button', { name: '나머지 채우기' }).click();
  await expect(payStatus(add)).toHaveText('금액이 딱 맞아요.');
  await expect(add.getByText('7만원')).toBeVisible();
  await expectAlignedAmounts(add);
  await expectCleanLayout(page, '지출 추가 · 분할 결제');
  await add.getByRole('button', { name: '추가하기' }).click();
  await expect(add).toBeHidden();
  await expect(expenseRow(page, '저녁')).toContainText('지영 70,000원 · 민수 50,000원 결제');
  expect(await balances(page, room)).toEqual([30_000, 10_000, -40_000]);

  // 세 명으로 고치면 목록에서는 줄이고, 산출 근거에는 모두 적는다.
  await expenseRow(page, '저녁').click();
  const edit = page.getByRole('dialog', { name: '지출 수정' });
  await expect(edit.getByRole('textbox', { name: '민수 결제 금액' })).toHaveValue('50,000');
  await payerGroup(edit).getByRole('button', { name: '수진' }).click();
  await edit.getByRole('textbox', { name: '민수 결제 금액' }).fill('30000');
  await edit.getByRole('button', { name: '나머지 채우기' }).click();
  await expect(edit.getByRole('textbox', { name: '수진 결제 금액' })).toHaveValue('20,000');
  await edit.getByRole('button', { name: '저장하기' }).click();
  await expect(edit).toBeHidden();
  await expect(expenseRow(page, '저녁')).toContainText('지영 외 2명 분할 결제');
  await expectCleanLayout(page, '지출 내역 · 분할 결제');
  await openTab(page, '정산 현황');
  await page.getByText('항목별 산출 근거').first().click();
  await expect(
    page.getByText('지영 70,000원 · 민수 30,000원 · 수진 20,000원 결제').first(),
  ).toBeVisible();
  await expectCleanLayout(page, '정산 현황 · 분할 결제');

  await openTab(page, '지출 내역');
  await expenseRow(page, '저녁').click();
  await payerGroup(edit).getByRole('button', { name: '분할 결제' }).click();
  await edit.getByRole('button', { name: '저장하기' }).click();
  await expect(edit).toBeHidden();
  await expect(expenseRow(page, '저녁')).toContainText('지영 결제 · 3명');
  expect(await balances(page, room)).toEqual([80_000, -40_000, -40_000]);
  expect(errors).toEqual([]);
});

test('정산 방: 외화를 고르면 분할 결제를 끄고 이유를 알린다', async ({ page }) => {
  await createRoom(page);
  await page.getByRole('button', { name: '지출 추가' }).click();
  const sheet = page.getByRole('dialog', { name: '지출 추가' });
  await sheet.getByRole('button', { name: /더 보기/ }).click();
  await sheet.getByLabel('통화').selectOption('JPY');
  await expect(payerGroup(sheet).getByRole('button', { name: '분할 결제' })).toBeDisabled();
  await expect(sheet.getByText('외화 지출은 분할 결제할 수 없어요.')).toBeVisible();
  await expectCleanLayout(page, '지출 추가 · 외화');
});

test('빠른 정산: 분할 결제의 합계로 총액을 채우고, 고친 내역을 공유 방으로 옮긴다', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await page.goto('/#/quick');
  await page.getByRole('button', { name: '바로 시작' }).click();
  await payerGroup(page).getByRole('button', { name: '분할 결제' }).click();
  await payerGroup(page).getByRole('button', { name: '친구 1' }).click();
  await page.getByRole('textbox', { name: '나 결제 금액' }).fill('70000');
  await page.getByRole('textbox', { name: '친구 1 결제 금액' }).fill('30000');
  await expect(page.getByRole('textbox', { name: '금액', exact: true })).toHaveValue('100,000');
  await page.getByRole('textbox', { name: '내용' }).fill('저녁');
  await expectAlignedAmounts(page);
  await expectCleanLayout(page, '빠른 정산 · 분할 결제');
  await page.getByRole('button', { name: '지출 추가' }).click();
  await expect(page.getByText('나 70,000원 · 친구 1 30,000원 결제 · 4명 · 균등')).toBeVisible();

  await page.getByRole('button', { name: '1차 · 저녁 수정' }).click();
  await page.getByRole('textbox', { name: '금액', exact: true }).fill('120000');
  await page.getByRole('button', { name: '나머지 채우기' }).click();
  await expect(page.getByRole('textbox', { name: '친구 1 결제 금액' })).toHaveValue('50,000');
  await page.getByRole('button', { name: '수정 완료' }).click();
  await expect(page.getByText('나 70,000원 · 친구 1 50,000원 결제 · 4명 · 균등')).toBeVisible();
  await page.reload();
  await expect(page.getByText('나 70,000원 · 친구 1 50,000원 결제 · 4명 · 균등')).toBeVisible();

  await page.getByLabel('방 이름').fill('송년회');
  await page.getByRole('button', { name: '공유 방으로 저장' }).click();
  await expect(page.getByRole('tablist')).toBeVisible();
  await expect(expenseRow(page, '저녁')).toContainText('나 70,000원 · 친구 1 50,000원 결제');
  const roomId = /room\/([A-Za-z0-9_-]+)/.exec(page.url())?.[1] ?? '';
  const stored = await storedRoom(page, roomId);
  const room = { roomId, inviteKey: '', hostKey: stored?.hostKey ?? '' };
  expect(await balances(page, room)).toEqual([40_000, 20_000, -30_000, -30_000]);
  expect(errors).toEqual([]);
});

test('최근 정산 방: 처음 연 날짜를 적고, 이름과 날짜가 같으면 시각까지 적는다', async ({
  page,
}) => {
  await createRoom(page);
  await page.goto('/');
  const link = page.getByRole('link', { name: /^제주 여행/ });
  await expect(link).toHaveText(/^제주 여행\d{1,2}월 \d{1,2}일(총무)?$/);
  await page.evaluate(() => {
    const key = 'dutchday:rooms:v1';
    const [room] = JSON.parse(localStorage.getItem(key) ?? '[]') as { roomId: string }[];
    // 처음 연 때를 적기 전에 저장한 기록이다.
    const copy = (index: number, visitedAt: number) => ({
      ...room,
      roomId: `${index}${room?.roomId.slice(1)}`,
      visitedAt,
      firstVisitedAt: undefined,
    });
    const rooms = [
      copy(1, Date.parse('2026-12-23T16:30:00+09:00')),
      copy(2, Date.parse('2026-12-23T09:05:00+09:00')),
      copy(3, Date.parse('2026-12-22T09:05:00+09:00')),
      copy(4, 0),
    ];
    localStorage.setItem(key, JSON.stringify(rooms));
  });
  await page.reload();
  await expect(link).toHaveText([
    /^제주 여행12월 23일 16:30/,
    /^제주 여행12월 23일 09:05/,
    /^제주 여행12월 22일(총무)?$/,
    /^제주 여행(총무)?$/,
  ]);
  await expectCleanLayout(page, '홈 · 최근 정산 방');
});

test('최근 정산 방: 다시 들어가면 맨 위로 오되 적힌 날짜는 바뀌지 않는다', async ({ page }) => {
  const { roomId } = await createRoom(page);
  await createRoom(page);
  await page.evaluate((id) => {
    const key = 'dutchday:rooms:v1';
    const list = JSON.parse(localStorage.getItem(key) ?? '[]') as {
      roomId: string;
      visitedAt: number;
      firstVisitedAt?: number;
    }[];
    const old = list.find((room) => room.roomId === id)!;
    old.visitedAt = Date.parse('2026-01-05T10:00:00+09:00');
    delete old.firstVisitedAt;
    localStorage.setItem(key, JSON.stringify(list));
  }, roomId);
  await page.goto('/');
  const link = page.getByRole('link', { name: /^제주 여행/ });
  await expect(link.nth(1)).toHaveText(/1월 5일/);
  await link.nth(1).click();
  await expect(page.getByRole('tablist')).toBeVisible();
  await page.goto('/');
  await expect(link.nth(0)).toHaveAttribute('href', new RegExp(roomId));
  await expect(link.nth(0)).toHaveText(/1월 5일/);
});

test('정산표 이미지: 잔액 0 은 주고받을 돈 없음, 다 보낸 사람은 송금 완료', async ({ page }) => {
  const drawn = await recordCanvas(page);
  const room = await createRoom(page);
  // 지영이 내고 지영과 민수만 나눠, 수진은 주고받을 돈이 없다.
  await page.getByRole('button', { name: '지출 추가' }).click();
  const sheet = page.getByRole('dialog', { name: '지출 추가' });
  await sheet.getByRole('textbox', { name: '금액', exact: true }).fill('20000');
  await sheet.getByRole('textbox', { name: '내용' }).fill('택시');
  await sheet
    .getByRole('group', { name: /함께한 사람/ })
    .getByRole('button', { name: '수진' })
    .click();
  await sheet.getByRole('button', { name: '추가하기' }).click();
  await expect(sheet).toBeHidden();

  const share = async (): Promise<string[]> => {
    await openTab(page, '정산 현황');
    await page.getByRole('button', { name: '표(이미지) 공유' }).click();
    const card = page.getByRole('dialog', { name: '정산표 이미지' });
    await expect(card.getByRole('img', { name: '정산표 이미지 미리보기' })).toBeVisible();
    await card.getByRole('button', { name: '닫기', exact: true }).click();
    return drawn();
  };
  const before = await share();
  expect(before).toContain('주고받을 돈 없음');
  expect(before).not.toContain('정산 없음');
  expect(before).not.toContain('송금 완료');

  await lockRoom(page);
  await payAll(page, room);
  await page.reload();
  const after = await share();
  expect(after).toContain('송금 완료');
  expect(after).toContain('주고받을 돈 없음');
});

/** 확정한 계획대로 모두 보내고 받음을 확인한다. */
async function payAll(page: Page, room: Room): Promise<void> {
  const base = `/api/rooms/${room.roomId}`;
  const headers = { ...VERSION_HEADER, 'X-Host-Key': room.hostKey };
  const id = (): string => crypto.randomUUID();
  const view = (await (await page.request.get(base, { headers })).json()) as {
    room: { revision: number };
    settlement: {
      transfers: { from_member_id: string; to_member_id: string; amount_krw: number }[];
    };
  };
  const [line] = view.settlement.transfers;
  if (!line) throw new Error('plan');
  const transferId = id();
  const sent = await page.request.post(`${base}/transfers`, {
    headers: { ...headers, 'X-Op-Id': id(), 'X-Base-Revision': String(view.room.revision) },
    data: {
      transfer_id: transferId,
      from_member_id: line.from_member_id,
      to_member_id: line.to_member_id,
      amount_krw: line.amount_krw,
      transfer_type: 'settlement',
    },
  });
  expect(sent.status()).toBe(201);
  const confirmed = await page.request.patch(`${base}/transfers/${transferId}`, {
    headers: { ...headers, 'X-Op-Id': id(), 'X-Base-Version': '1' },
    data: { status: 'confirmed' },
  });
  expect(confirmed.status()).toBe(200);
}
