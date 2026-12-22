/** 지출 바텀시트의 입력값, 검증, 임시 저장. */
import { MAX_AMOUNT_KRW, formatDigits, parseAmount } from './amount';
import type { PatchExpenseBody, RoomExpense, RoomMember } from './api-types';
import { createToken, isToken } from './ids';
import type { Result } from './quick';
import { isRecord, safeText, STORAGE_KEYS } from './storage';
import type { JsonStorage } from './storage';
import { ROUND_LABEL_MAX, textProblem, textProblemMessage, TITLE_MAX } from './text';

export const MEMO_MAX = 200;
export const NEW_EXPENSE = 'new';

export interface SheetForm {
  readonly amount: string;
  readonly title: string;
  readonly payerId: string;
  /** 참여자는 전원 기본 선택이므로 빠진 사람만 적는다. */
  readonly excludedIds: readonly string[];
  readonly date: string;
  readonly roundLabel: string;
  readonly splitType: 'equal' | 'exact';
  readonly exact: Readonly<Record<string, string>>;
  readonly memo: string;
}

export interface ExpenseDraft {
  /** 새 지출에 쓸 ID. 수정이면 그 지출의 ID. */
  readonly expenseId: string;
  /** 수정을 시작했을 때의 version. 새 지출은 0. */
  readonly baseVersion: number;
  readonly opId: string;
  /** 마지막으로 보낸 본문. 같으면 같은 op_id 로 다시 보낸다. */
  readonly sent: string | null;
  /** 작성을 시작할 때의 날짜. 날짜를 손대지 않았는지 안다. */
  readonly startedOn: string;
  readonly form: SheetForm;
}

export function emptySheetForm(today: string, payerId: string): SheetForm {
  return {
    amount: '',
    title: '',
    payerId,
    excludedIds: [],
    date: today,
    roundLabel: '',
    splitType: 'equal',
    exact: {},
    memo: '',
  };
}

/** 고를 수 있는 사람: 활성 멤버 + 이 지출에 이미 들어 있는 삭제된 멤버. */
export function selectableMembers(
  members: readonly RoomMember[],
  expense?: RoomExpense,
): RoomMember[] {
  return members.filter(
    (member) =>
      member.deleted_at === null ||
      expense?.payer_id === member.member_id ||
      expense?.shares.some((share) => share.member_id === member.member_id),
  );
}

export function formFromExpense(expense: RoomExpense, members: readonly RoomMember[]): SheetForm {
  const included = new Set(expense.shares.map((share) => share.member_id));
  return {
    amount: formatDigits(String(expense.amount_krw)),
    title: expense.title ?? '',
    payerId: expense.payer_id,
    excludedIds: selectableMembers(members, expense)
      .map((member) => member.member_id)
      .filter((id) => !included.has(id)),
    date: expense.expense_date,
    roundLabel: expense.round_label ?? '',
    splitType: expense.split_type === 'exact' ? 'exact' : 'equal',
    exact:
      expense.split_type === 'exact'
        ? Object.fromEntries(
            expense.shares.map((share) => [
              share.member_id,
              formatDigits(String(share.amount_krw)),
            ]),
          )
        : {},
    memo: expense.memo ?? '',
  };
}

export const participantsOf = (form: SheetForm, members: readonly RoomMember[]): RoomMember[] =>
  members.filter((member) => !form.excludedIds.includes(member.member_id));

/** 직접 지정에서 아직 나누지 않은 금액. 음수면 더 나눈 것이다. */
export function remainderOf(form: SheetForm, members: readonly RoomMember[]): number {
  return participantsOf(form, members).reduce(
    (rest, member) => rest - (parseAmount(form.exact[member.member_id] ?? '') ?? 0),
    parseAmount(form.amount) ?? 0,
  );
}

const fail = (message: string): { ok: false; message: string } => ({ ok: false, message });

/** 서버(routes/expenses.ts)가 받을 본문. 고쳐서 보내지 않고 문제를 알려 준다. */
export function buildExpenseBody(
  form: SheetForm,
  members: readonly RoomMember[],
): Result<PatchExpenseBody> {
  const amount = parseAmount(form.amount);
  if (amount === null || amount <= 0 || amount > MAX_AMOUNT_KRW) {
    return fail('금액을 입력해 주세요.');
  }
  for (const [label, value, max] of [
    ['내용', form.title, TITLE_MAX],
    ['차수', form.roundLabel, ROUND_LABEL_MAX],
    // 메모는 줄바꿈을 받지 않는 한 줄 입력이다.
    ['메모', form.memo, MEMO_MAX],
  ] as const) {
    const problem = textProblem(value, max);
    if (problem && problem !== 'EMPTY') {
      return fail(`${label}: ${textProblemMessage(problem, max)}`);
    }
  }
  if (!members.some((member) => member.member_id === form.payerId)) {
    return fail('결제한 사람을 골라 주세요.');
  }
  const participants = participantsOf(form, members);
  if (participants.length === 0) return fail('함께한 사람을 한 명 이상 골라 주세요.');
  if (form.splitType === 'exact' && remainderOf(form, members) !== 0) {
    return fail('나눈 금액의 합이 지출 금액과 같아야 해요.');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date)) return fail('날짜를 골라 주세요.');
  return {
    ok: true,
    value: {
      payer_id: form.payerId,
      amount_krw: amount,
      split:
        form.splitType === 'equal'
          ? { type: 'equal', member_ids: participants.map((member) => member.member_id) }
          : {
              type: 'exact',
              shares: participants.map((member) => ({
                member_id: member.member_id,
                amount_krw: parseAmount(form.exact[member.member_id] ?? '') ?? 0,
              })),
            },
      expense_date: form.date,
      title: form.title.trim() || null,
      round_label: form.roundLabel.trim() || null,
      memo: form.memo.trim() || null,
    },
  };
}

export function newDraft(form: SheetForm, expense?: RoomExpense): ExpenseDraft {
  return {
    expenseId: expense?.expense_id ?? createToken(),
    baseVersion: expense?.version ?? 0,
    opId: createToken(),
    sent: null,
    startedOn: form.date,
    form,
  };
}

/** 되살린 새 지출: 날짜를 고르지 않았고 보낸 적도 없으면 오늘로 옮긴다. */
export function resumeDraft(draft: ExpenseDraft, today: string): ExpenseDraft {
  if (draft.sent !== null || draft.form.date !== draft.startedOn) return draft;
  return { ...draft, startedOn: today, form: { ...draft.form, date: today } };
}

/** 본문이 지난번과 같으면 op_id 를 그대로 써서 두 번 등록되지 않게 한다. */
export function markSent(draft: ExpenseDraft, body: PatchExpenseBody): ExpenseDraft {
  const sent = JSON.stringify(body);
  return draft.sent === sent ? draft : { ...draft, sent, opId: createToken() };
}

// ─── 임시 저장 ──────────────────────────────────────────────

interface StoredDrafts {
  /** 시트가 열려 있던 대상. 새로고침 뒤 다시 연다. */
  readonly open: string | null;
  readonly drafts: Readonly<Record<string, ExpenseDraft>>;
}

const draftKey = (roomId: string): string => `${STORAGE_KEYS.expenseDraft}:${roomId}`;

/** 저장하는 필드를 하나씩 옮기고 글자 값은 계좌번호 꼴을 가린다. */
function cleanDraft(value: unknown): ExpenseDraft | null {
  if (!isRecord(value) || !isRecord(value.form) || !isToken(value.expenseId)) return null;
  const { expenseId, baseVersion, opId, sent, startedOn, form } = value;
  const text = (item: unknown): string => safeText(item);
  return {
    expenseId,
    baseVersion: typeof baseVersion === 'number' ? baseVersion : 0,
    opId: isToken(opId) ? opId : createToken(),
    sent: typeof sent === 'string' ? sent : null,
    startedOn: typeof startedOn === 'string' ? startedOn : '',
    form: {
      amount: text(form.amount),
      title: text(form.title),
      payerId: typeof form.payerId === 'string' ? form.payerId : '',
      excludedIds: Array.isArray(form.excludedIds) ? form.excludedIds.filter(isToken) : [],
      date: typeof form.date === 'string' ? form.date : '',
      roundLabel: text(form.roundLabel),
      splitType: form.splitType === 'exact' ? 'exact' : 'equal',
      exact: isRecord(form.exact)
        ? Object.fromEntries(Object.entries(form.exact).map(([id, item]) => [id, text(item)]))
        : {},
      memo: text(form.memo),
    },
  };
}

function load(storage: JsonStorage, roomId: string): StoredDrafts {
  const value = storage.read(draftKey(roomId));
  if (!isRecord(value) || !isRecord(value.drafts)) return { open: null, drafts: {} };
  const drafts = Object.fromEntries(
    Object.entries(value.drafts).flatMap(([target, item]) => {
      const draft = cleanDraft(item);
      return draft ? [[target, draft]] : [];
    }),
  );
  return { open: typeof value.open === 'string' ? value.open : null, drafts };
}

function save(storage: JsonStorage, roomId: string, { open, drafts }: StoredDrafts): void {
  if (open === null && Object.keys(drafts).length === 0) storage.remove(draftKey(roomId));
  else storage.write(draftKey(roomId), { open, drafts });
}

/** 대상은 NEW_EXPENSE 또는 expense_id. */
export function createExpenseDrafts(storage: JsonStorage, roomId: string) {
  return {
    openTarget: (): string | null => load(storage, roomId).open,
    get: (target: string): ExpenseDraft | undefined => load(storage, roomId).drafts[target],
    put(target: string, draft: ExpenseDraft): void {
      const { drafts } = load(storage, roomId);
      const cleaned = cleanDraft(draft);
      if (cleaned)
        save(storage, roomId, { open: target, drafts: { ...drafts, [target]: cleaned } });
    },
    /** 시트를 닫는다. keep 이 아니면 입력값도 버린다. */
    close(target: string, keep: boolean): void {
      const drafts = { ...load(storage, roomId).drafts };
      if (!keep) delete drafts[target];
      save(storage, roomId, { open: null, drafts });
    },
    clearAll: (): void => storage.remove(draftKey(roomId)),
  };
}
