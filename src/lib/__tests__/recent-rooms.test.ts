import { expect, it } from 'vitest';
import { visitLabels } from '../recent-rooms';

const at = (day: number, hour = 0, minute = 0): number =>
  new Date(2026, 11, day, hour, minute).getTime();
const labels = (...rooms: [title: string, visitedAt: number][]): (string | undefined)[] => {
  const visits = visitLabels(
    rooms.map(([title, visitedAt], index) => ({ roomId: String(index), title, visitedAt })),
  );
  return rooms.map((_, index) => visits.get(String(index)));
};

it('방문 날짜를 적고, 이름과 날짜가 모두 같은 방만 시각까지 적는다', () => {
  expect(
    labels(
      ['제주 여행', at(23, 16, 30)],
      ['제주 여행', at(23, 9, 5)],
      ['제주 여행', at(22, 16, 30)],
      ['송년회', at(23, 16, 30)],
    ),
  ).toEqual(['12월 23일 16:30', '12월 23일 09:05', '12월 22일', '12월 23일']);
});

it('방문 시각을 모르면 날짜를 적지 않고, 다른 방의 표시에도 끼지 않는다', () => {
  expect(
    labels(['여행', 0], ['여행', NaN], ['여행', -1], ['여행', 9e15], ['여행', at(1, 8)]),
  ).toEqual([undefined, undefined, undefined, undefined, '12월 1일']);
});
