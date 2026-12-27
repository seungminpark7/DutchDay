/** 빠른 정산 임시 저장. 저장할 필드를 하나씩 옮기고 글자 값은 계좌번호 꼴을 가린다. */
import { isToken } from './ids';
import { cleanPayers } from './payers';
import type { PublishPlan } from './publish';
import { emptyForm, settleDraft } from './quick';
import type { ExpenseForm, QuickDraft, QuickExpense, QuickSplit } from './quick';
import { isRecord, safeText, STORAGE_KEYS } from './storage';
import type { JsonStorage } from './storage';

function cleanSplit(split: QuickSplit): QuickSplit {
  return split.type === 'equal'
    ? { type: 'equal', memberIds: [...split.memberIds] }
    : {
        type: 'exact',
        shares: split.shares.map(({ memberId, amountKrw }) => ({ memberId, amountKrw })),
      };
}

function cleanExpense(expense: QuickExpense): QuickExpense {
  const { id, amountKrw, title, roundLabel, payerId, payers, date, split } = expense;
  return {
    id,
    amountKrw,
    title: safeText(title),
    roundLabel: safeText(roundLabel),
    payerId,
    ...(payers && {
      payers: payers.map(({ memberId, amountKrw }) => ({ memberId, amountKrw })),
    }),
    date,
    split: cleanSplit(split),
  };
}

function cleanForm(form: ExpenseForm): ExpenseForm {
  const { editingId, amount, title, roundLabel, payerId, excludedIds, splitType, exact } = form;
  return {
    editingId,
    amount,
    title: safeText(title),
    roundLabel: safeText(roundLabel),
    payerId,
    payers: cleanPayers(form.payers),
    amountFromPayers: form.amountFromPayers === true,
    excludedIds: [...excludedIds],
    splitType,
    exact: { ...exact },
  };
}

/**
 * 보내던 요청은 op_id 와 본문이 그대로여야 재시도가 된다. 이름·내용은 입력할 때 이미 계좌번호 꼴을
 * 거부했으므로 여기서 고치지 않는다.
 */
function cleanPlan(plan: PublishPlan | null): PublishPlan | null {
  if (plan === null) return null;
  const { roomId, inviteKey, hostKey, room, expenses, done } = plan;
  return { roomId, inviteKey, hostKey, room, expenses, done };
}

function clean(draft: QuickDraft): QuickDraft {
  return {
    roomId: draft.roomId,
    inviteKey: draft.inviteKey,
    hostKey: draft.hostKey,
    title: safeText(draft.title),
    members: draft.members.map(({ id, name }) => ({ id, name: safeText(name) })),
    expenses: draft.expenses.map(cleanExpense),
    roundingUnit: draft.roundingUnit,
    roundingMode: draft.roundingMode,
    mergeTransfers: draft.mergeTransfers,
    ...(draft.settingsTouched === true && { settingsTouched: true }),
    form: cleanForm(draft.form),
    pending: cleanPlan(draft.pending),
  };
}

export function saveDraft(storage: JsonStorage, draft: QuickDraft): void {
  storage.write(STORAGE_KEYS.quickDraft, clean(draft));
}

/** 없거나 모양이 다르면 null. */
export function loadDraft(storage: JsonStorage): QuickDraft | null {
  const value = storage.read(STORAGE_KEYS.quickDraft);
  if (
    !isRecord(value) ||
    !isToken(value.roomId) ||
    !isToken(value.inviteKey) ||
    !isToken(value.hostKey) ||
    !Array.isArray(value.members) ||
    value.members.length === 0 ||
    !Array.isArray(value.expenses)
  ) {
    return null;
  }
  try {
    const draft = value as unknown as QuickDraft;
    const restored = clean({
      ...draft,
      roundingUnit: [1, 10, 100, 1000].includes(draft.roundingUnit) ? draft.roundingUnit : 1,
      // 방식을 고를 수 없던 때의 저장에는 없다. 그때는 늘 반올림이었다.
      roundingMode: ['nearest', 'floor', 'ceil'].includes(draft.roundingMode)
        ? draft.roundingMode
        : 'nearest',
      mergeTransfers: draft.mergeTransfers === true,
      form: { ...emptyForm(), ...(isRecord(value.form) ? draft.form : {}) },
      pending: isRecord(value.pending) ? draft.pending : null,
    });
    // 계산할 수 없는 값이 남아 있으면 화면이 열리지 않으므로 버린다.
    settleDraft(restored);
    return restored;
  } catch {
    return null;
  }
}
