/** Phase 1-B 의 방 진입·키 재발급·송금·복제 흐름을 실제 Worker + D1 에 붙여 확인한다. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ApiError, createApiClient } from '../../lib/api';
import type { FetchLike } from '../../lib/api';
import type { RoomView, TransferSheetView } from '../../lib/api-types';
import { buildClonePlan } from '../../lib/clone';
import { buildExpenseBody, emptySheetForm, selectableMembers } from '../../lib/expense-form';
import type { SheetForm } from '../../lib/expense-form';
import { publishRoom } from '../../lib/flows';
import { createToken } from '../../lib/ids';
import { addMembers, createDraft, emptyForm, planPromotion, submitExpense } from '../../lib/quick';
import { createRecentRooms } from '../../lib/recent-rooms';
import { createReissueStore, reissueKeys } from '../../lib/reissue';
import { createPendingLinks, openRoom } from '../../lib/room-access';
import { transferGap } from '../../lib/room-view';
import { createJsonStorage } from '../../lib/storage';
import { memoryStore } from '../../lib/__tests__/memory';
import worker from '../index';
import { createHarness, FAKE_ACCOUNT, RoomClient } from './harness';
import type { Harness } from './harness';

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness();
});
afterAll(() => harness.dispose());
beforeEach(async () => {
  await harness.db.prepare('DELETE FROM rooms').run();
});

/** 'before' 는 서버에 닿기 전에, 'after' 는 처리한 뒤 응답을 잃는다. */
function device() {
  let lose: 'before' | 'after' | null = null;
  const fetchLike: FetchLike = async (url, init) => {
    const mode = lose;
    lose = null;
    if (mode === 'before') throw new TypeError('offline');
    const response = await worker.fetch(
      new Request(`https://dutchday.test${url}`, {
        method: init.method ?? 'GET',
        headers: init.headers as Record<string, string>,
        body: (init.body as string | undefined) ?? null,
      }),
      harness.env,
    );
    if (mode === 'after') throw new TypeError('connection lost');
    return response;
  };
  const local = memoryStore();
  const storage = createJsonStorage(local);
  const deps = {
    api: createApiClient(fetchLike),
    rooms: createRecentRooms(storage),
    pending: createPendingLinks(createJsonStorage(memoryStore())),
    reissues: createReissueStore(storage),
  };
  return {
    ...deps,
    deps,
    local,
    loseNext: (mode: 'before' | 'after') => {
      lose = mode;
    },
  };
}

/** 멤버 순서대로 적은 순잔액. */
const netsOf = ({ members, settlement }: RoomView): (number | undefined)[] =>
  members.map(
    ({ member_id }) => settlement.balances.find((row) => row.member_id === member_id)?.net_krw,
  );

async function open(client: ReturnType<typeof device>, roomId: string) {
  const access = await openRoom(client.deps, roomId);
  if (access.status !== 'ok') throw new Error(access.status);
  return access;
}

describe('초대 링크 확인 뒤 저장', () => {
  it('틀린 초대 링크는 저장해 둔 키를 덮어쓰지 않는다', async () => {
    const room = await RoomClient.create(harness.env);
    const phone = device();
    phone.pending.put({ roomId: room.roomId, inviteKey: room.inviteKey });
    // 확인 전에는 localStorage 에 아무것도 없다.
    expect(phone.local.dump()).toBe('');
    expect((await open(phone, room.roomId)).isHost).toBe(false);
    expect(phone.rooms.get(room.roomId)?.inviteKey).toBe(room.inviteKey);

    const wrong = createToken();
    phone.pending.put({ roomId: room.roomId, inviteKey: wrong, hostKey: createToken() });
    const access = await open(phone, room.roomId);
    expect(access).toMatchObject({ rejectedLink: true, isHost: false });
    expect(access.keys.inviteKey).toBe(room.inviteKey);
    expect(phone.rooms.get(room.roomId)).toMatchObject({ inviteKey: room.inviteKey });
    expect(phone.rooms.get(room.roomId)?.hostKey).toBeUndefined();
    expect(phone.local.dump()).not.toContain(wrong);
    expect(phone.pending.get(room.roomId)).toBeUndefined();
  });

  it('처음 받은 링크가 틀리면 아무것도 저장하지 않는다', async () => {
    const room = await RoomClient.create(harness.env);
    const phone = device();
    phone.pending.put({ roomId: room.roomId, inviteKey: createToken() });
    expect(await openRoom(phone.deps, room.roomId)).toEqual({ status: 'denied' });
    expect(phone.local.dump()).toBe('');
    expect(await openRoom(phone.deps, room.roomId)).toEqual({ status: 'nokey' });
  });

  it('총무 키는 따로 확인한다. 연결이 끊겨도 확인 전 키를 잃지 않는다', async () => {
    const room = await RoomClient.create(harness.env);
    const phone = device();
    phone.pending.put({ roomId: room.roomId, inviteKey: room.inviteKey, hostKey: room.hostKey });
    phone.loseNext('before');
    await expect(openRoom(phone.deps, room.roomId)).rejects.toMatchObject({ code: 'NETWORK' });
    expect(phone.pending.get(room.roomId)?.hostKey).toBe(room.hostKey);
    expect((await open(phone, room.roomId)).isHost).toBe(true);
    expect(phone.rooms.get(room.roomId)?.hostKey).toBe(room.hostKey);

    // 틀린 총무 키 + 맞는 초대 키: 서버는 200 을 주지만 총무 키는 저장하지 않는다.
    const guest = device();
    guest.pending.put({ roomId: room.roomId, inviteKey: room.inviteKey, hostKey: createToken() });
    expect((await open(guest, room.roomId)).isHost).toBe(false);
    expect(guest.rooms.get(room.roomId)?.hostKey).toBeUndefined();
  });
});

describe('키 재발급', () => {
  async function hostDevice() {
    const room = await RoomClient.create(harness.env);
    const phone = device();
    phone.pending.put({ roomId: room.roomId, inviteKey: room.inviteKey, hostKey: room.hostKey });
    const access = await open(phone, room.roomId);
    return { room, phone, access };
  }

  it.each(['invite', 'host', 'both'] as const)(
    '%s: 새 키로 바꾸고 다시 들어올 수 있다',
    async (target) => {
      const { room, phone, access } = await hostDevice();
      await reissueKeys(phone.deps, room.roomId, access.keys, access.view.room.version, target);
      const stored = phone.rooms.get(room.roomId);
      expect(stored?.inviteKey !== room.inviteKey).toBe(target !== 'host');
      expect(stored?.hostKey !== room.hostKey).toBe(target !== 'invite');
      expect((await open(phone, room.roomId)).isHost).toBe(true);
      expect(phone.reissues.get(room.roomId)).toBeUndefined();
    },
  );

  it.each(['before', 'after'] as const)(
    '응답을 %s 에서 잃어도 새 키를 잃지 않는다',
    async (mode) => {
      const { room, phone, access } = await hostDevice();
      phone.loseNext(mode);
      await expect(
        reissueKeys(phone.deps, room.roomId, access.keys, access.view.room.version, 'both'),
      ).rejects.toThrow(ApiError);
      const pending = phone.reissues.get(room.roomId);
      expect(pending).toBeDefined();

      // 다시 눌러 이어서 하기: 같은 요청을 새 키로 재전송한다.
      await reissueKeys(phone.deps, room.roomId, access.keys, access.view.room.version, 'both');
      expect(phone.rooms.get(room.roomId)?.hostKey).toBe(pending?.body.new_host_key);
      expect((await open(phone, room.roomId)).isHost).toBe(true);
    },
  );

  it('응답을 잃고 새로고침해도 새 키로 들어간다', async () => {
    const { room, phone, access } = await hostDevice();
    phone.loseNext('after');
    await expect(
      reissueKeys(phone.deps, room.roomId, access.keys, access.view.room.version, 'both'),
    ).rejects.toThrow(ApiError);
    const reopened = await open(phone, room.roomId);
    expect(reopened).toMatchObject({ isHost: true, staleHostKey: false });
    expect(phone.rooms.get(room.roomId)?.hostKey).not.toBe(room.hostKey);
    expect(phone.reissues.get(room.roomId)).toBeUndefined();
  });
});

describe('지출·송금·복제', () => {
  async function setup() {
    const room = await RoomClient.create(harness.env, 3);
    const phone = device();
    const keys = { inviteKey: room.inviteKey, hostKey: room.hostKey };
    const view = (): Promise<RoomView> => phone.api.getRoom(room.roomId, keys);
    const [host, amy, bob] = room.members as [string, string, string];
    const body = buildExpenseBody(
      { ...emptySheetForm('2026-12-22', host), amount: '9,000', title: '저녁' },
      selectableMembers((await view()).members),
    );
    if (!body.ok) throw new Error(body.message);
    const expenseId = createToken();
    await phone.api.createExpense(room.roomId, keys, createToken(), {
      expense_id: expenseId,
      ...body.value,
    });
    const send = async (from: string, amount: number): Promise<string> => {
      const id = createToken();
      const { revision } = (await view()).room;
      await phone.api.createTransfer(
        room.roomId,
        keys,
        { opId: createToken(), revision },
        {
          transfer_id: id,
          from_member_id: from,
          to_member_id: host,
          amount_krw: amount,
          transfer_type: 'settlement',
        },
      );
      return id;
    };
    return { room, phone, keys, view, host, amy, bob, expenseId, body: body.value, send };
  }

  it('수정·삭제는 보던 version 이 아니면 409', async () => {
    const { room, phone, keys, expenseId, body } = await setup();
    const patch = (amount: number, version: number) =>
      phone.api.patchExpense(
        room.roomId,
        expenseId,
        keys,
        { opId: createToken(), version },
        { ...body, amount_krw: amount },
      );
    await patch(6000, 1);
    await expect(patch(3000, 1)).rejects.toMatchObject({ status: 409, code: 'VERSION_CONFLICT' });
    await expect(
      phone.api.deleteExpense(room.roomId, expenseId, keys, { opId: createToken(), version: 1 }),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    await phone.api.deleteExpense(room.roomId, expenseId, keys, {
      opId: createToken(),
      version: 2,
    });
  });

  it('송금 시트만 전체 계좌번호를 주고, 확정 뒤 부분 송금해도 남은 금액은 그대로다', async () => {
    const { room, phone, keys, view, host, amy, bob, send } = await setup();
    await phone.api.patchMember(
      room.roomId,
      host,
      keys,
      { opId: createToken(), version: 1 },
      { bank: { bank_name: '국민', account_no: FAKE_ACCOUNT, account_holder: '예금주' } },
    );
    const masked = await view();
    expect(masked.members[0]?.bank?.account_no_masked).toBe('****0000');
    expect(JSON.stringify(masked)).not.toContain(FAKE_ACCOUNT);
    const sheet: TransferSheetView = await phone.api.getTransferSheet(room.roomId, keys);
    expect(sheet.accounts).toMatchObject([{ member_id: host, account_no: FAKE_ACCOUNT }]);

    const { version, revision } = masked.room;
    await phone.api.lockRoom(room.roomId, keys, { opId: createToken(), version, revision });
    // 낡은 revision 으로는 기록할 수 없다.
    await expect(
      phone.api.createTransfer(
        room.roomId,
        keys,
        { opId: createToken(), revision },
        {
          transfer_id: createToken(),
          from_member_id: amy,
          to_member_id: host,
          amount_krw: 3000,
          transfer_type: 'settlement',
        },
      ),
    ).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });

    const transferId = await send(amy, 3000);
    const line = async (from: string) =>
      (await view()).settlement.transfers.find((item) => item.from_member_id === from);
    expect(await line(amy)).toMatchObject({ pending_krw: 3000, remaining_krw: 0 });
    expect(await line(bob)).toMatchObject({ amount_krw: 3000, remaining_krw: 3000 });

    const patch = (status: 'confirmed' | 'cancelled', v: number) =>
      phone.api.patchTransfer(
        room.roomId,
        transferId,
        keys,
        { opId: createToken(), version: v },
        status,
      );
    await patch('confirmed', 1);
    expect(await line(amy)).toMatchObject({ confirmed_krw: 3000, amount_krw: 3000 });
    expect(transferGap(await view())).toBe(0);
    await patch('cancelled', 2);
    expect(await line(amy)).toMatchObject({ confirmed_krw: 0, remaining_krw: 3000 });
  });

  it('송금한 뒤 지출이 바뀌면 차액이 생긴다', async () => {
    const { room, phone, keys, view, amy, expenseId, body, send } = await setup();
    const transferId = await send(amy, 3000);
    await phone.api.patchTransfer(
      room.roomId,
      transferId,
      keys,
      { opId: createToken(), version: 1 },
      'confirmed',
    );
    expect(transferGap(await view())).toBe(0);
    await phone.api.patchExpense(
      room.roomId,
      expenseId,
      keys,
      { opId: createToken(), version: 1 },
      { ...body, amount_krw: 12000 },
    );
    expect(transferGap(await view())).toBe(1000);
  });

  it('복제한 방은 계좌와 송금 없이 같은 정산을 낸다', async () => {
    const { room, phone, keys, view, host, amy, send } = await setup();
    await phone.api.patchMember(
      room.roomId,
      host,
      keys,
      { opId: createToken(), version: 1 },
      { bank: { bank_name: '국민', account_no: FAKE_ACCOUNT, account_holder: '예금주' } },
    );
    await send(amy, 3000);
    const source = await view();
    const plan = buildClonePlan(source, { title: '복제', includeExpenses: true });
    await publishRoom(phone.api, phone.rooms, plan);
    const copy = await phone.api.getRoom(plan.roomId, { hostKey: plan.hostKey });
    expect(copy.members.map((member) => [member.name, member.is_host, member.bank])).toEqual(
      source.members.map((member) => [member.name, member.is_host, null]),
    );
    expect(copy.transfers).toEqual([]);
    expect(copy.settlement.balances.map((row) => row.net_krw)).toEqual(
      source.settlement.balances.map((row) => row.net_krw),
    );

    const empty = buildClonePlan(source, { title: '빈 복제', includeExpenses: false });
    expect(empty.expenses).toEqual([]);
    expect(empty.room.body.members).toHaveLength(3);
  });

  it('화면에서 만든 나눠 결제가 저장·복제·수정을 거쳐도 그대로다', async () => {
    const { room, phone, keys, view, host, amy, bob, expenseId } = await setup();
    const { members } = await view();
    const send = async (patch: Partial<SheetForm>, version: number) => {
      const start = { ...emptySheetForm('2026-12-22', host), amount: '9,000', ...patch };
      const body = buildExpenseBody(start, selectableMembers(members));
      if (!body.ok) throw new Error(body.message);
      const ids = { opId: createToken(), version };
      await phone.api.patchExpense(room.roomId, expenseId, keys, ids, body.value);
    };
    const payers = [
      { id: amy, amount: '6,000' },
      { id: bob, amount: '3,000' },
    ];
    await send({ payers }, 1);
    const source = await view();
    expect(source.expenses[0]).toMatchObject({
      payer_id: amy,
      payers: [
        { member_id: amy, amount_krw: 6_000 },
        { member_id: bob, amount_krw: 3_000 },
      ],
    });
    expect(netsOf(source)).toEqual([-3_000, 3_000, 0]);

    const plan = buildClonePlan(source, { title: '복제', includeExpenses: true });
    await publishRoom(phone.api, phone.rooms, plan);
    const copy = await phone.api.getRoom(plan.roomId, { hostKey: plan.hostKey });
    expect(copy.expenses[0]?.payers?.map((payer) => payer.amount_krw)).toEqual([6_000, 3_000]);
    expect(netsOf(copy)).toEqual([-3_000, 3_000, 0]);

    await send({}, 2);
    expect((await view()).expenses[0]).not.toHaveProperty('payers');
  });

  it('빠른 N빵의 나눠 결제를 공유 방으로 옮겨도 정산이 같다', async () => {
    const phone = device();
    const named = addMembers(createDraft(), ['지영', '민수']).draft;
    const [, jiyoung = '', minsu = ''] = named.members.map((member) => member.id);
    const payers = [
      { id: jiyoung, amount: '70,000' },
      { id: minsu, amount: '50,000' },
    ];
    const form = { ...emptyForm(), amount: '120,000', payers };
    const draft = submitExpense({ ...named, form }, '2026-12-22');
    if (!draft.ok) throw new Error(draft.message);
    await publishRoom(phone.api, phone.rooms, planPromotion(draft.value, '송년회'));
    const { roomId, hostKey } = draft.value;
    const room = await phone.api.getRoom(roomId, { hostKey });
    expect(room.expenses[0]).toMatchObject({
      payer_id: jiyoung,
      payers: [
        { member_id: jiyoung, amount_krw: 70_000 },
        { member_id: minsu, amount_krw: 50_000 },
      ],
    });
    expect(netsOf(room)).toEqual([-40_000, 30_000, 10_000]);
  });

  it('방을 지우면 다시 열 수 없다', async () => {
    const { room, phone, keys } = await setup();
    await phone.api.deleteRoom(room.roomId, keys, createToken());
    await expect(phone.api.getRoom(room.roomId, keys)).rejects.toMatchObject({ status: 404 });
  });
});
