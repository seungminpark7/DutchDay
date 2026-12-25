/**
 * 인식한 지출 여러 건을 한 번에 확인하고 등록한다. 방과 빠른 정산이 같은 시트를 쓰므로 입력값은 모두
 * 방의 SheetForm 으로 두고, 빠른 정산은 넣을 때 ExpenseForm 으로 옮긴다. 초안은 메모리에만 둔다.
 */
import { ApiError } from './api';
import type { ApiClient, RoomKeys } from './api';
import type { PatchExpenseBody, ReceiptDraft, RoomExpense, RoomMember } from './api-types';
import { amountOf, emptySheetForm, markSent, newDraft } from './expense-form';
import type { ExpenseDraft, SheetForm } from './expense-form';
import { createToken } from './ids';
import { sortByPaidAt } from './paid-order';
import { submitExpense } from './quick';
import type { ExpenseForm, QuickDraft, QuickMember, Result } from './quick';
import { fillFromReceipt, fillQuickFromReceipt } from './receipt-draft';
import type { FilledReceipt } from './receipt-draft';
import type { ReceiptPhoto, ScannedReceipt } from './receipt-queue';
import { TITLE_MAX } from './text';
import { fillQuickFromVoice, fillSheetFromVoice, unknownNames } from './voice-draft';
import type { FilledVoice, VoiceDraft, VoicePerson } from './voice-draft';

/** 두 건 이상을 말했거나, 사진을 두 장 이상 골랐거나, 사진 한 장에 영수증이 여럿일 때의 결과. */
export type AutoBatch = {
  /** 읽지 못한 사진, 상한을 넘어 뺀 건수 같은 전체 안내. */
  readonly notes: readonly string[];
} & (
  | { readonly source: 'receipt'; readonly drafts: readonly ScannedReceipt[] }
  | { readonly source: 'voice'; readonly drafts: readonly VoiceDraft[] }
);

export interface BatchItem {
  readonly id: string;
  readonly form: SheetForm;
  /** 인식할 때의 안내. */
  readonly warnings: readonly string[];
  readonly unknownNames: readonly string[];
  /** 외화로 읽었거나 들었다. */
  readonly foreign: boolean;
  /** 금액을 잘못 읽었을 수 있다. 사용자가 금액을 고치면 꺼진다. */
  readonly uncertain: boolean;
  readonly photo?: ReceiptPhoto;
  /** 영수증에 찍힌 시각. */
  readonly time?: string;
}

const time = (draft: ReceiptDraft): string | undefined =>
  draft.time ?? draft.paid_at?.slice(-5) ?? undefined;

/** 건마다 빈 지출 폼에서 시작해 읽은 칸만 채운다. 영수증은 결제한 순서로 놓는다. */
function toItems(
  batch: AutoBatch,
  empty: SheetForm,
  context: { people: readonly VoicePerson[]; meId: string },
  fill: {
    receipt: (draft: ReceiptDraft) => FilledReceipt;
    voice: (draft: VoiceDraft, people: typeof context) => FilledVoice<Partial<SheetForm>>;
  },
): BatchItem[] {
  const item = (
    { patch, warnings }: FilledReceipt,
    foreign: boolean,
    extra: Partial<Pick<BatchItem, 'unknownNames' | 'uncertain' | 'photo' | 'time'>> = {},
  ): BatchItem => ({
    id: createToken(),
    form: { ...empty, ...patch },
    warnings,
    unknownNames: [],
    foreign,
    uncertain: false,
    ...extra,
  });
  return batch.source === 'receipt'
    ? sortByPaidAt(batch.drafts).map((draft) =>
        item(fill.receipt(draft), draft.currency !== null && draft.currency !== 'KRW', {
          uncertain: draft.uncertain === true,
          ...(draft.photo && { photo: draft.photo }),
          ...(time(draft) && { time: time(draft) }),
        }),
      )
    : batch.drafts.map((draft) =>
        item(fill.voice(draft, context), draft.amountKrw === null && draft.foreignAmount !== '', {
          unknownNames: unknownNames(draft, context),
        }),
      );
}

export function roomBatchItems(
  batch: AutoBatch,
  {
    members,
    expenses,
    today,
    payerId,
    meId,
  }: {
    members: readonly RoomMember[];
    expenses: readonly RoomExpense[];
    today: string;
    /** 누가 냈는지 듣지 못한 건의 결제자. */
    payerId: string;
    meId: string;
  },
): BatchItem[] {
  const empty = emptySheetForm(today, payerId, members);
  const people = members.map((member) => ({ id: member.member_id, name: member.name }));
  return toItems(
    batch,
    empty,
    { people, meId },
    {
      receipt: (draft) => fillFromReceipt(empty, draft, { expenses, today }),
      voice: fillSheetFromVoice,
    },
  );
}

/** 첫 번째 사람이 나(총무)다. */
export function quickBatchItems(
  batch: AutoBatch,
  { members, today }: { members: readonly QuickMember[]; today: string },
): BatchItem[] {
  const meId = members[0]?.id ?? '';
  return toItems(
    batch,
    emptySheetForm(today, meId),
    { people: members, meId },
    { receipt: fillQuickFromReceipt, voice: fillQuickFromVoice },
  );
}

const digits = (text: string | undefined): string => (text ?? '').replace(/,/g, '');

/** 카드의 칸을 고친다. 금액을 고쳤으면 사용자가 확인한 것으로 본다(자릿수 쉼표만 바뀐 것은 아니다). */
export function editItem(item: BatchItem, patch: Partial<SheetForm>): BatchItem {
  const checked = (['amount', 'foreign', 'billed'] as const).some(
    (key) => patch[key] !== undefined && digits(patch[key]) !== digits(item.form[key]),
  );
  return {
    ...item,
    form: { ...item.form, ...patch },
    uncertain: item.uncertain && !checked,
  };
}

/** 카드에 붙이는 짧은 표시. 금액은 고치면 바로 사라지게 지금 값으로 본다. */
export function batchBadges({
  form,
  foreign,
  uncertain,
  unknownNames: names,
}: BatchItem): string[] {
  const missing = amountOf(form) === null;
  return [
    ...(form.currency !== '' || (foreign && missing)
      ? ['외화 환산 확인 필요']
      : missing
        ? ['금액 누락']
        : []),
    ...(uncertain && (form.amount !== '' || form.foreign !== '') ? ['금액 확인 필요'] : []),
    ...(names.length > 0 ? ['미등록 이름'] : []),
  ];
}

/** 고른 건의 합계. 환불은 빼고, 금액을 적지 않은 건은 missing 으로 센다. */
export function batchTotal(items: readonly BatchItem[]): { total: number; missing: number } {
  let total = 0;
  let missing = 0;
  for (const { form } of items) {
    const amount = amountOf(form);
    if (amount === null) missing += 1;
    else total += form.refund ? -amount : amount;
  }
  return { total, missing };
}

// ─── 차수 붙이기 ────────────────────────────────────────────

/** '1차', '2차 회', '3 차'. '2차선'이나 '1차량'은 차수가 아니다. */
const HAS_ROUND = /(?<!\d)\d{1,2}\s*차(?![선량원전시])/;

/**
 * 고른 건마다 제목 앞에 붙을 차수. before 건 뒤로 이어서 화면의 순서대로 센다. 제목이나 차수 칸에 이미 차수가
 * 있는 건에는 붙이지 않지만, 순서에는 넣는다(1차, 2차를 말하고 차수 없이 말한 다음 건은 3차다).
 */
export function batchRounds(
  selected: readonly BatchItem[],
  before: number,
): ReadonlyMap<string, string> {
  return new Map(
    selected.flatMap(({ id, form }, index) =>
      form.roundLabel.trim() !== '' || HAS_ROUND.test(form.title)
        ? []
        : [[id, `${before + index + 1}차`] as const],
    ),
  );
}

/** 제목 앞에 차수를 붙인다. 제목의 상한을 넘으면 뒤를 자른다. */
export const withRound = (item: BatchItem, round: string | undefined): BatchItem =>
  round === undefined
    ? item
    : {
        ...item,
        form: {
          ...item.form,
          title: [...`${round} ${item.form.title.trim()}`].slice(0, TITLE_MAX).join('').trim(),
        },
      };

// ─── 빠른 정산에 넣기 ───────────────────────────────────────

const quickForm = (form: SheetForm): ExpenseForm => ({
  editingId: null,
  amount: form.amount,
  title: form.title,
  roundLabel: form.roundLabel,
  payerId: form.payerId,
  payers: form.payers,
  amountFromPayers: form.amountFromPayers,
  excludedIds: form.excludedIds,
  splitType: form.splitType === 'exact' ? 'exact' : 'equal',
  exact: form.exact,
});

/**
 * 모두 넣거나, 하나라도 받을 수 없으면 아무것도 넣지 않는다. 입력 칸에 적던 한 건은 그대로 둔다.
 * autoRound 를 끄면 차수 칸을 비운 건에 차수를 저절로 채우지 않는다(제목에 붙였거나 붙이지 않기로 했다).
 */
export function addQuickExpenses(
  draft: QuickDraft,
  forms: readonly SheetForm[],
  today: string,
  autoRound = true,
): Result<QuickDraft> {
  let next = draft;
  for (const form of forms) {
    const added = submitExpense({ ...next, form: quickForm(form) }, today);
    if (!added.ok) return added;
    next = added.value;
    if (!autoRound && form.roundLabel.trim() === '') {
      const last = next.expenses.length - 1;
      next = {
        ...next,
        expenses: next.expenses.map((item, at) =>
          at === last ? { ...item, roundLabel: '' } : item,
        ),
      };
    }
  }
  return { ok: true, value: { ...next, form: draft.form } };
}

// ─── 방에 등록하기 ──────────────────────────────────────────

/** 다시 보낼 때 쓰는 ID. 시트가 열려 있는 동안 건마다 하나씩 둔다. */
export type SentDrafts = Map<string, ExpenseDraft>;

export interface BatchEntry {
  readonly id: string;
  readonly form: SheetForm;
  readonly body: PatchExpenseBody;
}

/** 연결 실패와 429·5xx 는 조금 기다려 같은 요청을 한 번 더 보낸다. */
const RETRY_WAIT_MS = 1_500;
const isTemporary = (error: unknown): boolean =>
  error instanceof ApiError && (error.status === 0 || error.status === 429 || error.status >= 500);

export interface BatchSendResult {
  /** 앞서 보낸 요청이 이미 저장돼 있어, 그 뒤에 고친 내용은 넣지 않은 건수. */
  readonly already: number;
  readonly failed: { readonly id: string; readonly error: unknown } | null;
}

/**
 * 한 건씩 차례로 등록하고 실패한 곳에서 멈춘다. 본문이 그대로면 같은 op_id 로 다시 보내므로, 응답을 잃은
 * 뒤 다시 눌러도 두 번 등록되지 않는다. 고쳐서 다시 보내도 expense_id 는 같다.
 */
export async function sendBatch(
  api: Pick<ApiClient, 'createExpense'>,
  { roomId, keys }: { roomId: string; keys: RoomKeys },
  entries: readonly BatchEntry[],
  sent: SentDrafts,
  {
    onSaved = () => {},
    shouldStop = () => false,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  }: {
    onSaved?: (id: string) => void;
    shouldStop?: () => boolean;
    sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<BatchSendResult> {
  let already = 0;
  for (const { id, form, body } of entries) {
    const draft = markSent(sent.get(id) ?? newDraft(form), body);
    sent.set(id, draft);
    for (let retried = false; ; retried = true) {
      if (shouldStop()) return { already, failed: null };
      try {
        await api.createExpense(roomId, keys, draft.opId, {
          expense_id: draft.expenseId,
          ...body,
        });
        break;
      } catch (error) {
        if (error instanceof ApiError && error.code === 'ID_TAKEN') {
          already += 1;
          break;
        }
        if (retried || !isTemporary(error)) return { already, failed: { id, error } };
        await sleep(RETRY_WAIT_MS);
      }
    }
    onSaved(id);
  }
  return { already, failed: null };
}

/** 카드의 이름. 차수와 내용을 모두 비웠으면 순서로 부른다. */
export const batchItemTitle = ({ form }: BatchItem, index: number): string =>
  [form.roundLabel.trim(), form.title.trim()].filter(Boolean).join(' · ') || `지출 ${index + 1}`;
