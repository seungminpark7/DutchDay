/** 빠른 정산: 서버 없이 src/core/calc 로 계산하는 임시 데이터. 첫 번째 참여자가 나(총무)다. */
import { calculateSettlement, splitExpense } from '../core/calc';
import type { SettlementResult, Split } from '../core/calc';
import { MAX_AMOUNT_KRW, parseAmount } from './amount';
import type { CreateExpenseBody, RoundingMode, RoundingUnit, TransferMode } from './api-types';
import { emptyOrLast, fieldProblem as fail } from './form-field';
import type { FieldProblem } from './form-field';
import { createToken } from './ids';
import { checkPayers, NO_PAYERS } from './payers';
import type { PayerFields } from './payers';
import { addPeople } from './people';
import type { AddedPeople } from './people';
import { buildPublishPlan } from './publish';
import type { PublishPlan } from './publish';
import { PLAIN_DEFAULTS } from './room-defaults';
import type { RoomDefaults } from './room-defaults';
import { containsAccountNumber, ROUND_LABEL_MAX, textProblem, TITLE_MAX } from './text';
import { textProblemMessage, NAME_MAX } from './text';

/** docs/BACKEND_0C.md 의 상한. */
export const MAX_MEMBERS = 50;
export const MAX_EXPENSES = 500;

export interface QuickMember {
  readonly id: string;
  readonly name: string;
}

export type QuickSplit =
  | { readonly type: 'equal'; readonly memberIds: readonly string[] }
  | {
      readonly type: 'exact';
      readonly shares: readonly { readonly memberId: string; readonly amountKrw: number }[];
    };

export interface QuickExpense {
  readonly id: string;
  readonly amountKrw: number;
  readonly title: string;
  readonly roundLabel: string;
  /** payers 가 있으면 그 첫 번째 사람이다. */
  readonly payerId: string;
  /** 여러 명이 나눠 냈을 때만 있다. */
  readonly payers?: readonly { readonly memberId: string; readonly amountKrw: number }[];
  readonly date: string;
  readonly split: QuickSplit;
}

/** 작성 중인 지출. 금액은 화면에 보이는 콤마 문자열 그대로 둔다. */
export interface ExpenseForm extends PayerFields {
  readonly editingId: string | null;
  readonly title: string;
  /** 비우면 "n차"를 자동으로 붙인다. */
  readonly roundLabel: string;
  /** 참여자는 전원 기본 선택이므로 빠진 사람만 적는다. */
  readonly excludedIds: readonly string[];
  readonly splitType: 'equal' | 'exact';
  readonly exact: Readonly<Record<string, string>>;
}

export interface QuickDraft {
  readonly roomId: string;
  readonly inviteKey: string;
  readonly hostKey: string;
  /** 공유 방 이름. 비우면 기본 이름을 쓴다. */
  readonly title: string;
  readonly members: readonly QuickMember[];
  readonly expenses: readonly QuickExpense[];
  readonly roundingUnit: RoundingUnit;
  readonly roundingMode: RoundingMode;
  readonly mergeTransfers: boolean;
  /** 계산 방식을 이 화면에서 직접 바꿨으면 true. 그 뒤에는 새 방 기본 설정이 덮어쓰지 않는다. */
  readonly settingsTouched?: boolean;
  readonly form: ExpenseForm;
  /** 저장을 시작했지만 끝내지 못한 요청. 있으면 편집을 막는다. */
  readonly pending: PublishPlan | null;
}

export const DEFAULT_MY_NAME = '나';

export function emptyForm(): ExpenseForm {
  return {
    editingId: null,
    amount: '',
    title: '',
    roundLabel: '',
    // 빈 값이면 나(총무).
    payerId: '',
    ...NO_PAYERS,
    excludedIds: [],
    splitType: 'equal',
    exact: {},
  };
}

/** 새 방 기본 설정 중 빠른 정산의 계산 방식. */
export const quickDefaults = ({ roundingUnit, roundingMode, mergeTransfers }: RoomDefaults) => ({
  roundingUnit,
  roundingMode,
  mergeTransfers,
});

/** 내 기본 이름을 저장해 두지 않았으면 '나'. */
export const myDefaultName = ({ myName }: RoomDefaults): string => myName || DEFAULT_MY_NAME;

export function createDraft(defaults: RoomDefaults = PLAIN_DEFAULTS): QuickDraft {
  return {
    roomId: createToken(),
    inviteKey: createToken(),
    hostKey: createToken(),
    title: '',
    members: [{ id: createToken(), name: myDefaultName(defaults) }],
    expenses: [],
    ...quickDefaults(defaults),
    form: emptyForm(),
    pending: null,
  };
}

/** 입력을 받아들이지 못한 이유를 화면 문구로 돌려준다. */
export type Result<T> = { ok: true; value: T } | FieldProblem;

const done = <T>(value: T): Result<T> => ({ ok: true, value });

export function nameProblem(name: string, others: readonly string[]): string | null {
  const problem = textProblem(name, NAME_MAX);
  if (problem === 'EMPTY') return '이름을 입력해 주세요.';
  if (problem) return textProblemMessage(problem, NAME_MAX);
  return others.includes(name.trim()) ? '같은 이름이 이미 있어요.' : null;
}

export function addMember(draft: QuickDraft, name: string): Result<QuickDraft> {
  if (draft.members.length >= MAX_MEMBERS) return fail(`${MAX_MEMBERS}명까지 넣을 수 있어요.`);
  const problem = nameProblem(
    name,
    draft.members.map((member) => member.name),
  );
  if (problem) return fail(problem);
  return done({
    ...draft,
    members: [...draft.members, { id: createToken(), name: name.trim() }],
  });
}

/** 자주 쓰는 참여자를 한 번에 넣는다. 이미 있는 이름은 건너뛰고 방의 상한에서 멈춘다. */
export function addMembers(
  draft: QuickDraft,
  picked: readonly string[],
): { draft: QuickDraft; result: AddedPeople } {
  const result = addPeople(
    draft.members.map((member) => member.name),
    picked,
    MAX_MEMBERS,
  );
  const added = result.names.slice(draft.members.length);
  return {
    result,
    draft: {
      ...draft,
      members: [...draft.members, ...added.map((name) => ({ id: createToken(), name }))],
    },
  };
}

export function renameMember(draft: QuickDraft, id: string, name: string): Result<QuickDraft> {
  const problem = nameProblem(
    name,
    draft.members.filter((member) => member.id !== id).map((member) => member.name),
  );
  if (problem) return fail(problem);
  return done({
    ...draft,
    members: draft.members.map((member) =>
      member.id === id ? { ...member, name: name.trim() } : member,
    ),
  });
}

const splitMemberIds = (split: QuickSplit): readonly string[] =>
  split.type === 'equal' ? split.memberIds : split.shares.map((share) => share.memberId);

/** 결제했거나 금액을 직접 지정받은 사람은 지울 수 없다. 균등 분할에서는 빼고 다시 나눈다. */
export function removeMember(draft: QuickDraft, id: string): Result<QuickDraft> {
  if (draft.members[0]?.id === id) return fail('나(총무)는 뺄 수 없어요.');
  const blocked = draft.expenses.some(
    ({ payerId, payers, split }) =>
      payerId === id ||
      payers?.some((payer) => payer.memberId === id) ||
      (split.type === 'exact'
        ? split.shares.some((share) => share.memberId === id && share.amountKrw > 0)
        : split.memberIds.length === 1 && split.memberIds[0] === id),
  );
  if (blocked) return fail('이 사람이 들어간 지출을 먼저 고치거나 지워 주세요.');
  const exact = Object.fromEntries(
    Object.entries(draft.form.exact).filter(([memberId]) => memberId !== id),
  );
  return done({
    ...draft,
    members: draft.members.filter((member) => member.id !== id),
    expenses: draft.expenses.map((expense) => ({
      ...expense,
      split:
        expense.split.type === 'equal'
          ? {
              type: 'equal',
              memberIds: expense.split.memberIds.filter((memberId) => memberId !== id),
            }
          : {
              type: 'exact',
              shares: expense.split.shares.filter((share) => share.memberId !== id),
            },
    })),
    form: {
      ...draft.form,
      payerId: draft.form.payerId === id ? '' : draft.form.payerId,
      payers: draft.form.payers?.filter((payer) => payer.id !== id) ?? null,
      excludedIds: draft.form.excludedIds.filter((memberId) => memberId !== id),
      exact,
    },
  });
}

export function formParticipants(draft: QuickDraft): QuickMember[] {
  return draft.members.filter((member) => !draft.form.excludedIds.includes(member.id));
}

/** 직접 지정에서 아직 나누지 않은 금액. 음수면 더 나눈 것이다. */
export function exactRemainder(draft: QuickDraft): number {
  const assigned = formParticipants(draft).reduce(
    (total, member) => total + (parseAmount(draft.form.exact[member.id] ?? '') ?? 0),
    0,
  );
  return (parseAmount(draft.form.amount) ?? 0) - assigned;
}

export function nextRoundLabel(draft: QuickDraft): string {
  return `${draft.expenses.length + 1}차`;
}

/** 폼을 지출로 확정한다. today 는 새 지출에만 쓴다. */
export function submitExpense(draft: QuickDraft, today: string): Result<QuickDraft> {
  const { form, expenses, members } = draft;
  const amountKrw = parseAmount(form.amount);
  if (amountKrw === null || amountKrw <= 0 || amountKrw > MAX_AMOUNT_KRW) {
    return fail('금액을 입력해 주세요.', 'amount');
  }
  const editing = expenses.find((expense) => expense.id === form.editingId);
  if (!editing && expenses.length >= MAX_EXPENSES) {
    return fail(`지출은 ${MAX_EXPENSES}건까지예요.`);
  }
  for (const [at, max] of [
    ['title', TITLE_MAX],
    ['roundLabel', ROUND_LABEL_MAX],
  ] as const) {
    const problem = textProblem(form[at], max);
    if (problem && problem !== 'EMPTY') return fail(textProblemMessage(problem, max), at);
  }
  const paid = form.payers && checkPayers(amountKrw, form.payers);
  if (paid && !paid.ok) return paid;
  const participants = formParticipants(draft);
  if (participants.length === 0) return fail('함께한 사람을 한 명 이상 골라 주세요.');
  if (form.splitType === 'exact' && exactRemainder(draft) !== 0) {
    const wrong = emptyOrLast(participants, ({ id }) => parseAmount(form.exact[id] ?? '') === null);
    return fail('나눈 금액의 합이 지출 금액과 같아야 해요.', wrong && `exact:${wrong.id}`);
  }
  const split: QuickSplit =
    form.splitType === 'equal'
      ? { type: 'equal', memberIds: participants.map((member) => member.id) }
      : {
          type: 'exact',
          shares: participants.map((member) => ({
            memberId: member.id,
            amountKrw: parseAmount(form.exact[member.id] ?? '') ?? 0,
          })),
        };
  const expense: QuickExpense = {
    id: editing?.id ?? createToken(),
    amountKrw,
    title: form.title.trim(),
    roundLabel: form.roundLabel.trim() || (editing?.roundLabel ?? nextRoundLabel(draft)),
    payerId: paid?.value[0]?.memberId ?? (form.payerId || (members[0]?.id ?? '')),
    ...(paid && { payers: paid.value }),
    date: editing?.date ?? today,
    split,
  };
  return done({
    ...draft,
    expenses: editing
      ? expenses.map((item) => (item.id === editing.id ? expense : item))
      : [...expenses, expense],
    form: emptyForm(),
  });
}

export function editExpense(draft: QuickDraft, id: string): QuickDraft {
  const expense = draft.expenses.find((item) => item.id === id);
  if (!expense) return draft;
  const included = splitMemberIds(expense.split);
  return {
    ...draft,
    form: {
      editingId: id,
      amount: expense.amountKrw.toLocaleString('en-US'),
      title: expense.title,
      roundLabel: expense.roundLabel,
      payerId: expense.payerId,
      payers:
        expense.payers?.map((payer) => ({
          id: payer.memberId,
          amount: payer.amountKrw.toLocaleString('en-US'),
        })) ?? null,
      amountFromPayers: false,
      excludedIds: draft.members
        .map((member) => member.id)
        .filter((memberId) => !included.includes(memberId)),
      splitType: expense.split.type,
      exact:
        expense.split.type === 'exact'
          ? Object.fromEntries(
              expense.split.shares.map((share) => [
                share.memberId,
                share.amountKrw.toLocaleString('en-US'),
              ]),
            )
          : {},
    },
  };
}

export function deleteExpense(draft: QuickDraft, id: string): QuickDraft {
  return {
    ...draft,
    expenses: draft.expenses.filter((expense) => expense.id !== id),
    form: draft.form.editingId === id ? emptyForm() : draft.form,
  };
}

function engineSplit(split: QuickSplit): Split {
  return split.type === 'equal'
    ? { method: 'equal', memberIds: split.memberIds }
    : { method: 'exact', shares: split.shares };
}

export function expenseShares(expense: QuickExpense) {
  return splitExpense(expense.amountKrw, engineSplit(expense.split));
}

const transferMode = (draft: QuickDraft): TransferMode => (draft.mergeTransfers ? 'min' : 'hub');

/** 서버(src/worker/settlement.ts)와 같은 입력으로 계산한다: 흡수자는 총무. */
export function settleDraft(draft: QuickDraft): SettlementResult {
  return calculateSettlement({
    members: draft.members.map((member, index) => ({ memberId: member.id, isHost: index === 0 })),
    expenses: draft.expenses.map((expense) => ({
      payerId: expense.payerId,
      ...(expense.payers && { payers: expense.payers }),
      amountKrw: expense.amountKrw,
      split: engineSplit(expense.split),
    })),
    transfers: [],
    rounding: { unit: draft.roundingUnit, mode: draft.roundingMode },
    planMode: transferMode(draft),
  });
}

export function publishProblem(draft: QuickDraft, title: string): string | null {
  const problem = textProblem(title, TITLE_MAX);
  if (problem) return textProblemMessage(problem, TITLE_MAX);
  // 저장된 임시 데이터에서 가려진 이름은 다시 입력받는다.
  return draft.members.some((member) => containsAccountNumber(member.name))
    ? '이름에 긴 숫자를 넣을 수 없어요.'
    : null;
}

/**
 * 공유 방으로 보낼 요청 전문. 로컬에서 쓴 ID 를 그대로 써야 1원 나머지 배분이 같다.
 * defaults 는 새 방 기본 설정 중 지출 승인만 쓴다. 금액 맞춤과 송금 방식은 화면에서 본 초안을 따른다.
 */
export function planPromotion(
  draft: QuickDraft,
  title: string,
  defaults: RoomDefaults = PLAIN_DEFAULTS,
): PublishPlan {
  const expenses = draft.expenses.map((expense): CreateExpenseBody => ({
    expense_id: expense.id,
    payer_id: expense.payerId,
    ...(expense.payers && {
      payers: expense.payers.map((payer) => ({
        member_id: payer.memberId,
        amount_krw: payer.amountKrw,
      })),
    }),
    amount_krw: expense.amountKrw,
    expense_date: expense.date,
    split:
      expense.split.type === 'equal'
        ? { type: 'equal', member_ids: [...expense.split.memberIds] }
        : {
            type: 'exact',
            shares: expense.split.shares.map((share) => ({
              member_id: share.memberId,
              amount_krw: share.amountKrw,
            })),
          },
    ...(expense.title !== '' && { title: expense.title }),
    ...(expense.roundLabel !== '' && { round_label: expense.roundLabel }),
  }));
  return buildPublishPlan(
    draft,
    {
      title: title.trim(),
      mode: 'quick',
      members: draft.members.map((member) => ({ member_id: member.id, name: member.name })),
      rounding_unit: draft.roundingUnit,
      rounding_mode: draft.roundingMode,
      transfer_mode: transferMode(draft),
      require_expense_approval: defaults.requireApproval,
    },
    expenses,
  );
}

/**
 * 저장을 취소할 때 ID 와 키를 모두 새로 만든다. 응답만 잃었고 서버에는 방이 생겼을 수 있는데,
 * member_id 와 expense_id 는 방을 넘어 고유해야 해서 다시 쓸 수 없다.
 * member_id 의 정렬 순서는 유지해 1원 나머지를 내는 사람이 바뀌지 않게 한다.
 */
export function renewIdentity(draft: QuickDraft): QuickDraft {
  const oldIds = draft.members.map((member) => member.id).sort();
  const newIds = oldIds.map(() => createToken()).sort();
  const map = new Map(oldIds.map((id, index) => [id, newIds[index] as string]));
  const rename = (id: string): string => map.get(id) ?? id;
  return {
    ...draft,
    roomId: createToken(),
    inviteKey: createToken(),
    hostKey: createToken(),
    members: draft.members.map((member) => ({ ...member, id: rename(member.id) })),
    expenses: draft.expenses.map((expense) => ({
      ...expense,
      id: createToken(),
      payerId: rename(expense.payerId),
      ...(expense.payers && {
        payers: expense.payers.map((payer) => ({ ...payer, memberId: rename(payer.memberId) })),
      }),
      split:
        expense.split.type === 'equal'
          ? { type: 'equal', memberIds: expense.split.memberIds.map(rename) }
          : {
              type: 'exact',
              shares: expense.split.shares.map((share) => ({
                ...share,
                memberId: rename(share.memberId),
              })),
            },
    })),
    form: draft.form.editingId
      ? emptyForm()
      : {
          ...draft.form,
          payerId: rename(draft.form.payerId),
          payers: draft.form.payers?.map((payer) => ({ ...payer, id: rename(payer.id) })) ?? null,
          excludedIds: draft.form.excludedIds.map(rename),
          exact: Object.fromEntries(
            Object.entries(draft.form.exact).map(([id, amount]) => [rename(id), amount]),
          ),
        },
    pending: null,
  };
}
