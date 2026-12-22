import { useRef, useState } from 'react';
import { ApiError } from '../../../lib/api';
import type { RoomKeys } from '../../../lib/api';
import type { RoomView } from '../../../lib/api-types';
import { writeMessage } from './useRoom';

/** 불러온 방 하나에 대해 화면들이 함께 쓰는 값. */
export interface RoomSession {
  readonly roomId: string;
  readonly view: RoomView;
  readonly keys: RoomKeys;
  readonly isHost: boolean;
  /** 내 멤버 ID. 고르지 않았으면 빈 값. */
  readonly me: string;
  readonly refresh: () => Promise<RoomView | undefined>;
  readonly reload: () => void;
}

/** 버튼 하나짜리 쓰기: 중복 실행을 막고, 끝나면(충돌 포함) 최신 상태를 다시 읽는다. */
export function useWrite({ refresh, reload }: RoomSession) {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (work: () => Promise<unknown>): Promise<boolean> => {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await work();
      await refresh();
      return true;
    } catch (caught) {
      setError(writeMessage(caught));
      if (caught instanceof ApiError) {
        if (caught.status === 409) await refresh();
        if (caught.status === 401 || caught.status === 403) reload();
      }
      return false;
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  return { busy, error, setError, run };
}
