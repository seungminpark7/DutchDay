/** 글에 넣을 계좌·카카오페이 링크. 켠 동안에만 받는다. */
import type { RoomKeys } from '../../../lib/api';
import type { PayInfo } from '../../../lib/messages';
import { api } from '../../services';
import type { RoomSession } from './session';
import { useOriginals } from './useOriginals';

const load = (roomId: string, keys: RoomKeys) => api.getTransferSheet(roomId, keys);

export function usePayInfo(session: RoomSession, enabled: boolean) {
  const { data, error, retry } = useOriginals(session, enabled, load);
  const payInfo: PayInfo | null = data;
  return {
    payInfo,
    /** 켰는데 아직 못 받았으면 복사를 막는다. 계좌 없는 글이 복사되지 않게 한다. */
    pending: enabled && payInfo === null,
    error,
    retry,
  };
}
