import { describe, expect, it } from 'vitest';
import { emptyCreateForm, planRoomCreation } from '../create-form';
import { createDraft, planPromotion } from '../quick';
import { isPristine } from '../quick-setup';
import {
  fromSyncedDefaults,
  loadRoomDefaults,
  PLAIN_DEFAULTS,
  saveRoomDefaults,
  toSyncedDefaults,
} from '../room-defaults';
import type { RoomDefaults } from '../room-defaults';
import { createJsonStorage, STORAGE_KEYS } from '../storage';

const CUSTOM: RoomDefaults = {
  roundingUnit: 1000,
  roundingMode: 'ceil',
  mergeTransfers: true,
  requireApproval: true,
  myName: '지영',
  includePayInfo: true,
  includeItems: false,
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

  it('계좌 넣기는 처음에 꺼져 있고, 켠 값을 계정 형식으로 보내고 되살린다', () => {
    expect(PLAIN_DEFAULTS.includePayInfo).toBe(false);
    const synced = toSyncedDefaults(CUSTOM);
    expect(synced.include_pay_info).toBe(true);
    expect(fromSyncedDefaults(synced)).toEqual(CUSTOM);
    // 이 항목이 생기기 전에 저장한 계정과 기기의 값.
    const old: { include_pay_info?: boolean } & typeof synced = { ...synced };
    delete old.include_pay_info;
    expect(fromSyncedDefaults(old).includePayInfo).toBe(false);
    const storage = createJsonStorage(null);
    storage.write(STORAGE_KEYS.roomDefaults, { roundingUnit: 10, includePayInfo: 'true' });
    expect(loadRoomDefaults(storage).includePayInfo).toBe(false);
  });

  it('지출 항목 넣기는 처음에 켜져 있고, 끈 값만 끈다. 항목이 없는 예전 값은 켠 것이다', () => {
    expect(PLAIN_DEFAULTS.includeItems).toBe(true);
    const synced = toSyncedDefaults(CUSTOM);
    expect(synced.include_items).toBe(false);
    const old: { include_items?: boolean } & typeof synced = { ...synced };
    delete old.include_items;
    expect(fromSyncedDefaults(old).includeItems).toBe(true);
    const storage = createJsonStorage(null);
    storage.write(STORAGE_KEYS.roomDefaults, { roundingUnit: 10 });
    expect(loadRoomDefaults(storage).includeItems).toBe(true);
    saveRoomDefaults(storage, { ...PLAIN_DEFAULTS, includeItems: false });
    expect(loadRoomDefaults(storage).includeItems).toBe(false);
  });

  it('내 기본 이름은 쓸 수 있는 것만 읽고, 새 빠른 정산의 첫 사람에 넣는다', () => {
    const storage = createJsonStorage(null);
    for (const bad of ['   ', '가'.repeat(21), '000-0000-0000-00', 3]) {
      storage.write(STORAGE_KEYS.roomDefaults, { myName: bad });
      expect(loadRoomDefaults(storage).myName).toBe('');
    }
    expect(createDraft(CUSTOM).members[0]?.name).toBe('지영');
    expect(createDraft(PLAIN_DEFAULTS).members[0]?.name).toBe('나');
    expect(isPristine(createDraft(CUSTOM), '지영')).toBe(true);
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

  it('빠른 정산을 공유 방으로 저장할 때 지출 승인 설정을 담고, 계산 설정은 초안을 따른다', () => {
    const draft = createDraft(PLAIN_DEFAULTS);
    expect(planPromotion(draft, '제주', CUSTOM).room.body).toMatchObject({
      rounding_unit: 1,
      rounding_mode: 'nearest',
      transfer_mode: 'hub',
      require_expense_approval: true,
    });
    expect(planPromotion(draft, '제주', PLAIN_DEFAULTS).room.body.require_expense_approval).toBe(
      false,
    );
    expect(planPromotion(draft, '제주').room.body.require_expense_approval).toBe(false);
  });

  it('빠른 정산의 새 초안은 금액 맞춤 단위·방식과 송금 횟수 설정을 그대로 따른다', () => {
    expect(createDraft(CUSTOM)).toMatchObject({
      roundingUnit: 1000,
      roundingMode: 'ceil',
      mergeTransfers: true,
    });
    expect(createDraft()).toMatchObject({
      roundingUnit: 1,
      roundingMode: 'nearest',
      mergeTransfers: false,
    });
    expect(createDraft(CUSTOM)).not.toHaveProperty('settingsTouched');
    expect(planPromotion(createDraft(CUSTOM), '제주', CUSTOM).room.body).toMatchObject({
      rounding_unit: 1000,
      rounding_mode: 'ceil',
      transfer_mode: 'min',
    });
  });
});
