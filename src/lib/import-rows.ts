/** 읽은 표에서 지출을 골라낸다. 열 자동 찾기, 날짜·금액 읽기, 수식 무력화, 중복 찾기. */
import { formatDigits, MAX_AMOUNT_KRW } from './amount';
import type { PatchExpenseBody, RoomExpense, RoomMember } from './api-types';
import { buildExpenseBody, emptySheetForm } from './expense-form';
import type { Table } from './import-file';
import type { Result } from './quick';
import { redactAccountNumbers, TITLE_MAX } from './text';

export const FIELDS = ['date', 'title', 'amount', 'payer'] as const;
export type Field = (typeof FIELDS)[number];
export const FIELD_LABEL: Record<Field, string> = {
  date: '날짜',
  title: '내용',
  amount: '금액',
  payer: '결제자',
};

/** 열 번호. 쓰지 않으면 null. */
export type Mapping = Readonly<Record<Field, number | null>>;

export interface Layout {
  /** 제목 줄 번호. 없으면 -1. 그 앞줄(카드사 안내 문구 등)은 읽지 않는다. */
  readonly header: number;
  readonly mapping: Mapping;
}

/** 앞에 있을수록 먼저 고른다. */
const HEADER_WORDS: Record<Field, readonly string[]> = {
  date: ['날짜', '이용일', '사용일', '거래일', '승인일', '결제일', '일자', '일시', 'date'],
  title: [
    '내용',
    '가맹점',
    '사용처',
    '이용처',
    '적요',
    '상호',
    '항목',
    '내역',
    '메모',
    'title',
    'description',
  ],
  amount: ['이용금액', '승인금액', '결제금액', '사용금액', '출금', '금액', 'amount'],
  payer: ['결제자', '결제한사람', '낸사람', '이름', 'payer'],
};

const plain = (text: string): string => text.normalize('NFKC').replace(/\s/g, '').toLowerCase();

function matchHeader(row: readonly string[]): Mapping {
  const cells = row.map(plain);
  const used = new Set<number>();
  const find = (field: Field): number | null => {
    for (const word of HEADER_WORDS[field]) {
      for (const same of [true, false]) {
        const index = cells.findIndex(
          (cell, at) => !used.has(at) && (same ? cell === word : cell.includes(word)),
        );
        if (index !== -1) {
          used.add(index);
          return index;
        }
      }
    }
    return null;
  };
  // '결제일'이 결제자로, '이용금액'이 이용처로 잡히지 않게 뜻이 분명한 것부터 찾는다.
  const date = find('date');
  const amount = find('amount');
  const payer = find('payer');
  return { date, title: find('title'), amount, payer };
}

/** 제목 줄이 없으면 칸의 모양(날짜, 금액, 글자)으로 짐작한다. 화면에서 고칠 수 있다. */
function guessByContent(table: Table): Mapping {
  const sample = table.filter((row) => row.some((cell) => cell !== '')).slice(0, 10);
  const width = Math.max(0, ...sample.map((row) => row.length));
  const used = new Set<number>();
  const find = (fits: (cell: string) => boolean): number | null => {
    for (let column = 0; column < width; column += 1) {
      const cells = sample.map((row) => row[column] ?? '').filter((cell) => cell !== '');
      if (!used.has(column) && cells.length > 0 && cells.every(fits)) {
        used.add(column);
        return column;
      }
    }
    return null;
  };
  const date = find((cell) => parseDate(cell, '2000-12-31') !== null);
  const amount = find((cell) => parseSignedAmount(cell) !== null);
  return { date, title: find(() => true), amount, payer: null };
}

export function detectLayout(table: Table): Layout {
  for (const [header, row] of table.slice(0, 30).entries()) {
    const mapping = matchHeader(row);
    if (mapping.amount !== null && (mapping.date !== null || mapping.title !== null)) {
      return { header, mapping };
    }
  }
  return { header: -1, mapping: guessByContent(table) };
}

/** YYYY-MM-DD 로 읽는다. 연도가 없으면 today 까지의 가장 최근 날짜로 본다. 없는 날짜면 null. */
export function parseDate(text: string, today: string): string | null {
  const value = text.normalize('NFKC').trim();
  const match =
    /^(\d{4}|\d{2})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})(?:\s*[일.])?(?:\D.*)?$/.exec(
      value,
    ) ??
    /^(\d{4})(\d{2})(\d{2})(?:\D.*)?$/.exec(value) ??
    /^()(\d{1,2})\s*[-./월]\s*(\d{1,2})(?:\s*일)?(?:\s.*)?$/.exec(value);
  if (!match) return null;
  const [, y = '', m = '', d = ''] = match;
  const monthDay = `${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  const thisYear = Number(today.slice(0, 4));
  const full =
    y === ''
      ? thisYear - (monthDay > today.slice(5) ? 1 : 0)
      : y.length === 2
        ? 2000 + Number(y)
        : Number(y);
  const date = new Date(Date.UTC(full, Number(m) - 1, Number(d)));
  const text10 = `${String(full).padStart(4, '0')}-${monthDay}`;
  return date.toISOString().slice(0, 10) === text10 ? text10 : null;
}

/** '₩12,000', '12,000원', '-5,000', '(5,000)', '12000.00' 을 읽는다. 1원 미만이 있으면 null. */
export function parseSignedAmount(text: string): number | null {
  let value = text
    .normalize('NFKC')
    .replace(/\s/g, '')
    .replace(/[−–]/g, '-')
    .replace(/^(-?)(?:₩|\\|KRW)/i, '$1')
    .replace(/(?:원|KRW)$/i, '');
  const wrapped = /^\((.+)\)$/.exec(value);
  if (wrapped) value = `-${wrapped[1]}`;
  const match = /^([+-]?)(\d{1,3}(?:,\d{3})+|\d+)(?:\.0+)?$/.exec(value);
  if (!match) return null;
  const amount = Number(match[2]?.replaceAll(',', ''));
  if (amount === 0 || amount > MAX_AMOUNT_KRW) return null;
  return match[1] === '-' ? -amount : amount;
}

/**
 * 수식 무력화. =, +, -, @ 로 시작하는 글자는 나중에 표 프로그램에 옮기면 수식으로 실행될 수 있다.
 * 앞의 탭·줄바꿈 같은 제어 문자를 떼고(서버도 거부한다) 작은따옴표를 붙여 글자로 고정한다.
 */
export function neutralizeFormula(text: string): string {
  const cleaned = text
    .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return /^[=+\-@＝＋－＠−]/.test(cleaned) ? `'${cleaned}` : cleaned;
}

/** 표의 글자를 저장할 수 있는 내용으로. 수식과 계좌번호 꼴을 없애고 길이를 맞춘다. */
export const cleanTitle = (text: string): string =>
  [...neutralizeFormula(redactAccountNumbers(text))].slice(0, TITLE_MAX).join('').trim();

export interface ImportRow {
  /** 파일의 줄 번호(1부터). */
  readonly line: number;
  readonly date: string;
  readonly title: string;
  /** 음수는 환불. */
  readonly amountKrw: number;
  /** 파일에 적힌 결제자. 없으면 빈 값. */
  readonly payer: string;
  /** 넣을 수 없는 이유. */
  readonly problem: string | null;
  /** 이미 방에 있는 지출과 날짜·금액·내용이 같다. */
  readonly duplicate: boolean;
}

const expenseKey = (date: string, amount: number, title: string): string =>
  JSON.stringify([date, amount, title]);

export function parseRows(
  table: Table,
  { header, mapping }: Layout,
  { today, existing }: { today: string; existing: readonly RoomExpense[] },
): ImportRow[] {
  const left = new Map<string, number>();
  for (const expense of existing) {
    const key = expenseKey(expense.expense_date, expense.amount_krw, expense.title ?? '');
    left.set(key, (left.get(key) ?? 0) + 1);
  }
  return table.flatMap((row, index): ImportRow[] => {
    if (index <= header || row.every((cell) => cell === '')) return [];
    const cell = (field: Field): string => {
      const column = mapping[field];
      return column === null ? '' : (row[column] ?? '');
    };
    const date = mapping.date === null ? today : parseDate(cell('date'), today);
    const amount = parseSignedAmount(cell('amount'));
    const title = cleanTitle(cell('title'));
    // 같은 내역이 두 건이면 방에 있는 건수만큼만 중복으로 본다.
    const key = expenseKey(date ?? '', amount ?? 0, title);
    const same = left.get(key) ?? 0;
    if (same > 0) left.set(key, same - 1);
    return [
      {
        line: index + 1,
        date: date ?? '',
        title,
        amountKrw: amount ?? 0,
        payer: neutralizeFormula(cell('payer')),
        problem:
          amount === null
            ? '금액을 읽을 수 없어요'
            : date === null
              ? '날짜를 읽을 수 없어요'
              : null,
        duplicate: same > 0,
      },
    ];
  });
}

/** 파일의 결제자 이름과 같은 멤버. 없으면 undefined. */
export const matchPayer = (members: readonly RoomMember[], payer: string): RoomMember | undefined =>
  members.find((member) => plain(member.name) === plain(payer));

/** 한 줄을 지출로. 모두 함께 쓴 것으로 나누고, 기본 인분이 있으면 따른다. */
export function rowToBody(
  row: ImportRow,
  payerId: string,
  members: readonly RoomMember[],
): Result<PatchExpenseBody> {
  if (row.problem) return { ok: false, message: row.problem };
  return buildExpenseBody(
    {
      ...emptySheetForm(row.date, payerId, members),
      amount: formatDigits(String(Math.abs(row.amountKrw))),
      refund: row.amountKrw < 0,
      title: row.title,
    },
    members,
  );
}
