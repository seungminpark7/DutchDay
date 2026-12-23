import { describe, expect, it } from 'vitest';
import { FX_MINOR_DIGITS } from '../../core/calc';
import type { RoomExpense } from '../api-types';
import {
  CURRENCIES,
  foreignLabel,
  foreignToKrw,
  formatForeign,
  formatRate,
  lastRate,
  parseForeign,
  parseRate,
  quoteLabel,
  rateHint,
} from '../currency';

describe('외화 입력', () => {
  it('엔진이 지원하는 통화를 모두, 한 번씩 보여 준다', () => {
    expect(CURRENCIES.map((item) => item.code).sort()).toEqual(Object.keys(FX_MINOR_DIGITS).sort());
    expect(CURRENCIES.map((item) => item.code)).toEqual(
      expect.arrayContaining(['JPY', 'USD', 'EUR', 'VND', 'THB']),
    );
  });

  it.each([
    ['1,234', 'JPY', 1234],
    ['12.34', 'USD', 1234],
    ['12.3', 'USD', 1230],
    ['12.', 'EUR', 1200],
    ['0.01', 'THB', 1],
    ['12.5', 'JPY', null],
    ['12.345', 'USD', null],
    ['0', 'USD', null],
    ['-5', 'USD', null],
    ['1e3', 'USD', null],
    ['', 'USD', null],
    ['99999999999999', 'JPY', null],
  ] as const)('%s %s → %s', (text, currency, expected) => {
    expect(parseForeign(text, currency)).toBe(expected);
  });

  it.each([
    ['912.34', 'JPY', 9_123_400],
    ['5.4321', 'VND', 54_321],
    ['1,385.123456', 'USD', 1_385_123_456],
    ['0.1', 'USD', 100_000],
    ['5.43215', 'VND', null],
    ['1000001', 'USD', null],
  ] as const)('환율 %s %s 를 오차 없이 정수로 읽는다', (text, currency, expected) => {
    expect(parseRate(text, currency)).toBe(expected);
  });

  it('읽은 값을 다시 글자로 바꾸면 같은 값으로 읽힌다', () => {
    for (const { code } of CURRENCIES) {
      for (const value of [1, 99, 100, 12_345, 1_385_123_456]) {
        expect(parseForeign(formatForeign(value, code), code), code).toBe(value);
        expect(parseRate(formatRate(value, code), code), code).toBe(value);
      }
    }
    expect(formatRate(9_123_400, 'JPY')).toBe('912.34');
    expect(formatRate(1_000_000_000, 'USD')).toBe('1,000');
    expect([quoteLabel('JPY'), quoteLabel('USD')]).toEqual(['100 JPY', '1 USD']);
  });

  it('환산은 엔진과 같고, 범위를 벗어나면 null', () => {
    expect(foreignToKrw(10_000, 'JPY', 9_123_400)).toBe(91_234);
    expect(foreignToKrw(1, 'USD', 1)).toBeNull();
    expect(foreignToKrw(1_000_000_000_000, 'JPY', 1_000_000_000_000)).toBeNull();
  });

  it('그 통화에 마지막으로 쓴 환율을 찾는다', () => {
    const at = (created_at: number, currency: string, fx_rate_snapshot: number): RoomExpense =>
      ({ created_at, currency, fx_rate_snapshot, original_amount: -1234 }) as RoomExpense;
    const list = [at(3, 'JPY', 9_000_000), at(5, 'JPY', 9_100_000), at(9, 'USD', 1_400_000_000)];
    expect(lastRate(list, 'JPY')).toBe('910');
    expect(lastRate(list, 'EUR')).toBe('');
    expect(foreignLabel(at(1, 'USD', 1))).toBe('12.34 USD');
  });
});

describe('환율 오입력 안내', () => {
  it('100엔 칸에 1엔 환율을 적으면 알려 준다', () => {
    expect(rateHint('9.25', 'JPY')).toBe('100엔 기준 환율이에요. 예: 925');
    expect(rateHint('99.99', 'JPY')).not.toBeNull();
    for (const text of ['100', '925', '1,012.5', '', 'abc']) {
      expect(rateHint(text, 'JPY')).toBeNull();
    }
  });

  it('100동은 5원대가 정상이므로 엔과 다른 기준을 쓴다', () => {
    expect(rateHint('5.5', 'VND')).toBeNull();
    expect(rateHint('0.055', 'VND')).toBe('100동 기준 환율이에요. 예: 5.5');
  });

  it('1 단위 통화에는 안내하지 않는다', () => {
    expect(rateHint('45', 'THB')).toBeNull();
    expect(rateHint('1', 'USD')).toBeNull();
  });
});
