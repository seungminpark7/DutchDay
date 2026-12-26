/** 방의 조회 응답을 정산표 이미지에 넣을 값으로 바꾼다. 방 링크와 키는 넣지 않는다. */
import type { RoomView } from './api-types';
import { localDate } from './format';
import type { CardMember } from './member-rows';
import { footer, openLines, payLines, roomTransferRows } from './messages';
import type { PayInfo } from './messages';
import { approvedOf, dateLabel, expenseLabel, isSettled, memberName, totalOf } from './room-view';
import type { ShareCardData } from './share-card';
import { payerNames } from './payers';
import { payerLabel } from './summary';

/** 넣은 순서로. 빠진 멤버는 낸 것이나 분담이 남아 있을 때만 적는다. */
export function roomCardMembers({ room, members, settlement }: RoomView): CardMember[] {
  return members.flatMap((member) =>
    settlement.balances
      .filter(
        (row) =>
          row.member_id === member.member_id &&
          (member.deleted_at === null || row.share_krw !== 0 || row.net_krw !== 0),
      )
      .map((row) => ({
        name: member.name,
        shareKrw: row.share_krw,
        netKrw: row.net_krw,
        // 정산 현황의 '전체 잔액'과 같은 기준이다.
        settled: room.is_locked && isSettled(settlement.transfers, member.member_id),
      })),
  );
}

export function roomShareCard(
  view: RoomView,
  {
    includeItems,
    payInfo,
    today,
    grouped = true,
  }: { includeItems: boolean; payInfo: PayInfo | null; today: string; grouped?: boolean },
): ShareCardData {
  const { room, members, settlement } = view;
  const expenses = approvedOf(view.expenses);
  const name = (id: string): string => memberName(members, id);
  const lines = openLines(settlement.transfers);
  const recipients = [
    ...new Set(lines.filter((line) => line.remaining_krw > 0).map((line) => line.to_member_id)),
  ];
  return {
    title: room.title,
    dateLabel:
      settlement.basis === 'snapshot' && settlement.settled_at !== null
        ? `${dateLabel(localDate(new Date(settlement.settled_at)))} 확정`
        : dateLabel(today),
    totalKrw: totalOf(expenses),
    members: roomCardMembers(view),
    groupMembers: grouped,
    transfers: roomTransferRows(view, grouped),
    accounts: payInfo
      ? recipients.map((id) => {
          const found = payLines(payInfo, id);
          return { name: name(id), lines: found.length > 0 ? found : ['계좌 미등록'] };
        })
      : [],
    items: includeItems
      ? expenses.map((expense) => ({
          label: expenseLabel(expense),
          detail: `${payerLabel(payerNames(expense, members), expense.amount_krw)} · ${expense.shares.length}명`,
          amountKrw: expense.amount_krw,
        }))
      : [],
    notes: footer(view),
  };
}
