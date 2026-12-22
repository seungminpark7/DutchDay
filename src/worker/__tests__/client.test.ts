/** 프론트엔드의 API 클라이언트와 공유 방 승격을 실제 Worker + D1 에 붙여 확인한다. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ApiError, createApiClient } from '../../lib/api';
import type { FetchLike } from '../../lib/api';
import type { SettlementView } from '../../lib/api-types';
import { publishRoom } from '../../lib/flows';
import type { PublishPlan } from '../../lib/publish';
import {
  addMember,
  createDraft,
  emptyForm,
  planPromotion,
  renewIdentity,
  settleDraft,
  submitExpense,
} from '../../lib/quick';
import type { QuickDraft } from '../../lib/quick';
import { createRecentRooms } from '../../lib/recent-rooms';
import { createJsonStorage } from '../../lib/storage';
import { memoryStore } from '../../lib/__tests__/memory';
import worker from '../index';
import type { SettlementView as ServerSettlementView } from '../settlement';
import { createHarness } from './harness';
import type { Harness } from './harness';

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness();
});
afterAll(() => harness.dispose());
beforeEach(async () => {
  await harness.db.prepare('DELETE FROM rooms').run();
});

/** loseResponseAt 번째 요청은 서버가 처리한 뒤 응답만 잃는다. */
function network(loseResponseAt?: number) {
  const requests: { url: string; headers: Record<string, string> }[] = [];
  const fetchLike: FetchLike = async (url, init) => {
    requests.push({ url, headers: init.headers as Record<string, string> });
    const response = await worker.fetch(
      new Request(`https://dutchday.test${url}`, {
        method: init.method ?? 'GET',
        headers: init.headers as Record<string, string>,
        body: (init.body as string | undefined) ?? null,
      }),
      harness.env,
    );
    if (requests.length === loseResponseAt) throw new TypeError('connection lost');
    return response;
  };
  return { api: createApiClient(fetchLike), requests };
}

const newRooms = () => createRecentRooms(createJsonStorage(memoryStore()));

function draftWithExpenses(): QuickDraft {
  let draft = createDraft();
  for (const name of ['지영', '민수']) {
    const added = addMember(draft, name);
    if (added.ok) draft = added.value;
  }
  for (const [amount, title] of [
    ['10,000', '저녁'],
    ['7,001', '커피'],
  ] as const) {
    const submitted = submitExpense(
      { ...draft, form: { ...emptyForm(), amount, title } },
      '2026-12-22',
    );
    if (submitted.ok) draft = submitted.value;
  }
  return draft;
}

async function count(table: 'rooms' | 'members' | 'expenses' | 'expense_shares'): Promise<number> {
  const row = await harness.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>();
  return row?.n ?? -1;
}

const expectOneRoom = async (): Promise<void> => {
  expect(await count('rooms')).toBe(1);
  expect(await count('members')).toBe(3);
  expect(await count('expenses')).toBe(2);
  expect(await count('expense_shares')).toBe(6);
};

describe('공유 방 승격', () => {
  it('방과 지출을 만들고 서버 정산이 로컬 계산과 같다', async () => {
    const draft = {
      ...draftWithExpenses(),
      roundingUnit: 100 as const,
      mergeTransfers: true,
    };
    const { api, requests } = network();
    const rooms = newRooms();
    await publishRoom(api, rooms, planPromotion(draft, '송년회'));
    await expectOneRoom();

    const view = await api.getRoom(draft.roomId, { inviteKey: draft.inviteKey });
    const local = settleDraft(draft);
    expect(view.settlement.transfers).toMatchObject(
      local.plan.transfers.map((line) => ({
        from_member_id: line.fromId,
        to_member_id: line.toId,
        amount_krw: line.amountKrw,
      })),
    );
    expect(view.settlement.applied_unit).toBe(local.rounding.appliedUnit);
    expect(view.members.find((member) => member.is_host)?.member_id).toBe(draft.members[0]?.id);
    expect(rooms.get(draft.roomId)).toMatchObject({
      hostKey: draft.hostKey,
      title: '송년회',
      showKeyGuide: true,
    });

    // 키는 헤더로만 보낸다.
    for (const { url } of requests) {
      expect(url).not.toContain('?');
      expect(url).not.toContain(draft.inviteKey);
      expect(url).not.toContain(draft.hostKey);
    }
    expect(requests[0]?.headers).toMatchObject({
      'X-Invite-Key': draft.inviteKey,
      'X-Host-Key': draft.hostKey,
    });
  });

  for (const lost of [1, 2, 3]) {
    it(`${lost}번째 응답을 잃어도 이어서 저장하면 중복이 없다`, async () => {
      const draft = draftWithExpenses();
      const { api, requests } = network(lost);
      let saved: PublishPlan = planPromotion(draft, '송년회');
      const keep = (plan: PublishPlan) => (saved = plan);
      await expect(publishRoom(api, newRooms(), saved, keep)).rejects.toMatchObject({
        code: 'NETWORK',
      });
      expect(saved.done).toBe(lost - 1);
      // 새로고침 뒤에도 같도록 직렬화를 거친다.
      saved = JSON.parse(JSON.stringify(saved)) as PublishPlan;
      const result = await publishRoom(api, newRooms(), saved, keep);
      expect(result.done).toBe(3);
      expect(requests).toHaveLength(4);
      await expectOneRoom();
    });
  }

  it('같은 요청을 동시에 두 번 보내도 방은 하나다', async () => {
    const plan = planPromotion(draftWithExpenses(), '송년회');
    const { api } = network();
    await Promise.all([publishRoom(api, newRooms(), plan), publishRoom(api, newRooms(), plan)]);
    await expectOneRoom();
  });

  it('저장을 취소한 뒤 다시 저장해도 남아 있는 방과 ID 가 겹치지 않는다', async () => {
    const draft = draftWithExpenses();
    const { api } = network(1);
    await expect(publishRoom(api, newRooms(), planPromotion(draft, '송년회'))).rejects.toThrow(
      ApiError,
    );
    await publishRoom(api, newRooms(), planPromotion(renewIdentity(draft), '송년회'));
    expect(await count('rooms')).toBe(2);
    expect(await count('expenses')).toBe(2);
  });

  it('서버 오류 코드를 그대로 전한다', async () => {
    const draft = draftWithExpenses();
    const { api } = network();
    await publishRoom(api, newRooms(), planPromotion(draft, '송년회'));
    await expect(api.getRoom(draft.roomId, {})).rejects.toMatchObject({
      status: 401,
      code: 'INVITE_KEY_INVALID',
    });
    await expect(api.getRoom(createDraft().roomId, draft)).rejects.toMatchObject({
      status: 404,
      code: 'ROOM_NOT_FOUND',
    });
  });
});

// 타입 계약(typecheck 에서 확인): 서버의 정산 응답은 클라이언트 타입에 대입할 수 있어야 한다.
export const settlementContract = (view: ServerSettlementView): SettlementView => view;
