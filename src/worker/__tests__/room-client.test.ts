/** Phase 1-B 의 방 진입·키 재발급·송금·복사 흐름을 실제 Worker + D1 에 붙여 확인한다. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ApiError, createApiClient } from '../../lib/api';
import type { FetchLike } from '../../lib/api';
import type { RoomView, TransferSheetView } from '../../lib/api-types';
import { buildClonePlan } from '../../lib/clone';
import { buildExpenseBody, emptySheetForm, selectableMembers } from '../../lib/expense-form';
import type { SheetForm } from '../../lib/expense-form';
import { publishRoom } from '../../lib/flows';
import { createHandoverStore, finishHandover, handOver } from '../../lib/handover';
import { createToken } from '../../lib/ids';
import { addMembers, createDraft, emptyForm, planPromotion, submitExpense } from '../../lib/quick';
import { createRecentRooms } from '../../lib/recent-rooms';
import { createReissueStore, reissueKeys } from '../../lib/reissue';
import { createPendingLinks, openRoom } from '../../lib/room-access';
import { hostId, transferGap } from '../../lib/room-view';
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
    handovers: createHandoverStore(storage),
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

describe('총무 넘기기', () => {
  async function hostDevice() {
    const room = await RoomClient.create(harness.env, 3);
    const [me, amy, bob] = room.members as [string, string, string];
    const phone = device();
    phone.pending.put({ roomId: room.roomId, inviteKey: room.inviteKey, hostKey: room.hostKey });
    phone.rooms.remember({ roomId: room.roomId, myMemberId: me });
    const access = await open(phone, room.roomId);
    const give = (to: string, { keys, view } = access): Promise<void> =>
      handOver(phone.deps, room.roomId, keys, view.room.version, to);
    /** 지금 서버의 총무와, 이 기기가 전달할 새 총무 키. */
    const delivering = async () => {
      const opened = await open(phone, room.roomId);
      return { ...opened, host: hostId(opened.view.members), key: opened.keys.hostKey };
    };
    return { room, phone, access, give, delivering, me, amy, bob };
  }

  it('역할과 키가 함께 바뀌고, 전달하면 이 기기는 참여자가 된다', async () => {
    const { room, phone, give, delivering, me, amy } = await hostDevice();
    await give(amy);
    // 새 키는 목록에 없어 계정으로 가지 않는다. 새로고침해도 전달하는 중이다.
    expect(phone.rooms.get(room.roomId)?.hostKey).toBeUndefined();
    const pending = await delivering();
    expect(pending).toMatchObject({ isHost: true, handingOver: true, host: amy });
    expect(pending.key).not.toBe(room.hostKey);
    expect(phone.rooms.get(room.roomId)?.hostKey).toBeUndefined();
    expect((await room.call('POST', '/lock', { key: 'host', revision: 2, body: {} })).status).toBe(
      403,
    );

    expect(await finishHandover(phone.deps, room.roomId)).toBe(true);
    expect(phone.local.dump()).not.toContain(pending.key);
    expect(phone.local.dump()).not.toContain(room.hostKey);
    expect(await delivering()).toMatchObject({
      isHost: false,
      handingOver: false,
      staleHostKey: false,
      key: undefined,
    });
    expect(phone.rooms.get(room.roomId)).toMatchObject({
      myMemberId: me,
      inviteKey: room.inviteKey,
    });

    const newHost = device();
    newHost.pending.put({
      roomId: room.roomId,
      inviteKey: room.inviteKey,
      ...(pending.key !== undefined && { hostKey: pending.key }),
    });
    expect(await open(newHost, room.roomId)).toMatchObject({ isHost: true, handingOver: false });
    expect(newHost.rooms.get(room.roomId)?.hostKey).toBe(pending.key);
  });

  it.each(['before', 'after'] as const)(
    '응답을 %s 에서 잃고 다시 누르면 이어서 넘긴다',
    async (mode) => {
      const { phone, room, give, delivering, amy } = await hostDevice();
      phone.loseNext(mode);
      await expect(give(amy)).rejects.toThrow(ApiError);
      const key = phone.handovers.get(room.roomId)?.next?.hostKey;
      expect(key).toBeDefined();
      await give(amy);
      expect(await delivering()).toMatchObject({ handingOver: true, host: amy, key });
    },
  );

  it('응답을 잃고 새로고침해도 넘어갔으면 전달 카드로 이어진다', async () => {
    const { phone, room, give, delivering, amy } = await hostDevice();
    phone.loseNext('after');
    await expect(give(amy)).rejects.toThrow(ApiError);
    const key = phone.handovers.get(room.roomId)?.next?.hostKey;
    expect(await delivering()).toMatchObject({ isHost: true, handingOver: true, host: amy, key });
    expect(phone.rooms.get(room.roomId)?.hostKey).toBeUndefined();
    expect(phone.handovers.get(room.roomId)).toEqual({ hostKey: key });
  });

  it('보내지 못했으면 총무 그대로이고, 방이 바뀐 뒤에는 쓰지 않은 키를 버린다', async () => {
    const { phone, room, access, give, delivering, me, amy } = await hostDevice();
    phone.loseNext('before');
    await expect(give(amy)).rejects.toThrow(ApiError);
    // 늦게 도착할 수 있는 동안에는 남긴다.
    expect(await delivering()).toMatchObject({ handingOver: false, host: me, key: room.hostKey });
    expect(phone.handovers.get(room.roomId)?.next).toBeDefined();
    await phone.api.patchRoom(
      room.roomId,
      access.keys,
      { opId: createToken(), version: access.view.room.version },
      { title: '새 이름' },
    );
    expect(await delivering()).toMatchObject({ handingOver: false, host: me, key: room.hostKey });
    expect(phone.handovers.get(room.roomId)).toBeUndefined();
  });

  it('응답을 잃은 뒤 다른 사람에게 넘겨도 키를 잃지 않는다', async () => {
    const { phone, room, give, delivering, amy, bob } = await hostDevice();
    phone.loseNext('after');
    await expect(give(amy)).rejects.toThrow(ApiError);
    const key = phone.handovers.get(room.roomId)?.next?.hostKey;
    // 앞의 요청이 이미 적용돼 이번 것은 거절된다. 키는 살아 있다. 화면이 키부터 다시 확인하게 알린다.
    await expect(give(bob)).rejects.toMatchObject({ status: 403 });
    expect(await delivering()).toMatchObject({ handingOver: true, host: amy, key });
  });

  it('전달하기 전에는 다시 넘기거나 내가 맡을 수 있고, 앞서 만든 키는 막힌다', async () => {
    const { phone, room, give, delivering, me, amy, bob } = await hostDevice();
    await give(amy);
    const first = await delivering();
    // 다시 넘기는 응답을 잃었으면 화면의 링크가 옛것일 수 있어 끝내지 않는다.
    phone.loseNext('after');
    await expect(give(bob, first)).rejects.toThrow(ApiError);
    expect(await finishHandover(phone.deps, room.roomId)).toBe(false);
    const second = await delivering();
    expect(second).toMatchObject({ handingOver: true, host: bob });
    expect(second.key).not.toBe(first.key);
    await expect(
      phone.api.getRoom(room.roomId, { hostKey: first.key as string }),
    ).rejects.toMatchObject({ status: 401 });

    await give(me, second);
    const back = await delivering();
    expect(back).toMatchObject({ isHost: true, handingOver: false, host: me });
    expect(back.key).not.toBe(second.key);
    expect(phone.rooms.get(room.roomId)?.hostKey).toBe(back.key);
    expect(phone.handovers.get(room.roomId)).toBeUndefined();
  });

  it('내가 보낸 새 총무 링크를 이 기기에서 눌러도 전달하는 중 그대로다', async () => {
    const { phone, room, give, delivering, amy } = await hostDevice();
    await give(amy);
    const { key } = await delivering();
    phone.pending.put({ roomId: room.roomId, ...(key !== undefined && { hostKey: key }) });
    expect(await delivering()).toMatchObject({ handingOver: true, rejectedLink: false, key });
    expect(phone.rooms.get(room.roomId)?.hostKey).toBeUndefined();
    phone.pending.put({ roomId: room.roomId, hostKey: room.hostKey });
    expect(await delivering()).toMatchObject({ handingOver: true, rejectedLink: true, key });
  });

  it('새 총무가 링크를 다시 만들었으면 넘기기가 끝난 것으로 본다', async () => {
    const { phone, room, give, delivering, amy } = await hostDevice();
    await give(amy);
    const { key, view } = await delivering();
    await phone.api.reissueKeys(
      room.roomId,
      { hostKey: key as string },
      { opId: createToken(), version: view.room.version },
      { new_host_key: createToken() },
    );
    expect(await delivering()).toMatchObject({ isHost: false, handingOver: false });
    expect(phone.handovers.get(room.roomId)).toBeUndefined();
  });
});

describe('지출·송금·복사', () => {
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

  it('복사한 방은 계좌와 송금 없이 같은 정산을 낸다', async () => {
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
    const plan = buildClonePlan(source, { title: '복사', includeExpenses: true });
    await publishRoom(phone.api, phone.rooms, plan);
    const copy = await phone.api.getRoom(plan.roomId, { hostKey: plan.hostKey });
    expect(copy.members.map((member) => [member.name, member.is_host, member.bank])).toEqual(
      source.members.map((member) => [member.name, member.is_host, null]),
    );
    expect(copy.transfers).toEqual([]);
    expect(copy.settlement.balances.map((row) => row.net_krw)).toEqual(
      source.settlement.balances.map((row) => row.net_krw),
    );

    const empty = buildClonePlan(source, { title: '빈 복사', includeExpenses: false });
    expect(empty.expenses).toEqual([]);
    expect(empty.room.body.members).toHaveLength(3);
  });

  it('화면에서 만든 분할 결제가 저장·복사·수정을 거쳐도 그대로다', async () => {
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

    const plan = buildClonePlan(source, { title: '복사', includeExpenses: true });
    await publishRoom(phone.api, phone.rooms, plan);
    const copy = await phone.api.getRoom(plan.roomId, { hostKey: plan.hostKey });
    expect(copy.expenses[0]?.payers?.map((payer) => payer.amount_krw)).toEqual([6_000, 3_000]);
    expect(netsOf(copy)).toEqual([-3_000, 3_000, 0]);

    await send({}, 2);
    expect((await view()).expenses[0]).not.toHaveProperty('payers');
  });

  it('빠른 정산의 분할 결제를 공유 방으로 옮겨도 정산이 같다', async () => {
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
