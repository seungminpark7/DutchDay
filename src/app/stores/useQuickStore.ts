import { account, api, rooms, storage } from '../services';
import { createQuickStore } from './quickStore';

export const useQuickStore = createQuickStore({ storage, rooms, api });

// 이 기기의 데이터를 지우면 메모리에 남은 임시 저장도 비운다.
let { wipes } = account.getSnapshot();
account.subscribe(() => {
  const latest = account.getSnapshot().wipes;
  if (latest === wipes) return;
  wipes = latest;
  useQuickStore.getState().reset();
});
