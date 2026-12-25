/**
 * 새 방을 만들 때 먼저 채우는 설정. 이미 만든 방은 바꾸지 않는다.
 * 전달 메시지 화면의 처음 토글 상태(include*)도 함께 두며, 이 값은 이미 만든 방에도 바로 적용된다.
 * includePayInfo 는 빠른 정산의 '내 계좌번호 넣기'에도 쓴다.
 *
 * 로그인하지 않았으면 이 기기에만 둔다. 로그인하면 계정과 맞추고(account-sync.ts), 연결이 없어도 쓰도록
 * accountDefaults 에 따로 적어 둔다. 계정에 저장한 적이 없으면 이 기기의 설정을 그대로 쓴다.
 */
import type { RoundingMode, RoundingUnit, SyncedDefaults } from './api-types';
import { isRecord, STORAGE_KEYS } from './storage';
import type { JsonStorage } from './storage';
import { NAME_MAX, textProblem } from './text';

export interface RoomDefaults {
  readonly roundingUnit: RoundingUnit;
  readonly roundingMode: RoundingMode;
  /** 송금 횟수 줄이기. */
  readonly mergeTransfers: boolean;
  /** 참여자 지출 총무 승인. */
  readonly requireApproval: boolean;
  /** 새 방의 총무와 빠른 정산의 '나'에 먼저 넣는 이름. 빈 값이면 쓰지 않는다. */
  readonly myName: string;
  /** 전달 메시지의 '계좌번호 · 카카오페이 링크 넣기'와 빠른 정산의 '내 계좌번호 넣기'를 켠 채로 연다. */
  readonly includePayInfo: boolean;
  /** 전달 메시지의 '지출 항목 넣기'와 빠른 정산 표의 '지출 내역도 넣기'를 켠 채로 연다. 방 설정은 아니다. */
  readonly includeItems: boolean;
}

export const PLAIN_DEFAULTS: RoomDefaults = {
  roundingUnit: 1,
  roundingMode: 'nearest',
  mergeTransfers: false,
  requireApproval: false,
  myName: '',
  includePayInfo: false,
  includeItems: true,
};

const UNITS: readonly RoundingUnit[] = [1, 10, 100, 1000];
const MODES: readonly RoundingMode[] = ['nearest', 'floor', 'ceil'];

const usableName = (value: unknown): string =>
  typeof value === 'string' && textProblem(value, NAME_MAX) === null ? value.trim() : '';

/** 없거나 모르는 값은 처음 값으로 채운다. */
function parseRoomDefaults(value: unknown): RoomDefaults {
  if (!isRecord(value)) return PLAIN_DEFAULTS;
  return {
    roundingUnit: UNITS.find((unit) => unit === value.roundingUnit) ?? PLAIN_DEFAULTS.roundingUnit,
    roundingMode: MODES.find((mode) => mode === value.roundingMode) ?? PLAIN_DEFAULTS.roundingMode,
    mergeTransfers: value.mergeTransfers === true,
    requireApproval: value.requireApproval === true,
    myName: usableName(value.myName),
    includePayInfo: value.includePayInfo === true,
    // 이 항목이 생기기 전의 화면은 늘 켠 채로 열었다.
    includeItems: value.includeItems !== false,
  };
}

/** 지금 쓰는 설정. */
export const loadRoomDefaults = (storage: JsonStorage): RoomDefaults =>
  parseRoomDefaults(
    storage.read(STORAGE_KEYS.accountDefaults) ?? storage.read(STORAGE_KEYS.roomDefaults),
  );

/** 이 기기에 처음 값이 아닌 설정이 있는지. */
export const hasLocalDefaults = (storage: JsonStorage): boolean =>
  JSON.stringify(parseRoomDefaults(storage.read(STORAGE_KEYS.roomDefaults))) !==
  JSON.stringify(PLAIN_DEFAULTS);

export const toSyncedDefaults = (defaults: RoomDefaults): SyncedDefaults => ({
  rounding_unit: defaults.roundingUnit,
  rounding_mode: defaults.roundingMode,
  merge_transfers: defaults.mergeTransfers,
  require_approval: defaults.requireApproval,
  my_name: defaults.myName,
  include_pay_info: defaults.includePayInfo,
  include_items: defaults.includeItems,
});

export const fromSyncedDefaults = (synced: SyncedDefaults): RoomDefaults =>
  parseRoomDefaults({
    roundingUnit: synced.rounding_unit,
    roundingMode: synced.rounding_mode,
    mergeTransfers: synced.merge_transfers,
    requireApproval: synced.require_approval,
    myName: synced.my_name,
    includePayInfo: synced.include_pay_info,
    includeItems: synced.include_items,
  });

export const saveRoomDefaults = (storage: JsonStorage, defaults: RoomDefaults): void =>
  storage.write(STORAGE_KEYS.roomDefaults, defaults);
