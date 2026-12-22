/**
 * 방 만들기와 지출 일괄 등록. 요청 전문(op_id 포함)을 먼저 저장해 두고 그대로 다시 보낸다.
 * 서버는 op_id 와 요청 해시가 모두 같아야 재시도로 인정하므로, 재시도 때 본문을 새로 만들지 않는다.
 */
import type { ApiClient } from './api';
import type { CreateExpenseBody, CreateRoomBody } from './api-types';
import { createToken } from './ids';

/** 방과 지출을 만드는 데 필요한 API. */
export type PublishApi = Pick<ApiClient, 'createRoom' | 'createExpense'>;

export interface PublishPlan {
  readonly roomId: string;
  readonly inviteKey: string;
  readonly hostKey: string;
  readonly room: { readonly opId: string; readonly body: CreateRoomBody };
  readonly expenses: readonly { readonly opId: string; readonly body: CreateExpenseBody }[];
  /** 성공이 확인된 요청 수. 방 생성이 1번째다. */
  readonly done: number;
}

export function buildPublishPlan(
  keys: { roomId: string; inviteKey: string; hostKey: string },
  room: Omit<CreateRoomBody, 'room_id'>,
  expenses: readonly CreateExpenseBody[],
): PublishPlan {
  return {
    ...keys,
    room: { opId: createToken(), body: { room_id: keys.roomId, ...room } },
    expenses: expenses.map((body) => ({ opId: createToken(), body })),
    done: 0,
  };
}

export const publishSteps = (plan: PublishPlan): number => 1 + plan.expenses.length;

/**
 * 남은 요청을 순서대로 보낸다. 한 건이 성공할 때마다 onProgress 로 알린다.
 * 실패하면 ApiError 를 던지고, 마지막으로 알린 plan 으로 다시 호출하면 이어서 보낸다.
 */
export async function runPublishPlan(
  api: PublishApi,
  plan: PublishPlan,
  onProgress: (plan: PublishPlan) => void,
): Promise<PublishPlan> {
  const keys = { inviteKey: plan.inviteKey, hostKey: plan.hostKey };
  let current = plan;
  while (current.done < publishSteps(current)) {
    const expense = current.expenses[current.done - 1];
    if (expense === undefined) {
      await api.createRoom(keys, current.room.opId, current.room.body);
    } else {
      await api.createExpense(current.roomId, keys, expense.opId, expense.body);
    }
    current = { ...current, done: current.done + 1 };
    onProgress(current);
  }
  return current;
}
