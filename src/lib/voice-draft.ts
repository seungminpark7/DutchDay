/**
 * '말로 적기'의 결과를 지출 폼의 입력값으로 옮긴다. 모델의 답을 믿지 않고 필드마다 다시 검사하며,
 * 저장은 사용자가 확인하고 누를 때만 한다. 알아듣지 못한 것은 건너뛰고 안내(warnings)로 알린다.
 */
import { formatDigits, MAX_AMOUNT_KRW, parseAmount } from './amount';
import type { SheetForm } from './expense-form';
import { cleanTitle, neutralizeFormula } from './import-rows';
import { parseKoreanWon } from './korean-amount';
import { NO_PAYERS, payersTotal } from './payers';
import type { PayerInput } from './payers';
import type { ExpenseForm } from './quick';
import { toMemo } from './receipt-draft';
import { isRecord } from './storage';
import { NAME_MAX, redactAccountNumbers, ROUND_LABEL_MAX } from './text';

export const VOICE_NOTICE = '말한 내용으로 채웠어요. 금액과 사람을 확인해 주세요.';
/** 최대 녹음 시간. 지나면 저절로 끝낸다. */
export const VOICE_MAX_MS = 60_000;
/** 한 번 말해서 넣을 수 있는 지출 수. */
export const VOICE_MAX_DRAFTS = 20;
/** 이보다 긴 목록은 잘못된 답이라 뒤를 보지 않는다. */
const MAX_ANSWERS = 200;

/** 참여자 상한(50명)보다 긴 목록은 잘못된 답이다. */
const MAX_PEOPLE = 50;

export interface NamedAmount {
  readonly name: string;
  /** 듣지 못했거나 읽을 수 없으면 null. */
  readonly amountKrw: number | null;
}

/** 모두 선택 항목이다. 없으면 듣지 못한 것이다. */
export interface VoiceDraft {
  readonly title: string;
  readonly roundLabel: string;
  readonly amountKrw: number | null;
  /** 외화로 말한 금액의 원문. 예: '50 USD'. */
  readonly foreignAmount: string;
  readonly payerName: string;
  readonly payers: readonly NamedAmount[];
  readonly excludedNames: readonly string[];
  readonly participantNames: readonly string[];
  readonly splitType: 'equal' | 'exact' | null;
  readonly exactShares: readonly NamedAmount[];
  readonly memo: string;
}

const cleanWon = (value: unknown): number | null => {
  const amount = typeof value === 'string' ? parseKoreanWon(value) : value;
  return typeof amount === 'number' &&
    Number.isSafeInteger(amount) &&
    amount > 0 &&
    amount <= MAX_AMOUNT_KRW
    ? amount
    : null;
};

const cut = (text: string, max: number): string => [...text].slice(0, max).join('').trim();
const cleanShort = (value: unknown, max: number): string =>
  typeof value === 'string' ? cut(neutralizeFormula(redactAccountNumbers(value)), max) : '';
const cleanName = (value: unknown): string => cleanShort(value, NAME_MAX);

const list = (value: unknown): readonly unknown[] =>
  Array.isArray(value) ? value.slice(0, MAX_PEOPLE) : [];
const cleanNames = (value: unknown): string[] => [
  ...new Set(
    list(value)
      .map(cleanName)
      .filter((name) => name !== ''),
  ),
];
const cleanAmounts = (value: unknown): NamedAmount[] =>
  list(value).flatMap((item) => {
    const name = isRecord(item) ? cleanName(item.name) : '';
    return isRecord(item) && name ? [{ name, amountKrw: cleanWon(item.amountKrw) }] : [];
  });

/** 쓸 만한 것이 하나도 없으면(지출 이야기가 아니면) null. */
export function parseVoiceDraft(answer: unknown): VoiceDraft | null {
  if (!isRecord(answer)) return null;
  const { splitType, amountKrw } = answer;
  const won = cleanWon(amountKrw);
  const draft: VoiceDraft = {
    title: typeof answer.title === 'string' ? cleanTitle(answer.title) : '',
    roundLabel: cleanShort(answer.roundLabel, ROUND_LABEL_MAX),
    amountKrw: won,
    // 원화 칸에 '50달러'라고 답한 것도 외화로 본다.
    foreignAmount:
      cleanShort(answer.foreignAmount, NAME_MAX) ||
      (won === null && typeof amountKrw === 'string' && /\d/.test(amountKrw)
        ? cleanShort(amountKrw, NAME_MAX)
        : ''),
    payerName: cleanName(answer.payerName),
    payers: cleanAmounts(answer.payers),
    excludedNames: cleanNames(answer.excludedNames),
    participantNames: cleanNames(answer.participantNames),
    splitType: splitType === 'equal' || splitType === 'exact' ? splitType : null,
    exactShares: cleanAmounts(answer.exactShares),
    memo: typeof answer.memo === 'string' ? toMemo(answer.memo) : '',
  };
  // '균등'만으로는 지출을 말했다고 보지 않는다.
  const heard = Object.entries(draft).some(
    ([key, value]) =>
      key !== 'splitType' &&
      value !== null &&
      (typeof value === 'number' || (value as string | readonly unknown[]).length > 0),
  );
  return heard ? draft : null;
}

export interface VoiceDrafts {
  /** 말한 순서. 지출 이야기가 아니면 비어 있다. */
  readonly drafts: readonly VoiceDraft[];
  /** 상한을 넘어 뺀 건수. */
  readonly dropped: number;
}

/**
 * 여러 건의 답. 한 건은 바깥 칸에, 두 건부터는 expenses 에 온다. 모델이 섞어 답해도 말한 지출을 잃지 않게,
 * 바깥 칸에 내용과 금액이 다 있으면 한 건으로 본다. 다만 모든 건의 합계이거나 이미 있는 건이면 뺀다.
 */
export function parseVoiceDrafts(answer: unknown): VoiceDrafts {
  const listed = isRecord(answer) ? answer.expenses : answer;
  const items = (Array.isArray(listed) ? listed.slice(0, MAX_ANSWERS) : []).flatMap(
    (item: unknown) => parseVoiceDraft(item) ?? [],
  );
  const outer = parseVoiceDraft(answer);
  const total = items.reduce((sum, item) => sum + (item.amountKrw ?? 0), 0);
  const missing =
    outer !== null &&
    (items.length === 0 ||
      (outer.title !== '' &&
        outer.amountKrw !== null &&
        outer.amountKrw !== total &&
        !items.some((item) => item.title === outer.title && item.amountKrw === outer.amountKrw)));
  const all = missing ? [outer, ...items] : items;
  return {
    drafts: all.slice(0, VOICE_MAX_DRAFTS),
    dropped: Math.max(0, all.length - VOICE_MAX_DRAFTS),
  };
}

// ─── 이름 맞추기 ────────────────────────────────────────────

export interface VoicePerson {
  readonly id: string;
  readonly name: string;
}

const SPEAKER = new Set(['나', '내', '내가', '저', '제', '제가', '본인']);
const normalize = (name: string): string => name.normalize('NFC').replace(/\s+/g, '').toLowerCase();

/** 말한 이름에 맞는 한 사람. 없거나 둘 이상이면 null. meId 는 말하는 사람이며 모르면 빈 값. */
export function matchPerson(
  spoken: string,
  people: readonly VoicePerson[],
  meId: string,
): VoicePerson | null {
  const heard = normalize(spoken);
  const bare = heard.replace(/(?<=.)(?:님|씨)$/, '');
  const only = (test: (name: string) => boolean): VoicePerson | null => {
    const found = people.filter((person) => test(normalize(person.name)));
    return found.length === 1 ? (found[0] ?? null) : null;
  };
  const exact = only((name) => name === heard) ?? only((name) => name === bare);
  if (exact) return exact;
  if (SPEAKER.has(heard)) return people.find((person) => person.id === meId) ?? null;
  // '김민수'를 '민수'라고 부르거나 그 반대.
  return [...bare].length < 2
    ? null
    : only((name) => name.endsWith(bare) || ([...name].length >= 2 && bare.endsWith(name)));
}

/** 말했지만 참여자 중에서 찾지 못한 이름. */
export function unknownNames(
  { payerName, payers, excludedNames, participantNames, exactShares }: VoiceDraft,
  { people, meId }: { people: readonly VoicePerson[]; meId: string },
): string[] {
  const spoken = [
    payerName,
    ...excludedNames,
    ...participantNames,
    ...[...payers, ...exactShares].map((item) => item.name),
  ];
  return [...new Set(spoken)].filter((name) => name !== '' && !matchPerson(name, people, meId));
}

// ─── 폼 채우기 ──────────────────────────────────────────────

/** 방의 지출 시트와 빠른 정산의 폼에 함께 있는 칸. */
type SharedForm = Pick<
  ExpenseForm,
  | 'amount'
  | 'title'
  | 'roundLabel'
  | 'payerId'
  | 'payers'
  | 'amountFromPayers'
  | 'excludedIds'
  | 'splitType'
  | 'exact'
>;
export type VoicePatch = Partial<SharedForm>;

export interface FilledVoice<T> {
  /** 들은 항목만 담는다. 나머지 칸은 사용자가 적은 값이 남는다. */
  readonly patch: T;
  readonly warnings: readonly string[];
}

const wonText = (amount: number): string => formatDigits(String(amount));

interface Matched {
  readonly person: VoicePerson;
  readonly amountKrw: number | null;
}

export function fillFromVoice(
  draft: VoiceDraft,
  { people, meId }: { people: readonly VoicePerson[]; meId: string },
): FilledVoice<VoicePatch> {
  const patch: { -readonly [K in keyof SharedForm]?: SharedForm[K] } = {};
  const warnings: string[] = [];
  const unknown = new Set<string>();

  const find = (name: string): VoicePerson | null => {
    const person = matchPerson(name, people, meId);
    if (!person) unknown.add(name);
    return person;
  };
  const findAll = (names: readonly string[]): VoicePerson[] => [
    ...new Set(names.map(find).filter((person) => person !== null)),
  ];
  /** 같은 사람을 두 번 말하면 처음 것만 쓴다. */
  const findAmounts = (items: readonly NamedAmount[]): Matched[] => {
    const seen = new Set<string>();
    return items.flatMap(({ name, amountKrw }) => {
      const person = find(name);
      if (!person || seen.has(person.id)) return [];
      seen.add(person.id);
      return [{ person, amountKrw }];
    });
  };

  if (draft.title) patch.title = draft.title;
  if (draft.roundLabel) patch.roundLabel = draft.roundLabel;

  const payers = findAmounts(draft.payers);
  const shares = findAmounts(draft.exactShares);
  /** 모두의 금액을 들었을 때만 합을 총액으로 쓴다. */
  const sumOf = (items: readonly Matched[], heard: readonly NamedAmount[]): number | null => {
    if (items.length === 0 || items.length !== heard.length) return null;
    const total = items.reduce((sum, item) => sum + (item.amountKrw ?? NaN), 0);
    return total > 0 && total <= MAX_AMOUNT_KRW ? total : null;
  };
  const fromPayers = payers.length > 1 ? sumOf(payers, draft.payers) : null;
  const total = draft.amountKrw ?? fromPayers ?? sumOf(shares, draft.exactShares);

  if (total !== null) {
    patch.amount = wonText(total);
    patch.amountFromPayers = draft.amountKrw === null && fromPayers !== null;
  } else if (draft.foreignAmount) {
    warnings.push(`외화(${draft.foreignAmount})로 들었어요. 원화로 낸 금액을 적어 주세요.`);
  } else {
    warnings.push('금액은 듣지 못했어요. 직접 적어 주세요.');
  }

  // 결제한 사람
  if (payers.length > 1) {
    const missing = payers.filter((item) => item.amountKrw === null);
    const rest = (total ?? 0) - payers.reduce((sum, { amountKrw }) => sum + (amountKrw ?? 0), 0);
    const inputs: PayerInput[] = payers.map(({ person, amountKrw }) => ({
      id: person.id,
      // 한 사람의 금액만 빠졌으면 총액의 나머지다.
      amount:
        amountKrw !== null
          ? wonText(amountKrw)
          : missing.length === 1 && rest > 0
            ? wonText(rest)
            : '',
    }));
    patch.payers = inputs;
    patch.payerId = inputs[0]?.id ?? '';
    if (inputs.some((input) => parseAmount(input.amount) === null)) {
      warnings.push('나눠 낸 사람마다 낸 금액을 적어 주세요.');
    } else if (total !== null && payersTotal(inputs) !== total) {
      warnings.push('나눠 낸 금액의 합이 총액과 달라요. 확인해 주세요.');
    }
  } else {
    const payer = payers[0]?.person ?? (draft.payerName ? find(draft.payerName) : null);
    if (payer) Object.assign(patch, { payerId: payer.id, ...NO_PAYERS });
  }

  // 함께한 사람
  const excluded = findAll(draft.excludedNames);
  const included = findAll(draft.participantNames);
  let excludedIds: readonly string[] | null = null;
  if (excluded.length > 0) {
    excludedIds = excluded.map((person) => person.id);
  } else if (included.length > 0) {
    excludedIds = people.filter((person) => !included.includes(person)).map(({ id }) => id);
  }

  // 나누는 방법
  if (draft.splitType === 'exact' || shares.length > 0) {
    patch.splitType = 'exact';
    patch.exact = Object.fromEntries(
      shares.flatMap(({ person, amountKrw }) =>
        amountKrw === null ? [] : [[person.id, wonText(amountKrw)]],
      ),
    );
    const sum = shares.reduce((acc, { amountKrw }) => acc + (amountKrw ?? 0), 0);
    if (shares.length === 0 || shares.some((share) => share.amountKrw === null)) {
      warnings.push('사람마다 나눌 금액을 적어 주세요.');
    } else if (sum !== total) {
      warnings.push('직접 나눈 금액의 합이 총액과 달라요. 확인해 주세요.');
    } else if (excludedIds === null) {
      // 들은 금액으로 총액이 다 나뉘었으면 나머지는 함께하지 않은 사람이다.
      const ids = new Set(shares.map((share) => share.person.id));
      excludedIds = people.filter((person) => !ids.has(person.id)).map(({ id }) => id);
    }
  } else if (draft.splitType === 'equal') {
    patch.splitType = 'equal';
  }

  if (excludedIds !== null) {
    if (excludedIds.length < people.length) patch.excludedIds = excludedIds;
    else warnings.push('모두 빠진 것으로 들었어요. 함께한 사람을 골라 주세요.');
  }
  if (unknown.size > 0) {
    warnings.push(`참여자에 없는 이름이 있어요: ${[...unknown].join(', ')}`);
  }
  return { patch, warnings };
}

/** 방의 지출 시트. 메모 칸이 있고, 외화·회비를 골라 두었으면 들은 원화 금액과 결제자에 맞게 되돌린다. */
export function fillSheetFromVoice(
  draft: VoiceDraft,
  context: { people: readonly VoicePerson[]; meId: string },
): FilledVoice<Partial<SheetForm>> {
  const { patch, warnings } = fillFromVoice(draft, context);
  return {
    patch: {
      ...patch,
      ...(patch.amount && { currency: '', foreign: '', rate: '', billed: '' }),
      ...(patch.payerId && { fromPool: false }),
      ...(draft.memo && { memo: draft.memo }),
    },
    warnings,
  };
}

/** 빠른 정산에는 메모 칸이 없다. */
export function fillQuickFromVoice(
  draft: VoiceDraft,
  context: { people: readonly VoicePerson[]; meId: string },
): FilledVoice<VoicePatch> {
  const { patch, warnings } = fillFromVoice(draft, context);
  return {
    patch,
    warnings: draft.memo ? [...warnings, `메모 칸이 없어 넣지 못했어요: ${draft.memo}`] : warnings,
  };
}
