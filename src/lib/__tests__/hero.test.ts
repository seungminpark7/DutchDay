import { describe, expect, it } from 'vitest';
import { groupByMe, heroOf } from '../hero';

const line = (fromId: string, toId: string, remainingKrw = 1000) => ({
  fromId,
  toId,
  remainingKrw,
});

describe('heroOf', () => {
  it('받을 사람에게는 몇 명에게 받으면 끝나는지 알려 준다', () => {
    expect(heroOf([line('b', 'a'), line('c', 'a')], 'a', 120_000)).toEqual({
      tone: 'receive',
      label: '내가 받을 돈',
      amountKrw: 120_000,
      summary: '2명에게 받으면 끝나요',
    });
  });

  it('보낼 사람, 확인만 남은 사람, 끝난 사람', () => {
    expect(heroOf([line('a', 'b')], 'a', -40_000)).toMatchObject({
      label: '내가 보낼 돈',
      amountKrw: 40_000,
      summary: '1명에게 보내면 끝나요',
    });
    expect(heroOf([line('a', 'b', 0)], 'a', -40_000).summary).toBe('총무의 확인을 기다리고 있어요');
    expect(heroOf([line('b', 'c')], 'a', 0)).toMatchObject({ label: '주고받을 돈이 없어요' });
    expect(heroOf([], 'a', 0, true).label).toBe('송금 완료');
  });

  it('총무에게 모으는 방식에서 받아 그대로 보내는 총무는 끝난 것으로 보이지 않는다', () => {
    expect(heroOf([line('b', 'a'), line('a', 'c')], 'a', 0)).toMatchObject({
      label: '받아서 그대로 보내면 돼요',
      summary: '1명에게 받고 1명에게 보내면 끝나요',
    });
  });
});

describe('groupByMe', () => {
  const lines = [line('b', 'a'), line('a', 'c'), line('b', 'c')];

  it('받을 돈, 보낼 돈, 친구끼리로 나눈다', () => {
    expect(
      groupByMe(lines, 'a', (item) => item).map((group) => [group.title, group.lines.length]),
    ).toEqual([
      ['받을 돈', 1],
      ['보낼 돈', 1],
      ['친구끼리', 1],
    ]);
  });

  it('내 이름을 모르면 나누지 않는다', () => {
    expect(groupByMe(lines, '', (item) => item)).toEqual([{ title: null, lines }]);
  });
});
