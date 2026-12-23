/**
 * 정산 결과를 3개 시트 엑셀(.xlsx) 보고서로 만든다. 브라우저 안에서만 만들며 서버로 보내지 않는다.
 * 라이브러리는 내려받을 때만 가져온다. 모든 글자 칸은 수식 무력화를 거치고, 계좌번호와 카카오페이
 * 링크는 payInfo 를 넘길 때만 들어간다. 총무의 승인을 기다리는 지출은 넣지 않는다.
 */
import type { RoomExpense, RoomView } from './api-types';
import { neutralizeFormula } from './import-rows';
import { isKakaoPayLink } from './kakaopay';
import { formatWon, localDate } from './format';
import type { PayInfo } from './messages';
import { fullPayers, namedPayers } from './payers';
import { approvedOf, expenseLabel, isPending, memberName, totalOf } from './room-view';

/** write-excel-file 의 셀 서식 중 쓰는 것. */
interface CellStyle {
  readonly fontWeight?: 'bold';
  readonly fontSize?: number;
  readonly textColor?: string;
  readonly backgroundColor?: string;
  readonly borderColor?: string;
  readonly borderStyle?: 'thin';
  readonly topBorderColor?: string;
  readonly topBorderStyle?: 'thin' | 'medium';
  readonly bottomBorderColor?: string;
  readonly bottomBorderStyle?: 'thin';
  readonly rightBorderColor?: string;
  readonly rightBorderStyle?: 'thin';
  readonly align?: 'left' | 'center' | 'right';
  readonly indent?: number;
  readonly alignVertical?: 'center';
  readonly height?: number;
}
export interface TextCell extends CellStyle {
  readonly type: StringConstructor;
  /** 없으면 서식만 있는 빈 칸이다. */
  readonly value?: string;
}
export interface NumberCell extends CellStyle {
  readonly type: NumberConstructor;
  readonly value: number;
  readonly format: string;
}
export type Cell = TextCell | NumberCell | null;

export interface Sheet {
  readonly sheet: string;
  readonly data: Cell[][];
  readonly columns: { width: number }[];
  /** 표를 내려도 제목 줄이 보이게 고정하는 줄 수. */
  readonly stickyRowsCount?: number;
  readonly showGridLines: boolean;
}

const WON = '#,##0';
const SIGNED_WON = '+#,##0;-#,##0;0';
const NAVY = '#1E3A8A';
const POSITIVE = '#2563EB';
const NEGATIVE = '#DC2626';
const ZERO = '#64748B';

const LINE_COLOR = '#E2E8F0';
const BORDER: CellStyle = { borderColor: LINE_COLOR, borderStyle: 'thin' };
/** 글자가 테두리에 붙지 않게 한 칸 들인다. */
const PADDED: CellStyle = { align: 'left', indent: 1, alignVertical: 'center', height: 20 };
const BASE: CellStyle = { ...BORDER, ...PADDED };
const LABEL: CellStyle = { ...BASE, fontWeight: 'bold', backgroundColor: '#F1F5F9' };
const HEADER: CellStyle = {
  ...BASE,
  fontWeight: 'bold',
  backgroundColor: '#DBEAFE',
  align: 'center',
  indent: 0,
  height: 24,
};
const ZEBRA: CellStyle = { backgroundColor: '#F8FAFC' };
const TOTAL: CellStyle = {
  fontWeight: 'bold',
  backgroundColor: '#EFF6FF',
  topBorderColor: NAVY,
  topBorderStyle: 'medium',
  height: 24,
};

const text = (value: string, style: CellStyle = BASE): TextCell => ({
  type: String,
  ...(value !== '' && { value: neutralizeFormula(value) }),
  ...style,
});
const num = (value: number, format = WON): NumberCell => ({
  type: Number,
  value,
  format,
  ...BASE,
  align: 'right',
});
/** 받을 돈은 파란색, 보낼 돈은 빨간색. 색을 못 봐도 알 수 있게 부호도 붙인다. */
const signed = (value: number): NumberCell => ({
  ...num(value, SIGNED_WON),
  textColor: value > 0 ? POSITIVE : value < 0 ? NEGATIVE : ZERO,
});
const blank = text('');

/** 옆 칸과 이어져 보이는 칸: 위아래 테두리만 긋는다. */
const OPEN: CellStyle = {
  topBorderColor: LINE_COLOR,
  topBorderStyle: 'thin',
  bottomBorderColor: LINE_COLOR,
  bottomBorderStyle: 'thin',
  ...PADDED,
};
const CLOSE: CellStyle = { ...OPEN, rightBorderColor: LINE_COLOR, rightBorderStyle: 'thin' };
/**
 * 여러 칸을 쓰는 줄. 칸을 합치면 테두리가 끊기고 정렬·복사가 불편하므로, 뒤를 빈 칸으로 두어
 * 긴 글자가 넘쳐 보이게 한다.
 */
const wide = (cell: TextCell | NumberCell, columns: number): Cell[] => [
  cell,
  ...Array.from({ length: columns - 1 }, (_, index) =>
    text('', index < columns - 2 ? OPEN : CLOSE),
  ),
];
const BANNER: CellStyle = {
  fontWeight: 'bold',
  fontSize: 16,
  textColor: '#FFFFFF',
  backgroundColor: NAVY,
  ...PADDED,
  height: 36,
};
const banner = (title: string, columns: number): Cell[] => [
  text(title, BANNER),
  ...Array.from({ length: columns - 1 }, () => text('', BANNER)),
];
const section = (title: string): Cell[] => [
  text(title, {
    fontWeight: 'bold',
    fontSize: 12,
    textColor: NAVY,
    alignVertical: 'center',
    height: 26,
  }),
];
const header = (...labels: string[]): Cell[] => labels.map((label) => text(label, HEADER));
const styled = (row: readonly Cell[], style: CellStyle): Cell[] =>
  row.map((cell) => ({ ...(cell ?? blank), ...style }));
/** 짝수 번째 줄에 연한 줄무늬를 넣는다. */
const zebra = (rows: readonly Cell[][]): Cell[][] =>
  rows.map((row, index) => (index % 2 === 1 ? styled(row, ZEBRA) : row));
const totalRow = (...cells: Cell[]): Cell[] => styled(cells, TOTAL);
const widths = (...values: number[]): { width: number }[] => values.map((width) => ({ width }));

const ROUNDING_LABEL = { floor: '버림', ceil: '올림', nearest: '반올림' } as const;

function summarySheet(view: RoomView, payInfo: PayInfo | null): Sheet {
  const { room, members, expenses, settlement } = view;
  const name = (id: string): string => memberName(members, id);
  const locked = settlement.basis === 'snapshot';
  const rounding = `${room.rounding_unit}원 단위 ${ROUNDING_LABEL[room.rounding_mode]}`;
  const waiting = expenses.filter(isPending);
  const info = (label: string, value: TextCell | NumberCell): Cell[] => [
    text(label, LABEL),
    ...wide(value, 5),
  ];

  const balances = members.flatMap((member) =>
    settlement.balances
      .filter((row) => row.member_id === member.member_id)
      .map((row) => ({ name: member.name, ...row })),
  );
  const sum = (key: 'paid_krw' | 'share_krw' | 'sent_krw' | 'received_krw' | 'net_krw'): number =>
    balances.reduce((total, row) => total + row[key], 0);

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
    columns: widths(20, 18, 16, 16, 16, 22, ...(payInfo ? [14, 24, 14, 44] : [])),
    showGridLines: false,
    data: [
      banner(`DutchDay 정산 요약 · ${room.title}`, payInfo ? 10 : 6),
      [],
      info('방 이름', text(room.title, OPEN)),
      info(
        '확정 상태',
        text(
          locked && settlement.settled_at !== null
            ? `확정 (${localDate(new Date(settlement.settled_at))})`
            : '확정 전',
          OPEN,
        ),
      ),
      info(
        '금액 맞춤',
        text(
          settlement.applied_unit === room.rounding_unit
            ? rounding
            : `${rounding} (이번에는 ${settlement.applied_unit}원 단위로 적용)`,
          OPEN,
        ),
      ),
      info(
        '송금 방식',
        text(room.transfer_mode === 'min' ? '송금 횟수 줄이기' : '총무에게 모으기', OPEN),
      ),
      info('총 지출(원)', {
        type: Number,
        value: totalOf(expenses),
        format: WON,
        ...OPEN,
        fontWeight: 'bold',
      }),
      ...(waiting.length > 0
        ? [
            info(
              '승인 대기',
              text(
                `${waiting.length}건 ${formatWon(waiting.reduce((total, item) => total + item.amount_krw, 0))} (정산에 넣지 않음)`,
                OPEN,
              ),
            ),
          ]
        : []),
      [],
      section('■ 참여자별 정산'),
      header('참여자', '낸 돈', '분담', '보낸 송금', '받은 송금', '순잔액(+받을/-보낼)'),
      ...zebra(
        balances.map((row) => [
          text(row.name),
          num(row.paid_krw),
          num(row.share_krw),
          num(row.sent_krw),
          num(row.received_krw),
          signed(row.net_krw),
        ]),
      ),
      totalRow(
        text('합계'),
        num(sum('paid_krw')),
        num(sum('share_krw')),
        num(sum('sent_krw')),
        num(sum('received_krw')),
        signed(sum('net_krw')),
      ),
      [],
      section('■ 송금 내역'),
      header(
        '보내는 사람',
        '받는 사람',
        '송금 금액',
        '확인 완료',
        '확인 대기',
        '남은 금액',
        ...(payInfo ? ['은행', '계좌번호', '예금주', '카카오페이'] : []),
      ),
      ...(transferRows.length > 0
        ? zebra(transferRows)
        : [wide(text('보낼 돈이 없어요', OPEN), payInfo ? 10 : 6)]),
    ],
  };
}

const kindOf = ({ amount_krw, paid_from_pool }: RoomExpense): string =>
  [paid_from_pool && '회비', amount_krw < 0 ? '환불' : '지출'].filter(Boolean).join(' ');

function expenseSheet({ room, members, expenses }: RoomView): Sheet {
  const labels = [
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
  ];
  // 나눠 낸 지출은 모두의 금액이 한 칸에 보이게 넓힌다.
  const several = expenses.some((expense) => expense.payers);
  return {
    sheet: '지출 상세',
    columns: widths(14, 12, 32, several ? 44 : 16, 10, 18, 20, 18, 14, 40),
    stickyRowsCount: 2,
    showGridLines: false,
    data: [
      banner(`DutchDay 지출 상세 · ${room.title}`, labels.length),
      header(...labels),
      ...zebra(
        approvedOf(expenses).map((expense): Cell[] => {
          const { currency, original_amount, original_minor_digits, fx_rate_snapshot } = expense;
          const digits = original_minor_digits ?? 0;
          const payers = namedPayers(expense, members);
          return [
            text(expense.expense_date),
            text(expense.round_label ?? ''),
            text(expense.title ?? ''),
            text(payers ? fullPayers(payers) : memberName(members, expense.payer_id)),
            text(currency ?? 'KRW'),
            original_amount === null
              ? num(expense.amount_krw)
              : num(original_amount / 10 ** digits, digits > 0 ? '#,##0.00' : WON),
            fx_rate_snapshot === null ? blank : num(fx_rate_snapshot / 1_000_000, '#,##0.######'),
            num(expense.amount_krw),
            text(kindOf(expense)),
            text(expense.memo ?? ''),
          ];
        }),
      ),
      totalRow(
        text('합계'),
        ...Array.from({ length: 6 }, () => blank),
        num(totalOf(expenses)),
        blank,
        blank,
      ),
    ],
  };
}

function shareSheet(view: RoomView): Sheet {
  const { room, members } = view;
  const expenses = approvedOf(view.expenses);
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
    sheet: '참여자별 분담',
    columns: widths(14, 32, 18, ...columns.map(() => 18)),
    stickyRowsCount: 2,
    showGridLines: false,
    data: [
      banner(`DutchDay 참여자별 분담 · ${room.title}`, 3 + columns.length),
      header(
        '날짜',
        '내용',
        '원화 금액',
        ...columns.map((m) => (m.deleted_at === null ? m.name : `${m.name} (삭제됨)`)),
      ),
      ...zebra(
        expenses.map((expense): Cell[] => [
          text(expense.expense_date),
          text(expenseLabel(expense)),
          num(expense.amount_krw),
          ...columns.map((member) => {
            const share = expense.shares.find((s) => s.member_id === member.member_id);
            return share ? num(share.amount_krw) : blank;
          }),
        ]),
      ),
      totalRow(text('합계'), blank, num(totalOf(expenses)), ...totals.map((total) => num(total))),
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

const TEMPLATE_WIDTHS = { 날짜: 16, 내용: 32, 금액: 18, 결제자: 18 } as const;

/** 일괄 등록 양식. 제목 줄이 첫 줄이고 import-rows.ts 가 그대로 읽는 열 이름을 쓴다. */
export function buildTemplate(memberNames: readonly string[], today: string): Sheet[] {
  const [first = '', second = first] = memberNames;
  return [
    {
      sheet: '지출',
      columns: widths(...Object.values(TEMPLATE_WIDTHS)),
      stickyRowsCount: 1,
      showGridLines: true,
      data: [
        header(...Object.keys(TEMPLATE_WIDTHS)),
        [text(today), text('(예시) 저녁 식사'), num(48_000), text(first)],
        [text(today), text('(예시) 택시'), num(12_500), text(second)],
      ],
    },
  ];
}

export const TEMPLATE_NAME = 'DutchDay_지출_양식.xlsx';
