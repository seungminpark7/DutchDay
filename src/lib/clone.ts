/** 새 방으로 복제. 계좌와 송금 기록은 옮기지 않는다. */
import type { CreateExpenseBody, RoomView } from './api-types';
import { createToken } from './ids';
import { buildPublishPlan } from './publish';
import type { PublishPlan } from './publish';
import { activeMembers } from './room-view';
import { NAME_MAX } from './text';

export function buildClonePlan(
  view: RoomView,
  { title, includeExpenses }: { title: string; includeExpenses: boolean },
): PublishPlan {
  const { room, members, expenses } = view;
  const copied = includeExpenses ? expenses : [];
  const referenced = new Set(
    copied.flatMap((expense) => [expense.payer_id, ...expense.shares.map((s) => s.member_id)]),
  );
  // 첫 번째가 방장이 된다. 지출을 옮길 때는 그 지출에 남은 삭제된 멤버도 필요하다.
  const source = [
    ...activeMembers(members),
    ...members.filter((m) => m.deleted_at !== null && referenced.has(m.member_id)),
  ].sort((a, b) => Number(b.is_host) - Number(a.is_host));

  // member_id 의 정렬 순서를 유지해 1원 나머지를 내는 사람이 바뀌지 않게 한다.
  const oldIds = source.map((member) => member.member_id).sort();
  const newIds = oldIds.map(() => createToken()).sort();
  const map = new Map(oldIds.map((id, index) => [id, newIds[index] as string]));
  const rename = (id: string): string => map.get(id) ?? id;

  const names = new Set<string>();
  const uniqueName = (name: string): string => {
    let next = name;
    for (let n = 1; names.has(next); n += 1) {
      const suffix = n === 1 ? ' (이전)' : ` (이전${n})`;
      next = `${[...name]
        .slice(0, NAME_MAX - suffix.length)
        .join('')
        .trim()}${suffix}`;
    }
    names.add(next);
    return next;
  };

  const bodies = copied.map((expense): CreateExpenseBody => ({
    expense_id: createToken(),
    payer_id: rename(expense.payer_id),
    amount_krw: expense.amount_krw,
    expense_date: expense.expense_date,
    split:
      expense.split_type === 'equal'
        ? { type: 'equal', member_ids: expense.shares.map((s) => rename(s.member_id)) }
        : {
            type: 'exact',
            shares: expense.shares.map((s) => ({
              member_id: rename(s.member_id),
              amount_krw: s.amount_krw,
            })),
          },
    ...(expense.title !== null && { title: expense.title }),
    ...(expense.round_label !== null && { round_label: expense.round_label }),
    ...(expense.memo !== null && { memo: expense.memo }),
  }));

  return buildPublishPlan(
    { roomId: createToken(), inviteKey: createToken(), hostKey: createToken() },
    {
      title,
      mode: room.mode,
      members: source.map((m) => ({ member_id: rename(m.member_id), name: uniqueName(m.name) })),
      rounding_unit: room.rounding_unit,
      rounding_mode: room.rounding_mode,
      transfer_mode: room.transfer_mode,
    },
    bodies,
  );
}
