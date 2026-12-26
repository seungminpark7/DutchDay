/** 전체 계좌번호가 담긴 응답. 켠 동안에만 받아 이 컴포넌트의 메모리에만 둔다. */
import { useEffect, useState } from 'react';
import type { RoomKeys } from '../../../lib/api';
import type { RoomSession } from './session';
import { writeMessage } from './useRoom';

/** load 는 컴포넌트 밖에 둔 함수여야 한다. 그릴 때마다 바뀌면 계속 다시 받는다. */
export function useOriginals<T extends { readonly revision: number }>(
  { roomId, view, keys, refresh }: RoomSession,
  enabled: boolean,
  load: (roomId: string, keys: RoomKeys) => Promise<T>,
) {
  const [loaded, setLoaded] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const { inviteKey, hostKey } = keys;
  const { revision } = view.room;

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    load(roomId, { inviteKey, hostKey }).then(
      (next) => {
        if (cancelled) return;
        setError(null);
        setLoaded(next);
        // 그 사이 방이 바뀌었으면 화면도 맞춘다.
        if (next.revision > revision) void refresh();
      },
      (caught: unknown) => {
        if (!cancelled) setError(writeMessage(caught));
      },
    );
    return () => {
      cancelled = true;
      // 끄거나 방이 바뀌면 받아 둔 계좌를 버린다.
      setLoaded(null);
      setError(null);
    };
  }, [enabled, load, roomId, inviteKey, hostKey, revision, refresh, attempt]);

  return {
    /** 화면과 같은 시점의 값만 준다. 아직 못 받았으면 null. */
    data: enabled && loaded?.revision === revision ? loaded : null,
    error: enabled ? error : null,
    retry: () => setAttempt((value) => value + 1),
  };
}
