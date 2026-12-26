import { describe, expect, it } from 'vitest';
import { hasLocalGrouping, loadGrouping } from '../group-preference';
import { createJsonStorage, STORAGE_KEYS } from '../storage';
import type { KeyValueStore } from '../storage';
import { memoryStore } from './memory';

const blocked = (): never => {
  throw new Error('blocked');
};
// 저장·계정 동기화는 account-sync.test.ts 가 확인한다.
describe('같은 금액 묶어 보기의 마지막 선택', () => {
  const read = (values: Record<string, string>) => {
    const backend = memoryStore();
    for (const [key, value] of Object.entries(values)) backend.setItem(key, value);
    const storage = createJsonStorage(backend);
    return [loadGrouping(storage), hasLocalGrouping(storage)];
  };

  it('저장한 적이 없으면 켜져 있고, 끈 값만 끈다', () => {
    expect(read({})).toEqual([true, false]);
    expect(read({ [STORAGE_KEYS.groupAmounts]: 'false' })).toEqual([false, true]);
    expect(read({ [STORAGE_KEYS.groupAmounts]: 'true' })).toEqual([true, false]);
  });

  it.each(['"false"', '0', 'null', '{깨진 값'])(
    '알 수 없는 저장값 %s 는 켜짐으로 본다',
    (saved) => {
      expect(read({ [STORAGE_KEYS.groupAmounts]: saved })).toEqual([true, false]);
    },
  );

  it('계정의 값이 있으면 이 기기의 값보다 먼저 쓴다', () => {
    const device = { [STORAGE_KEYS.groupAmounts]: 'false' };
    expect(read({ ...device, [STORAGE_KEYS.accountGroupAmounts]: 'true' })[0]).toBe(true);
    expect(read({ [STORAGE_KEYS.accountGroupAmounts]: 'false' })).toEqual([false, false]);
  });

  it.each<[string, KeyValueStore | null]>([
    ['저장소가 없으면', null],
    [
      '읽기와 쓰기가 모두 막히면',
      { getItem: blocked, setItem: blocked, removeItem: blocked, key: blocked, length: 0 },
    ],
    ['쓰기만 막히면', { ...memoryStore(), setItem: blocked }],
  ])('%s 예외 없이 켜짐으로 시작하고, 바꾼 값은 이 탭에만 남는다', (_, backend) => {
    const storage = createJsonStorage(backend);
    expect(loadGrouping(storage)).toBe(true);
    expect(() => storage.write(STORAGE_KEYS.groupAmounts, false)).not.toThrow();
    expect(loadGrouping(storage)).toBe(false);
  });
});
