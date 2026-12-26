import { describe, expect, it, vi } from 'vitest';
import { createGroupPreference } from '../group-preference';
import { createJsonStorage, STORAGE_KEYS } from '../storage';
import type { KeyValueStore } from '../storage';
import { memoryStore } from './memory';

const blocked = (): never => {
  throw new Error('blocked');
};

describe('같은 금액 묶어 보기의 마지막 선택', () => {
  it('처음에는 켜져 있고, 바꾼 값을 저장해 다음에 연 화면이 이어받는다', () => {
    const backend = memoryStore();
    const first = createGroupPreference(createJsonStorage(backend));
    expect(first.get()).toBe(true);
    expect(backend.data.size).toBe(0);
    first.set(false);
    expect(backend.data.get(STORAGE_KEYS.groupAmounts)).toBe('false');
    // 새로고침.
    const next = createGroupPreference(createJsonStorage(backend));
    expect(next.get()).toBe(false);
    next.set(true);
    expect(first.get()).toBe(true);
  });

  it('바꾸면 보고 있는 화면에 알리고, 그만 들으면 알리지 않는다', () => {
    const preference = createGroupPreference(createJsonStorage(memoryStore()));
    const listener = vi.fn();
    const stop = preference.subscribe(listener);
    preference.set(false);
    stop();
    preference.set(true);
    expect(listener).toHaveBeenCalledOnce();
  });

  it.each(['"false"', '0', 'null', '{깨진 값'])(
    '알 수 없는 저장값 %s 는 켜짐으로 본다',
    (saved) => {
      const backend = memoryStore();
      backend.setItem(STORAGE_KEYS.groupAmounts, saved);
      expect(createGroupPreference(createJsonStorage(backend)).get()).toBe(true);
    },
  );

  it.each<[string, KeyValueStore | null]>([
    ['저장소가 없으면', null],
    [
      '읽기와 쓰기가 모두 막히면',
      { getItem: blocked, setItem: blocked, removeItem: blocked, key: blocked, length: 0 },
    ],
    ['쓰기만 막히면', { ...memoryStore(), setItem: blocked }],
  ])('%s 예외 없이 켜짐으로 시작하고, 바꾼 값은 이 탭에만 남는다', (_, backend) => {
    const preference = createGroupPreference(createJsonStorage(backend));
    expect(preference.get()).toBe(true);
    expect(() => preference.set(false)).not.toThrow();
    expect(preference.get()).toBe(false);
  });
});
