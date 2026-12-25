/**
 * 복합 결제 스트레스 시나리오 10개를 실제 Worker + D1 에 붙여 확인한다.
 * 기대값은 docs/RULES.md 로 따로 계산한 상수이며 엔진 시험과 같은 값이다.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  EXPENSES,
  HOST_DEPOSIT,
  MEMBERS,
  TRANSFERS,
} from '../../core/calc/__tests__/stress-fixture';
import type { StressExpense } from '../../core/calc/__tests__/stress-fixture';
import { calculateSettlement } from '../../core/calc';
import type { Share, Split, TransferType } from '../../core/calc';
import { createApiClient } from '../../lib/api';
import type { PlanLineView, RoomView, SplitBody } from '../../lib/api-types';
import { buildClonePlan } from '../../lib/clone';
import { foreignToKrw, parseForeign, parseRate } from '../../lib/currency';
import { runPublishPlan } from '../../lib/publish';
import { poolOf, totalOf } from '../../lib/room-view';
import worker from '../index';
import { createHarness, newId, RoomClient, TEST_DATE } from './harness';
import type { Harness, Reply } from './harness';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.dispose());

type Fields = Record<string, unknown>;
type Key = 'invite' | 'host';

/** 방 하나에 요청 40여 건을 보내는 시험의 제한 시간. */
const SLOW_MS = 30_000;

const created = (reply: Reply): Reply => {
  if (reply.status !== 201) throw new Error(JSON.stringify(reply.body));
  return reply;
};
const codeOf = ({ status, body }: Reply): [number, string] => [status, body.error?.code];

/** A, B, C… 로 부르는 방. A 가 총무다. */
class Room {
  readonly client: RoomClient;
  constructor(client: RoomClient) {
    this.client = client;
  }

  static async open(count: number, settings: Fields = {}): Promise<Room> {
    return new Room(await RoomClient.create(h.env, count, settings));
  }

  id(name: string): string {
    return this.client.members[name.charCodeAt(0) - 65] as string;
  }
  ids(names: string): string[] {
    return [...names].map((name) => this.id(name));
  }
  amounts(by: Record<string, number>): { member_id: string; amount_krw: number }[] {
    return Object.entries(by).map(([name, amount_krw]) => ({
      member_id: this.id(name),
      amount_krw,
    }));
  }
  equal(names: string): SplitBody {
    return { type: 'equal', member_ids: this.ids(names) };
  }

  view(): Promise<RoomView> {
    return this.client.view() as Promise<RoomView>;
  }

  tryExpense(payer: string, amount: number, split: SplitBody, extra: Fields = {}, key?: Key) {
    return this.client.call('POST', '/expenses', {
      key: key ?? 'host',
      body: {
        expense_id: newId('expense'),
        payer_id: this.id(payer),
        amount_krw: amount,
        expense_date: TEST_DATE,
        split,
        ...extra,
      },
    });
  }
  async expense(...args: Parameters<Room['tryExpense']>): Promise<string> {
    return created(await this.tryExpense(...args)).body.entity_id as string;
  }

  transfer(
    from: string,
    to: string,
    amount: number,
    status: 'pending' | 'confirmed' = 'confirmed',
    type: 'settlement' | 'pool_deposit' | 'advance' = 'settlement',
  ) {
    return this.client.addTransfer(this.id(from), this.id(to), amount, status, undefined, type);
  }
  async deposit(from: string, amount: number, status: 'pending' | 'confirmed' = 'confirmed') {
    const reply = await this.transfer(from, 'A', amount, status, 'pool_deposit');
    created(reply);
    return reply.transferId;
  }
  patchTransfer(id: string, status: 'confirmed' | 'cancelled', version: number, key: Key = 'host') {
    return this.client.call('PATCH', `/transfers/${id}`, { key, version, body: { status } });
  }

  private name(id: string): string {
    return String.fromCharCode(65 + this.client.members.indexOf(id));
  }
  /** 멤버 순서대로 적은 정산 열. */
  async column(key: 'paid_krw' | 'share_krw' | 'raw_net_krw' | 'net_krw'): Promise<number[]> {
    const { settlement } = await this.view();
    const nets = this.client.members.map(
      (id) => settlement.balances.find((row) => row.member_id === id)?.[key] ?? NaN,
    );
    if (key.endsWith('net_krw')) expect(nets.reduce((a, b) => a + b, 0)).toBe(0);
    return nets;
  }
  /** 'B>A 26000' 꼴의 송금 계획. */
  async plan(): Promise<string[]> {
    const { settlement } = await this.view();
    return settlement.transfers.map(
      (line) =>
        `${this.name(line.from_member_id)}>${this.name(line.to_member_id)} ${line.amount_krw}`,
    );
  }
  async line(from: string, to: string): Promise<[number, number, number, number]> {
    const { settlement } = await this.view();
    const line = settlement.transfers.find(
      (item) => item.from_member_id === this.id(from) && item.to_member_id === this.id(to),
    ) as PlanLineView;
    return [line.amount_krw, line.confirmed_krw, line.pending_krw, line.remaining_krw];
  }
  async setMode(transfer_mode: 'hub' | 'min'): Promise<void> {
    const { room } = await this.view();
    const reply = await this.client.call('PATCH', '', {
      key: 'host',
      version: room.version,
      body: { transfer_mode },
    });
    expect(reply.status).toBe(200);
  }
  async payAll(): Promise<void> {
    for (const line of (await this.view()).settlement.transfers) {
      created(
        await this.client.addTransfer(line.from_member_id, line.to_member_id, line.remaining_krw),
      );
    }
  }
}

it('1. 회비 + 중도 불참 + 개인 카드 + 100원 반올림', async () => {
  const room = await Room.open(4, { rounding_unit: 100 });
  for (const name of 'ABCD') await room.deposit(name, 50_000);
  await room.expense('A', 120_000, room.equal('ABCD'), { paid_from_pool: true });
  await room.expense('A', 40_000, room.equal('ABC'), { paid_from_pool: true });
  await room.expense('B', 10_000, room.equal('ABCD'));

  expect(poolOf(await room.view())).toEqual({ deposited: 200_000, spent: 160_000, left: 40_000 });
  expect(await room.column('paid_krw')).toEqual([160_000, 10_000, 0, 0]);
  expect(await room.column('share_krw')).toEqual([45_834, 45_833, 45_833, 32_500]);
  expect(await room.column('raw_net_krw')).toEqual([-35_834, 14_167, 4_167, 17_500]);
  expect(await room.column('net_krw')).toEqual([-35_900, 14_200, 4_200, 17_500]);
  const plan = ['A>B 14200', 'A>C 4200', 'A>D 17500'];
  expect(await room.plan()).toEqual(plan);
  await room.setMode('min');
  expect(await room.plan()).toEqual(plan);

  // 확정한 뒤 계획대로 보내면 반올림 후 잔액이 모두 0 이다.
  expect((await room.client.lock()).status).toBe(200);
  await room.payAll();
  expect(await room.column('net_krw')).toEqual([0, 0, 0, 0]);
});

it('2. 마이너스 회비 + 확인 대기 회비', async () => {
  const room = await Room.open(3);
  await room.deposit('A', 30_000);
  await room.deposit('B', 30_000);
  const waiting = await room.deposit('C', 30_000, 'pending');
  await room.expense('A', 100_000, room.equal('ABC'), { paid_from_pool: true });

  expect(poolOf(await room.view())).toEqual({ deposited: 60_000, spent: 100_000, left: -40_000 });
  expect(await room.column('raw_net_krw')).toEqual([36_666, -3_333, -33_333]);
  expect(await room.plan()).toEqual(['B>A 3333', 'C>A 33333']);
  // 확인 대기 회비는 순잔액이 아니라 송금 줄의 '확인 대기'로만 보인다.
  expect(await room.line('C', 'A')).toEqual([33_333, 0, 30_000, 3_333]);
  expect(codeOf(await room.client.lock())).toEqual([409, 'PENDING_TRANSFERS_EXIST']);

  expect((await room.patchTransfer(waiting, 'confirmed', 1)).status).toBe(200);
  expect(poolOf(await room.view())).toEqual({ deposited: 90_000, spent: 100_000, left: -10_000 });
  expect(await room.column('raw_net_krw')).toEqual([6_666, -3_333, -3_333]);
  expect((await room.client.lock()).status).toBe(200);
});

it('3. 분할 결제 + 일부 불참 + 분할 환불', async () => {
  const room = await Room.open(4);
  await room.expense('A', 130_000, room.equal('ABCD'), {
    payers: room.amounts({ A: 80_000, B: 50_000 }),
  });
  await room.expense('A', -30_000, room.equal('DBA'), {
    payers: room.amounts({ A: -20_000, B: -10_000 }),
  });
  expect(totalOf((await room.view()).expenses)).toBe(100_000);
  expect(await room.column('paid_krw')).toEqual([60_000, 40_000, 0, 0]);
  expect(await room.column('share_krw')).toEqual([22_500, 22_500, 32_500, 22_500]);
  expect(await room.column('net_krw')).toEqual([37_500, 17_500, -32_500, -22_500]);
  expect(await room.plan()).toEqual(['C>A 32500', 'D>A 22500', 'A>B 17500']);
  await room.setMode('min');
  expect(await room.plan()).toEqual(['C>A 32500', 'D>A 5000', 'D>B 17500']);

  // 부호가 섞이거나 합계가 1원이라도 다르면 거부한다.
  const refund = (A: number, B: number) =>
    room.tryExpense('A', -30_000, room.equal('ABD'), { payers: room.amounts({ A, B }) });
  expect(codeOf(await refund(-40_000, 10_000))).toEqual([400, 'PAYER_AMOUNT_INVALID']);
  expect(codeOf(await refund(-20_000, -10_001))).toEqual([400, 'PAYERS_SUM_MISMATCH']);
});

it('4. 인분 + 선차감 + 0인분', async () => {
  const room = await Room.open(4);
  await room.expense('A', 100_000, {
    type: 'weight',
    weights: Object.entries({ D: 0, C: 15, A: 10, B: 20 }).map(([name, weight]) => ({
      member_id: room.id(name),
      weight,
    })),
    deductions: room.amounts({ B: 15_000, D: 5_000 }),
  });
  expect(await room.column('share_krw')).toEqual([17_778, 50_555, 26_667, 5_000]);
  expect(await room.column('net_krw')).toEqual([82_222, -50_555, -26_667, -5_000]);
  expect(await room.plan()).toEqual(['B>A 50555', 'C>A 26667', 'D>A 5000']);
  const [expense] = (await room.view()).expenses;
  expect(expense?.shares.find((share) => share.member_id === room.id('D'))).toMatchObject({
    amount_krw: 5_000,
    weight: 0,
    deducted_amount: 5_000,
  });
});

it('5. 다중 외화 + 청구액 우선 + 외화 환불', async () => {
  const room = await Room.open(3);
  const jpy = parseRate('923.45', 'JPY') as number;
  const usd = parseRate('1380', 'USD') as number;
  const vnd = parseRate('5.47', 'VND') as number;
  expect([jpy, usd, vnd]).toEqual([9_234_500, 1_380_000_000, 54_700]);
  expect(foreignToKrw(15_000, 'JPY', jpy)).toBe(138_518);
  expect(foreignToKrw(parseForeign('42.50', 'USD') as number, 'USD', usd)).toBe(58_650);
  const fx = (currency: string, original_amount: number, rate: number, billed?: number) => ({
    fx: {
      currency,
      original_amount,
      fx_rate_snapshot: rate,
      ...(billed !== undefined && { billed_krw_amount: billed }),
    },
  });

  // 서버도 같은 값으로 다시 환산한다. 0.5원을 버린 값과 청구액을 무시한 값은 거부한다.
  const all = room.equal('ABC');
  expect(codeOf(await room.tryExpense('A', 138_517, all, fx('JPY', 15_000, jpy)))).toEqual([
    400,
    'FX_AMOUNT_MISMATCH',
  ]);
  expect(codeOf(await room.tryExpense('B', 58_650, all, fx('USD', 4_250, usd, 60_120)))).toEqual([
    400,
    'FX_AMOUNT_MISMATCH',
  ]);

  await room.expense('A', 138_518, all, fx('JPY', 15_000, jpy));
  await room.expense('B', 60_120, all, fx('USD', 4_250, usd, 60_120));
  await room.expense('A', -27_704, all, fx('JPY', -3_000, jpy));
  expect(totalOf((await room.view()).expenses)).toBe(170_934);
  expect(await room.column('share_krw')).toEqual([56_978, 56_978, 56_978]);
  expect(await room.column('net_krw')).toEqual([53_836, 3_142, -56_978]);

  await room.expense('C', 67_531, all, fx('VND', 1_234_567, vnd));
  expect(await room.column('net_krw')).toEqual([31_325, -19_368, -11_957]);
  // 같은 금액을 전부 환불하면 1원까지 상쇄된다.
  await room.expense('C', -67_531, all, fx('VND', -1_234_567, vnd));
  expect(await room.column('net_krw')).toEqual([53_836, 3_142, -56_978]);
});

it('6. 1,000원 반올림 폴백이 확정 스냅샷까지 이어진다', async () => {
  const room = await Room.open(3, { rounding_unit: 1000, rounding_mode: 'ceil' });
  await room.expense('A', 10_100, room.equal('ABC'));
  await room.expense('B', 10_400, room.equal('ABC'));
  await room.expense('C', 9_500, room.equal('ABC'));
  const fallback = { applied_unit: 1, fallback_applied: true };
  expect((await room.view()).settlement).toMatchObject({ basis: 'live', ...fallback });
  expect(await room.column('net_krw')).toEqual([99, 399, -498]);
  expect(await room.plan()).toEqual(['C>A 498', 'A>B 399']);

  expect((await room.client.lock()).status).toBe(200);
  expect((await room.view()).settlement).toMatchObject({ basis: 'snapshot', ...fallback });
  await room.payAll();
  expect(await room.column('net_krw')).toEqual([0, 0, 0]);
  expect(await room.column('raw_net_krw')).toEqual([0, 0, 0]);
});

it('7. 승인 방: 대기 지출은 빠지고, 모두 처리해야 확정된다', async () => {
  const room = await Room.open(3, { require_expense_approval: true });
  const all = room.equal('ABC');
  await room.expense('A', 30_000, all);
  const kept = await room.expense('B', 15_000, all, {}, 'invite');
  const refused = await room.expense('B', 9_000, all, {}, 'invite');
  const status = async (): Promise<string[]> =>
    (await room.view()).expenses.map((item) => item.approval_status).sort();
  expect(await status()).toEqual(['approved', 'pending', 'pending']);
  expect(totalOf((await room.view()).expenses)).toBe(30_000);
  expect(await room.column('net_krw')).toEqual([20_000, -10_000, -10_000]);
  expect(codeOf(await room.client.lock())).toEqual([409, 'PENDING_EXPENSES_EXIST']);

  const approve = (key: Key) =>
    room.client.call('PATCH', `/expenses/${kept}`, {
      key,
      version: 1,
      body: { approval_status: 'approved' },
    });
  expect(codeOf(await approve('invite'))).toEqual([403, 'HOST_KEY_REQUIRED']);
  expect((await approve('host')).status).toBe(200);
  expect(codeOf(await room.client.lock())).toEqual([409, 'PENDING_EXPENSES_EXIST']);
  const refuse = await room.client.call('DELETE', `/expenses/${refused}`, {
    key: 'host',
    version: 1,
  });
  expect(refuse.status).toBe(200);

  expect((await room.client.lock()).status).toBe(200);
  expect(totalOf((await room.view()).expenses)).toBe(45_000);
  expect(await room.column('net_krw')).toEqual([15_000, 0, -15_000]);
  expect(await room.plan()).toEqual(['C>A 15000']);
});

describe('8. 확정 + 분할 송금', () => {
  it('초과 송금을 막고, 확인한 송금을 취소하면 남은 금액이 돌아온다', async () => {
    const room = await Room.open(4, { transfer_mode: 'min' });
    await room.expense('A', 100_000, room.equal('ABCD'));
    await room.expense('C', 40_000, room.equal('ABCD'));
    await room.expense('B', 12_000, room.equal('ABC'));
    expect((await room.client.lock()).status).toBe(200);
    const stored = () =>
      h.db
        .prepare('SELECT * FROM settlement_snapshots WHERE room_id = ?')
        .bind(room.client.roomId)
        .all();
    const snapshot = (await stored()).results;
    const plan = ['B>A 26000', 'B>C 1000', 'D>A 35000'];
    expect(await room.plan()).toEqual(plan);
    expect(await room.column('net_krw')).toEqual([61_000, -27_000, 1_000, -35_000]);

    const first = await room.transfer('B', 'A', 16_000, 'pending');
    expect((await room.patchTransfer(first.transferId, 'confirmed', 1)).status).toBe(200);
    const second = await room.transfer('B', 'A', 7_000, 'pending');
    expect(second.status).toBe(201);
    expect(await room.line('B', 'A')).toEqual([26_000, 16_000, 7_000, 3_000]);
    expect(await room.column('net_krw')).toEqual([45_000, -11_000, 1_000, -35_000]);

    const exceeded = [409, 'TRANSFER_EXCEEDS_PLAN'];
    expect(codeOf(await room.transfer('B', 'A', 3_001, 'pending'))).toEqual(exceeded);
    expect(codeOf(await room.transfer('B', 'A', 3_001))).toEqual(exceeded);
    // 계획에 없는 사람에게, 또는 반대 방향으로는 보낼 수 없다.
    expect(codeOf(await room.transfer('D', 'C', 1))).toEqual(exceeded);
    expect(codeOf(await room.transfer('A', 'B', 1))).toEqual(exceeded);

    // 확인한 송금의 취소는 총무만 할 수 있다.
    expect(codeOf(await room.patchTransfer(first.transferId, 'cancelled', 2, 'invite'))).toEqual([
      403,
      'HOST_KEY_REQUIRED',
    ]);
    expect((await room.patchTransfer(first.transferId, 'cancelled', 2)).status).toBe(200);
    expect(await room.line('B', 'A')).toEqual([26_000, 0, 7_000, 19_000]);
    expect(await room.column('net_krw')).toEqual([61_000, -27_000, 1_000, -35_000]);
    // 취소한 송금은 되살릴 수 없다.
    expect(codeOf(await room.patchTransfer(first.transferId, 'confirmed', 3))).toEqual([
      409,
      'TRANSFER_STATUS_CONFLICT',
    ]);
    expect(codeOf(await room.transfer('B', 'A', 19_001))).toEqual(exceeded);

    expect((await room.patchTransfer(second.transferId, 'confirmed', 1)).status).toBe(200);
    await room.payAll();
    expect(await room.column('net_krw')).toEqual([0, 0, 0, 0]);
    expect(await room.line('B', 'A')).toEqual([26_000, 26_000, 0, 0]);
    expect(await room.plan()).toEqual(plan);
    expect((await stored()).results).toEqual(snapshot);
  });

  it('같은 화면에서 동시에 남은 금액을 보내도 한 건만 기록된다', async () => {
    const room = await Room.open(2);
    await room.expense('A', 20_000, room.equal('AB'));
    await room.client.lock();
    const { revision } = (await room.view()).room;
    const replies = await Promise.all(
      [1, 2, 3].map(() =>
        room.client.call('POST', '/transfers', {
          revision,
          body: {
            transfer_id: newId('transfer'),
            from_member_id: room.id('B'),
            to_member_id: room.id('A'),
            amount_krw: 10_000,
            transfer_type: 'settlement',
          },
        }),
      ),
    );
    expect(replies.map((reply) => reply.status).sort()).toEqual([201, 409, 409]);
    expect(await room.line('B', 'A')).toEqual([10_000, 0, 10_000, 0]);
  });
});

it('9. 참여자 삭제 뒤 정산 보존과 새 방으로 복사', async () => {
  const room = await Room.open(4, { require_expense_approval: true });
  for (const name of 'ABCD') await room.deposit(name, 10_000);
  await room.expense('A', 40_003, room.equal('ABCD'), { title: '숙소' });
  await room.expense('D', 20_002, room.equal('BCD'), { title: '택시' });
  await room.expense('A', 30_001, room.equal('ABCD'), { title: '회식', paid_from_pool: true });
  const withD = await room.expense('B', 5_000, room.equal('ABCD'), {}, 'invite');
  await room.expense('B', 9_000, room.equal('ABC'), { title: '대기' }, 'invite');
  expect(await room.column('net_krw')).toEqual([22_502, -14_169, -14_168, 5_835]);

  const removeD = () =>
    room.client.call('DELETE', `/members/${room.id('D')}`, { key: 'host', version: 1 });
  const blocked = [409, 'MEMBER_NOT_SETTLED'];
  expect(codeOf(await removeD())).toEqual(blocked);
  expect((await room.transfer('A', 'D', 5_835)).status).toBe(201);
  // 순잔액이 0 이어도 D 가 들어 있는 승인 대기 지출이 남아 있으면 막는다.
  expect(await room.column('net_krw')).toEqual([28_337, -14_169, -14_168, 0]);
  expect(codeOf(await removeD())).toEqual(blocked);
  await room.client.call('DELETE', `/expenses/${withD}`, { key: 'host', version: 1 });
  expect((await removeD()).status).toBe(200);

  // 삭제한 D 의 잔액을 되살리는 변경은 막는다.
  const revived = [409, 'DELETED_MEMBER_BALANCE_NONZERO'];
  const before = await room.view();
  const settled = before.transfers.find((item) => item.transfer_type === 'settlement');
  const taxi = before.expenses.find((item) => item.title === '택시');
  expect(codeOf(await room.patchTransfer(settled?.transfer_id ?? '', 'cancelled', 1))).toEqual(
    revived,
  );
  expect(
    codeOf(
      await room.client.call('DELETE', `/expenses/${taxi?.expense_id}`, {
        key: 'host',
        version: 1,
      }),
    ),
  ).toEqual(revived);

  // 과거 지출과 분담은 그대로이고, 새 지출에는 넣을 수 없다.
  expect(await room.column('share_krw')).toEqual([17_502, 24_169, 24_168, 24_167]);
  expect(await room.column('paid_krw')).toEqual([70_004, 0, 0, 20_002]);
  expect(await room.column('net_krw')).toEqual([28_337, -14_169, -14_168, 0]);
  expect(codeOf(await room.tryExpense('A', 1_000, room.equal('AD')))).toEqual([
    404,
    'MEMBER_NOT_FOUND',
  ]);
  // 삭제한 사람과 같은 이름으로 다시 들어온 사람이 있어도 복사된다.
  const rejoined = newId('member');
  await room.client.call('POST', '/members', {
    key: 'host',
    body: { member_id: rejoined, name: '멤버3' },
  });

  const source = await room.view();
  expect(poolOf(source)).toEqual({ deposited: 40_000, spent: 30_001, left: 9_999 });
  const api = createApiClient((url, init) =>
    worker.fetch(new Request(`https://dutchday.test${url}`, init), h.env),
  );
  // 새 ID 는 무작위이므로 여러 번 복사해도 1원 나머지를 내는 사람이 같아야 한다.
  for (let round = 0; round < 4; round += 1) {
    const plan = buildClonePlan(source, { title: '복사', includeExpenses: true });
    await runPublishPlan(api, plan, () => {});
    const copy = await api.getRoom(plan.roomId, { hostKey: plan.hostKey });
    expect(copy.members.map((member) => [member.name, member.deleted_at])).toEqual([
      ['멤버0', null],
      ['멤버1', null],
      ['멤버2', null],
      ['멤버3', null],
      ['멤버3 (이전)', null],
    ]);
    expect(copy.expenses.map((item) => item.title).sort()).toEqual(['숙소', '택시', '회식']);
    expect(copy.expenses.every((item) => item.approval_status === 'approved')).toBe(true);
    expect(copy.expenses.some((item) => item.paid_from_pool)).toBe(false);
    expect(copy.transfers).toEqual([]);
    expect(poolOf(copy)).toEqual({ deposited: 0, spent: 0, left: 0 });
    const rows = copy.members.map(({ member_id }) =>
      copy.settlement.balances.find((row) => row.member_id === member_id),
    );
    // 순서: A, B, C, 다시 들어온 사람, D
    expect(rows.map((row) => row?.share_krw)).toEqual([17_502, 24_169, 24_168, 0, 24_167]);
    expect(rows.map((row) => row?.net_krw)).toEqual([52_502, -24_169, -24_168, 0, -4_165]);
  }
});

describe('10. 15명 · 지출 25건 · 회비 10건 · 미리 보낸 돈 5건', () => {
  /** 시험 데이터의 m01…m15 를 방의 멤버 ID 로 바꾼다. ID 의 정렬 순서는 같다. */
  const splitBody = (split: Split, id: (key: string) => string): SplitBody => {
    const list = (items: readonly Share[]) =>
      items.map(({ memberId, amountKrw }) => ({ member_id: id(memberId), amount_krw: amountKrw }));
    if (split.method === 'exact') return { type: 'exact', shares: list(split.shares) };
    const extra = split.deductions ? { deductions: list(split.deductions) } : {};
    return split.method === 'equal'
      ? { type: 'equal', member_ids: split.memberIds.map(id), ...extra }
      : {
          type: 'weight',
          weights: split.weights.map(({ memberId, weight }) => ({
            member_id: id(memberId),
            weight,
          })),
          ...extra,
        };
  };

  /** 정해진 규칙으로 섞는다. 같은 seed 면 같은 순서다. */
  const shuffle = <T>(items: readonly T[], seed: number): T[] => {
    const list = [...items];
    let state = seed;
    for (let index = list.length - 1; index > 0; index -= 1) {
      state = (state * 48_271) % 2_147_483_647;
      const other = state % (index + 1);
      [list[index], list[other]] = [list[other] as T, list[index] as T];
    }
    return list;
  };

  /** seed 가 있으면 멤버(총무 제외)·지출·이체를 섞은 순서로 적는다. */
  async function build(mode: 'hub' | 'min', seed?: number) {
    const order = <T>(items: readonly T[]): T[] => (seed ? shuffle(items, seed) : [...items]);
    const client = new RoomClient(h.env, MEMBERS.length);
    const id = (key: string): string => client.members[Number(key.slice(1)) - 1] as string;
    const key = (memberId: string): string =>
      MEMBERS[client.members.indexOf(memberId)]?.memberId ?? '?';
    const [host, ...others] = MEMBERS.map((member) => member.memberId);
    created(
      await client.createRoom({
        rounding_unit: 100,
        transfer_mode: mode,
        members: [host as string, ...order(others)].map((name) => ({ member_id: id(name), name })),
      }),
    );
    const addExpense = async (expense: StressExpense): Promise<void> => {
      created(
        await client.call('POST', '/expenses', {
          body: {
            expense_id: newId('expense'),
            payer_id: id(expense.payerId),
            ...(expense.payers && {
              payers: expense.payers.map(({ memberId, amountKrw }) => ({
                member_id: id(memberId),
                amount_krw: amountKrw,
              })),
            }),
            amount_krw: expense.amountKrw,
            split: splitBody(expense.split, id),
            paid_from_pool: expense.fromPool ?? false,
            expense_date: TEST_DATE,
          },
        }),
      );
    };
    for (const expense of order(EXPENSES)) await addExpense(expense);
    // 조회를 거듭하지 않으려고 직전 쓰기의 응답에서 revision 을 이어 받는다.
    let { revision } = ((await client.view()) as RoomView).room;
    const send = async (from: string, to: string, amountKrw: number, type: TransferType) => {
      const reply = await client.call('POST', '/transfers', {
        key: 'host',
        revision,
        body: {
          transfer_id: newId('transfer'),
          from_member_id: from,
          to_member_id: to,
          amount_krw: amountKrw,
          transfer_type: type,
          status: 'confirmed',
        },
      });
      ({ revision } = created(reply).body);
    };
    for (const { fromId, toId, amountKrw, type } of order([HOST_DEPOSIT, ...TRANSFERS])) {
      await send(id(fromId), id(toId), amountKrw, type);
    }
    const lock = async (): Promise<void> => {
      const reply = await client.lock();
      expect(reply.status).toBe(200);
      ({ revision } = reply.body);
    };
    const view = async () => {
      const room = (await client.view()) as RoomView;
      const { balances, transfers, ...rest } = room.settlement;
      return {
        room,
        settlement: {
          ...rest,
          balances: balances.map((row) => ({ ...row, member_id: key(row.member_id) })),
          transfers: transfers.map((line) => ({
            fromId: key(line.from_member_id),
            toId: key(line.to_member_id),
            amountKrw: line.amount_krw,
          })),
        },
      };
    };
    return { client, view, lock, send };
  }

  const expected = (planMode: 'hub' | 'min') =>
    calculateSettlement({
      members: MEMBERS,
      expenses: EXPENSES,
      transfers: TRANSFERS,
      rounding: { unit: 100, mode: 'nearest' },
      planMode,
    });

  it(
    '서버의 결과가 엔진과 같고, 적은 순서를 섞어도 같다',
    async () => {
      // 방끼리는 서로 영향을 주지 않으므로 함께 만든다.
      const plans = await Promise.all(
        (['hub', 'min'] as const).map(async (mode) => {
          const [first, ...mixed] = await Promise.all(
            [undefined, 20_261_225].map(async (seed) => (await build(mode, seed)).view()),
          );
          const { room, settlement } = first as NonNullable<typeof first>;
          expect(poolOf(room)).toEqual({ deposited: 483_333, spent: 631_101, left: -147_768 });
          expect(totalOf(room.expenses)).toBe(2_129_806);
          expect(settlement.transfers).toEqual(expected(mode).plan.transfers);
          expect(settlement.balances.map((row) => row.net_krw)).toEqual([
            46_700, 3_200, -67_100, 46_200, -19_200, -7_700, -8_600, -1_800, -25_800, 5_900, 77_500,
            -64_000, 80_500, -53_800, -12_000,
          ]);
          expect(mixed).toHaveLength(1);
          for (const other of mixed) expect(other.settlement).toEqual(settlement);
          return settlement.transfers;
        }),
      );
      expect(plans.map((plan) => plan.length)).toEqual([14, 12]);
    },
    SLOW_MS,
  );

  it.each(['hub', 'min'] as const)(
    '%s: 확정하고 계획대로 보내면 전원 0원이다',
    async (mode) => {
      const { client, view, lock, send } = await build(mode);
      await lock();
      for (const line of (await view()).room.settlement.transfers) {
        await send(line.from_member_id, line.to_member_id, line.amount_krw, 'settlement');
      }
      const { settlement } = await view();
      expect(settlement.balances.every((row) => row.net_krw === 0)).toBe(true);
      // 반올림 전 잔액은 반올림한 만큼만 남고 합계는 0 이다.
      expect(settlement.balances.reduce((sum, row) => sum + row.raw_net_krw, 0)).toBe(0);
      // 잠금을 풀어 다시 계산해도 추가 송금이 없다(RULES.md §5.2).
      expect((await client.unlock()).status).toBe(200);
      expect((await view()).settlement).toMatchObject({ basis: 'live', transfers: [] });
    },
    SLOW_MS,
  );
});
