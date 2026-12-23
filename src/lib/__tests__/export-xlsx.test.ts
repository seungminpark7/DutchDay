/** 만든 .xlsx 를 가져오기에 쓰는 read-excel-file 로 다시 읽는다. */
import { strFromU8, unzipSync } from 'fflate';
import readXlsxFile from 'read-excel-file/universal';
import { describe, expect, it } from 'vitest';
import { buildSheets, buildTemplate, workbookName, writeWorkbook } from '../export-xlsx';
import type { Cell, TextCell } from '../export-xlsx';
import { readTable } from '../import-file';
import { detectLayout, parseRows } from '../import-rows';
import type { RoomView } from '../api-types';
import type { PayInfo } from '../messages';
import { AMY, BOB, FAKE_ACCOUNT, HOST, KAKAO, PAY_INFO, sampleView } from './view-fixture';

const FORMULAS = ['=1+1', '+82', '-cmd', '@SUM(A1)', '\t=tab', '\r=cr', '＝전각', '<b>&"\'</b>'];

async function roundTrip(view: RoomView, payInfo: PayInfo | null) {
  const blob = await writeWorkbook(buildSheets(view, payInfo));
  const buffer = await blob.arrayBuffer();
  const sheets = await readXlsxFile(buffer);
  const xml = Object.values(unzipSync(new Uint8Array(buffer)))
    .map((bytes) => strFromU8(bytes))
    .join('');
  return {
    names: sheets.map((sheet) => sheet.sheet),
    summary: sheets[0]?.data ?? [],
    expenses: sheets[1]?.data ?? [],
    shares: sheets[2]?.data ?? [],
    xml,
  };
}

/** 빈 칸을 뗀 줄. */
const rowOf = (rows: readonly (readonly unknown[])[], first: string): unknown[] => {
  const row = rows.find((cells) => cells[0] === first) ?? [];
  return row.filter((cell) => cell !== null);
};

describe('엑셀 내보내기', () => {
  it('3개 시트에 요약, 지출, 분담을 숫자로 담는다', async () => {
    const book = await roundTrip(sampleView(), null);
    expect(book.names).toEqual(['정산 요약', '지출 상세', '참여자별 분담']);
    expect(rowOf(book.summary, '방 이름')).toEqual(['방 이름', '제주 여행']);
    expect(rowOf(book.summary, '확정 상태')).toEqual(['확정 상태', '확정 전']);
    expect(rowOf(book.summary, '금액 맞춤')).toEqual(['금액 맞춤', '1원 단위 반올림']);
    expect(rowOf(book.summary, '반올림')).toEqual([]);
    expect(rowOf(book.summary, '총 지출(원)')).toEqual(['총 지출(원)', 39000]);
    expect(rowOf(book.summary, '지영')).toEqual(['지영', 39000, 14500, 0, 0, 24500]);
    expect(rowOf(book.summary, '민수')).toEqual(['민수', 0, 14500, 0, 0, -14500]);
    expect(book.summary).toContainEqual(
      expect.arrayContaining(['수진', '지영', 10000, 0, 0, 10000]),
    );
    expect(rowOf(book.summary, '합계')).toEqual(['합계', 39000, 39000, 0, 0, 0]);
    expect(book.summary[0]?.[0]).toBe('DutchDay 정산 요약 · 제주 여행');
    expect(book.expenses[0]?.[0]).toBe('DutchDay 지출 상세 · 제주 여행');
    expect(book.expenses[2]?.slice(0, 9)).toEqual([
      '2026-12-21',
      null,
      '저녁',
      '지영',
      'KRW',
      30000,
      null,
      30000,
      '지출',
    ]);
    expect(book.shares[1]).toEqual(['날짜', '내용', '원화 금액', '지영', '민수', '수진']);
    expect(book.shares[3]).toEqual(['2026-12-21', '택시', 9000, 4500, 4500, null]);
    expect(book.shares[4]).toEqual(['합계', null, 39000, 14500, 14500, 10000]);
  });

  it('외화, 환율, 회비 환불, 확정 상태', async () => {
    const view = sampleView();
    const base = view.expenses[0];
    if (!base) throw new Error('fixture');
    const book = await roundTrip(
      sampleView({
        expenses: [
          {
            ...base,
            paid_from_pool: true,
            amount_krw: -16875,
            currency: 'USD',
            original_amount: -1250,
            original_minor_digits: 2,
            fx_rate_snapshot: 1_350_000_000,
          },
        ],
        settlement: {
          ...view.settlement,
          basis: 'snapshot',
          settled_at: Date.parse('2026-12-22T03:00:00Z'),
          applied_unit: 10,
        },
      }),
      null,
    );
    expect(rowOf(book.summary, '확정 상태')).toEqual(['확정 상태', '확정 (2026-12-22)']);
    expect(rowOf(book.summary, '금액 맞춤')[1]).toContain('10원 단위로 적용');
    expect(book.expenses[2]?.slice(4, 9)).toEqual(['USD', -12.5, 1350, -16875, '회비 환불']);
  });

  it('모든 글자 칸의 수식을 무력화하고 수식 칸을 만들지 않는다', async () => {
    const view = sampleView();
    const base = view.expenses[0];
    const host = view.members[0];
    if (!base || !host) throw new Error('fixture');
    const book = await roundTrip(
      sampleView({
        room: { ...view.room, title: '=제목' },
        members: [{ ...host, name: '=이름' }, ...view.members.slice(1)],
        expenses: FORMULAS.map((value) => ({
          ...base,
          title: value,
          memo: value,
          round_label: value,
        })),
      }),
      {
        accounts: PAY_INFO.accounts.map((account) => ({
          ...account,
          account_holder: '@예금주',
          bank_name: '+은행',
        })),
        kakaopay: [],
      },
    );
    const cells = [book.summary, book.expenses, book.shares]
      .flat(2)
      .filter((cell): cell is string => typeof cell === 'string');
    expect(cells.filter((cell) => /^[=+\-@＝\t\r]/.test(cell))).toEqual([]);
    for (const value of ["'=1+1", "'+82", "'-cmd", "'@SUM(A1)", "'=tab", "'=cr", "'＝전각"]) {
      expect(cells).toContain(value);
    }
    for (const value of ["'=제목", "'=이름", "'@예금주", "'+은행", '<b>&"\'</b>']) {
      expect(cells).toContain(value);
    }
    expect(book.xml).not.toMatch(/<f[ >/]/);
  });

  it('계좌번호와 카카오페이 링크는 payInfo 를 넘길 때만 파일에 들어간다', async () => {
    const without = await roundTrip(sampleView(), null);
    for (const secret of [FAKE_ACCOUNT, KAKAO, '김지영', '계좌번호']) {
      expect(without.xml).not.toContain(secret);
    }
    const included = await roundTrip(sampleView(), PAY_INFO);
    expect(included.summary).toContainEqual(
      expect.arrayContaining(['민수', '지영', '국민', FAKE_ACCOUNT, '김지영', KAKAO]),
    );
  });

  it('파일 이름의 쓸 수 없는 글자를 바꾼다', () => {
    expect(workbookName('제주 여행', '2026-12-22')).toBe('DutchDay_제주_여행_20261222.xlsx');
    expect(workbookName('../a\\b:c*?"<>|d', '2026-01-02')).toBe('DutchDay_a_b_c_d_20260102.xlsx');
    expect(workbookName('...', '2026-01-02')).toBe('DutchDay_정산_20260102.xlsx');
    expect([...workbookName('가'.repeat(60), '2026-01-02')]).toHaveLength(9 + 40 + 1 + 8 + 5);
  });

  it('보고서 서식: 배너, 라벨, 표 머리, 줄무늬, 순잔액 색, 합계', () => {
    const [summary, expenses, shares] = buildSheets(sampleView(), null).map((sheet) => sheet.data);
    const find = (rows: Cell[][] | undefined, first: string): Cell[] =>
      rows?.find((row) => (row[0] as TextCell | null)?.value === first) ?? [];
    for (const rows of [summary, expenses, shares]) {
      expect(rows?.[0]?.[0]).toMatchObject({
        backgroundColor: '#1E3A8A',
        textColor: '#FFFFFF',
        fontWeight: 'bold',
      });
      expect(find(rows, '합계')[0]).toMatchObject({
        fontWeight: 'bold',
        topBorderStyle: 'medium',
        backgroundColor: '#EFF6FF',
      });
    }
    expect(find(summary, '금액 맞춤')[0]).toMatchObject({
      backgroundColor: '#F1F5F9',
      fontWeight: 'bold',
    });
    for (const header of [find(summary, '참여자'), find(expenses, '날짜'), find(shares, '날짜')]) {
      expect(header[0]).toMatchObject({
        backgroundColor: '#DBEAFE',
        fontWeight: 'bold',
        borderColor: '#E2E8F0',
        borderStyle: 'thin',
      });
    }
    // 지영 +24,500 / 민수 -14,500 / 수진 -10,000
    expect(find(summary, '지영')[5]).toMatchObject({ value: 24500, textColor: '#2563EB' });
    expect(find(summary, '민수')[5]).toMatchObject({ value: -14500, textColor: '#DC2626' });
    expect(find(summary, '합계')[5]).toMatchObject({ value: 0, textColor: '#64748B' });
    expect(find(summary, '지영')[0]).not.toHaveProperty('backgroundColor');
    expect(find(summary, '민수')[0]).toMatchObject({ backgroundColor: '#F8FAFC' });
    expect(find(summary, '지영')[1]).toMatchObject({ format: '#,##0' });
  });

  it('승인 대기 지출은 표와 합계에서 빼고 요약에 건수를 적는다', async () => {
    const view = sampleView();
    const base = view.expenses[0];
    if (!base) throw new Error('fixture');
    const book = await roundTrip(
      sampleView({
        expenses: [...view.expenses, { ...base, title: '대기', approval_status: 'pending' }],
      }),
      null,
    );
    expect(rowOf(book.summary, '총 지출(원)')).toEqual(['총 지출(원)', 39000]);
    expect(rowOf(book.summary, '승인 대기')).toEqual([
      '승인 대기',
      '1건 30,000원 (정산에 넣지 않음)',
    ]);
    expect(book.expenses).toHaveLength(5);
    expect(book.shares.flat()).not.toContain('대기');
    expect(rowOf((await roundTrip(view, null)).summary, '승인 대기')).toEqual([]);
  });
});

it('분할 결제한 지출은 결제자 칸에 모두의 금액을 적는다', async () => {
  const view = sampleView();
  const [base] = view.expenses;
  if (!base) throw new Error('fixture');
  const payers = [
    { member_id: HOST, amount_krw: 15_000 },
    { member_id: AMY, amount_krw: 10_000 },
    { member_id: BOB, amount_krw: 5_000 },
  ];
  const book = await roundTrip(sampleView({ expenses: [{ ...base, payers }] }), null);
  expect(book.expenses.flat()).toContain('지영 15,000원 · 민수 10,000원 · 수진 5,000원');
});

describe('시트 구성', () => {
  it('3개 시트 모두 열마다 너비가 있고 가장 긴 줄을 덮는다', () => {
    const sheets = buildSheets(sampleView(), PAY_INFO);
    expect(sheets).toHaveLength(3);
    for (const { columns, data } of sheets) {
      expect(columns.length).toBe(Math.max(...data.map((row) => row.length)));
      expect(Math.min(...columns.map(({ width }) => width))).toBeGreaterThanOrEqual(10);
    }
  });

  it('양식은 필수 4개 열과 너비를 가진다', () => {
    const [sheet] = buildTemplate(['지영'], '2026-12-22');
    expect(sheet?.data[0]?.map((cell) => (cell as TextCell).value)).toEqual([
      '날짜',
      '내용',
      '금액',
      '결제자',
    ]);
    expect(sheet?.columns).toHaveLength(4);
  });
});

describe('일괄 등록 양식', () => {
  const TODAY = '2026-12-22';

  it('만든 파일을 가져오기가 그대로 읽는다', async () => {
    const blob = await writeWorkbook(buildTemplate(['지영', '민수'], TODAY));
    const read = await readTable(blob);
    if (!read.ok) throw new Error(read.message);
    expect(read.value[0]).toEqual(['날짜', '내용', '금액', '결제자']);
    const layout = detectLayout(read.value);
    expect(layout).toEqual({ header: 0, mapping: { date: 0, title: 1, amount: 2, payer: 3 } });
    expect(parseRows(read.value, layout, { today: TODAY, existing: [] })).toMatchObject([
      { date: TODAY, title: '(예시) 저녁 식사', amountKrw: 48000, payer: '지영', problem: null },
      { date: TODAY, title: '(예시) 택시', amountKrw: 12500, payer: '민수', problem: null },
    ]);
  });

  it('멤버가 한 명이면 두 줄 모두 그 사람이고, 이름의 수식은 무력화한다', () => {
    const rows = buildTemplate(['=이름'], TODAY)[0]?.data ?? [];
    expect(rows.slice(1).map((row) => (row[3] as TextCell).value)).toEqual(["'=이름", "'=이름"]);
  });
});
