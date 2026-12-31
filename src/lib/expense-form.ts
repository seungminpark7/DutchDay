/** 지출 바텀시트의 입력값, 검증, 임시 저장. */
import { MAX_AMOUNT_KRW, formatDigits, parseAmount } from './amount';
import type { MemberAmount, PatchExpenseBody, RoomExpense, RoomMember } from './api-types';
import { splitExpense } from '../core/calc';
import type { FxCurrency, Split } from '../core/calc';
import {
  foreignToKrw,
  formatForeign,
  formatRate,
  isFxCurrency,
  lastRate,
  parseForeign,
  parseRate,
} from './currency';
import { emptyOrLast, fieldProblem as fail } from './form-field';
import { createToken, isToken } from './ids';
import { checkPayers, cleanPayers, NO_PAYERS, withPayers } from './payers';
import type { PayerFields, PayerInput } from './payers';
import type { Result } from './quick';
import { isRecord, safeText, STORAGE_KEYS } from './storage';
import type { JsonStorage } from './storage';
import { ROUND_LABEL_MAX, textProblem, textProblemMessage, TITLE_MAX } from './text';

export const MEMO_MAX = 200;
export const NEW_EXPENSE = 'new';
/** 가중치 10 = 1인분(RULES.md §3.3). */
export const ONE_PORTION = 10;
export const PORTIONS: readonly { readonly value: number; readonly label: string }[] = [
  { value: 5, label: '0.5인분' },
  { value: 10, label: '1인분' },
  { value: 15, label: '1.5인분' },
  { value: 20, label: '2인분' },
  { value: 30, label: '3인분' },
  { value: 40, label: '4인분' },
  { value: 50, label: '5인분' },
];

export const portionLabel = (weight: number): string =>
  PORTIONS.find((item) => item.value === weight)?.label ?? `${weight / ONE_PORTION}인분`;

export type SplitType = Split['method'];

export interface SheetForm extends PayerFields {
  readonly title: string;
  /** 참여자는 전원 기본 선택이므로 빠진 사람만 적는다. */
  readonly excludedIds: readonly string[];
  readonly date: string;
  readonly roundLabel: string;
  readonly splitType: SplitType;
  readonly exact: Readonly<Record<string, string>>;
  readonly memo: string;
  /** 돌려받은 돈. 금액은 모두 양수로 적고 보낼 때 음수로 바꾼다. */
  readonly refund: boolean;
  /** 모아둔 회비에서 냈다. 결제자는 총무다. */
  readonly fromPool: boolean;
  /** 사람별 가중치. 없으면 멤버의 기본 인분. */
  readonly portions: Readonly<Record<string, number>>;
  /** 혼자 먹은 것(선차감). */
  readonly deductions: Readonly<Record<string, string>>;
  /** 빈 값이면 원화. 아니면 amount 대신 아래 세 칸으로 금액을 정한다. */
  readonly currency: FxCurrency | '';
  readonly foreign: string;
  /** 고시 단위(엔·동은 100)당 원화. */
  readonly rate: string;
  /** 실제 카드 청구액. 비우면 환산 금액을 쓴다. */
  readonly billed: string;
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

/** 기본 인분이 1인분이 아닌 멤버가 있으면 처음부터 인분으로 나눈다. */
export function emptySheetForm(
  today: string,
  payerId: string,
  members: readonly RoomMember[] = [],
): SheetForm {
  return {
    amount: '',
    title: '',
    payerId,
    ...NO_PAYERS,
    excludedIds: [],
    date: today,
    roundLabel: '',
    splitType: members.some((member) => member.default_weight !== ONE_PORTION) ? 'weight' : 'equal',
    exact: {},
    memo: '',
    refund: false,
    fromPool: false,
    portions: {},
    deductions: {},
    currency: '',
    foreign: '',
    rate: '',
    billed: '',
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
      expense?.payers?.some((payer) => payer.member_id === member.member_id) ||
      expense?.shares.some((share) => share.member_id === member.member_id),
  );
}

export function formFromExpense(expense: RoomExpense, members: readonly RoomMember[]): SheetForm {
  const { shares, currency, original_amount, fx_rate_snapshot, billed_krw_amount } = expense;
  const included = new Set(shares.map((share) => share.member_id));
  const digits = (value: number): string => formatDigits(String(Math.abs(value)));
  return {
    amount: digits(expense.amount_krw),
    title: expense.title ?? '',
    payerId: expense.payer_id,
    ...NO_PAYERS,
    ...(expense.payers && {
      payers: expense.payers.map((payer) => ({
        id: payer.member_id,
        amount: digits(payer.amount_krw),
      })),
    }),
    excludedIds: selectableMembers(members, expense)
      .map((member) => member.member_id)
      .filter((id) => !included.has(id)),
    date: expense.expense_date,
    roundLabel: expense.round_label ?? '',
    splitType: expense.split_type,
    exact:
      expense.split_type === 'exact'
        ? Object.fromEntries(shares.map((share) => [share.member_id, digits(share.amount_krw)]))
        : {},
    memo: expense.memo ?? '',
    refund: expense.amount_krw < 0,
    fromPool: expense.paid_from_pool,
    portions: Object.fromEntries(
      shares.flatMap((share) => (share.weight === null ? [] : [[share.member_id, share.weight]])),
    ),
    deductions: Object.fromEntries(
      shares.flatMap((share) =>
        share.deducted_amount === 0 ? [] : [[share.member_id, digits(share.deducted_amount)]],
      ),
    ),
    currency: currency ?? '',
    foreign:
      currency && original_amount !== null
        ? formatForeign(Math.abs(original_amount), currency)
        : '',
    rate: currency && fx_rate_snapshot !== null ? formatRate(fx_rate_snapshot, currency) : '',
    billed: billed_krw_amount === null ? '' : digits(billed_krw_amount),
  };
}

export const participantsOf = (form: SheetForm, members: readonly RoomMember[]): RoomMember[] =>
  members.filter((member) => !form.excludedIds.includes(member.member_id));

export const portionOf = (form: SheetForm, member: RoomMember): number =>
  form.portions[member.member_id] ?? member.default_weight;

/** 분할 결제할 수 없는 이유. 할 수 있으면 null. 서버도 같은 규칙으로 거부한다. */
export const splitPayBlocked = (form: SheetForm): string | null =>
  form.currency !== ''
    ? '외화 지출은 분할 결제할 수 없어요.'
    : form.fromPool
      ? '회비에서 낸 지출은 분할 결제할 수 없어요.'
      : null;

/** 실제로 적용되는 복수 결제자. 외화·회비를 고른 동안에는 적어 둔 값을 남기되 쓰지 않는다. */
export const activePayers = (form: SheetForm): readonly PayerInput[] | null =>
  splitPayBlocked(form) === null ? form.payers : null;

/** 외화 칸을 원화로 바꾼 금액. 다 적지 않았으면 null. */
export function convertedOf(form: SheetForm): number | null {
  if (form.currency === '') return null;
  const minor = parseForeign(form.foreign, form.currency);
  const rate = parseRate(form.rate, form.currency);
  return minor === null || rate === null ? null : foreignToKrw(minor, form.currency, rate);
}

/** 정산에 쓸 원화 금액(부호 없음). 외화면 청구액, 없으면 환산 금액이다. */
export const amountOf = (form: SheetForm): number | null =>
  form.currency === '' ? parseAmount(form.amount) : (parseAmount(form.billed) ?? convertedOf(form));

/**
 * 통화를 바꿀 때 함께 바꿀 칸. 원화와 외화의 숫자는 서로 옮기지 않는다. 옮기면 10,000,000원이
 * 10,000,000달러가 되어 환율이 곱해진다.
 *
 * - 원화 → 외화: 적은 원화 금액을 비운다.
 * - 외화 → 외화: 현지 금액은 두고(그 통화로 읽을 수 없으면 비움), 환율과 청구액은 앞 통화의 것이라 바꾼다.
 * - 외화 → 원화: 화면에 보이던 원화 금액(청구액이나 환산 금액)을 잇는다. 없으면 비우고, 남겨 둔 분할
 *   결제가 있으면 그 합으로 채운다.
 */
export function changeCurrency(
  form: SheetForm,
  currency: FxCurrency | '',
  expenses: readonly RoomExpense[],
): Partial<SheetForm> {
  const cleared = { amount: '', amountFromPayers: false, foreign: '', rate: '', billed: '' };
  if (currency !== '') {
    const kept = form.currency !== '' && parseForeign(form.foreign, currency) !== null;
    return {
      ...cleared,
      currency,
      foreign: kept ? form.foreign : '',
      rate: lastRate(expenses, currency),
    };
  }
  const krw = form.currency === '' ? null : amountOf(form);
  return {
    ...cleared,
    ...(krw !== null
      ? { amount: formatDigits(String(krw)) }
      : form.payers && withPayers(cleared, form.payers)),
    currency,
  };
}

/** 직접 지정에서 아직 나누지 않은 금액. 음수면 더 나눈 것이다. */
export function remainderOf(form: SheetForm, members: readonly RoomMember[]): number {
  return participantsOf(form, members).reduce(
    (rest, member) => rest - (parseAmount(form.exact[member.member_id] ?? '') ?? 0),
    amountOf(form) ?? 0,
  );
}

/** 참여자의 혼자 먹은 금액. 비었거나 0 이면 뺀다. */
const deductionsOf = (form: SheetForm, participants: readonly RoomMember[]): MemberAmount[] =>
  participants.flatMap(({ member_id }) => {
    const amount_krw = parseAmount(form.deductions[member_id] ?? '') ?? 0;
    return amount_krw > 0 ? [{ member_id, amount_krw }] : [];
  });

/** 저장하기 전에 보여 줄 각자 몫(부호 없음). 아직 나눌 수 없으면 null. 서버와 같은 엔진으로 계산한다. */
export function previewShares(
  form: SheetForm,
  members: readonly RoomMember[],
): ReadonlyMap<string, number> | null {
  const amount = amountOf(form);
  const participants = participantsOf(form, members);
  if (amount === null || form.splitType === 'exact') return null;
  const deductions = deductionsOf(form, participants).map((item) => ({
    memberId: item.member_id,
    amountKrw: item.amount_krw,
  }));
  try {
    const shares = splitExpense(
      amount,
      form.splitType === 'equal'
        ? { method: 'equal', memberIds: participants.map((m) => m.member_id), deductions }
        : {
            method: 'weight',
            weights: participants.map((m) => ({
              memberId: m.member_id,
              weight: portionOf(form, m),
            })),
            deductions,
          },
    );
    return new Map(shares.map((share) => [share.memberId, share.amountKrw]));
  } catch {
    return null;
  }
}

/** 접어 둔 '더 보기' 안에서 바꾼 것. 접힌 채로도 무엇이 적용됐는지 보이게 한다. */
export function appliedOptions(form: SheetForm, members: readonly RoomMember[]): string[] {
  return [
    form.refund && '환불',
    form.currency !== '' && form.currency,
    form.splitType === 'exact' && '직접 지정',
    form.splitType === 'weight' && '인분',
    form.splitType !== 'exact' &&
      deductionsOf(form, participantsOf(form, members)).length > 0 &&
      '혼자 먹은 것',
  ].filter((label) => label !== false);
}

/** 서버(routes/expenses.ts)가 받을 본문. 고쳐서 보내지 않고 문제를 알려 준다. */
export function buildExpenseBody(
  form: SheetForm,
  members: readonly RoomMember[],
): Result<PatchExpenseBody> {
  const { currency } = form;
  const foreign = currency === '' ? null : parseForeign(form.foreign, currency);
  const rate = currency === '' ? null : parseRate(form.rate, currency);
  if (currency !== '') {
    if (foreign === null) return fail('현지 금액을 확인해 주세요.', 'foreign');
    if (rate === null) return fail('환율을 확인해 주세요.', 'rate');
  }
  const amount = amountOf(form);
  if (amount === null || amount <= 0 || amount > MAX_AMOUNT_KRW) {
    return currency === ''
      ? fail('금액을 입력해 주세요.', 'amount')
      : fail(
          '원화로 바꾼 금액이 너무 작거나 커요.',
          parseAmount(form.billed) === null ? 'foreign' : 'billed',
        );
  }
  // 환불은 모든 금액의 부호를 바꾼다. 0 은 -0 이 되지 않게 둔다.
  const signed = (value: number): number => (form.refund && value !== 0 ? -value : value);
  for (const [label, at, max] of [
    ['내용', 'title', TITLE_MAX],
    ['차수', 'roundLabel', ROUND_LABEL_MAX],
    // 메모는 줄바꿈을 받지 않는 한 줄 입력이다.
    ['메모', 'memo', MEMO_MAX],
  ] as const) {
    const problem = textProblem(form[at], max);
    if (problem && problem !== 'EMPTY') {
      return fail(`${label}: ${textProblemMessage(problem, max)}`, at);
    }
  }
  const several = activePayers(form);
  const paid = several && checkPayers(amount, several);
  if (paid && !paid.ok) return paid;
  const payers = paid && paid.value;
  const payerIds = payers?.map((payer) => payer.memberId) ?? [form.payerId];
  if (!payerIds.every((id) => members.some((member) => member.member_id === id))) {
    return fail('결제한 사람을 골라 주세요.');
  }
  const participants = participantsOf(form, members);
  if (participants.length === 0) return fail('함께한 사람을 한 명 이상 골라 주세요.');
  if (form.splitType === 'exact' && remainderOf(form, members) !== 0) {
    const wrong = emptyOrLast(
      participants,
      (member) => parseAmount(form.exact[member.member_id] ?? '') === null,
    );
    return fail('나눈 금액의 합이 지출 금액과 같아야 해요.', wrong && `exact:${wrong.member_id}`);
  }
  const deductions = deductionsOf(form, participants).map((item) => ({
    ...item,
    amount_krw: signed(item.amount_krw),
  }));
  if (form.splitType !== 'exact') {
    if (Math.abs(deductions.reduce((sum, item) => sum + item.amount_krw, 0)) > amount) {
      const last = deductions.at(-1);
      return fail('혼자 먹은 금액이 지출 금액보다 커요.', last && `deduction:${last.member_id}`);
    }
    // 남은 금액이 있는데 나눌 사람이 없는 경우다(모두 0인분).
    if (!previewShares(form, members)) return fail('나눌 인분을 확인해 주세요.');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date)) return fail('날짜를 골라 주세요.', 'date');
  const billed = parseAmount(form.billed);
  const extra = deductions.length > 0 ? { deductions } : {};
  return {
    ok: true,
    value: {
      payer_id: payerIds[0] ?? form.payerId,
      ...(payers && {
        payers: payers.map((payer) => ({
          member_id: payer.memberId,
          amount_krw: signed(payer.amountKrw),
        })),
      }),
      amount_krw: signed(amount),
      split:
        form.splitType === 'equal'
          ? { type: 'equal', member_ids: participants.map((m) => m.member_id), ...extra }
          : form.splitType === 'weight'
            ? {
                type: 'weight',
                weights: participants.map((member) => ({
                  member_id: member.member_id,
                  weight: portionOf(form, member),
                })),
                ...extra,
              }
            : {
                type: 'exact',
                shares: participants.map((member) => ({
                  member_id: member.member_id,
                  amount_krw: signed(parseAmount(form.exact[member.member_id] ?? '') ?? 0),
                })),
              },
      fx:
        currency === '' || foreign === null || rate === null
          ? null
          : {
              currency,
              original_amount: signed(foreign),
              fx_rate_snapshot: rate,
              billed_krw_amount: billed === null ? null : signed(billed),
            },
      paid_from_pool: form.fromPool,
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
  const texts = (item: unknown): Record<string, string> =>
    isRecord(item)
      ? Object.fromEntries(Object.entries(item).map(([id, value]) => [id, text(value)]))
      : {};
  const currency = isFxCurrency(form.currency) ? form.currency : '';
  // 콤마 없이 적은 9자리 이상 금액이 계좌번호로 가려지지 않게 콤마를 넣어 둔다.
  const minor =
    currency !== '' && typeof form.foreign === 'string'
      ? parseForeign(form.foreign, currency)
      : null;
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
      splitType:
        form.splitType === 'exact' || form.splitType === 'weight' ? form.splitType : 'equal',
      exact: texts(form.exact),
      memo: text(form.memo),
      // 아래는 Phase 2 에서 늘었다. 그 전에 저장한 값에는 없다.
      refund: form.refund === true,
      fromPool: form.fromPool === true,
      portions: isRecord(form.portions)
        ? Object.fromEntries(
            Object.entries(form.portions).filter((entry): entry is [string, number] =>
              Number.isInteger(entry[1]),
            ),
          )
        : {},
      deductions: texts(form.deductions),
      currency,
      foreign:
        currency !== '' && minor !== null ? formatForeign(minor, currency) : text(form.foreign),
      rate: text(form.rate),
      billed: text(form.billed),
      // 복수 결제자는 그 뒤에 늘었다.
      payers: cleanPayers(form.payers),
      amountFromPayers: form.amountFromPayers === true,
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
