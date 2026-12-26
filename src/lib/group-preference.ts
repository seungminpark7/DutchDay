/**
 * '같은 금액 묶어 보기'의 마지막 선택. 단톡방 메시지와 정산표 이미지가, 방과 빠른 정산이 함께 쓴다.
 * 이 기기에만 둔다. 저장소를 못 쓰면 이 탭의 메모리에만 남는다(storage.ts).
 */
import { STORAGE_KEYS } from './storage';
import type { JsonStorage } from './storage';

export function createGroupPreference(storage: JsonStorage) {
  const listeners = new Set<() => void>();
  return {
    /** 바꾼 적이 없거나 읽지 못하면 켠다. */
    get: (): boolean => storage.read(STORAGE_KEYS.groupAmounts) !== false,
    set: (grouped: boolean): void => {
      storage.write(STORAGE_KEYS.groupAmounts, grouped);
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
