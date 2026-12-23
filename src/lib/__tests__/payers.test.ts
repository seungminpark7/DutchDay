import { describe, expect, it } from 'vitest';
import type { RoomMember } from '../api-types';
import {
  fullPayers,
  namedPayers,
  payerNames,
  restForLast,
  shortPayers,
  withPayers,
} from '../payers';
import type { PayerFields } from '../payers';

const start: PayerFields = { amount: '', payerId: 'a', payers: null, amountFromPayers: false };
const list = (...amounts: string[]) =>
  amounts.map((amount, index) => ({ id: 'abc'[index]!, amount }));

describe('분할 결제 입력', () => {
  it('총액이 비어 있으면 결제 금액의 합을 계속 따라간다', () => {
    const one = { ...start, ...withPayers(start, list('70,000', '')) };
    expect(one).toMatchObject({ amount: '70,000', amountFromPayers: true, payerId: 'a' });
    const two = { ...one, ...withPayers(one, list('70,000', '50,000')) };
    expect(two.amount).toBe('120,000');
    // 다 지우면 다시 비어 있는 상태가 된다.
    expect(withPayers(two, list('', ''))).toMatchObject({ amount: '', amountFromPayers: false });
  });

  it('총액을 직접 적었으면 건드리지 않는다', () => {
    const typed = { ...start, amount: '100,000' };
    expect(withPayers(typed, list('70,000'))).toEqual({ payers: list('70,000'), payerId: 'a' });
  });

  it('나머지는 마지막 사람의 칸에 적힌 값을 빼고 센다', () => {
    expect(restForLast(120_000, list('70,000', '1'))).toBe(50_000);
    expect(restForLast(120_000, list('120,000', ''))).toBeNull();
    expect(restForLast(120_000, list('130,000', ''))).toBeNull();
    expect(restForLast(120_000, [])).toBeNull();
  });
});

describe('결제자 이름 적기', () => {
  const members = ['지영', '민수', '수진'].map((name, index) => ({
    member_id: 'abc'[index],
    name,
    deleted_at: null,
  })) as unknown as RoomMember[];
  const payers = [
    { member_id: 'a', amount_krw: -70_000 },
    { member_id: 'b', amount_krw: -50_000 },
  ];

  it('짧게는 외 N명, 자세히는 모두의 금액을 부호 없이 적는다', () => {
    expect(payerNames({ payer_id: 'a', payers }, members)).toBe('지영 외 1명');
    expect(payerNames({ payer_id: 'b' }, members)).toBe('민수');
    expect(shortPayers(['지영', '민수', '수진'])).toBe('지영 외 2명');
    expect(namedPayers({}, members)).toBeNull();
    expect(fullPayers(namedPayers({ payers }, members) ?? [])).toBe(
      '지영 70,000원 · 민수 50,000원',
    );
  });
});
