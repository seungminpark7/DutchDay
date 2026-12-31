import { describe, expect, it } from 'vitest';
import { createRecentRooms, firstVisitLabels } from '../recent-rooms';
import { createJsonStorage, STORAGE_KEYS } from '../storage';
import { memoryStore, token } from './memory';

const at = (day: number, hour = 0, minute = 0): number =>
  new Date(2026, 11, day, hour, minute).getTime();
const labels = (...rooms: [title: string, firstVisitedAt: number][]): (string | undefined)[] => {
  const visits = firstVisitLabels(
    rooms.map(([title, firstVisitedAt], index) => ({
      roomId: String(index),
      title,
      firstVisitedAt,
    })),
  );
  return rooms.map((_, index) => visits.get(String(index)));
};

it('처음 연 날짜를 적고, 이름과 날짜가 모두 같은 방만 시각까지 적는다', () => {
  expect(
    labels(
      ['제주 여행', at(23, 16, 30)],
      ['제주 여행', at(23, 9, 5)],
      ['제주 여행', at(22, 16, 30)],
      ['송년회', at(23, 16, 30)],
    ),
  ).toEqual(['12월 23일 16:30', '12월 23일 09:05', '12월 22일', '12월 23일']);
});

it('처음 연 때를 모르면 날짜를 적지 않고, 다른 방의 표시에도 끼지 않는다', () => {
  expect(
    labels(['여행', 0], ['여행', NaN], ['여행', -1], ['여행', 9e15], ['여행', at(1, 8)]),
  ).toEqual([undefined, undefined, undefined, undefined, '12월 1일']);
});

describe('목록에 적는 날짜', () => {
  const [A, B] = [token('room-a'), token('room-b')];
  const open = (stored?: unknown[]) => {
    const storage = createJsonStorage(memoryStore());
    if (stored) storage.write(STORAGE_KEYS.rooms, stored);
    const clock = { now: at(1, 9) };
    const rooms = createRecentRooms(storage, () => clock.now);
    return { rooms, clock, storage, label: (id: string) => firstVisitLabels(rooms.list()).get(id) };
  };

  it('다시 열면 순서만 바뀌고 날짜는 처음 연 날 그대로다', () => {
    const { rooms, clock, label } = open();
    rooms.remember({ roomId: A, title: '제주 여행' });
    clock.now = at(5);
    rooms.remember({ roomId: B, title: '송년회' });
    clock.now = at(20);
    rooms.remember({ roomId: A, title: '제주 여행' });
    clock.now = at(23);
    rooms.remember({ roomId: A, title: '제주 여행' });
    expect(rooms.list().map((room) => room.roomId)).toEqual([A, B]);
    expect(rooms.get(A)).toMatchObject({ visitedAt: at(23), firstVisitedAt: at(1, 9) });
    expect([label(A), label(B)]).toEqual(['12월 1일', '12월 5일']);
  });

  it('처음 연 때가 없던 옛 기록은 남아 있던 날짜로 정하고, 그 뒤로는 바꾸지 않는다', () => {
    const { rooms, clock, label } = open([{ roomId: A, title: '제주 여행', visitedAt: at(10) }]);
    expect(label(A)).toBe('12월 10일');
    clock.now = at(20);
    rooms.remember({ roomId: A });
    expect(label(A)).toBe('12월 10일');
  });

  it('방문 시각도 모르던 기록은 날짜 없이 두었다가 다음에 연 날로 정한다', () => {
    const { rooms, clock, label } = open([{ roomId: A, title: '제주 여행' }]);
    expect(label(A)).toBeUndefined();
    clock.now = at(20);
    rooms.remember({ roomId: A });
    clock.now = at(25);
    rooms.remember({ roomId: A });
    expect(label(A)).toBe('12월 20일');
  });

  it('처음 연 때가 마지막 방문보다 늦거나 깨졌으면 이른 쪽을 쓴다', () => {
    const { label } = open([
      { roomId: A, title: '가', visitedAt: at(3), firstVisitedAt: at(8) },
      { roomId: B, title: '나', visitedAt: at(4), firstVisitedAt: 'x' },
    ]);
    expect([label(A), label(B)]).toEqual(['12월 3일', '12월 4일']);
  });
});
