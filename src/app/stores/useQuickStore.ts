import { myDefaultName } from '../../lib/quick';
import { loadRoomDefaults } from '../../lib/room-defaults';
import { account, api, rooms, storage } from '../services';
import { createQuickStore } from './quickStore';

export const useQuickStore = createQuickStore({ storage, rooms, api });

let { wipes } = account.getSnapshot();
let defaults = loadRoomDefaults(storage);
account.subscribe(() => {
  const latest = account.getSnapshot().wipes;
  const previous = defaults;
  defaults = loadRoomDefaults(storage);
  if (latest !== wipes) {
    // 이 기기의 데이터를 지우면 메모리에 남은 임시 저장도 비운다.
    wipes = latest;
    useQuickStore.getState().reset();
  } else if (JSON.stringify(defaults) !== JSON.stringify(previous)) {
    // 설정 시트에서 바꿨거나 계정에서 받았다.
    useQuickStore.getState().applyDefaults(myDefaultName(previous));
  }
});
