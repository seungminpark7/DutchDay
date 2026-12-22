/** 글에 넣을 계좌·카카오페이 링크. 켠 동안에만 받아 이 컴포넌트의 메모리에만 둔다. */
import { useEffect, useState } from 'react';
import type { PayInfo } from '../../../lib/messages';
import { api } from '../../services';
import type { RoomSession } from './session';
import { writeMessage } from './useRoom';

interface Loaded {
  readonly revision: number;
  readonly payInfo: PayInfo;
}

export function usePayInfo({ roomId, view, keys, refresh }: RoomSession, enabled: boolean) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const { inviteKey, hostKey } = keys;
  const { revision } = view.room;

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    api.getTransferSheet(roomId, { inviteKey, hostKey }).then(
      (sheet) => {
        if (cancelled) return;
        setError(null);
        setLoaded({
          revision: sheet.revision,
          payInfo: { accounts: sheet.accounts, kakaopay: sheet.kakaopay },
        });
        // 그 사이 방이 바뀌었으면 화면의 송금 목록도 맞춘다.
        if (sheet.revision > revision) void refresh();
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
  }, [enabled, roomId, inviteKey, hostKey, revision, refresh, attempt]);

  // 화면의 송금 목록과 같은 시점의 계좌만 쓴다.
  const payInfo = enabled && loaded?.revision === revision ? loaded.payInfo : null;
  return {
    payInfo,
    /** 켰는데 아직 못 받았으면 복사를 막는다. 계좌 없는 글이 복사되지 않게 한다. */
    pending: enabled && payInfo === null,
    error: enabled ? error : null,
    retry: () => setAttempt((value) => value + 1),
  };
}
