/**
 * 정산 결과를 3개 시트 엑셀(.xlsx)로 만든다. 브라우저 안에서만 만들며 서버로 보내지 않는다.
 * 라이브러리는 내려받을 때만 가져온다. 모든 글자 칸은 수식 무력화를 거치고, 계좌번호와 카카오페이
 * 링크는 payInfo 를 넘길 때만 들어간다.
 */
import type { RoomExpense, RoomView } from './api-types';
import { neutralizeFormula } from './import-rows';
import { isKakaoPayLink } from './kakaopay';
import { localDate } from './format';
import type { PayInfo } from './messages';
import { expenseLabel, memberName, totalOf } from './room-view';

export interface TextCell {
  readonly type: StringConstructor;
  readonly value: string;
  readonly fontWeight?: 'bold';
}
export interface NumberCell {
  readonly type: NumberConstructor;
  readonly value: number;
  readonly format: string;
}
export type Cell = TextCell | NumberCell | null;

export interface Sheet {
  readonly sheet: string;
  readonly data: Cell[][];
  readonly columns: { width: number }[];
}

const WON = '#,##0';
const text = (value: string): Cell =>
  value === '' ? null : { type: String, value: neutralizeFormula(value) };
const head = (...labels: string[]): Cell[] =>
  labels.map((label) => ({ type: String, value: neutralizeFormula(label), fontWeight: 'bold' }));
const num = (value: number, format = WON): Cell => ({ type: Number, value, format });
const widths = (...values: number[]): { width: number }[] => values.map((width) => ({ width }));

const ROUNDING_LABEL = { floor: '버림', ceil: '올림', nearest: '반올림' } as const;

function summarySheet(view: RoomView, payInfo: PayInfo | null): Sheet {
  const { room, members, expenses, settlement } = view;
  const name = (id: string): string => memberName(members, id);
  const locked = settlement.basis === 'snapshot';
  const rounding = `${room.rounding_unit}원 단위 ${ROUNDING_LABEL[room.rounding_mode]}`;

  const transferRows = settlement.transfers.map((line): Cell[] => {
    const account = payInfo?.accounts.find((item) => item.member_id === line.to_member_id);
    const kakao = payInfo?.kakaopay.find((item) => item.member_id === line.to_member_id);
    return [
      text(name(line.from_member_id)),
      text(name(line.to_member_id)),
      num(line.amount_krw),
      num(line.confirmed_krw),
      num(line.pending_krw),
      num(line.remaining_krw),
      ...(payInfo
        ? [
            text(account?.bank_name ?? ''),
            text(account?.account_no ?? ''),
            text(account?.account_holder ?? ''),
            text(kakao && isKakaoPayLink(kakao.link) ? kakao.link : ''),
          ]
        : []),
    ];
  });

  return {
    sheet: '정산 요약',
    columns: widths(16, 14, 14, 14, 14, 16, 12, 22, 12, 40),
    data: [
      [...head('방 이름'), text(room.title)],
      [
        ...head('확정 상태'),
        text(
          locked && settlement.settled_at !== null
            ? `확정 (${localDate(new Date(settlement.settled_at))})`
            : '확정 전',
        ),
      ],
      [
        ...head('반올림'),
        text(
          settlement.applied_unit === room.rounding_unit
            ? rounding
            : `${rounding} (이번에는 ${settlement.applied_unit}원 단위로 적용)`,
        ),
      ],
      [
        ...head('송금 방식'),
        text(room.transfer_mode === 'min' ? '이체 줄이기' : '총무에게 모으기'),
      ],
      [...head('총 지출(원)'), num(totalOf(expenses))],
      [],
      head('멤버', '낸 돈', '분담', '보낸 송금', '받은 송금', '순잔액(+받을/-보낼)'),
      ...members.flatMap((member) =>
        settlement.balances
          .filter((row) => row.member_id === member.member_id)
          .map((row): Cell[] => [
            text(member.name),
            num(row.paid_krw),
            num(row.share_krw),
            num(row.sent_krw),
            num(row.received_krw),
            num(row.net_krw),
          ]),
      ),
      [],
      head(
        '보내는 사람',
        '받는 사람',
        '송금 금액',
        '확인 완료',
        '확인 대기',
        '남은 금액',
        ...(payInfo ? ['은행', '계좌번호', '예금주', '카카오페이'] : []),
      ),
      ...(transferRows.length > 0 ? transferRows : [[text('보낼 돈이 없어요')]]),
    ],
  };
}

const kindOf = ({ amount_krw, paid_from_pool }: RoomExpense): string =>
  [paid_from_pool && '회비', amount_krw < 0 ? '환불' : '지출'].filter(Boolean).join(' ');

function expenseSheet({ members, expenses }: RoomView): Sheet {
  return {
    sheet: '지출 상세',
    columns: widths(12, 8, 24, 12, 8, 14, 16, 14, 12, 32),
    data: [
      head(
        '날짜',
        '차수',
        '내용',
        '결제자',
        '통화',
        '원 통화 금액',
        '환율(1단위당 원)',
        '원화 금액',
        '구분',
        '메모',
      ),
      ...expenses.map((expense): Cell[] => {
        const { currency, original_amount, original_minor_digits, fx_rate_snapshot } = expense;
        const digits = original_minor_digits ?? 0;
        return [
          text(expense.expense_date),
          text(expense.round_label ?? ''),
          text(expense.title ?? ''),
          text(memberName(members, expense.payer_id)),
          text(currency ?? 'KRW'),
          original_amount === null
            ? num(expense.amount_krw)
            : num(original_amount / 10 ** digits, digits > 0 ? '#,##0.00' : WON),
          fx_rate_snapshot === null ? null : num(fx_rate_snapshot / 1_000_000, '#,##0.######'),
          num(expense.amount_krw),
          text(kindOf(expense)),
          text(expense.memo ?? ''),
        ];
      }),
    ],
  };
}

function shareSheet({ members, expenses }: RoomView): Sheet {
  const used = new Set(
    expenses.flatMap((expense) => expense.shares.map((share) => share.member_id)),
  );
  // 삭제한 멤버도 분담이 남아 있으면 열을 둔다.
  const columns = members.filter((m) => m.deleted_at === null || used.has(m.member_id));
  const totals = columns.map((member) =>
    expenses.reduce(
      (sum, expense) =>
        sum + (expense.shares.find((s) => s.member_id === member.member_id)?.amount_krw ?? 0),
      0,
    ),
  );
  return {
    sheet: '멤버별 분담',
    columns: widths(12, 24, 14, ...columns.map(() => 14)),
    data: [
      head(
        '날짜',
        '내용',
        '원화 금액',
        ...columns.map((m) => (m.deleted_at === null ? m.name : `${m.name} (삭제됨)`)),
      ),
      ...expenses.map((expense): Cell[] => [
        text(expense.expense_date),
        text(expenseLabel(expense)),
        num(expense.amount_krw),
        ...columns.map((member) => {
          const share = expense.shares.find((s) => s.member_id === member.member_id);
          return share ? num(share.amount_krw) : null;
        }),
      ]),
      [...head('합계'), null, num(totalOf(expenses)), ...totals.map((total) => num(total))],
    ],
  };
}

export const buildSheets = (view: RoomView, payInfo: PayInfo | null): Sheet[] => [
  summarySheet(view, payInfo),
  expenseSheet(view),
  shareSheet(view),
];

export async function writeWorkbook(sheets: Sheet[]): Promise<Blob> {
  const { default: writeXlsxFile } = await import('write-excel-file/universal');
  return writeXlsxFile(sheets).toBlob();
}

const NAME_LIMIT = 40;

/** DutchDay_<방이름>_<YYYYMMDD>.xlsx. 파일 이름에 쓸 수 없는 글자와 공백은 _ 로 바꾼다. */
export function workbookName(title: string, today: string): string {
  const safe = [...title.replace(/[\\/:*?"<>|\s\p{Cc}\p{Cf}]+/gu, '_')]
    .slice(0, NAME_LIMIT)
    .join('')
    .replace(/^[._]+|[._]+$/g, '');
  return `DutchDay_${safe || '정산'}_${today.replaceAll('-', '')}.xlsx`;
}
