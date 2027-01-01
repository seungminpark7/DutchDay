import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLIENT_VERSION } from '../../lib/api';
import { MAX_FX_RATE_SCALED } from '../../lib/currency';
import { ONE_PORTION, PORTIONS } from '../../lib/expense-form';
import { PER_MINUTE } from '../../lib/import-send';
import * as limits from '../limits';
import { MIN_CLIENT_VERSION } from '../limits';
import { purgeExpired, PURGE_LEASE_MS, PURGE_ROW_BUDGET } from '../purge';
import { createHarness, FAKE_ACCOUNT, newId, RoomClient, send, TEST_DATE } from './harness';
import type { Harness, Reply } from './harness';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.dispose());

const LINK = 'https://qr.kakaopay.com/TestLink0000';

type Body = Record<string, unknown>;

function postExpense(client: RoomClient, body: Body, expenseId = newId('expense')): Promise<Reply> {
  return client.call('POST', '/expenses', {
    body: {
      expense_id: expenseId,
      payer_id: client.members[0],
      expense_date: TEST_DATE,
      ...body,
    },
  });
}

const equal = (client: RoomClient, extra: Body = {}): Body => ({
  type: 'equal',
  member_ids: client.members,
  ...extra,
});

async function nets(client: RoomClient): Promise<number[]> {
  const { settlement } = await client.view();
  return settlement.balances.map((item: { net_krw: number }) => item.net_krw);
}

/** 가장 최근 지출의 분담을 멤버 순서대로 [금액, 선차감, 가중치] 로 돌려준다. */
async function sharesOf(client: RoomClient): Promise<unknown[]> {
  const { expenses } = await client.view();
  const shares = expenses.at(-1).shares as {
    member_id: string;
    amount_krw: number;
    deducted_amount: number;
    weight: number | null;
  }[];
  return client.members
    .map((id) => shares.find((share) => share.member_id === id))
    .map((share) => share && [share.amount_krw, share.deducted_amount, share.weight]);
}

it('화면이 따로 가진 상한은 서버와 맞는다', () => {
  expect(MAX_FX_RATE_SCALED).toBe(limits.MAX_FX_RATE_SCALED);
  expect(ONE_PORTION).toBe(limits.DEFAULT_WEIGHT);
  expect(Math.max(...PORTIONS.map((item) => item.value))).toBeLessThanOrEqual(
    limits.MAX_DEFAULT_WEIGHT,
  );
  const [toml] = Object.values(
    import.meta.glob<string>('../../../wrangler.toml', {
      query: '?raw',
      import: 'default',
      eager: true,
    }),
  );
  const perMinute = [...(toml ?? '').matchAll(/API_RATE_LIMITER[^{]*\{ limit = (\d+)/g)];
  expect(perMinute).toHaveLength(2);
  for (const [, limit] of perMinute) expect(PER_MINUTE).toBeLessThan(Number(limit));
});

describe('426 최소 화면 버전', () => {
  const call = (version?: string): Promise<Response> =>
    import('../index').then(({ default: worker }) =>
      worker.fetch(
        new Request(`https://dutchday.test/api/rooms/${newId('room')}`, {
          headers: {
            'X-Invite-Key': newId('invite'),
            ...(version !== undefined && { 'X-Client-Version': version }),
          },
        }),
        h.env,
      ),
    );

  it('지금 화면의 버전은 서버의 최소 버전 이상이다', () => {
    expect(CLIENT_VERSION).toBeGreaterThanOrEqual(MIN_CLIENT_VERSION);
  });

  it.each([undefined, '', '0', String(MIN_CLIENT_VERSION - 1), 'abc', '-1', '2.5', '1e9'])(
    '버전 %j 는 426 JSON 으로 거부한다',
    async (version) => {
      const response = await call(version);
      expect(response.status).toBe(426);
      expect(response.headers.get('Content-Type')).toMatch(/^application\/json/);
      expect(await response.json()).toMatchObject({ error: { code: 'UPGRADE_REQUIRED' } });
    },
  );

  it.each([MIN_CLIENT_VERSION, MIN_CLIENT_VERSION + 1])('버전 %i 는 통과한다', async (version) => {
    expect((await call(String(version))).status).toBe(404);
  });

  it('방 생성도 막고, 막힌 요청은 아무것도 만들지 않는다', async () => {
    const reply = await send(h.env, 'POST', '/api/rooms', {
      headers: { 'X-Client-Version': '1', 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(reply.status).toBe(426);
  });
});

describe('403 방장키 권한', () => {
  it('멤버 추가는 초대키로 할 수 없고 방장키로 할 수 있다', async () => {
    const client = await RoomClient.create(h.env, 2);
    const add = (key: 'invite' | 'host'): Promise<Reply> =>
      client.call('POST', '/members', { key, body: { member_id: newId('m'), name: '새멤버' } });
    const denied = await add('invite');
    expect([denied.status, denied.body.error.code]).toEqual([403, 'HOST_KEY_REQUIRED']);
    expect((await client.view()).members).toHaveLength(2);
    expect((await add('host')).status).toBe(201);
  });

  it('참여자는 확인 대기 송금만 만들고 취소할 수 있다', async () => {
    const client = await RoomClient.create(h.env, 2);
    const [host, a] = client.members as [string, string];
    const patch = (
      id: string,
      key: 'invite' | 'host',
      version: number,
      status: string,
    ): Promise<Reply> =>
      client.call('PATCH', `/transfers/${id}`, { key, version, body: { status } });
    const { room } = await client.view();
    const direct = await client.call('POST', '/transfers', {
      revision: room.revision,
      body: {
        transfer_id: newId('t'),
        from_member_id: a,
        to_member_id: host,
        amount_krw: 1000,
        transfer_type: 'settlement',
        status: 'confirmed',
      },
    });
    expect([direct.status, direct.body.error.code]).toEqual([403, 'HOST_KEY_REQUIRED']);

    const mine = await client.addTransfer(a, host, 1000, 'pending');
    expect((await patch(mine.transferId, 'invite', 1, 'confirmed')).status).toBe(403);
    expect((await patch(mine.transferId, 'invite', 1, 'cancelled')).status).toBe(200);

    const checked = await client.addTransfer(a, host, 1000, 'pending');
    expect((await patch(checked.transferId, 'host', 1, 'confirmed')).status).toBe(200);
    // 옛 버전으로 취소해도 확인된 송금이면 버전 충돌이 아니라 권한 오류다.
    for (const version of [1, 2]) {
      const denied = await patch(checked.transferId, 'invite', version, 'cancelled');
      expect([denied.status, denied.body.error.code]).toEqual([403, 'HOST_KEY_REQUIRED']);
    }
    expect((await patch(checked.transferId, 'host', 2, 'cancelled')).status).toBe(200);
  });
});

describe('회비와 미리 보낸 돈', () => {
  it('회비를 걷어 회비에서 낸 지출은 낸 만큼 순잔액에 반영된다', async () => {
    const client = await RoomClient.create(h.env, 3);
    const [host, a, b] = client.members as [string, string, string];
    for (const from of [host, a, b]) {
      const reply = await client.addTransfer(
        from,
        host,
        50_000,
        'confirmed',
        undefined,
        'pool_deposit',
      );
      expect(reply.status).toBe(201);
    }
    const paid = await postExpense(client, {
      amount_krw: 90_000,
      split: equal(client),
      paid_from_pool: true,
    });
    expect(paid.status).toBe(201);
    // 총무는 남은 회비 6만원 중 자기 몫 2만원을 뺀 4만원을 돌려준다.
    expect(await nets(client)).toEqual([-40_000, 20_000, 20_000]);
    expect((await client.view()).expenses[0].paid_from_pool).toBe(true);
  });

  it('회비는 총무에게만 맡길 수 있고, 회비 지출의 결제자는 총무여야 한다', async () => {
    const client = await RoomClient.create(h.env, 3);
    const [host, a, b] = client.members as [string, string, string];
    const toMember = await client.addTransfer(a, b, 1000, 'pending', undefined, 'pool_deposit');
    expect([toMember.status, toMember.body.error.code]).toEqual([409, 'POOL_RECEIVER_NOT_HOST']);

    const body = { amount_krw: 3000, split: equal(client), paid_from_pool: true };
    const wrong = await postExpense(client, { ...body, payer_id: a });
    expect([wrong.status, wrong.body.error.code]).toEqual([409, 'POOL_PAYER_NOT_HOST']);

    const id = newId('expense');
    expect((await postExpense(client, body, id)).status).toBe(201);
    const patch = (version: number, change: Body): Promise<Reply> =>
      client.call('PATCH', `/expenses/${id}`, { version, body: change });
    expect((await patch(1, { payer_id: a })).body.error.code).toBe('POOL_PAYER_NOT_HOST');
    expect((await patch(1, { payer_id: a, paid_from_pool: false })).status).toBe(200);
    expect((await patch(2, { paid_from_pool: true })).body.error.code).toBe('POOL_PAYER_NOT_HOST');
    expect((await patch(2, { payer_id: host, paid_from_pool: true })).status).toBe(200);
    // 총무를 넘긴 뒤에도 옛 총무가 회비로 낸 지출은 고칠 수 있다.
    const { room } = await client.view();
    const delegated = await client.call('PATCH', '', {
      key: 'host',
      version: room.version,
      body: { host_member_id: b },
    });
    expect(delegated.status).toBe(200);
    expect((await patch(3, { payer_id: host, memo: '수정' })).status).toBe(200);
  });

  it('미리 보낸 돈은 확인된 것만 정산에서 빠지고, 확정된 방에는 적을 수 없다', async () => {
    const client = await RoomClient.create(h.env, 2);
    const [host, a] = client.members as [string, string];
    await client.addExpense(0, 20_000);
    const { transferId } = await client.addTransfer(a, host, 4000, 'pending', undefined, 'advance');
    expect(await nets(client)).toEqual([10_000, -10_000]);
    await client.call('PATCH', `/transfers/${transferId}`, {
      key: 'host',
      version: 1,
      body: { status: 'confirmed' },
    });
    expect(await nets(client)).toEqual([6000, -6000]);
    expect((await client.lock()).status).toBe(200);
    for (const type of ['advance', 'pool_deposit'] as const) {
      const late = await client.addTransfer(a, host, 1, 'confirmed', undefined, type);
      expect(late.body.error.code).toBe('ROOM_LOCKED');
    }
  });
});

describe('선차감·가중치·환불', () => {
  it('혼자 먹은 것을 먼저 떼고 나머지를 나눈다', async () => {
    const client = await RoomClient.create(h.env, 3);
    const [, a] = client.members as [string, string];
    const reply = await postExpense(client, {
      amount_krw: 40_000,
      split: equal(client, { deductions: [{ member_id: a, amount_krw: 10_000 }] }),
    });
    expect(reply.status).toBe(201);
    expect(await sharesOf(client)).toEqual([
      [10_000, 0, null],
      [20_000, 10_000, null],
      [10_000, 0, null],
    ]);
  });

  it('2인분·0.5인분을 가중치로 나누고 가중치를 저장한다', async () => {
    const client = await RoomClient.create(h.env, 3);
    const weights = client.members.map((member_id, index) => ({
      member_id,
      weight: [20, 10, 5][index],
    }));
    await postExpense(client, { amount_krw: 35_000, split: { type: 'weight', weights } });
    expect(await sharesOf(client)).toEqual([
      [20_000, 0, 20],
      [10_000, 0, 10],
      [5000, 0, 5],
    ]);
  });

  const byWeight = (client: RoomClient, values: unknown[], extra: Body = {}): Body => ({
    type: 'weight',
    weights: client.members.map((member_id, index) => ({ member_id, weight: values[index] })),
    ...extra,
  });

  it('0.5인분이 섞인 지출과 환불은 1원까지 상쇄된다', async () => {
    const client = await RoomClient.create(h.env, 3);
    const [host] = client.members as [string];
    const split = (sign: number): Body =>
      byWeight(client, [5, 5, 10], { deductions: [{ member_id: host, amount_krw: sign * 3000 }] });
    expect((await postExpense(client, { amount_krw: 13_001, split: split(1) })).status).toBe(201);
    expect(await sharesOf(client)).toEqual([
      [5500, 3000, 5],
      [2500, 0, 5],
      [5001, 0, 10],
    ]);
    expect((await postExpense(client, { amount_krw: -13_001, split: split(-1) })).status).toBe(201);
    expect(await nets(client)).toEqual([0, 0, 0]);
  });

  it('소수 가중치는 0.5 도 거부하고 아무것도 저장하지 않는다', async () => {
    const client = await RoomClient.create(h.env, 2);
    for (const bad of [0.3, 0.5, 1.5, 1.7, '5']) {
      const reply = await postExpense(client, {
        amount_krw: 10_000,
        split: byWeight(client, [bad, 10]),
      });
      expect(reply.status).toBe(400);
    }
    expect((await client.view()).expenses).toEqual([]);
  });

  it('환불은 같은 지출의 분담을 정확히 되돌린다', async () => {
    const client = await RoomClient.create(h.env, 3);
    const [host] = client.members as [string];
    const split = (sign: number): Body =>
      equal(client, { deductions: [{ member_id: host, amount_krw: sign * 1000 }] });
    expect((await postExpense(client, { amount_krw: 10_000, split: split(1) })).status).toBe(201);
    expect((await postExpense(client, { amount_krw: -10_000, split: split(-1) })).status).toBe(201);
    expect(await nets(client)).toEqual([0, 0, 0]);
    // 확정(스냅샷)도 음수 지출을 받아들인다.
    expect((await client.lock()).status).toBe(200);
  });

  it('선차감 오류는 엔진 코드로 거부한다', async () => {
    const client = await RoomClient.create(h.env, 2);
    const [host] = client.members as [string];
    const code = async (amount: number, deductions: unknown): Promise<string> =>
      (await postExpense(client, { amount_krw: amount, split: equal(client, { deductions }) })).body
        .error.code;
    const by = (member_id: string, amount_krw: number): Body[] => [{ member_id, amount_krw }];
    expect(await code(1000, by(host, 1001))).toBe('SPLIT_DEDUCTION_EXCEEDED');
    expect(await code(1000, by(host, -1))).toBe('SPLIT_DEDUCTION_INVALID');
    expect(await code(-1000, by(host, 1))).toBe('SPLIT_DEDUCTION_INVALID');
    expect(await code(1000, by(newId('m'), 1))).toBe('SPLIT_DEDUCTION_MEMBER_INVALID');
    expect((await client.view()).expenses).toEqual([]);
  });

  it('기본 인분은 방장키로만 바꾸고 범위를 벗어나면 거부한다', async () => {
    const client = await RoomClient.create(h.env, 2);
    const patch = (version: number, default_weight: unknown, key: 'host' | 'invite' = 'host') =>
      client.call('PATCH', `/members/${client.members[1]}`, {
        key,
        version,
        body: { default_weight },
      });
    expect((await patch(1, 20, 'invite')).status).toBe(403);
    for (const bad of [0, 101, 0.3, 0.5, 1.5, '20', null])
      expect((await patch(1, bad)).status).toBe(400);
    expect((await patch(1, 20)).status).toBe(200);
    expect((await client.view()).members[1].default_weight).toBe(20);
    // 0.5인분은 5 로 저장한다.
    expect((await patch(2, 5)).status).toBe(200);
    expect((await client.view()).members[1].default_weight).toBe(5);
  });
});

describe('외화와 카드 청구액', () => {
  // 10,000엔 × 9.1234원 = 91,234원
  const jpy = { currency: 'JPY', original_amount: 10_000, fx_rate_snapshot: 9_123_400 };

  it('환율을 박제하고, 나중에 청구액으로 고치면 청구액으로 다시 나눈다', async () => {
    const client = await RoomClient.create(h.env, 2);
    const id = newId('expense');
    const created = await postExpense(
      client,
      { amount_krw: 91_234, split: equal(client), fx: jpy },
      id,
    );
    expect(created.status).toBe(201);
    expect((await client.view()).expenses[0]).toMatchObject({
      ...jpy,
      original_minor_digits: 0,
      billed_krw_amount: null,
      amount_krw: 91_234,
    });
    const patch = (version: number, body: Body): Promise<Reply> =>
      client.call('PATCH', `/expenses/${id}`, { version, body });
    const billed = { ...jpy, billed_krw_amount: 93_000 };
    const mismatch = await patch(1, { amount_krw: 91_234, split: equal(client), fx: billed });
    expect(mismatch.body.error.code).toBe('FX_AMOUNT_MISMATCH');
    expect((await patch(1, { fx: billed })).status).toBe(400);
    const fixed = await patch(1, { amount_krw: 93_000, split: equal(client), fx: billed });
    expect(fixed.status).toBe(200);
    expect((await client.view()).expenses[0]).toMatchObject({ ...billed, amount_krw: 93_000 });
    expect(await nets(client)).toEqual([46_500, -46_500]);
    // fx 를 빼고 금액을 보내면 원화 지출이 된다.
    expect((await patch(2, { amount_krw: 5000, split: equal(client) })).status).toBe(200);
    expect((await client.view()).expenses[0]).toMatchObject({
      currency: null,
      fx_rate_snapshot: null,
      billed_krw_amount: null,
    });
  });

  it.each([
    ['USD', 1999, 1_385_500_000, 27_696],
    ['EUR', 1, 1_500_000_000, 15],
    ['VND', 150_000, 54_321, 8148],
    ['THB', 12_345, 41_230_000, 5090],
    ['JPY', 999_999_999, 9_999_999, 9_999_998_990],
  ])('%s 환산이 정확하다', async (currency, original_amount, fx_rate_snapshot, amount_krw) => {
    // 기대값을 BigInt 로 따로 계산해 표의 값과 맞춘다(반올림은 0.5 올림).
    const digits = ['USD', 'EUR', 'THB'].includes(currency) ? 100n : 1n;
    const scale = digits * 1_000_000n;
    const exact = BigInt(original_amount) * BigInt(fx_rate_snapshot);
    expect(Number((exact * 2n + scale) / (scale * 2n))).toBe(amount_krw);

    const client = await RoomClient.create(h.env, 2);
    const fx = { currency, original_amount, fx_rate_snapshot };
    const post = (amount: number): Promise<Reply> =>
      postExpense(client, { amount_krw: amount, split: equal(client), fx });
    expect((await post(amount_krw)).status).toBe(201);
    expect((await post(amount_krw + 1)).body.error.code).toBe('FX_AMOUNT_MISMATCH');
  });

  it('외화 환불은 부호가 모두 같아야 한다', async () => {
    const client = await RoomClient.create(h.env, 2);
    const post = (amount_krw: number, original_amount: number, billed?: number): Promise<Reply> =>
      postExpense(client, {
        amount_krw,
        split: equal(client),
        fx: { ...jpy, original_amount, billed_krw_amount: billed ?? null },
      });
    expect((await post(-91_234, -10_000)).status).toBe(201);
    expect((await post(-90_000, -10_000, -90_000)).status).toBe(201);
    expect((await post(-90_000, 10_000, -90_000)).body.error.code).toBe('FX_AMOUNT_MISMATCH');
  });

  it.each([
    { ...jpy, currency: 'KRW' },
    { ...jpy, currency: 'XXX' },
    { ...jpy, fx_rate_snapshot: 0 },
    { ...jpy, fx_rate_snapshot: 9.1 },
    { ...jpy, original_amount: 0 },
    { ...jpy, extra: 1 },
  ])('잘못된 외화 입력 %j 는 400', async (fx) => {
    const client = await RoomClient.create(h.env, 2);
    const reply = await postExpense(client, { amount_krw: 91_234, split: equal(client), fx });
    expect(reply.status).toBe(400);
  });
});

describe('카카오페이 링크', () => {
  const patch = (
    client: RoomClient,
    version: number,
    kakaopay_link: unknown,
    key: 'host' | 'invite' = 'host',
  ): Promise<Reply> =>
    client.call('PATCH', `/members/${client.members[0]}`, {
      key,
      version,
      body: { kakaopay_link },
    });

  it('방장키로 등록·삭제하고 원문은 송금 시트에서만 돌려준다', async () => {
    const client = await RoomClient.create(h.env, 2);
    await client.addExpense(0, 10_000);
    expect((await patch(client, 1, LINK, 'invite')).status).toBe(403);
    expect((await patch(client, 1, LINK)).status).toBe(200);
    const view = await client.view();
    expect(JSON.stringify(view)).not.toContain('qr.kakaopay.com');
    expect(view.members.map((m: { has_kakaopay: boolean }) => m.has_kakaopay)).toEqual([
      true,
      false,
    ]);
    const sheet = (): Promise<Reply> => client.call('GET', '/transfer-sheet');
    expect((await sheet()).body.kakaopay).toEqual([
      { member_id: client.members[0], link: LINK, updated_at: expect.any(Number) },
    ]);
    expect((await patch(client, 2, null)).status).toBe(200);
    expect((await sheet()).body.kakaopay).toEqual([]);
  });

  it.each([
    'http://qr.kakaopay.com/TestLink0000',
    'https://kakaopay.com/TestLink0000',
    'https://qr.kakaopay.com.evil.test/TestLink0000',
    'https://qr.kakaopay.com@evil.test/TestLink0000',
    'https://evil.test/https://qr.kakaopay.com/TestLink0000',
    'https://qr.kakaopay.com:8443/TestLink0000',
    'https://QR.kakaopay.com/TestLink0000',
    'https://qr.kakaopay.com/',
    'https://qr.kakaopay.com/../a/TestLink0000',
    'https://qr.kakaopay.com/TestLink0000?next=https://evil.test',
    `${LINK}\n`,
    ` ${LINK}`,
    'javascript:alert(1)//https://qr.kakaopay.com/TestLink0000',
    '',
    1,
    [LINK],
  ])('허용하지 않는 링크 %j 는 400', async (link) => {
    const client = await RoomClient.create(h.env, 2);
    expect((await patch(client, 1, link)).status).toBe(400);
    expect((await client.view()).members[0].has_kakaopay).toBe(false);
  });
});

describe('audit_logs', () => {
  const logs = async (client: RoomClient): Promise<Record<string, unknown>[]> =>
    (
      await h.db
        .prepare('SELECT * FROM audit_logs WHERE room_id = ? ORDER BY revision')
        .bind(client.roomId)
        .all()
    ).results;

  it('쓰기마다 코드·ID·키 종류만 남기고 개인정보는 남기지 않는다', async () => {
    const client = await RoomClient.create(h.env, 2);
    const [host, a] = client.members as [string, string];
    const memo = '비밀메모';
    const expenseId = newId('expense');
    await postExpense(client, { amount_krw: 87_654, split: equal(client), memo }, expenseId);
    await client.setAccount(0, FAKE_ACCOUNT);
    await client.call('PATCH', `/members/${host}`, {
      key: 'host',
      version: 2,
      body: { kakaopay_link: LINK },
    });
    const { transferId } = await client.addTransfer(a, host, 43_827, 'pending');
    const found = await logs(client);
    expect(found.map((row) => [row.action, row.entity_id, row.actor])).toEqual([
      ['expense.create', expenseId, 'invite'],
      ['member.update', host, 'host'],
      ['member.update', host, 'host'],
      ['transfer.create', transferId, 'invite'],
    ]);
    // 방과 항목의 무작위 ID, 시각은 숫자가 우연히 금액과 겹칠 수 있어 값을 따로 확인하고 뺀다.
    const rest = found.map(({ room_id, entity_id, created_at, ...row }) => {
      expect(room_id).toBe(client.roomId);
      expect([expenseId, host, transferId]).toContain(entity_id);
      expect(Number.isSafeInteger(created_at)).toBe(true);
      return row;
    });
    for (const row of rest)
      expect(Object.keys(row).sort()).toEqual(['action', 'actor', 'revision']);
    const text = JSON.stringify(rest);
    for (const secret of [
      ...[memo, FAKE_ACCOUNT, '예금주', '멤버', '제주', 'kakaopay', '87654', '43827'],
      ...[client.inviteKey, client.hostKey],
    ]) {
      expect(text).not.toContain(secret);
    }
    // 사람 이름이나 금액이 섞이면 DB 가 거부한다.
    const insert = (action: string): Promise<unknown> =>
      h.db
        .prepare("INSERT INTO audit_logs VALUES (?, 999, ?, 'x', 'host', 1)")
        .bind(client.roomId, action)
        .run();
    await expect(insert('홍길동')).rejects.toThrow(/CHECK/);
    await expect(insert('expense.create.1000')).rejects.toThrow(/CHECK/);
  });

  it('거부된 쓰기와 같은 op_id 재시도는 이력을 늘리지 않는다', async () => {
    const client = await RoomClient.create(h.env, 2);
    const body = {
      expense_id: newId('expense'),
      payer_id: client.members[0],
      amount_krw: 1000,
      expense_date: TEST_DATE,
      split: equal(client),
    };
    const opId = newId('op');
    for (let retry = 0; retry < 3; retry += 1) {
      expect((await client.call('POST', '/expenses', { body, opId })).status).toBeLessThan(300);
    }
    await client.call('PATCH', `/expenses/${body.expense_id}`, { version: 9, body: { memo: 'x' } });
    expect(await logs(client)).toHaveLength(1);
  });

  it('이력만 5,000행이 넘는 방도 회당 예산을 지키며 지운다', async () => {
    const client = await RoomClient.create(h.env, 2);
    await h.db
      .prepare(
        `WITH RECURSIVE s(i) AS (SELECT 2 UNION ALL SELECT i + 1 FROM s WHERE i < 6001)
         INSERT INTO audit_logs SELECT ?, i, 'expense.update', 'x', 'invite', 1 FROM s`,
      )
      .bind(client.roomId)
      .run();
    await h.db
      .prepare('UPDATE rooms SET expires_at = 1 WHERE room_id = ?')
      .bind(client.roomId)
      .run();
    const now = Date.now() + 10 * PURGE_LEASE_MS;
    const first = await purgeExpired(h.db, now);
    expect(first).toMatchObject({ deletedRooms: 0, deletedRows: PURGE_ROW_BUDGET });
    expect((await logs(client)).length).toBeLessThan(6000);
    expect(await purgeExpired(h.db, now + PURGE_LEASE_MS)).toMatchObject({ deletedRooms: 1 });
    expect(await logs(client)).toEqual([]);
  });
});
