import { describe, expect, it } from 'vitest';
import {
  createRemovedRooms,
  daysLeft,
  keepRemoved,
  lossWarning,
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
    expect(removed.list('local')).toEqual([room('jeju', { firstVisitedAt: 1 })]);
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

  it('30개를 넘으면 총무 키가 없는 방부터 버리고, 남은 것은 최근에 지운 순서다', () => {
    const { removed, titles } = setup(10_000);
    // 총무 방이 가장 오래됐다.
    for (let index = 0; index < MAX_REMOVED_ROOMS; index += 1) {
      const host = index < 3;
      removed.put('local', {
        ...room(`room${index}`, { removedAt: 1000 + index }),
        ...(!host && { hostKey: undefined }),
      });
    }
    removed.put('local', room('new1', { removedAt: 2001 }));
    removed.put('local', room('new2', { removedAt: 2002 }));
    expect(titles()).toHaveLength(MAX_REMOVED_ROOMS);
    expect(titles().slice(0, 3)).toEqual(['new2', 'new1', `room${MAX_REMOVED_ROOMS - 1}`]);
    expect(titles().slice(-4)).toEqual(['room5', 'room2', 'room1', 'room0']);
  });

  it('총무 키가 있어도 기간이 지나면 버린다', () => {
    const items = [
      { removedAt: 0, isHost: true },
      { removedAt: 5, isHost: false },
    ];
    expect(keepRemoved(items, (item) => item, REMOVED_ROOM_TTL_MS)).toEqual([items[1]]);
  });

  it('넘쳐서 버려질 방은 실제로 넣었을 때 사라지는 방과 같고, 셈하는 것만으로는 바뀌지 않는다', () => {
    const { removed } = setup(10_000);
    for (let index = 0; index < 29; index += 1) {
      removed.put('local', {
        ...room(`old${index}`, { removedAt: 1000 + index }),
        ...(index % 2 === 0 && { hostKey: undefined }),
      });
    }
    const before = removed.list('local');
    // 이미 보관함에 있는 방을 다시 지우면 자리를 더 쓰지 않는다.
    const next = [
      room('new0', { removedAt: 2000 }),
      room('new1', { removedAt: 2000, hostKey: undefined }),
      room('old3', { removedAt: 2000 }),
    ];
    const lost = removed.overflow('local', next).map(({ title }) => title);
    expect(removed.list('local')).toEqual(before);
    for (const item of next) removed.put('local', item);
    const after = new Set(removed.list('local').map(({ title }) => title));
    const all = [...before, ...next].map(({ title }) => title);
    expect(lost).toEqual([...new Set(all)].filter((title) => !after.has(title)));
    expect(lost).toEqual(['old0']);
  });

  it('경고: 영구 삭제될 방의 수와, 총무 방이 있으면 총무 링크를 알린다', () => {
    const guest = { ...room('guest'), hostKey: undefined };
    expect(lossWarning({ kept: [], removing: [] })).toBeNull();
    expect(lossWarning({ kept: [guest], removing: [] })).toBe(
      '보관함이 30개를 넘어 보관 중이던 방 1개가 바로 영구 삭제돼요. 다시 들어오려면 초대 링크가 필요해요.',
    );
    expect(lossWarning({ kept: [room('host'), guest], removing: [guest] })).toBe(
      '보관함이 30개를 넘어 보관 중이던 방 2개와 지금 지우는 방 1개가 바로 영구 삭제돼요. 그중 1개는 총무 방이라, 총무 링크를 따로 보관하지 않았다면 총무 권한을 되찾을 수 없어요.',
    );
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
