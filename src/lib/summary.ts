/** 카카오톡에 붙여넣는 정산 요약. 링크와 키는 넣지 않는다. */
import { formatWon } from './format';
import { transferLines } from './transfer-rows';
import type { TransferRow } from './transfer-rows';

export interface SummaryInput {
  readonly title: string;
  readonly memberCount: number;
  readonly expenses: readonly {
    readonly label: string;
    readonly amountKrw: number;
    readonly payerName: string;
    readonly participantCount: number;
  }[];
  readonly transfers: readonly TransferRow[];
  readonly appliedUnit: number;
  /** '지출 항목 넣기'. 꺼도 총 지출은 적는다. */
  readonly includeItems?: boolean;
  /** 넣기로 한 때만 넘긴다. 받는 사람 이름과 계좌·카카오페이 줄. */
  readonly payment?: { readonly name: string; readonly lines: readonly string[] } | null;
}

export type SummaryExpense = SummaryInput['expenses'][number];

/** '지영 결제', 환불이면 '지영 환불 수령'. 단톡방·개인 메시지와 빠른 정산이 함께 쓴다. */
export const payerLabel = (payerName: string, amountKrw: number): string =>
  `${payerName} ${amountKrw < 0 ? '환불 수령' : '결제'}`;

export const expenseLine = ({
  label,
  amountKrw,
  payerName,
  participantCount,
}: SummaryExpense): string =>
  `- ${label} ${amountKrw < 0 ? '환불 ' : ''}${formatWon(Math.abs(amountKrw))} (${payerLabel(payerName, amountKrw)}, ${participantCount}명)`;

export function buildSummaryText({
  title,
  memberCount,
  expenses,
  transfers,
  appliedUnit,
  includeItems = true,
  payment = null,
}: SummaryInput): string {
  const [first, ...rest] = payment?.lines ?? [];
  const total = expenses.reduce((sum, expense) => sum + expense.amountKrw, 0);
  return [
    `[DutchDay 정산] ${title}`,
    `총 지출 ${formatWon(total)} · ${memberCount}명`,
    '',
    '■ 보낼 돈',
    ...transferLines(transfers),
    ...(payment && first !== undefined
      ? ['', '■ 입금 안내', `- ${payment.name}: ${first}`, ...rest.map((line) => `  ${line}`)]
      : []),
    ...(includeItems && expenses.length > 0
      ? ['', '■ 지출 내역', ...expenses.map(expenseLine)]
      : []),
    ...(appliedUnit > 1 ? ['', `※ ${appliedUnit}원 단위로 맞췄어요`] : []),
  ].join('\n');
}
