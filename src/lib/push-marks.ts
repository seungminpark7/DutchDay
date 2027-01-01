/**
 * 이 기기에서 승인 요청 알림을 켠 방의 표시. 브라우저의 구독은 방과 상관없이 하나뿐이라 따로 적는다.
 * 값은 켤 때의 총무 키와 구독 주소로 만든 해시다. 총무 링크를 다시 만들었거나 브라우저가 구독을 바꿨으면
 * 서버의 구독도 쓸 수 없는데, 그때 값이 달라져 꺼진 것으로 보인다. 키와 주소는 적지 않는다.
 */
import { isRecord, STORAGE_KEYS } from './storage';
import type { JsonStorage } from './storage';

export function createPushMarks(storage: JsonStorage) {
  const all = (): Record<string, unknown> => {
    const value = storage.read(STORAGE_KEYS.push);
    return isRecord(value) ? value : {};
  };
  return {
    has: (roomId: string): boolean => roomId in all(),
    matches: (roomId: string, mark: string): boolean => all()[roomId] === mark,
    put(roomId: string, mark: string): void {
      storage.write(STORAGE_KEYS.push, { ...all(), [roomId]: mark });
    },
    /** 이 방의 표시를 지우고, 남은 방이 있는지 돌려준다. */
    remove(roomId: string): boolean {
      const next = all();
      delete next[roomId];
      const left = Object.keys(next).length > 0;
      if (left) storage.write(STORAGE_KEYS.push, next);
      else storage.remove(STORAGE_KEYS.push);
      return left;
    },
    /**
     * 새 방을 만들 때 이 기기의 알림도 켤지. 기기마다 허용이 달라 계정과 맞추지 않는다. 로그인이 끝나면
     * account-sync.ts 가 지운다.
     */
    newRooms: (): boolean => storage.read(STORAGE_KEYS.pushNewRooms) === true,
    setNewRooms(on: boolean): void {
      if (on) storage.write(STORAGE_KEYS.pushNewRooms, true);
      else storage.remove(STORAGE_KEYS.pushNewRooms);
    },
  };
}

export type PushMarks = ReturnType<typeof createPushMarks>;
