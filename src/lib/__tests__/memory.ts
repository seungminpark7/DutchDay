import type { KeyValueStore } from '../storage';

export function memoryStore(): KeyValueStore & { dump(): string; data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    dump: () => [...data].map((entry) => entry.join('=')).join('\n'),
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
  };
}

/** 테스트용 고정 토큰. 서버 규칙(22자 이상, 글자 8종 이상)을 지킨다. */
export const token = (label: string): string => `${label}-abcdefghijklmnopqrstuv`;
