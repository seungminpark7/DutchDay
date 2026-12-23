import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, FAKE_ACCOUNT, newId, RoomClient, TEST_DATE } from './harness';
import type { Harness } from './harness';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.dispose());

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type View = any;

const lines = (client: RoomClient, view: View): string[] =>
  view.settlement.transfers.map(
    (line: Record<string, string>) =>
      `${client.members.indexOf(line.from_member_id as string)}>` +
      `${client.members.indexOf(line.to_member_id as string)} ${line.amount_krw}`,
  );

/**
 * RULES.md §5.2 의 흔들림이 실제로 일어나는 방: 6명, 100원 단위.
 * 방장이 18,530원, 1번이 37,010원을 내고 모두 똑같이 나눈다.
 */
async function roundedRoom(): Promise<RoomClient> {
  const client = await RoomClient.create(h.env, 6, {
    rounding_unit: 100,
    rounding_mode: 'nearest',
  });
  await client.addExpense(0, 18_530);
  await client.addExpense(1, 37_010);
  return client;
}

const PLAN = ['2>0 9300', '3>0 9300', '4>0 9300', '5>0 9300', '0>1 27800'];

describe('정산 확정 스냅샷', () => {
  it('확정하지 않은 방은 한 명만 보내도 남은 금액이 바뀌고 환급이 생긴다', async () => {
    const client = await roundedRoom();
    expect(lines(client, await client.view())).toEqual(PLAN);
    await client.addTransfer(client.members[2] as string, client.members[0] as string, 9300);
    const view = await client.view();
    expect(view.settlement).toMatchObject({ basis: 'live', fallback_applied: true });
    expect(lines(client, view)).toEqual([
      '3>0 9256',
      '4>0 9256',
      '5>0 9256',
      '0>1 27752',
      '0>2 44',
    ]);
  });

  it('확정하면 부분 송금 뒤에도 계획이 그대로이고 진행 상황만 바뀐다', async () => {
    const client = await roundedRoom();
    expect((await client.lock()).status).toBe(200);
    const locked = await client.view();
    expect(locked.settlement).toMatchObject({ basis: 'snapshot', rules_version: 'RULES-1.2.0' });
    expect(lines(client, locked)).toEqual(PLAN);

    for (const member of client.members.slice(2, 5)) {
      const reply = await client.addTransfer(member, client.members[0] as string, 9300);
      expect(reply.status).toBe(201);
      const view = await client.view();
      expect(lines(client, view)).toEqual(PLAN);
      expect(view.settlement.snapshot_id).toBe(locked.settlement.snapshot_id);
      expect(view.settlement.fallback_applied).toBe(false);
    }
    const view = await client.view();
    expect(view.settlement.transfers.map((line: View) => line.remaining_krw)).toEqual([
      0, 0, 0, 9300, 27_800,
    ]);
    const sheet = await client.call('GET', '/transfer-sheet');
    expect(sheet.body.transfers).toEqual(view.settlement.transfers);
  });

  /** 멤버마다 순잔액 = 아직 확인되지 않은 받을 돈 - 보낼 돈. */
  const expectConsistent = ({ settlement }: View): void => {
    for (const row of settlement.balances) {
      const open = settlement.transfers.reduce((sum: number, line: View) => {
        const left = line.remaining_krw + line.pending_krw;
        if (line.to_member_id === row.member_id) return sum + left;
        return line.from_member_id === row.member_id ? sum - left : sum;
      }, 0);
      expect(row.net_krw).toBe(open);
      expect(row.raw_net_krw).toBe(row.paid_krw - row.share_krw + row.sent_krw - row.received_krw);
    }
  };

  it('확정 뒤 확인된 송금만 순잔액에 반영하고, 다 보내면 모두 0 이며 스냅샷 원문은 그대로다', async () => {
    const client = await roundedRoom();
    await client.lock();
    const stored = () =>
      h.db
        .prepare('SELECT balances_json, plan_json FROM settlement_snapshots WHERE room_id = ?')
        .bind(client.roomId)
        .first();
    const original = await stored();
    const locked = await client.view();
    expectConsistent(locked);
    const [host, creditor, a, ...rest] = client.members as [string, string, string, ...string[]];
    const row = (view: View, id: string): View =>
      view.settlement.balances.find((item: View) => item.member_id === id);
    const patch = (id: string, version: number, status: string): ReturnType<RoomClient['call']> =>
      client.call('PATCH', `/transfers/${id}`, { key: 'host', version, body: { status } });

    // 확인 대기는 아직 반영하지 않는다.
    const { transferId } = await client.addTransfer(a, host, 5000, 'pending');
    let view = await client.view();
    expect(view.settlement.balances).toEqual(locked.settlement.balances);
    expectConsistent(view);

    // 받음 확인: 보낸 사람과 받은 사람이 함께 바뀐다.
    expect((await patch(transferId, 1, 'confirmed')).status).toBe(200);
    view = await client.view();
    expect(row(view, a)).toMatchObject({ sent_krw: 5000, received_krw: 0, net_krw: -4300 });
    expect(row(view, host).received_krw).toBe(5000);
    expect(row(view, host).net_krw).toBe(row(locked, host).net_krw - 5000);
    expectConsistent(view);

    // 기록 취소: 처음으로 돌아간다.
    expect((await patch(transferId, 2, 'cancelled')).status).toBe(200);
    view = await client.view();
    expect(view.settlement.balances).toEqual(locked.settlement.balances);

    for (const member of [a, ...rest]) await client.addTransfer(member, host, 9300);
    await client.addTransfer(host, creditor, 27_800);
    view = await client.view();
    expect(view.settlement.balances.map((item: View) => item.net_krw)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(row(view, host)).toMatchObject({ sent_krw: 27_800, received_krw: 37_200 });
    expectConsistent(view);
    expect(lines(client, view)).toEqual(PLAN);
    expect(await stored()).toEqual(original);
  });

  it('확정 전에 확인된 송금은 스냅샷에 이미 있으므로 두 번 더하지 않는다', async () => {
    const client = await RoomClient.create(h.env, 2);
    await client.addExpense(0, 20_000);
    const [host, a] = client.members as [string, string];
    await client.addTransfer(a, host, 4000);
    // 총무 본인 회비(from = to)도 순잔액을 바꾸지 않는다.
    await client.addTransfer(host, host, 3000, 'confirmed', newId('t'), 'pool_deposit');
    await client.lock();
    expect((await client.view()).settlement.balances[1]).toMatchObject({
      sent_krw: 4000,
      net_krw: -6000,
    });
    await client.addTransfer(a, host, 6000);
    const { settlement } = await client.view();
    expect(settlement.balances[1]).toMatchObject({ sent_krw: 10_000, net_krw: 0 });
    expect(settlement.balances[0]).toMatchObject({ received_krw: 10_000, net_krw: 0 });
  });

  it('나눠 보낼 수 있지만 계획에 없는 송금과 초과 송금은 거부한다', async () => {
    const client = await roundedRoom();
    await client.lock();
    const [host, , a, b] = client.members as [string, string, string, string];
    expect((await client.addTransfer(a, host, 5000, 'pending')).status).toBe(201);
    expect((await client.view()).settlement.transfers[0]).toMatchObject({
      amount_krw: 9300,
      pending_krw: 5000,
      confirmed_krw: 0,
      remaining_krw: 4300,
    });
    for (const [from, to, amount] of [
      [a, host, 4301],
      [host, a, 100],
      [a, b, 100],
    ] as const) {
      const reply = await client.addTransfer(from, to, amount);
      expect(reply.body.error.code).toBe('TRANSFER_EXCEEDS_PLAN');
    }
    expect((await client.addTransfer(a, host, 4300)).status).toBe(201);
  });

  it('송금을 취소하면 남은 금액이 되살아난다', async () => {
    const client = await roundedRoom();
    await client.lock();
    const [host, , a] = client.members as [string, string, string];
    const { transferId } = await client.addTransfer(a, host, 9300);
    expect((await client.view()).settlement.transfers[0].remaining_krw).toBe(0);
    const cancel = await client.call('PATCH', `/transfers/${transferId}`, {
      key: 'host',
      version: 1,
      body: { status: 'cancelled' },
    });
    expect(cancel.status).toBe(200);
    expect((await client.view()).settlement.transfers[0].remaining_krw).toBe(9300);
  });

  it('확정된 방은 정산을 바꾸는 쓰기를 거부하고 제목·계좌 수정은 허용한다', async () => {
    const client = await roundedRoom();
    const expenseId = await client.addExpense(0, 6000);
    const [host, , a] = client.members as [string, string, string];
    const before = await client.addTransfer(a, host, 100);
    await client.lock();
    const blocked = [
      await client.call('POST', '/members', {
        key: 'host',
        body: { member_id: newId('m'), name: '새멤버' },
      }),
      await client.call('DELETE', `/members/${a}`, { key: 'host', version: 1 }),
      await client.call('POST', '/expenses', {
        body: {
          expense_id: newId('e'),
          payer_id: host,
          amount_krw: 100,
          expense_date: TEST_DATE,
          split: { type: 'equal', member_ids: [a] },
        },
      }),
      await client.call('PATCH', `/expenses/${expenseId}`, { version: 1, body: { memo: 'x' } }),
      await client.call('DELETE', `/expenses/${expenseId}`, { version: 1 }),
      await client.call('PATCH', '', { key: 'host', version: 2, body: { rounding_unit: 10 } }),
      await client.call('PATCH', '', { key: 'host', version: 2, body: { host_member_id: a } }),
      // 확정 전 이체는 스냅샷의 근거이므로 취소할 수 없다.
      await client.call('PATCH', `/transfers/${before.transferId}`, {
        key: 'host',
        version: 1,
        body: { status: 'cancelled' },
      }),
      await client.lock(),
    ];
    expect(blocked.map((reply) => reply.body.error?.code)).toEqual(
      blocked.map(() => 'ROOM_LOCKED'),
    );
    const title = await client.call('PATCH', '', {
      key: 'host',
      version: 2,
      body: { title: '끝' },
    });
    expect(title.status).toBe(200);
    expect((await client.setAccount(0, FAKE_ACCOUNT)).status).toBe(200);
  });

  it('해제하면 스냅샷이 무효가 되고, 고친 뒤 다시 확정하면 새 스냅샷이 생긴다', async () => {
    const client = await roundedRoom();
    await client.lock();
    const first = (await client.view()).settlement;
    await client.addTransfer(client.members[2] as string, client.members[0] as string, 9300);
    expect((await client.unlock()).status).toBe(200);
    expect((await client.view()).settlement).toMatchObject({ basis: 'live', snapshot_id: null });
    expect((await client.unlock()).body.error.code).toBe('ROOM_NOT_LOCKED');

    await client.addExpense(0, 60_000);
    await client.lock();
    const second = await client.view();
    expect(second.settlement.snapshot_id).not.toBe(first.snapshot_id);
    // 첫 확정 때 보낸 9,300원은 이미 반영됐으므로 새 계획의 진행 금액으로 세지 않는다.
    expect(second.settlement.transfers.every((line: View) => line.confirmed_krw === 0)).toBe(true);
    expect(second.settlement.balances[2].sent_krw).toBe(9300);
    const rows = await h.db
      .prepare(
        `SELECT COUNT(*) AS total, SUM(invalidated_at IS NULL) AS active
         FROM settlement_snapshots WHERE room_id = ?`,
      )
      .bind(client.roomId)
      .first();
    expect(rows).toEqual({ total: 2, active: 1 });
  });
});

describe('이체 상태와 계산', () => {
  it('confirmed 만 순잔액에 반영하고 pending 과 cancelled 는 제외한다', async () => {
    const client = await RoomClient.create(h.env, 3);
    await client.addExpense(0, 30_000);
    const [host, a] = client.members as [string, string];
    const net = async (): Promise<number> => (await client.view()).settlement.balances[1].net_krw;

    const { transferId } = await client.addTransfer(a, host, 10_000, 'pending');
    const pending = await client.view();
    expect(pending.settlement.balances[1].net_krw).toBe(-10_000);
    expect(pending.settlement.transfers[0]).toMatchObject({
      pending_krw: 10_000,
      remaining_krw: 0,
    });

    const patch = (version: number, status: string): ReturnType<RoomClient['call']> =>
      client.call('PATCH', `/transfers/${transferId}`, { key: 'host', version, body: { status } });
    await patch(1, 'confirmed');
    expect(await net()).toBe(0);
    await patch(2, 'cancelled');
    expect(await net()).toBe(-10_000);
    expect((await patch(3, 'confirmed')).body.error.code).toBe('TRANSFER_STATUS_CONFLICT');
  });

  it('확인 대기 이체가 있으면 확정할 수 없다', async () => {
    const client = await RoomClient.create(h.env, 2);
    await client.addExpense(0, 30_000);
    await client.addTransfer(
      client.members[1] as string,
      client.members[0] as string,
      1,
      'pending',
    );
    expect((await client.lock()).body.error.code).toBe('PENDING_TRANSFERS_EXIST');
  });

  it('DB 에 방장 본인 회비(from = to)가 있어도 계산이 실패하지 않는다', async () => {
    const client = await RoomClient.create(h.env, 2);
    await client.addExpense(0, 30_000);
    const before = (await client.view()).settlement;
    await h.db
      .prepare(
        `INSERT INTO transfers (transfer_id, room_id, from_member_id, to_member_id, amount_krw,
           transfer_type, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, 5000, 'pool_deposit', 'confirmed', 1, 1)`,
      )
      .bind(newId('t'), client.roomId, client.members[0], client.members[0])
      .run();
    expect((await client.view()).settlement).toEqual(before);
  });

  it('응답은 분담 나머지 규칙(DD-5)을 그대로 따른다', async () => {
    const client = await RoomClient.create(h.env, 3);
    await client.addExpense(0, 10_000);
    const [expense] = (await client.view()).expenses;
    expect(expense.shares.map((share: View) => share.amount_krw)).toEqual([3334, 3333, 3333]);
  });
});
