/** 방 화면의 불러오기, 조용한 최신화, 쓰기 뒤 처리. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../../../lib/api';
import type { RoomKeys } from '../../../lib/api';
import type { RoomView } from '../../../lib/api-types';
import { openRoom } from '../../../lib/room-access';
import { accessDependencies, api, handovers } from '../../services';

export type RoomState =
  | { status: 'loading' }
  | { status: 'nokey' }
  | { status: 'error'; message: string }
  | {
      status: 'ready';
      view: RoomView;
      keys: RoomKeys;
      isHost: boolean;
      rejectedLink: boolean;
      staleHostKey: boolean;
      handingOver: boolean;
    };

const DENIED = '초대 링크가 맞지 않아요. 새 링크를 받아 다시 들어와 주세요.';
const CONFLICT = '다른 사람이 먼저 바꿨어요. 최신 내용을 불러왔으니 확인하고 다시 해 주세요.';

function loadMessage(error: unknown): string {
  return error instanceof ApiError ? error.message : '방을 불러오지 못했어요.';
}

/** 쓰기 실패 안내. 409 중 버전·revision 충돌은 최신 상태를 보여 주며 알린다. */
export function writeMessage(error: unknown): string {
  if (!(error instanceof ApiError)) return '처리하지 못했어요.';
  return error.code === 'VERSION_CONFLICT' || error.code === 'REVISION_CONFLICT'
    ? CONFLICT
    : error.message;
}

export function useRoom(roomId: string) {
  const [state, setState] = useState<RoomState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(state);
  const refreshing = useRef<Promise<RoomView | undefined> | null>(null);
  const reloaded = useRef<(() => void)[]>([]);

  useEffect(() => {
    latest.current = state;
  }, [state]);

  useEffect(() => {
    let cancelled = false;
    const loaded = openRoom(accessDependencies, roomId).then(
      (access) => {
        if (cancelled) return;
        if (access.status === 'nokey') setState({ status: 'nokey' });
        else if (access.status === 'denied') setState({ status: 'error', message: DENIED });
        else setState({ ...access, status: 'ready' });
      },
      (error: unknown) => {
        if (!cancelled) setState({ status: 'error', message: loadMessage(error) });
      },
    );
    void loaded.then(() => {
      // 그만둔 확인은 뒤따르는 확인이 대신 알린다.
      if (!cancelled) for (const done of reloaded.current.splice(0)) done();
    });
    return () => {
      cancelled = true;
    };
  }, [roomId, attempt]);

  /** 키부터 다시 확인한다. 화면에 반영하면 끝나므로, 기다린 뒤의 쓰기는 옛 버전을 보내지 않는다. */
  const reload = useCallback(
    () =>
      new Promise<void>((done) => {
        reloaded.current.push(done);
        setAttempt((value) => value + 1);
      }),
    [],
  );

  const retry = useCallback(() => {
    setState({ status: 'loading' });
    void reload();
  }, [reload]);

  const fetchView = useCallback(async (): Promise<RoomView | undefined> => {
    const current = latest.current;
    if (current.status !== 'ready') return undefined;
    try {
      const view = await api.getRoom(roomId, current.keys);
      // 총무를 넘긴 결과를 아직 모르거나 다른 탭에서 넘기기를 끝냈으면 키부터 다시 확인한다.
      const handover = handovers.get(roomId);
      if (handover?.next || (current.handingOver && !handover)) {
        await reload();
        return view;
      }
      // revision 이 같으면 그대로 두고, 늦게 도착한 옛 응답은 버린다.
      setState((previous) =>
        previous.status === 'ready' && view.room.revision > previous.view.room.revision
          ? { ...previous, view }
          : previous,
      );
      return view;
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.status === 401 || error.status === 403) await reload();
        if (error.status === 404) setState({ status: 'error', message: error.message });
      }
      // 연결 실패는 보던 화면을 그대로 둔다.
      return undefined;
    }
  }, [roomId, reload]);

  // 화면에 돌아오면 다른 사람이 바꾼 내용을 조용히 반영한다. 두 이벤트가 겹쳐도 한 번만 보낸다.
  useEffect(() => {
    const onReturn = (): void => {
      if (document.visibilityState !== 'visible') return;
      refreshing.current ??= fetchView().finally(() => {
        refreshing.current = null;
      });
    };
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('focus', onReturn);
    return () => {
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('focus', onReturn);
    };
  }, [fetchView]);

  // refresh 는 쓰기 뒤에 부른다. 이미 가던 요청은 쓰기 전 상태일 수 있으므로 매번 새로 보낸다.
  return { state, refresh: fetchView, reload, retry };
}
