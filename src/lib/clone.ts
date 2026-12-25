/**
 * 새 방으로 복사. 계좌·카카오페이 링크·송금 기록(회비 포함)은 옮기지 않는다.
 * 총무의 승인을 기다리는 지출도 옮기지 않는다. 새 방은 총무 키로 만들어 바로 승인된 지출이 되기 때문이다.
 * 회비로 낸 지출은 걷은 회비가 새 방에 없으므로 총무가 낸 보통 지출이 된다.
 */
import type { CreateExpenseBody, RoomExpense, RoomView, SplitBody } from './api-types';
import { createToken } from './ids';
import { buildPublishPlan } from './publish';
import type { PublishPlan } from './publish';
import { MAX_MEMBERS } from './quick';
import { activeMembers, approvedOf } from './room-view';
import { NAME_MAX } from './text';

function splitBody(expense: RoomExpense, rename: (id: string) => string): SplitBody {
  const shares = expense.shares.map((share) => ({ ...share, member_id: rename(share.member_id) }));
  const deductions = shares
    .filter((share) => share.deducted_amount !== 0)
    .map((share) => ({ member_id: share.member_id, amount_krw: share.deducted_amount }));
  const extra = deductions.length > 0 ? { deductions } : {};
  switch (expense.split_type) {
    case 'equal':
      return { type: 'equal', member_ids: shares.map((share) => share.member_id), ...extra };
    case 'weight':
      return {
        type: 'weight',
        weights: shares.map(({ member_id, weight }) => ({ member_id, weight: weight ?? 0 })),
        ...extra,
      };
    case 'exact':
      return {
        type: 'exact',
        shares: shares.map(({ member_id, amount_krw }) => ({ member_id, amount_krw })),
      };
  }
}

/** 새 방으로 옮길 지출과 참여자. 참여자는 첫 번째가 방장이 된다. */
function cloneSource({ members, expenses }: RoomView, includeExpenses: boolean) {
  const copied = includeExpenses ? approvedOf(expenses) : [];
  const referenced = new Set(
    copied.flatMap((expense) => [
      expense.payer_id,
      ...[...(expense.payers ?? []), ...expense.shares].map((item) => item.member_id),
    ]),
  );
  // 지출을 옮길 때는 그 지출에 남은 삭제된 멤버도 필요하다.
  const source = [
    ...activeMembers(members),
    ...members.filter((m) => m.deleted_at !== null && referenced.has(m.member_id)),
  ].sort((a, b) => Number(b.is_host) - Number(a.is_host));
  return { copied, source };
}

/** 지출에 남은 삭제된 멤버까지 더하면 방의 최대 인원을 넘는지. 넘으면 서버가 새 방을 받지 않는다. */
export const cloneTooLarge = (view: RoomView, includeExpenses: boolean): boolean =>
  cloneSource(view, includeExpenses).source.length > MAX_MEMBERS;

export function buildClonePlan(
  view: RoomView,
  { title, includeExpenses }: { title: string; includeExpenses: boolean },
): PublishPlan {
  const { room } = view;
  const { copied, source } = cloneSource(view, includeExpenses);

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
    ...(expense.payers && {
      payers: expense.payers.map((payer) => ({ ...payer, member_id: rename(payer.member_id) })),
    }),
    amount_krw: expense.amount_krw,
    expense_date: expense.expense_date,
    split: splitBody(expense, rename),
    ...(expense.currency !== null &&
      expense.original_amount !== null &&
      expense.fx_rate_snapshot !== null && {
        fx: {
          currency: expense.currency,
          original_amount: expense.original_amount,
          fx_rate_snapshot: expense.fx_rate_snapshot,
          billed_krw_amount: expense.billed_krw_amount,
        },
      }),
    ...(expense.title !== null && { title: expense.title }),
    ...(expense.round_label !== null && { round_label: expense.round_label }),
    ...(expense.memo !== null && { memo: expense.memo }),
  }));

  return buildPublishPlan(
    { roomId: createToken(), inviteKey: createToken(), hostKey: createToken() },
    {
      title,
      mode: room.mode,
      members: source.map((m) => ({
        member_id: rename(m.member_id),
        name: uniqueName(m.name),
        default_weight: m.default_weight,
      })),
      rounding_unit: room.rounding_unit,
      rounding_mode: room.rounding_mode,
      transfer_mode: room.transfer_mode,
      require_expense_approval: room.require_expense_approval,
    },
    bodies,
  );
}
