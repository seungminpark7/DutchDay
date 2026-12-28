import { describe, expect, it } from 'vitest';
import {
  createRemovedRooms,
  daysLeft,
  MAX_REMOVED_ROOMS,
  mergeRemoved,
  REMOVED_ROOM_TTL_MS,
} from '../removed-rooms';
import type { RemovedRoom } from '../removed-rooms';
import { createJsonStorage, STORAGE_KEYS } from '../storage';
import { memoryStore, token } from './memory';

const room = (name: string, over: Partial<RemovedRoom> = {}): RemovedRoom => ({
  roomId: token(name),
  title: name,
  visitedAt: 1,
  inviteKey: token(`${name}-invite`),
  hostKey: token(`${name}-host`),
  removedAt: 1000,
  ...over,
});

function setup(now = 1000) {
  const clock = { now };
  const backend = memoryStore();
  const removed = createRemovedRooms(createJsonStorage(backend), () => clock.now);
  const titles = (): string[] => removed.list('local').map(({ title }) => title);
  return { clock, backend, removed, titles };
}

describe('지운 방 보관함의 저장', () => {
  it('키와 제목, 지운 시각을 그대로 두고 저장하지 않기로 한 값은 버린다', () => {
    const { removed, backend } = setup();
    removed.put('local', { ...room('jeju'), memo: 'x' } as RemovedRoom);
    expect(removed.list('local')).toEqual([room('jeju')]);
    expect(backend.dump()).not.toContain('memo');
    // 계정의 것과 섞이지 않는다.
    expect(removed.list('account')).toEqual([]);
  });

  it('30일이 지난 방은 읽을 때 기기에서도 지운다', () => {
    const { clock, removed, titles, backend } = setup();
    removed.put('local', room('old'));
    clock.now = 1000 + REMOVED_ROOM_TTL_MS - 1;
    removed.put('local', room('new', { removedAt: clock.now }));
    expect(titles()).toEqual(['new', 'old']);
    clock.now += 1;
    expect(titles()).toEqual(['new']);
    expect(backend.dump()).not.toContain(token('old-host'));
    clock.now += REMOVED_ROOM_TTL_MS;
    expect(titles()).toEqual([]);
    expect(backend.getItem(STORAGE_KEYS.removedRooms)).toBeNull();
  });

  it('30일이 지난 방은 저장할 때도 지운다', () => {
    const { clock, removed, backend } = setup();
    removed.put('local', room('old'));
    clock.now = 1000 + REMOVED_ROOM_TTL_MS;
    removed.put('local', room('new', { removedAt: clock.now }));
    expect(backend.dump()).not.toContain(token('old'));
  });

  it('30개를 넘으면 오래전에 지운 방부터 버린다', () => {
    const { removed, titles } = setup(10_000);
    for (let index = 0; index < MAX_REMOVED_ROOMS + 2; index += 1) {
      removed.put('local', room(`room${index}`, { removedAt: 1000 + index }));
    }
    expect(titles()).toHaveLength(MAX_REMOVED_ROOMS);
    expect(titles()[0]).toBe(`room${MAX_REMOVED_ROOMS + 1}`);
    expect(titles()).not.toContain('room0');
    expect(titles()).not.toContain('room1');
  });

  it('깨진 값은 읽지 않는다', () => {
    const { backend, removed } = setup();
    for (const text of [
      '{',
      '3',
      JSON.stringify([null, { roomId: 'x' }, { ...room('a'), removedAt: '1' }]),
    ]) {
      backend.setItem(STORAGE_KEYS.removedRooms, text);
      expect(removed.list('local')).toEqual([]);
    }
  });

  it('같은 방을 다시 지우면 새 값을 쓰되 잃은 총무 키를 채운다', () => {
    const first = room('jeju');
    const guest: RemovedRoom = {
      roomId: first.roomId,
      title: '새 이름',
      visitedAt: 5,
      inviteKey: token('new-invite'),
      removedAt: 2000,
    };
    for (const merged of [mergeRemoved(first, guest), mergeRemoved(guest, first)]) {
      expect(merged).toEqual({ ...guest, hostKey: first.hostKey });
    }
  });

  it('남은 날은 30일에서 시작해 마지막 날에 1일이다', () => {
    const day = REMOVED_ROOM_TTL_MS / 30;
    const left = (after: number): number => daysLeft({ removedAt: 0 }, after);
    expect([left(0), left(1), left(day), left(REMOVED_ROOM_TTL_MS - 1)]).toEqual([30, 30, 29, 1]);
    // 시계가 뒤로 간 기기에서도 30일을 넘겨 적지 않는다.
    expect(left(-day)).toBe(30);
  });
});
