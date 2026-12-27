import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api';
import type { ApiClient } from '../../lib/api';
import type { WriteResult } from '../../lib/api-types';
import { addMember, emptyForm, submitExpense } from '../../lib/quick';
import { createRecentRooms } from '../../lib/recent-rooms';
import { PLAIN_DEFAULTS } from '../../lib/room-defaults';
import { createJsonStorage, STORAGE_KEYS } from '../../lib/storage';
import { memoryStore } from '../../lib/__tests__/memory';
import { createQuickStore } from '../stores/quickStore';

const ok = (): Promise<WriteResult> => Promise.resolve({} as WriteResult);

function setup(backend = memoryStore()) {
  const api = {
    createRoom: vi.fn<ApiClient['createRoom']>(ok),
    createExpense: vi.fn<ApiClient['createExpense']>(ok),
  };
  const storage = createJsonStorage(backend);
  const rooms = createRecentRooms(storage);
  const store = createQuickStore({ storage, rooms, api });
  return { api, store, rooms, backend };
}

const CUSTOM = {
  ...PLAIN_DEFAULTS,
  roundingUnit: 1000,
  roundingMode: 'floor',
  mergeTransfers: true,
  myName: '지영',
} as const;
const CUSTOM_CALC = { roundingUnit: 1000, roundingMode: 'floor', mergeTransfers: true } as const;
const PLAIN_CALC = { roundingUnit: 1, roundingMode: 'nearest', mergeTransfers: false } as const;

const saveDefaults = (backend: ReturnType<typeof memoryStore>) =>
  createJsonStorage(backend).write(STORAGE_KEYS.roomDefaults, CUSTOM);

function addExpense(store: ReturnType<typeof setup>['store']): void {
  store
    .getState()
    .attempt((draft) =>
      submitExpense({ ...draft, form: { ...emptyForm(), amount: '10,000' } }, '2026-12-22'),
    );
}

describe('빠른 정산 스토어', () => {
  it('두 번 눌러도 요청은 한 번이고, 끝나면 새 계산으로 바꾼다', async () => {
    const { api, store, rooms } = setup();
    addExpense(store);
    const { roomId } = store.getState().draft;
    const [first, second] = await Promise.all([
      store.getState().publish('송년회'),
      store.getState().publish('송년회'),
    ]);
    expect(first).toEqual({ ok: true, value: roomId });
    expect(second).toEqual(first);
    expect(api.createRoom).toHaveBeenCalledTimes(1);
    expect(api.createExpense).toHaveBeenCalledTimes(1);
    expect(store.getState().draft.expenses).toEqual([]);
    expect(store.getState().draft.roomId).not.toBe(roomId);
    expect(rooms.get(roomId)?.title).toBe('송년회');
  });

  it('실패하면 편집을 막고, 새로 연 뒤에도 같은 op_id 로 이어서 보낸다', async () => {
    const failed = setup();
    failed.api.createExpense.mockRejectedValueOnce(new ApiError(0, 'NETWORK', '연결 실패'));
    addExpense(failed.store);
    expect(await failed.store.getState().publish('송년회')).toEqual({
      ok: false,
      message: '연결 실패',
    });
    const { pending } = failed.store.getState().draft;
    expect(pending?.done).toBe(1);
    failed.store.getState().update((draft) => ({ ...draft, expenses: [] }));
    expect(failed.store.getState().draft.expenses).toHaveLength(1);

    const reopened = setup(failed.backend);
    expect((await reopened.store.getState().publish('다른 이름')).ok).toBe(true);
    expect(reopened.api.createRoom).not.toHaveBeenCalled();
    expect(reopened.api.createExpense.mock.calls[0]).toEqual(
      failed.api.createExpense.mock.calls[0],
    );
  });

  it('지출이 없어도 지금 참여자와 방 이름으로 방을 만든다', async () => {
    const { api, store, rooms } = setup();
    store.getState().attempt((draft) => addMember(draft, '지영'));
    const { roomId } = store.getState().draft;
    expect(await store.getState().publish('송년회')).toEqual({ ok: true, value: roomId });
    expect(api.createRoom.mock.calls[0]?.[2]).toMatchObject({
      room_id: roomId,
      title: '송년회',
      mode: 'quick',
      members: [{ name: '나' }, { name: '지영' }],
    });
    expect(api.createExpense).not.toHaveBeenCalled();
    expect(rooms.get(roomId)?.title).toBe('송년회');
  });

  it.each(['roomDefaults', 'accountDefaults'] as const)(
    '%s 의 지출 승인 설정을 켜 두면 공유 방에도 켠다',
    async (key) => {
      const backend = memoryStore();
      createJsonStorage(backend).write(STORAGE_KEYS[key], {
        ...PLAIN_DEFAULTS,
        requireApproval: true,
      });
      const { api, store } = setup(backend);
      expect((await store.getState().publish('송년회')).ok).toBe(true);
      expect(api.createRoom.mock.calls[0]?.[2]).toMatchObject({ require_expense_approval: true });
    },
  );

  it('기본 설정을 바꾸면 진행 중인 초안의 계산 방식도 따르고 이름은 두고, 그대로 저장한다', async () => {
    const backend = memoryStore();
    const { api, store } = setup(backend);
    addExpense(store);
    saveDefaults(backend);
    store.getState().applyDefaults('나');
    expect(store.getState().draft).toMatchObject(CUSTOM_CALC);
    expect(store.getState().draft.members[0]?.name).toBe('나');
    expect((await store.getState().publish('송년회')).ok).toBe(true);
    expect(api.createRoom.mock.calls[0]?.[2]).toMatchObject({
      rounding_unit: 1000,
      rounding_mode: 'floor',
      transfer_mode: 'min',
    });
  });

  it('빈 초안은 계산 방식과 내 기본 이름을 함께 따른다', () => {
    const backend = memoryStore();
    const { store } = setup(backend);
    saveDefaults(backend);
    store.getState().applyDefaults('나');
    expect(store.getState().draft).toMatchObject(CUSTOM_CALC);
    expect(store.getState().draft.members[0]?.name).toBe('지영');
  });

  it('계산 방식을 직접 바꾼 초안은 기본 설정이 덮지 않는다. 다시 열어도 같다', () => {
    const backend = memoryStore();
    const { store } = setup(backend);
    store
      .getState()
      .update((draft) => ({ ...draft, roundingUnit: 100, settingsTouched: true as const }));
    addExpense(store);
    saveDefaults(backend);
    store.getState().applyDefaults('나');
    const chosen = { ...PLAIN_CALC, roundingUnit: 100 };
    expect(store.getState().draft).toMatchObject(chosen);
    expect(setup(backend).store.getState().draft).toMatchObject(chosen);
    // 새로 시작하면 다시 기본 설정을 따른다.
    store.getState().reset();
    expect(store.getState().draft).toMatchObject(CUSTOM_CALC);
    expect(store.getState().draft.settingsTouched).toBeUndefined();
  });

  it('다시 열 때 손대지 않은 진행 중 초안에는 지금의 기본 설정을 쓴다', () => {
    const backend = memoryStore();
    addExpense(setup(backend).store);
    saveDefaults(backend);
    const { draft } = setup(backend).store.getState();
    expect(draft).toMatchObject(CUSTOM_CALC);
    expect(draft.members[0]?.name).toBe('나');
    expect(draft.expenses).toHaveLength(1);
  });

  it('저장을 시작한 초안은 기본 설정이 바뀌어도 그대로다', async () => {
    const backend = memoryStore();
    const failed = setup(backend);
    failed.api.createExpense.mockRejectedValueOnce(new ApiError(0, 'NETWORK', '연결 실패'));
    addExpense(failed.store);
    await failed.store.getState().publish('송년회');
    const before = failed.store.getState().draft;
    saveDefaults(backend);
    failed.store.getState().applyDefaults('나');
    expect(failed.store.getState().draft).toBe(before);
    expect(setup(backend).store.getState().draft).toMatchObject(PLAIN_CALC);
  });

  it('방 이름에 계좌번호 꼴이 있으면 보내지 않는다', async () => {
    const { api, store } = setup();
    expect((await store.getState().publish('000-000000-000')).ok).toBe(false);
    expect(api.createRoom).not.toHaveBeenCalled();
  });
});
