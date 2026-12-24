/**
 * 새 방을 만들 때 먼저 채우는 설정. 이 기기에만 둔다. 계정 동기화 API 는 정해진 항목만 받으므로
 * 계정에는 보내지 않는다. 이미 만든 방은 바꾸지 않는다.
 */
import type { RoundingMode, RoundingUnit } from './api-types';
import { isRecord, STORAGE_KEYS } from './storage';
import type { JsonStorage } from './storage';

export interface RoomDefaults {
  readonly roundingUnit: RoundingUnit;
  readonly roundingMode: RoundingMode;
  /** 송금 횟수 줄이기. */
  readonly mergeTransfers: boolean;
  /** 참여자 지출 총무 승인. */
  readonly requireApproval: boolean;
}

export const PLAIN_DEFAULTS: RoomDefaults = {
  roundingUnit: 1,
  roundingMode: 'nearest',
  mergeTransfers: false,
  requireApproval: false,
};

const UNITS: readonly RoundingUnit[] = [1, 10, 100, 1000];
const MODES: readonly RoundingMode[] = ['nearest', 'floor', 'ceil'];

/** 없거나 모르는 값은 처음 값으로 채운다. */
export function loadRoomDefaults(storage: JsonStorage): RoomDefaults {
  const value = storage.read(STORAGE_KEYS.roomDefaults);
  if (!isRecord(value)) return PLAIN_DEFAULTS;
  return {
    roundingUnit: UNITS.find((unit) => unit === value.roundingUnit) ?? PLAIN_DEFAULTS.roundingUnit,
    roundingMode: MODES.find((mode) => mode === value.roundingMode) ?? PLAIN_DEFAULTS.roundingMode,
    mergeTransfers: value.mergeTransfers === true,
    requireApproval: value.requireApproval === true,
  };
}

export const saveRoomDefaults = (storage: JsonStorage, defaults: RoomDefaults): void =>
  storage.write(STORAGE_KEYS.roomDefaults, defaults);
