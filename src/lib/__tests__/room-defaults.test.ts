import { describe, expect, it } from 'vitest';
import { emptyCreateForm, planRoomCreation } from '../create-form';
import { createDraft } from '../quick';
import { loadRoomDefaults, PLAIN_DEFAULTS, saveRoomDefaults } from '../room-defaults';
import type { RoomDefaults } from '../room-defaults';
import { createJsonStorage, STORAGE_KEYS } from '../storage';

const CUSTOM: RoomDefaults = {
  roundingUnit: 1000,
  roundingMode: 'ceil',
  mergeTransfers: true,
  requireApproval: true,
};
const FORM = { ...emptyCreateForm(), title: '제주', names: ['지영', '민수'] };

const plan = (form = FORM, defaults?: RoomDefaults) => {
  const result = planRoomCreation(form, defaults);
  if (!result.ok) throw new Error(result.message);
  return result.value;
};

describe('새 방 기본 설정', () => {
  it('저장한 값을 읽고, 없거나 모르는 값은 처음 값으로 채운다', () => {
    const storage = createJsonStorage(null);
    expect(loadRoomDefaults(storage)).toEqual(PLAIN_DEFAULTS);
    saveRoomDefaults(storage, CUSTOM);
    expect(loadRoomDefaults(storage)).toEqual(CUSTOM);
    storage.write(STORAGE_KEYS.roomDefaults, { roundingUnit: 5, mergeTransfers: true, extra: 1 });
    expect(loadRoomDefaults(storage)).toEqual({ ...PLAIN_DEFAULTS, mergeTransfers: true });
  });

  it('새 방 요청에 네 가지를 담고, 설정이 같을 때만 남은 요청을 다시 보낸다', () => {
    const first = plan(FORM, CUSTOM);
    expect(first.room.body).toMatchObject({
      rounding_unit: 1000,
      rounding_mode: 'ceil',
      transfer_mode: 'min',
      require_expense_approval: true,
    });
    expect(plan({ ...FORM, pending: first }, CUSTOM)).toBe(first);
    expect(plan({ ...FORM, pending: first })).not.toBe(first);
  });

  it('설정이 없던 예전 요청은 처음 값일 때 그대로 다시 보낸다', () => {
    const now = plan();
    const body = {
      room_id: now.roomId,
      title: now.room.body.title,
      mode: now.room.body.mode,
      members: now.room.body.members,
    };
    const old = { ...now, room: { ...now.room, body } };
    expect(plan({ ...FORM, pending: old })).toBe(old);
  });

  it('빠른 정산의 새 초안은 단위를 100원까지만 따르고 송금 횟수 설정을 쓴다', () => {
    expect(createDraft(CUSTOM)).toMatchObject({ roundingUnit: 100, mergeTransfers: true });
    expect(createDraft()).toMatchObject({ roundingUnit: 1, mergeTransfers: false });
  });
});
