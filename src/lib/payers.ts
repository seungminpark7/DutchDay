/** 여러 명이 나눠 낸 지출: 입력값, 남은 금액, 검증, 화면과 글에 적는 이름. 방과 빠른 정산이 함께 쓴다. */
import { CalcError, resolvePayers } from '../core/calc';
import type { Payer } from '../core/calc';
import { formatDigits, MAX_AMOUNT_KRW, parseAmount } from './amount';
import type { RoomExpense, RoomMember } from './api-types';
import { emptyOrLast, fieldProblem } from './form-field';
import type { FieldProblem } from './form-field';
import { formatWon } from './format';
import { isToken } from './ids';
import { memberName } from './room-view';
import { isRecord, safeText } from './storage';

/** 나눠 낸 한 사람. amount 는 화면에 보이는 콤마 문자열이며 환불이어도 양수로 적는다. */
export interface PayerInput {
  readonly id: string;
  readonly amount: string;
}

/** 지출 폼에서 결제자와 관련된 칸. */
export interface PayerFields {
  readonly amount: string;
  /** 한 명이 냈을 때의 결제자. 분할 결제하면 첫 번째 사람과 같다. */
  readonly payerId: string;
  /** 분할 결제하는 사람들을 고른 순서로. null 이면 한 명이 낸다. */
  readonly payers: readonly PayerInput[] | null;
  /** 총액을 직접 적지 않아 결제 금액의 합으로 채우는 중이다. */
  readonly amountFromPayers: boolean;
}

export const NO_PAYERS = { payers: null, amountFromPayers: false } as const;

export const payersTotal = (payers: readonly PayerInput[]): number =>
  payers.reduce((sum, payer) => sum + (parseAmount(payer.amount) ?? 0), 0);

/** 결제자를 바꾼다. 총액이 비어 있었으면 결제 금액의 합을 총액으로 채우고 계속 따라가게 한다. */
export function withPayers(
  form: Pick<PayerFields, 'amount' | 'amountFromPayers'>,
  payers: readonly PayerInput[],
): Partial<PayerFields> {
  const [first] = payers;
  const follow = form.amountFromPayers || form.amount === '';
  const total = payersTotal(payers);
  return {
    payers,
    ...(first && { payerId: first.id }),
    ...(follow &&
      total <= MAX_AMOUNT_KRW && {
        amount: total > 0 ? formatDigits(String(total)) : '',
        amountFromPayers: total > 0,
      }),
  };
}

/** 마지막 사람의 칸에 넣을 금액: 총액에서 다른 사람이 낸 금액을 뺀 것. 넣을 것이 없으면 null. */
export function restForLast(total: number, payers: readonly PayerInput[]): number | null {
  const rest = total - payersTotal(payers.slice(0, -1));
  return payers.length > 0 && rest > 0 ? rest : null;
}

/** 저장하기 전의 확인. 서버와 같은 엔진 규칙으로 보고, 첫 번째 사람이 대표 결제자가 된다. */
export function checkPayers(
  amountKrw: number,
  inputs: readonly PayerInput[],
): { ok: true; value: readonly Payer[] } | FieldProblem {
  const payers = inputs.map((item) => ({
    memberId: item.id,
    amountKrw: parseAmount(item.amount) ?? 0,
  }));
  try {
    return { ok: true, value: resolvePayers(amountKrw, payers[0]?.memberId ?? '', payers) };
  } catch (error) {
    const code = error instanceof CalcError ? error.code : '';
    if (code !== 'PAYER_AMOUNT_INVALID' && code !== 'PAYERS_SUM_MISMATCH') {
      return fieldProblem(
        code === 'PAYERS_TOO_FEW'
          ? '분할 결제한 사람을 두 명 이상 골라 주세요.'
          : '결제한 사람을 다시 골라 주세요.',
      );
    }
    const wrong = emptyOrLast(payers, (payer) => payer.amountKrw === 0);
    return fieldProblem(
      code === 'PAYER_AMOUNT_INVALID'
        ? '분할 결제한 사람마다 금액을 적어 주세요.'
        : '분할 결제한 금액의 합이 지출 금액과 같아야 해요.',
      wrong && `payer:${wrong.memberId}`,
    );
  }
}

/** 임시 저장에서 읽은 값. 모양이 다르면 한 명이 낸 것으로 본다. */
export function cleanPayers(value: unknown): readonly PayerInput[] | null {
  if (!Array.isArray(value)) return null;
  return value.flatMap((item: unknown) =>
    isRecord(item) && isToken(item.id) ? [{ id: item.id, amount: safeText(item.amount) }] : [],
  );
}

// ─── 이름 적기 ──────────────────────────────────────────────

export interface NamedPayer {
  readonly name: string;
  /** 부호 없는 금액. */
  readonly amountKrw: number;
}

/** 여러 명이 냈으면 사람별 이름과 금액. 한 명이 냈으면 null. */
export const namedPayers = (
  { payers }: Pick<RoomExpense, 'payers'>,
  members: readonly RoomMember[],
): readonly NamedPayer[] | null =>
  payers?.map((payer) => ({
    name: memberName(members, payer.member_id),
    amountKrw: Math.abs(payer.amount_krw),
  })) ?? null;

/** '지영', '지영 외 2명'. 카톡 글과 정산표처럼 짧게 적는 곳에 쓴다. */
export const shortPayers = (names: readonly string[]): string =>
  names.length > 1 ? `${names[0]} 외 ${names.length - 1}명` : (names[0] ?? '?');

/** 방 지출의 결제자를 짧게. */
export const payerNames = (
  { payer_id, payers }: Pick<RoomExpense, 'payer_id' | 'payers'>,
  members: readonly RoomMember[],
): string =>
  shortPayers(
    (payers?.map((payer) => payer.member_id) ?? [payer_id]).map((id) => memberName(members, id)),
  );

/** '지영 70,000원 · 민수 50,000원'. 모두의 내역을 적는 곳에 쓴다. */
export const fullPayers = (payers: readonly NamedPayer[]): string =>
  payers.map((payer) => `${payer.name} ${formatWon(payer.amountKrw)}`).join(' · ');
