import { describe, expect, it } from 'vitest';
import { sortByPaidAt } from '../paid-order';

const order = (...times: (string | null | undefined)[]): (string | null | undefined)[] =>
  sortByPaidAt(times.map((paid_at) => ({ paid_at }))).map(({ paid_at }) => paid_at);
/** 이름으로 순서를 본다. */
const names = (...rows: [string, string | null][]): string =>
  sortByPaidAt(rows.map(([name, paid_at]) => ({ name, paid_at })))
    .map(({ name }) => name)
    .join('');

describe('결제한 순서로 놓기', () => {
  it('날짜와 시각을 알면 날짜부터 견준다', () => {
    expect(order('2026-12-21 00:30', '2026-12-20 23:20', '2026-12-20 19:05')).toEqual([
      '2026-12-20 19:05',
      '2026-12-20 23:20',
      '2026-12-21 00:30',
    ]);
    expect(order('2027-01-01 09:00', '2026-12-31 20:00')).toEqual([
      '2026-12-31 20:00',
      '2027-01-01 09:00',
    ]);
  });

  it('시각만 알면 시각으로 견준다', () => {
    expect(order('23:10', '21:20', '19:05')).toEqual(['19:05', '21:20', '23:10']);
  });

  it('저녁과 새벽이 함께 있으면 새벽을 뒤로 보낸다', () => {
    expect(order('00:30', '23:20', '18:00', '05:59')).toEqual(['18:00', '23:20', '00:30', '05:59']);
    // 저녁이 없으면 자정을 넘긴 것이 아니다.
    expect(order('12:00', '00:30')).toEqual(['00:30', '12:00']);
    expect(order('19:00', '06:00')).toEqual(['06:00', '19:00']);
  });

  it('시각만 아는 건은 날짜를 아는 건과 같은 저녁으로 본다', () => {
    expect(order('00:30', '2026-12-20 23:20', '19:05')).toEqual([
      '19:05',
      '2026-12-20 23:20',
      '00:30',
    ]);
    expect(order('2026-12-21 00:30', '23:20')).toEqual(['23:20', '2026-12-21 00:30']);
  });

  it('시각을 모르는 건은 제자리에 두고, 같은 시각은 원래 순서를 지킨다', () => {
    expect(names(['A', '23:10'], ['B', null], ['C', '19:05'], ['D', null], ['E', '21:00'])).toBe(
      'CBEDA',
    );
    expect(names(['A', '20:00'], ['B', '19:00'], ['C', '20:00'], ['D', '19:00'])).toBe('BDAC');
  });

  it('아는 시각이 둘보다 적거나 형식이 다르면 그대로 둔다', () => {
    expect(order()).toEqual([]);
    expect(order('23:10', null, undefined)).toEqual(['23:10', null, undefined]);
    expect(order('23:10', '25:00', '9시', '2026-13-40 10:00')).toEqual([
      '23:10',
      '25:00',
      '9시',
      '2026-13-40 10:00',
    ]);
  });
});
