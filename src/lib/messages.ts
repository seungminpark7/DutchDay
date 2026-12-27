/**
 * 링크를 열지 않는 사람에게 보내는 글: 단톡방 전체용과 한 사람용. 방 링크와 키는 넣지 않는다.
 * 계좌번호와 카카오페이 링크는 payInfo 를 넘길 때만 들어간다. 만든 글은 저장하지 않는다.
 */
import type { PlanLineView, RoomExpense, RoomView, TransferSheetView } from './api-types';
import { foreignLabel } from './currency';
import { ONE_PORTION, portionLabel } from './expense-form';
import { formatWon, localDate } from './format';
import { isKakaoPayLink } from './kakaopay';
import { withHonorific } from './names';
import { payerNames } from './payers';
import {
  activeMembers,
  approvedOf,
  breakdownOf,
  dateLabel,
  expenseLabel,
  isPending,
  memberName,
  totalOf,
} from './room-view';
import type { BreakdownItem } from './room-view';
import { expenseLine, payerLabel } from './summary';
import { orderTransfers, transferLines, transferRows } from './transfer-rows';
import type { TransferEntry, TransferRow } from './transfer-rows';

/** 송금 시트 응답 중 글에 넣는 부분. */
export type PayInfo = Pick<TransferSheetView, 'accounts' | 'kakaopay'>;

const signedWon = (amount: number): string =>
  `${amount > 0 ? '+' : '-'}${formatWon(Math.abs(amount))}`;

/** 받는 사람의 계좌와 카카오페이 링크. 없으면 빈 배열. */
export function payLines(payInfo: PayInfo, memberId: string): string[] {
  const account = payInfo.accounts.find((item) => item.member_id === memberId);
  const kakao = payInfo.kakaopay.find((item) => item.member_id === memberId);
  return [
    ...(account
      ? [`${account.bank_name} ${account.account_no} (예금주 ${account.account_holder})`]
      : []),
    ...(kakao && isKakaoPayLink(kakao.link) ? [`카카오페이 ${kakao.link}`] : []),
  ];
}

/** 아직 보낼 것이 있거나 확인을 기다리는 줄. */
export const openLines = (lines: readonly PlanLineView[]): PlanLineView[] =>
  lines.filter((line) => line.remaining_krw > 0 || line.pending_krw > 0);

/** 엔진의 송금은 ID 순이다. 보낼 사람, 받을 사람의 등록 순서로 늘어놓는다. */
export const inMemberOrder = (
  lines: readonly PlanLineView[],
  members: RoomView['members'],
): PlanLineView[] =>
  orderTransfers(
    lines,
    members.map((member) => member.member_id),
    (line) => ({ fromId: line.from_member_id, toId: line.to_member_id }),
  );

/** '30,000원', '30,000원 (확인 대기 5,000원)', '확인 대기 30,000원' */
export function lineAmount({
  remaining_krw: remaining,
  pending_krw: pending,
}: PlanLineView): string {
  if (remaining === 0) return `확인 대기 ${formatWon(pending)}`;
  return pending === 0
    ? formatWon(remaining)
    : `${formatWon(remaining)} (확인 대기 ${formatWon(pending)})`;
}

/** 보낼 돈을 참여자 순서로. */
export function transferEntries({ members, settlement }: RoomView): TransferEntry[] {
  return orderTransfers(
    openLines(settlement.transfers).map((line) => ({
      fromId: line.from_member_id,
      toId: line.to_member_id,
      fromName: memberName(members, line.from_member_id),
      toName: memberName(members, line.to_member_id),
      amount: lineAmount(line),
      groupKrw: line.pending_krw === 0 ? line.remaining_krw : null,
    })),
    members.map((member) => member.member_id),
    (entry) => entry,
  );
}

export const roomTransferRows = (view: RoomView, grouped: boolean): TransferRow[] =>
  transferRows(transferEntries(view), {
    memberIds: activeMembers(view.members).map((member) => member.member_id),
    grouped,
  });

function header({ room, settlement }: RoomView): string[] {
  return [
    `[DutchDay 정산] ${room.title}`,
    ...(settlement.basis === 'snapshot' && settlement.settled_at !== null
      ? [`${dateLabel(localDate(new Date(settlement.settled_at)))} 확정`]
      : []),
  ];
}

export function footer({ expenses, settlement }: RoomView): string[] {
  const waiting = expenses.filter(isPending).length;
  return [
    ...(waiting > 0 ? [`※ 총무 승인을 기다리는 지출 ${waiting}건은 넣지 않았어요`] : []),
    ...(settlement.applied_unit > 1 ? [`※ ${settlement.applied_unit}원 단위로 맞췄어요`] : []),
    ...(settlement.basis === 'live' ? ['※ 확정 전이라 지출이 바뀌면 금액도 바뀔 수 있어요'] : []),
  ];
}

/** 메시지에 적는 지출의 날짜가 이틀 이상일 때만 지출 줄 앞에 'M/D '를 붙인다. */
function datePrefix(expenses: readonly RoomExpense[]): (expense: RoomExpense) => string {
  if (new Set(expenses.map((expense) => expense.expense_date)).size < 2) return () => '';
  return ({ expense_date }) => {
    const [, month, day] = expense_date.split('-').map(Number);
    return `${month}/${day} `;
  };
}

const join = (blocks: readonly (readonly string[])[]): string =>
  blocks
    .filter((block) => block.length > 0)
    .map((block) => block.join('\n'))
    .join('\n\n');

/** 단톡방 전체 공유용. */
export function buildGroupMessage(
  view: RoomView,
  {
    includeItems,
    payInfo,
    grouped = true,
  }: {
    includeItems: boolean;
    payInfo: PayInfo | null;
    /** 같은 금액을 묶어 적을지. */
    grouped?: boolean;
  },
): string {
  const { members, settlement } = view;
  const expenses = approvedOf(view.expenses);
  const dated = datePrefix(expenses);
  const name = (id: string): string => memberName(members, id);
  const lines = openLines(settlement.transfers);
  const recipients = [
    ...new Set(lines.filter((line) => line.remaining_krw > 0).map((line) => line.to_member_id)),
  ];
  return join([
    [
      ...header(view),
      `총 지출 ${formatWon(totalOf(expenses))} · ${expenses.length}건 · ${activeMembers(members).length}명`,
    ],
    ['■ 보낼 돈', ...transferLines(roomTransferRows(view, grouped))],
    payInfo && recipients.length > 0
      ? [
          '■ 입금 안내',
          ...recipients.flatMap((id) => {
            const [first, ...rest] = payLines(payInfo, id);
            return first === undefined
              ? [`- ${name(id)}: 계좌 미등록`]
              : [`- ${name(id)}: ${first}`, ...rest.map((line) => `  ${line}`)];
          }),
        ]
      : [],
    includeItems && expenses.length > 0
      ? [
          '■ 지출 내역',
          ...expenses.map((expense) =>
            expenseLine({
              label: `${dated(expense)}${expenseLabel(expense)}`,
              amountKrw: expense.amount_krw,
              payerName: payerNames(expense, members),
              participantCount: expense.shares.length,
            }),
          ),
        ]
      : [],
    footer(view),
  ]);
}

/** 함께한 지출 한 건: 첫 줄은 이 사람의 금액, 둘째 줄은 그 금액이 나온 근거. */
function basisLine(
  view: RoomView,
  memberId: string,
  { expense, shareKrw, paidKrw }: BreakdownItem,
  date: string,
): string {
  const share = expense.shares.find((item) => item.member_id === memberId);
  const details = [
    `전체 ${expense.amount_krw < 0 ? '환불 ' : ''}${formatWon(Math.abs(expense.amount_krw))}`,
    `${expense.shares.length}명`,
    foreignLabel(expense),
    expense.split_type === 'exact' ? '직접 지정' : null,
    expense.split_type === 'weight' && share?.weight != null && share.weight !== ONE_PORTION
      ? portionLabel(share.weight)
      : null,
    share && share.deducted_amount !== 0
      ? `따로 쓴 금액 ${formatWon(Math.abs(share.deducted_amount))} 포함`
      : null,
    payerLabel(payerNames(expense, view.members), expense.amount_krw),
    // 나눠 냈으면 이 사람이 낸 금액도 적어 위의 '결제한 돈'과 맞춰 볼 수 있게 한다.
    paidKrw !== null && expense.payers
      ? `${expense.amount_krw < 0 ? '환불받은 금액' : '결제한 금액'} ${formatWon(Math.abs(paidKrw))}`
      : null,
  ].filter((detail) => detail !== null);
  return [
    `- ${date}${expenseLabel(expense)} ${shareKrw === null ? '참여 없음' : formatWon(shareKrw)}`,
    `  (${details.join(' · ')})`,
  ].join('\n');
}

/** 한 사람에게 보내는 글: 보낼·받을 금액과 입금 안내를 먼저 적고, 요약과 참여한 지출을 뒤에 붙인다. */
export function buildPersonalMessage(
  view: RoomView,
  memberId: string,
  { payInfo }: { payInfo: PayInfo | null },
): string {
  const { members, expenses, settlement } = view;
  const name = (id: string): string => memberName(members, id);
  const balance = settlement.balances.find((row) => row.member_id === memberId);
  const items = breakdownOf(expenses, memberId);
  const lines = inMemberOrder(openLines(settlement.transfers), members);
  const outgoing = lines.filter((line) => line.from_member_id === memberId);
  const incoming = lines.filter((line) => line.to_member_id === memberId);
  const sum = (list: readonly PlanLineView[]): number =>
    list.reduce((total, line) => total + line.remaining_krw, 0);
  const total = (label: string, list: readonly PlanLineView[]): string =>
    sum(list) > 0 ? `■ ${label} ${formatWon(sum(list))}` : `■ ${label} (확인 대기)`;
  // 단위 맞춤은 결론의 방향으로 적는다. 보낼 사람은 보낼 돈이, 받을 사람은 받을 돈이 늘면 +.
  const adjusted = balance
    ? (balance.net_krw < 0 ? -1 : 1) * (balance.net_krw - balance.raw_net_krw)
    : 0;
  const dated = datePrefix(items.map((item) => item.expense));

  return join([
    [...header(view), `${withHonorific(name(memberId))} 정산 내역`],
    outgoing.length > 0
      ? [
          total('보낼 돈', outgoing),
          ...outgoing.flatMap((line) => [
            `- ${withHonorific(name(line.to_member_id))}: ${lineAmount(line)}`,
            ...(payInfo && line.remaining_krw > 0
              ? payLines(payInfo, line.to_member_id).map((text) => `  ${text}`)
              : []),
          ]),
        ]
      : [],
    incoming.length > 0
      ? [
          total('받을 돈', incoming),
          ...incoming.map(
            (line) => `- ${withHonorific(name(line.from_member_id))}: ${lineAmount(line)}`,
          ),
        ]
      : [],
    outgoing.length === 0 && incoming.length === 0 ? ['■ 정산 결과', '- 주고받을 돈이 없어요'] : [],
    balance
      ? [
          '■ 정산 요약',
          `- 사용한 돈 ${formatWon(balance.share_krw)}`,
          `- 결제한 돈 ${formatWon(balance.paid_krw)}`,
          ...(balance.sent_krw > 0 ? [`- 이미 보낸 돈 ${formatWon(balance.sent_krw)}`] : []),
          ...(balance.received_krw > 0
            ? [`- 이미 받은 돈 ${formatWon(balance.received_krw)}`]
            : []),
          ...(adjusted !== 0 ? [`- 단위 맞춤 ${signedWon(adjusted)}`] : []),
        ]
      : [],
    items.length > 0
      ? [
          `■ 함께한 지출 (${items.length}건)`,
          ...items.map((item) => basisLine(view, memberId, item, dated(item.expense))),
        ]
      : ['■ 함께한 지출', '- 참여한 지출이 없어요'],
    footer(view),
  ]);
}
