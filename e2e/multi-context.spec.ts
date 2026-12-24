/**
 * 총무 1명과 초대 키만 가진 참여자 2명이 동시에 쓰는 흐름. 화면, 실제 API, 로컬 D1 을 쓴다.
 * 영수증 인식 응답만 모킹한다.
 */
import { expect, test as base } from '@playwright/test';
import type { Browser, BrowserContext, Page, Request } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import readXlsxFile from 'read-excel-file/node';
import type { RoomView } from '../src/lib/api-types';
import { createToken } from '../src/lib/ids';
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
  openSettings,
  openTab,
  PAY_LINK,
  registerHostAccount,
  storageDump,
  storedRoom,
  VERSION_HEADER,
  confirmIn,
  lockRoom,
  openQuick,
  manageMember,
} from './helpers';
import type { Room } from './helpers';

/** 사람마다 저장소와 클립보드가 분리된 휴대폰 하나. */
async function phone(
  browser: Browser,
  browserName: string,
  use: (context: BrowserContext) => Promise<void>,
): Promise<void> {
  const context = await browser.newContext();
  await allowClipboard(context, browserName);
  const errors: string[] = [];
  context.on('page', (page) => {
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.text().includes('Content Security Policy')) errors.push(message.text());
    });
  });
  await use(context);
  await context.close();
  expect(errors, '화면에서 잡히지 않은 오류').toEqual([]);
}

interface Contexts {
  hostContext: BrowserContext;
  guestAContext: BrowserContext;
  guestBContext: BrowserContext;
  /** 총무: 방을 만들어 총무 키를 갖는다. */
  host: Page;
  /** 참여자 A·B: 초대 키만 받는다. */
  guestA: Page;
  guestB: Page;
}

const test = base.extend<Contexts>({
  hostContext: async ({ browser, browserName }, use) => phone(browser, browserName, use),
  guestAContext: async ({ browser, browserName }, use) => phone(browser, browserName, use),
  guestBContext: async ({ browser, browserName }, use) => phone(browser, browserName, use),
  host: async ({ hostContext }, use) => use(await hostContext.newPage()),
  guestA: async ({ guestAContext }, use) => use(await guestAContext.newPage()),
  guestB: async ({ guestBContext }, use) => use(await guestBContext.newPage()),
});

const inviteHeaders = (room: Room) => ({ ...VERSION_HEADER, 'X-Invite-Key': room.inviteKey });

async function roomView(page: Page, room: Room): Promise<RoomView> {
  const reply = await page.request.get(`/api/rooms/${room.roomId}`, {
    headers: inviteHeaders(room),
  });
  expect(reply.status()).toBe(200);
  return (await reply.json()) as RoomView;
}

const nameOf = (view: RoomView, id: string): string =>
  view.members.find((member) => member.member_id === id)?.name ?? '?';

async function newRoom(host: Page): Promise<Room> {
  const room = await createRoom(host);
  await host.getByRole('button', { name: '보관했어요' }).click();
  return room;
}

test('1) 빠른 정산 승격: 응답을 잃고 다시 보내도 방은 하나고 차수·제외자가 남는다', async ({
  host,
  guestA,
}) => {
  await openQuick(host);
  await host.getByLabel('내 닉네임 (총무)').fill('지영');
  for (const name of ['민수', '수진']) {
    await host.getByLabel('사람 추가').fill(name);
    await host.getByLabel('사람 추가').press('Enter');
  }
  const add = async (title: string, amount: string): Promise<void> => {
    await host.getByRole('textbox', { name: '내용' }).fill(title);
    await host.getByRole('textbox', { name: '금액' }).fill(amount);
    await host.getByRole('button', { name: '지출 추가' }).click();
  };
  await host
    .getByRole('group', { name: '함께한 사람' })
    .getByRole('button', { name: '수진' })
    .click();
  await add('고기', '30000');
  // 추가하면 제외 선택이 풀려 다음 지출은 다시 모두 함께다.
  await add('노래방', '12000');

  const posts: { path: string; op: string; body: string }[] = [];
  host.on('request', (request: Request) => {
    if (request.method() !== 'POST') return;
    posts.push({
      path: new URL(request.url()).pathname,
      op: request.headers()['x-op-id'] ?? '',
      body: request.postData() ?? '',
    });
  });
  // 서버는 저장했는데 응답만 잃는 상황을 방 생성과 첫 지출에서 한 번씩 만든다.
  for (const pattern of ['**/api/rooms', '**/api/rooms/*/expenses']) {
    let lost = false;
    await host.route(pattern, async (route) => {
      if (lost) return route.continue();
      lost = true;
      await route.fetch();
      await route.abort('failed');
    });
  }

  await host.getByRole('button', { name: '공유 방으로 저장' }).dblclick();
  await expect(host.getByText('저장이 끝나지 않았어요 (0/3)')).toBeVisible();
  expect(posts).toHaveLength(1);
  // 새로고침해도 보내던 요청이 남아 있다.
  await host.reload();
  await host.getByRole('button', { name: '이어서 저장' }).click();
  await expect(host.getByText('저장이 끝나지 않았어요 (1/3)')).toBeVisible();
  await host.getByRole('button', { name: '이어서 저장' }).click();
  await expect(host.getByRole('tablist')).toBeVisible();

  const rooms = posts.filter((post) => post.path === '/api/rooms');
  expect(rooms).toHaveLength(2);
  expect(rooms[1]).toEqual(rooms[0]);
  const expenses = posts.filter((post) => post.path.endsWith('/expenses'));
  expect(expenses).toHaveLength(3);
  expect(expenses[1]).toEqual(expenses[0]);

  const roomId = /room\/([A-Za-z0-9_-]+)/.exec(host.url())?.[1] ?? '';
  const stored = await storedRoom(host, roomId);
  const room: Room = { roomId, inviteKey: stored?.inviteKey ?? '', hostKey: stored?.hostKey ?? '' };
  const view = await roomView(host, room);
  expect(view.members.map((member) => member.name)).toEqual(['지영', '민수', '수진']);
  expect(
    view.expenses
      .map((item) => ({
        round: item.round_label,
        title: item.title,
        amount: item.amount_krw,
        who: item.shares.map((share) => nameOf(view, share.member_id)).sort(),
      }))
      .sort((a, b) => String(a.round).localeCompare(String(b.round))),
  ).toEqual([
    { round: '1차', title: '고기', amount: 30000, who: ['민수', '지영'] },
    { round: '2차', title: '노래방', amount: 12000, who: ['민수', '수진', '지영'] },
  ]);

  await host.goto('/');
  await expect(host.getByRole('link', { name: /정산.*총무/ })).toHaveCount(1);

  await joinRoom(guestA, room, '수진');
  await expect(expenseRow(guestA, '고기')).toContainText('2명');
  await expect(expenseRow(guestA, '노래방')).toContainText('3명');
});

test('2) 같은 지출을 동시에 저장하면 한쪽은 409 를 받고 최신 내용을 본다', async ({
  host,
  guestA,
}) => {
  const room = await newRoom(host);
  await addExpense(host, '10000', '커피');
  await joinRoom(guestA, room, '민수');

  const editors = [
    { page: host, amount: '11,000' },
    { page: guestA, amount: '12,000' },
  ].map(({ page, amount }) => ({
    page,
    amount,
    sheet: page.getByRole('dialog', { name: '지출 수정' }),
  }));
  const statuses: number[] = [];
  for (const { page, sheet, amount } of editors) {
    page.on('response', (response) => {
      if (response.request().method() === 'PATCH') statuses.push(response.status());
    });
    await expenseRow(page, '커피').click();
    await sheet.getByRole('textbox', { name: '금액' }).fill(amount);
  }
  await Promise.all(
    editors.map(({ sheet }) => sheet.getByRole('button', { name: '저장하기' }).click()),
  );

  await expect.poll(() => [...statuses].sort()).toEqual([200, 409]);
  // 이긴 쪽의 시트는 닫히고, 진 쪽에는 이긴 값과 안내가 남는다.
  await expect
    .poll(async () => (await Promise.all(editors.map((item) => item.sheet.isVisible()))).sort())
    .toEqual([false, true]);
  const [first, second] = editors;
  if (!first || !second) throw new Error('editors');
  const [loser, winner] = (await first.sheet.isVisible()) ? [first, second] : [second, first];
  await expect(loser.sheet.getByRole('alert')).toContainText('다른 사람이 먼저 고쳤어요');
  await expect(loser.sheet.getByRole('textbox', { name: '금액' })).toHaveValue(winner.amount);
  expect((await roomView(host, room)).expenses[0]?.amount_krw).toBe(
    Number(winner.amount.replace(',', '')),
  );

  await loser.sheet.getByRole('textbox', { name: '금액' }).fill('13000');
  await loser.sheet.getByRole('button', { name: '저장하기' }).click();
  await expect(loser.sheet).toBeHidden();
  await comeBack(winner.page);
  await expect(expenseRow(winner.page, '커피')).toContainText('13,000원');
});

test('3) 두 기기에서 같은 송금을 신고하면 낡은 revision 쪽은 409', async ({
  host,
  guestA,
  guestB,
}) => {
  const room = await newRoom(host);
  await addExpense(host, '30000', '저녁');

  const ask = async (page: Page) => {
    await joinRoom(page, room, '민수');
    await openTab(page, '정산 현황');
    await page.getByRole('button', { name: '민수 → 지영 송금하기' }).click();
    const sheet = page.getByRole('dialog', { name: '민수 → 지영' });
    await sheet.getByRole('button', { name: '송금했어요' }).click();
    return sheet;
  };
  // 두 기기 모두 '보냈나요?' 까지 간 뒤에 차례로 누른다.
  const first = await ask(guestA);
  const second = await ask(guestB);
  const before = (await roomView(host, room)).room.revision;

  await first.getByRole('button', { name: '네, 보냈어요' }).click();
  await expect(first).toBeHidden();

  const rejected = guestB.waitForResponse((r) => r.request().method() === 'POST');
  await second.getByRole('button', { name: '네, 보냈어요' }).click();
  expect((await rejected).status()).toBe(409);
  expect((await rejected).request().headers()['x-base-revision']).toBe(String(before));
  await expect(second.getByRole('alert')).toContainText('방 내용이 바뀌었어요');
  await expect(second).toContainText('이미 10,000원이 확인 대기 중이에요');
  await expect(second).toContainText('지금 남은 금액은 0원이에요');
  await second.getByRole('button', { name: '아직이요' }).click();
  await expect(second).toContainText('더 보낼 금액이 없어요');

  const view = await roomView(host, room);
  expect(view.transfers.map((item) => [item.status, item.amount_krw])).toEqual([
    ['pending', 10000],
  ]);
});

test('4) 총무 키는 주소창에서 지워지고, 초대 키로는 총무 작업이 403', async ({
  host,
  guestA,
  guestB,
}) => {
  const room = await newRoom(host);
  await addExpense(host, '30000', '저녁');

  // 총무의 다른 기기: 총무 링크로 들어오면 곧바로 replaceState 로 키를 지운다.
  await guestB.addInitScript(() => {
    const replace = history.replaceState.bind(history);
    history.replaceState = (data, unused, url) => {
      // 라우터는 주소 없이 상태만 바꾸기도 한다. 주소를 바꾼 호출만 남긴다.
      if (url != null) document.documentElement.dataset.replaced ??= String(url);
      replace(data, unused, url);
    };
  });
  await guestB.goto(`${inviteLink(room)}&host=${room.hostKey}`);
  await expect(guestB.getByRole('tablist')).toBeVisible();
  const replaced = await guestB.locator('html').getAttribute('data-replaced');
  expect(replaced).toContain(`#/room/${room.roomId}?key=`);
  expect(replaced).not.toContain('host=');
  expect(await guestB.evaluate(() => location.href)).not.toContain(room.hostKey);

  await joinRoom(guestA, room, '민수');
  const settings = await openSettings(guestA);
  for (const name of [
    '계좌 · 카카오페이 등록',
    '기본 분담 비율',
    '정산 확정하기',
    '방 즉시 삭제',
  ]) {
    await expect(settings.getByRole('button', { name, exact: true })).toHaveCount(0);
  }
  // 고칠 수 있는 항목이 없으면 '관리'도 없다.
  await expect(settings.getByRole('button', { name: / (관리|닫기)$/ })).toHaveCount(0);

  const before = await roomView(host, room);
  const [me, other] = before.members;
  if (!me || !other) throw new Error('members');
  const headers = () => ({ ...inviteHeaders(room), 'X-Op-Id': createToken() });
  const base = `/api/rooms/${room.roomId}`;

  // 확인 대기 송금은 참여자도 만들 수 있다. 확인하는 것만 막힌다.
  const transferId = createToken();
  const pending = await guestA.request.post(`${base}/transfers`, {
    headers: { ...headers(), 'X-Base-Revision': String(before.room.revision) },
    data: {
      transfer_id: transferId,
      from_member_id: other.member_id,
      to_member_id: me.member_id,
      amount_krw: 10000,
      transfer_type: 'settlement',
    },
  });
  expect(pending.status()).toBe(201);
  const state = await roomView(host, room);

  const attempts = {
    '멤버 추가': guestA.request.post(`${base}/members`, {
      headers: headers(),
      data: { member_id: createToken(), name: '몰래' },
    }),
    '계좌 수정': guestA.request.patch(`${base}/members/${me.member_id}`, {
      headers: { ...headers(), 'X-Base-Version': String(me.version) },
      data: { bank: { bank_name: '국민', account_no: FAKE_ACCOUNT, account_holder: '몰래' } },
    }),
    '송금 확인': guestA.request.patch(`${base}/transfers/${transferId}`, {
      headers: { ...headers(), 'X-Base-Version': '1' },
      data: { status: 'confirmed' },
    }),
    '확인 완료로 생성': guestA.request.post(`${base}/transfers`, {
      headers: { ...headers(), 'X-Base-Revision': String(state.room.revision) },
      data: {
        transfer_id: createToken(),
        from_member_id: other.member_id,
        to_member_id: me.member_id,
        amount_krw: 1,
        transfer_type: 'settlement',
        status: 'confirmed',
      },
    }),
    '방 삭제': guestA.request.delete(base, { headers: headers() }),
    '초대 키를 총무 키 자리에': guestA.request.delete(base, {
      headers: { ...headers(), 'X-Host-Key': room.inviteKey },
    }),
  };
  for (const [name, attempt] of Object.entries(attempts)) {
    const reply = await attempt;
    expect(reply.status(), name).toBe(403);
    expect(await reply.json(), name).toMatchObject({ error: { code: 'HOST_KEY_REQUIRED' } });
  }
  expect(await roomView(host, room)).toEqual(state);
});

test('5) 계좌와 카카오페이 링크는 가려서 보내고 저장소에 남기지 않는다', async ({
  host,
  guestA,
  guestB,
}) => {
  const room = await newRoom(host);
  await addExpense(host, '30000', '저녁');
  const settings = await openSettings(host);
  const me = await manageMember(settings, '지영');
  await me.getByRole('button', { name: '계좌 · 카카오페이 등록' }).click();
  await me.getByLabel('은행').selectOption('국민');
  await me.getByLabel('계좌번호').fill(FAKE_ACCOUNT);
  await me.getByLabel('예금주').fill('김지영');
  await me.getByRole('button', { name: '계좌 저장' }).click();
  await expect(me).toContainText('국민 ****0000');
  await me.getByRole('button', { name: '계좌 · 카카오페이 수정' }).click();
  await me.getByLabel('카카오페이 송금 링크').fill(PAY_LINK);
  await me.getByRole('button', { name: '계좌 저장' }).click();
  await expect(me).toContainText('· 카카오페이');

  const view = guestA.waitForResponse((r) => r.url().endsWith(`/api/rooms/${room.roomId}`));
  await joinRoom(guestA, room, '민수');
  const body = await (await view).text();
  expect(body).toContain('"account_no_masked":"****0000"');
  expect(body).not.toContain(FAKE_ACCOUNT);
  expect(body).not.toContain(PAY_LINK);

  await openTab(guestA, '정산 현황');
  const sheetReply = guestA.waitForResponse((r) => r.url().endsWith('/transfer-sheet'));
  await guestA.getByRole('button', { name: '민수 → 지영 송금하기' }).click();
  expect((await sheetReply).headers()['cache-control']).toBe('no-store');
  const pay = guestA.getByRole('dialog', { name: '민수 → 지영' });
  await expect(pay).toContainText(FAKE_ACCOUNT);
  await expect(pay.getByRole('link', { name: '카카오페이로 송금' })).toHaveAttribute(
    'href',
    PAY_LINK,
  );

  await joinRoom(guestB, room, '수진');
  await openTab(guestB, '정산 현황');
  await guestB.getByRole('switch', { name: /^계좌번호 · 카카오페이 링크 넣기/ }).click();
  const group = guestB.getByRole('button', { name: '단톡방 전체 메시지 복사' });
  await expect(group).toBeEnabled();
  await group.click();
  await expect.poll(() => copied(guestB)).toContain(FAKE_ACCOUNT);

  for (const page of [host, guestA, guestB]) {
    const stored = await storageDump(page);
    for (const secret of [
      FAKE_ACCOUNT,
      FAKE_ACCOUNT.replaceAll('-', ''),
      PAY_LINK,
      'qr.kakaopay.com',
      '김지영',
    ]) {
      expect(stored).not.toContain(secret);
    }
  }
});

test('6) 회비·외화·선차감·영수증 → 확정 스냅샷 → 전달 메시지 → 엑셀', async ({ host, guestA }) => {
  const room = await newRoom(host);

  await openTab(host, '정산 현황');
  await host.getByRole('button', { name: '회비 · 미리 보낸 돈 적기' }).click();
  const record = host.getByRole('dialog', { name: '회비 · 미리 보낸 돈' });
  await record.getByRole('textbox', { name: '한 사람이 낸 금액' }).fill('50000');
  await record.getByRole('button', { name: '기록하기' }).click();
  await expect(record).toBeHidden();

  await openTab(host, '지출 내역');
  const add = host.getByRole('dialog', { name: '지출 추가' });
  const openMore = async (amount: string, title: string): Promise<void> => {
    await host.getByRole('button', { name: '지출 추가' }).click();
    await add.getByRole('textbox', { name: '금액' }).fill(amount);
    await add.getByRole('textbox', { name: '내용' }).fill(title);
    await add.getByRole('button', { name: /더 보기/ }).click();
  };
  const save = async (): Promise<void> => {
    await add.getByRole('button', { name: '추가하기' }).click();
    await expect(add).toBeHidden();
  };
  await openMore('10000', '라멘');
  await add.getByLabel('통화', { exact: true }).selectOption('JPY');
  await add.getByLabel('환율 (100 JPY에 몇 원)').fill('912.34');
  await save();
  await openMore('40000', '고깃집');
  await add.getByText('혼자 먹은 것 빼기').click();
  await add.getByRole('textbox', { name: '민수 혼자 먹은 금액' }).fill('10000');
  await save();

  // 로컬 서버에는 인식 키가 없다. 방 조회의 표시와 인식 응답만 모킹한다.
  await host.route(
    (url) => url.pathname === `/api/rooms/${room.roomId}`,
    async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        json: { ...((await response.json()) as object), ocr_enabled: true },
      });
    },
  );
  await host.route('**/receipt-ocr', (route) =>
    route.fulfill({
      json: {
        draft: {
          total: '45000',
          currency: 'KRW',
          merchant: '흑돼지 식당',
          date: null,
          items: [],
        },
      },
    }),
  );
  const photo = await host.screenshot();
  await host.reload();
  await host.getByRole('button', { name: '지출 추가' }).click();
  const chooser = host.waitForEvent('filechooser');
  await add.getByRole('button', { name: '영수증 촬영' }).click();
  await (await chooser).setFiles({ name: 'receipt.png', mimeType: 'image/png', buffer: photo });
  await expect(add.getByRole('textbox', { name: '금액', exact: true })).toHaveValue('45,000');
  await expect(add.getByRole('textbox', { name: '내용' })).toHaveValue('흑돼지 식당');
  await save();
  await host.unrouteAll({ behavior: 'wait' });

  await registerHostAccount(host, room);
  await host.reload();
  await lockRoom(host);

  const view = await roomView(host, room);
  expect(view.settlement.basis).toBe('snapshot');
  expect(view.expenses.map((item) => item.amount_krw).sort((a, b) => a - b)).toEqual([
    40000, 45000, 91234,
  ]);
  // 민수: 회비 50,000 − (라멘 1/3 + 선차감 포함 20,000 + 15,000). 균등 분할의 남는 1원만 다를 수 있다.
  const balance = (name: string): number =>
    view.settlement.balances.find((row) => nameOf(view, row.member_id) === name)?.net_krw ?? 0;
  expect([-15411, -15412]).toContain(balance('민수'));
  expect([-5411, -5412]).toContain(balance('수진'));
  expect(balance('지영') + balance('민수') + balance('수진')).toBe(0);
  const lines = view.settlement.transfers.map(
    (line) =>
      `- ${nameOf(view, line.from_member_id)} → ${nameOf(view, line.to_member_id)}: ` +
      `${line.amount_krw.toLocaleString('en-US')}원`,
  );
  expect(lines).toHaveLength(2);

  await joinRoom(guestA, room, '민수');
  await openTab(guestA, '정산 현황');
  await expect(guestA.getByText('정산 확정됨', { exact: false })).toBeVisible();
  const group = guestA.getByRole('button', { name: '단톡방 전체 메시지 복사' });
  const personal = guestA.getByRole('button', { name: '민수 개인 메시지 복사' });
  const accounts = guestA.getByRole('switch', { name: /^계좌번호 · 카카오페이 링크 넣기/ });

  await group.click();
  await expect.poll(() => copied(guestA)).toContain(lines[0]);
  for (const line of lines) expect(await copied(guestA)).toContain(line);
  expect(await copied(guestA)).not.toContain(FAKE_ACCOUNT);
  await personal.click();
  await expect.poll(() => copied(guestA)).toContain('민수 님 정산 내역');
  expect(await copied(guestA)).not.toContain(FAKE_ACCOUNT);

  await accounts.click();
  await expect(group).toBeEnabled();
  await group.click();
  await expect.poll(() => copied(guestA)).toContain(`국민 ${FAKE_ACCOUNT} (예금주 김지영)`);
  expect(await copied(guestA)).toContain(PAY_LINK);
  await personal.click();
  await expect.poll(() => copied(guestA)).toContain('민수 님 정산 내역');
  expect(await copied(guestA)).toContain(FAKE_ACCOUNT);

  const waiting = guestA.waitForEvent('download');
  await guestA.getByRole('button', { name: '엑셀(.xlsx) 내려받기' }).click();
  const file = await waiting;
  expect(file.suggestedFilename()).toMatch(/^DutchDay_제주_여행_\d{8}\.xlsx$/);
  const sheets = await readXlsxFile(await readFile(await file.path()));
  expect(sheets.map((sheet) => sheet.sheet)).toEqual(['정산 요약', '지출 상세', '참여자별 분담']);
  const text = JSON.stringify(sheets);
  for (const word of ['라멘', '고깃집', '흑돼지 식당']) expect(text).toContain(word);
  expect(text).not.toContain(FAKE_ACCOUNT);
});

test('7) 총무가 방을 지우면 참여자는 다시 볼 수 없다', async ({ host, guestA, guestB }) => {
  const room = await newRoom(host);
  await addExpense(host, '30000', '저녁');
  await joinRoom(guestA, room, '민수');
  await joinRoom(guestB, room, '수진');

  const settings = await openSettings(host);
  await settings.getByRole('button', { name: '방 즉시 삭제' }).click();
  await confirmIn(settings, '삭제하기');
  await expect(host.getByRole('heading', { name: '초대 링크로 들어가기' })).toBeVisible();

  // A 는 보던 화면으로 돌아오고, B 는 새로고침한다.
  const gone = guestA.waitForResponse((r) => r.url().endsWith(`/api/rooms/${room.roomId}`));
  await comeBack(guestA);
  expect((await gone).status()).toBe(404);
  await guestB.reload();
  for (const page of [guestA, guestB]) {
    await expect(page.getByRole('alert')).toContainText('방이 없거나 만료되었습니다.');
    await expect(page.getByRole('tablist')).toHaveCount(0);
    await expect(page.getByText('저녁')).toHaveCount(0);
  }
  const reply = await guestA.request.get(`/api/rooms/${room.roomId}`, {
    headers: inviteHeaders(room),
  });
  expect(reply.status()).toBe(404);
});
