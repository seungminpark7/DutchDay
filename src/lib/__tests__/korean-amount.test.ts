import { describe, expect, it } from 'vitest';
import { MAX_AMOUNT_KRW } from '../amount';
import { koreanWon } from '../korean-amount';
import { perPersonLabel } from '../per-person';

describe('koreanWon', () => {
  it.each([
    [1, '1원'],
    [100, '1백원'],
    [1_000, '1천원'],
    [12_500, '1만 2천 5백원'],
    [45_000, '4만 5천원'],
    [200_000, '20만원'],
    [12_345, '1만 2천 3백 45원'],
    [10_000_000, '1천만원'],
    [100_000_000, '1억원'],
    [100_000_005, '1억 5원'],
    [123_450_000, '1억 2천 3백 45만원'],
    [MAX_AMOUNT_KRW, '1조원'],
  ])('%i → %s', (amount, label) => {
    expect(koreanWon(amount)).toBe(label);
  });

  it('0, 음수, 정수가 아닌 값은 읽지 않는다', () => {
    expect([0, -1, 1.5, Number.NaN].map(koreanWon)).toEqual(['', '', '', '']);
  });
});

describe('perPersonLabel', () => {
  it('똑같이 나뉘면 한 금액, 1원이 남으면 더 내는 사람 수를 덧붙인다', () => {
    expect(perPersonLabel([2500, 2500, 2500, 2500])).toBe('4명이 1인당 2,500원');
    expect(perPersonLabel([3334, 3333, 3333])).toBe('3명이 1인당 3,333원 (1명은 3,334원)');
  });

  it('사람마다 크게 다르거나 나눌 것이 없으면 말하지 않는다', () => {
    expect(perPersonLabel([])).toBeNull();
    expect(perPersonLabel([0, 0])).toBeNull();
    expect(perPersonLabel([5000, 1000])).toBeNull();
  });
});
