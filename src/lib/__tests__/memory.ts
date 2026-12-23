import type { KeyValueStore } from '../storage';

export function memoryStore(): KeyValueStore & { dump(): string; data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    dump: () => [...data].map((entry) => entry.join('=')).join('\n'),
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
    key: (index) => [...data.keys()][index] ?? null,
    get length() {
      return data.size;
    },
  };
}

/** 테스트용 고정 토큰. 서버 규칙(22자 이상, 글자 8종 이상)을 지킨다. */
export const token = (label: string): string => `${label}-abcdefghijklmnopqrstuv`;

/** 원화로 낸 보통 지출의 Phase 2 필드. */
export const PLAIN_EXPENSE = {
  is_mine: false,
  paid_from_pool: false,
  approval_status: 'approved',
  currency: null,
  original_amount: null,
  original_minor_digits: null,
  fx_rate_snapshot: null,
  billed_krw_amount: null,
} as const;
