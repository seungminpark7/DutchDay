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
  /** 총무를 넘겼고, 새 총무 링크를 아직 전달하지 않았다. */
  readonly handingOver: boolean;
  /** 내 멤버 ID. 고르지 않았으면 빈 값. */
  readonly me: string;
  /** 고르지 않아 방장 본인으로 보던 '나'를 지금 사람으로 정해 둔다. 총무를 넘겨도 '나'는 그대로다. */
  readonly keepMe: () => void;
  readonly refresh: () => Promise<RoomView | undefined>;
  readonly reload: () => Promise<void>;
}

/**
 * 그 사람의 송금을 적을 수 있는지. 참여자는 내 것만, 총무는 모두.
 * 참여자들은 초대키 하나를 함께 쓰므로 서버는 누구인지 모른다. 잘못 누르지 않게 하는 화면의 규칙이다.
 */
export const canSend = ({ isHost, me }: RoomSession, from: string): boolean =>
  isHost || (me !== '' && from === me);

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
        // 고칠 수 없는 지출은 링크가 틀린 것이 아니라 그사이에 승인된 것이다.
        const changed = caught.status === 409 || caught.code === 'EXPENSE_NOT_EDITABLE';
        if (changed) await refresh();
        else if (caught.status === 401 || caught.status === 403) await reload();
      }
      return false;
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  return { busy, error, setError, run };
}
