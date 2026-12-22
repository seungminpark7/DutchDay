import { strToU8, zipSync } from 'fflate';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api';
import type { PatchExpenseBody, RoomExpense, RoomMember } from '../api-types';
import { MAX_FILE_BYTES, readTable, unzippedSize } from '../import-file';
import type { ImportFile } from '../import-file';
import {
  cleanTitle,
  detectLayout,
  matchPayer,
  neutralizeFormula,
  parseDate,
  parseRows,
  parseSignedAmount,
  rowToBody,
} from '../import-rows';
import { createImportJob, PER_MINUTE, runImport } from '../import-send';
import type { ImportJob } from '../import-send';
import { token } from './memory';

const fileOf = (data: string | Uint8Array): ImportFile => new Blob([data as BlobPart]);

async function tableOf(data: string | Uint8Array): Promise<readonly (readonly string[])[]> {
  const result = await readTable(fileOf(data));
  if (!result.ok) throw new Error(result.message);
  return result.value;
}

const messageOf = async (data: string | Uint8Array): Promise<string> => {
  const result = await readTable(fileOf(data));
  return result.ok ? 'OK' : result.message;
};

/** 최소 구성의 xlsx. 칸은 XML 을 그대로 받는다. */
function xlsx(cells: string, sharedStrings = ''): Uint8Array {
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const packages = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const files: Record<string, string> = {
    'xl/workbook.xml': `<workbook xmlns="${main}" xmlns:r="${office}"><sheets><sheet name="내역" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${packages}"><Relationship Id="rId1" Type="${office}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${office}/styles" Target="styles.xml"/><Relationship Id="rId3" Type="${office}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
    'xl/styles.xml': `<styleSheet xmlns="${main}"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/></cellXfs></styleSheet>`,
    'xl/sharedStrings.xml': `<sst xmlns="${main}">${sharedStrings}</sst>`,
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="${main}"><sheetData>${cells}</sheetData></worksheet>`,
  };
  return zipSync(
    Object.fromEntries(Object.entries(files).map(([name, text]) => [name, strToU8(text)])),
  );
}

describe('파일 읽기', () => {
  it('따옴표·줄바꿈·BOM 이 있는 UTF-8 CSV 를 읽는다', async () => {
    const text = '\uFEFF날짜,내용,금액\r\n2026-12-20,"저녁, ""맛집""","12,000"\r\n';
    expect((await tableOf(text)).slice(0, 2)).toEqual([
      ['날짜', '내용', '금액'],
      ['2026-12-20', '저녁, "맛집"', '12,000'],
    ]);
  });

  it('한국 엑셀의 CP949 CSV 와 UTF-16 탭 구분 글자를 읽는다', async () => {
    // '금액' = B1DD BED7
    const cp949 = new Uint8Array([0xb1, 0xdd, 0xbe, 0xd7, 0x0a, 0x31, 0x30, 0x30]);
    expect(await tableOf(cp949)).toEqual([['금액'], ['100']]);
    const utf16 = new Uint8Array([
      0xff,
      0xfe,
      ...new Uint8Array(new Uint16Array([0xae08, 9, 65]).buffer),
    ]);
    expect(await tableOf(utf16)).toEqual([['금', 'A']]);
  });

  it('xlsx 의 글자·숫자·날짜 칸을 읽고, 수식은 저장된 값만 쓴다', async () => {
    const book = xlsx(
      `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>내용</t></is></c><c r="C1" t="s"><v>1</v></c></row>` +
        `<row r="2"><c r="A2" s="1"><v>46376</v></c><c r="B2" t="str"><f>HYPERLINK("https://evil.test")</f><v>=저녁</v></c><c r="C2"><v>12000</v></c></row>`,
      '<si><t>날짜</t></si><si><t>금액</t></si>',
    );
    expect(await tableOf(book)).toEqual([
      ['날짜', '내용', '금액'],
      ['2026-12-20', '=저녁', '12000'],
    ]);
  });

  it('외부 엔티티(XXE)와 엔티티 폭탄을 펼치지 않는다', async () => {
    const book = zipSync({
      ...Object.fromEntries(
        ['xl/workbook.xml'].map((name) => [
          name,
          strToU8(
            '<!DOCTYPE x [<!ENTITY a "AAAAAAAAAA"><!ENTITY b SYSTEM "file:///etc/passwd">]><workbook>&a;&b;</workbook>',
          ),
        ]),
      ),
    });
    expect(await messageOf(book)).toMatch(/읽지 못했어요/);
  });

  it('옛 xls·PDF·빈 파일·너무 큰 파일은 이유를 알려 준다', async () => {
    expect(await messageOf(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1]))).toMatch(/\.xls/);
    expect(await messageOf(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0, 1]))).toMatch(/골라 주세요/);
    expect(await messageOf('')).toBe('빈 파일이에요.');
    expect(await messageOf('\n\n')).toBe('파일에 내용이 없어요.');
    expect(await messageOf('PK 깨진 압축')).toMatch(/손상/);
    const arrayBuffer = vi.fn();
    const large = await readTable({ size: MAX_FILE_BYTES + 1, arrayBuffer });
    expect(large).toMatchObject({ ok: false });
    expect(arrayBuffer).not.toHaveBeenCalled();
    expect(await messageOf('1\n'.repeat(2500))).toMatch(/2,000줄/);
  });

  it('풀면 커지는 압축 파일은 풀기 전에 거부한다', async () => {
    const bomb = zipSync({ 'xl/workbook.xml': new Uint8Array(40 * 1024 * 1024) }, { level: 9 });
    expect(bomb.length).toBeLessThan(MAX_FILE_BYTES);
    expect(unzippedSize(bomb.slice().buffer)).toBe(40 * 1024 * 1024);
    expect(await messageOf(bomb)).toMatch(/너무 많아/);
  });
});

describe('수식 무력화', () => {
  it.each([
    ['=1+1', "'=1+1"],
    ['+82 저녁', "'+82 저녁"],
    ['-할인', "'-할인"],
    ['@SUM(A1)', "'@SUM(A1)"],
    ['\t=cmd|calc', "'=cmd|calc"],
    ['\r\n=1', "'=1"],
    ['\t저녁', '저녁'],
    ['\u200b=1', "'=1"],
    ['  =1', "'=1"],
    ['＝1+1', "'＝1+1"],
    ['＋1', "'＋1"],
    ['－1', "'－1"],
    ['＠a', "'＠a"],
    ["'=1", "'=1"],
    ['저녁 1+1', '저녁 1+1'],
    ['', ''],
  ])('%j → %j', (text, expected) => {
    expect(neutralizeFormula(text)).toBe(expected);
  });

  it('내용은 수식·계좌번호 꼴을 없애고 60자로 줄인다', () => {
    expect(cleanTitle('송금 000-0000-0000-00')).toBe('송금 ***');
    expect(cleanTitle(`=${'가'.repeat(80)}`)).toBe(`'=${'가'.repeat(58)}`);
  });
});

describe('열 찾기와 값 읽기', () => {
  it('카드사 안내 줄을 건너뛰고 제목 줄을 찾는다', () => {
    const table = [
      ['카드 이용내역'],
      [''],
      ['이용일자', '이용카드', '이용가맹점', '이용금액', '결제일'],
      ['2026.12.20', '본인', '식당', '12,000', '2027.01.14'],
    ];
    expect(detectLayout(table)).toEqual({
      header: 2,
      mapping: { date: 0, title: 2, amount: 3, payer: null },
    });
    expect(detectLayout([['날짜', '내용', '금액', '결제자']]).mapping).toEqual({
      date: 0,
      title: 1,
      amount: 2,
      payer: 3,
    });
  });

  it('제목 줄이 없으면 내용으로 짐작한다', () => {
    expect(detectLayout([['저녁', '12/20', '12,000원']])).toEqual({
      header: -1,
      mapping: { date: 1, title: 0, amount: 2, payer: null },
    });
  });

  it.each([
    ['2026-12-20', '2026-12-20'],
    ['2026.12.20.', '2026-12-20'],
    ['2026/1/5 13:20:11', '2026-01-05'],
    ['26.12.20', '2026-12-20'],
    ['20261220', '2026-12-20'],
    ['20261220 1320', '2026-12-20'],
    ['2026년 12월 20일', '2026-12-20'],
    ['12/20', '2026-12-20'],
    ['12월 20일', '2026-12-20'],
    ['12/25', '2025-12-25'],
    ['2026-02-30', null],
    ['2026-13-01', null],
    ['12,000', null],
    ['저녁', null],
    ['', null],
  ])('날짜 %j → %j', (text, expected) => {
    expect(parseDate(text, '2026-12-22')).toBe(expected);
  });

  it.each([
    ['12000', 12_000],
    ['12,000원', 12_000],
    ['₩ 12,000', 12_000],
    ['１２，０００', 12_000],
    ['12000.00', 12_000],
    ['-5,000', -5000],
    ['−5,000', -5000],
    ['-₩5,000', -5000],
    ['(5,000)', -5000],
    ['12.5', null],
    ['1,2,3', null],
    ['12,00', null],
    ['0', null],
    ['1e5', null],
    ['=1+1', null],
    ['000-0000-0000-00', null],
    ['9999999999999', null],
    ['', null],
  ])('금액 %j → %j', (text, expected) => {
    expect(parseSignedAmount(text)).toBe(expected);
  });
});

describe('지출로 바꾸기', () => {
  const members = ['가영', '나리'].map((name, index) => ({
    member_id: token(name === '가영' ? 'a' : 'b'),
    name,
    is_host: index === 0,
    default_weight: 10,
    deleted_at: null,
  })) as RoomMember[];
  const existing = [
    { expense_date: '2026-12-20', amount_krw: 5000, title: '택시' },
    { expense_date: '2026-12-20', amount_krw: 700, title: "'=1+1" },
  ] as RoomExpense[];
  const table = [
    ['날짜', '내용', '금액', '결제자'],
    ['2026-12-20', '택시', '5,000', '나리'],
    ['2026-12-20', '택시', '5,000', '나 리'],
    [''],
    ['2026-12-20', '=1+1', '700', '모름'],
    ['2026-12-21', '환불', '-3,000', ''],
    ['모름', '저녁', '1,000', ''],
    ['2026-12-21', '합계', '', ''],
  ];
  const rows = parseRows(table, detectLayout(table), { today: '2026-12-22', existing });

  it('줄 번호를 지키고, 이미 있는 건수만큼만 중복으로 본다', () => {
    expect(rows.map((row) => [row.line, row.duplicate, row.problem])).toEqual([
      [2, true, null],
      [3, false, null],
      [5, true, null],
      [6, false, null],
      [7, false, '날짜를 읽을 수 없어요'],
      [8, false, '금액을 읽을 수 없어요'],
    ]);
    expect(rows[2]?.title).toBe("'=1+1");
    expect(matchPayer(members, '나 리')?.name).toBe('나리');
    expect(matchPayer(members, '모름')).toBeUndefined();
  });

  it('모두 함께 나눈 지출 본문이 되고, 음수는 환불이다', () => {
    const [a, b] = members.map((member) => member.member_id) as [string, string];
    const [taxi, , , refund, bad] = rows;
    if (!taxi || !refund || !bad) throw new Error('rows');
    expect(rowToBody(taxi, b, members)).toMatchObject({
      ok: true,
      value: {
        payer_id: b,
        amount_krw: 5000,
        title: '택시',
        expense_date: '2026-12-20',
        split: { type: 'equal', member_ids: [a, b] },
      },
    });
    expect(rowToBody(refund, a, members)).toMatchObject({ value: { amount_krw: -3000 } });
    expect(rowToBody(bad, a, members)).toMatchObject({ ok: false });
  });
});

describe('일괄 등록', () => {
  const room = { roomId: token('room'), keys: { inviteKey: token('invite') } };
  const bodies = (count: number): PatchExpenseBody[] =>
    Array.from({ length: count }, (_, index) => ({ amount_krw: index + 1 }) as PatchExpenseBody);

  function fakeClock() {
    let time = 0;
    const sleeps: number[] = [];
    return {
      sleeps,
      now: () => time,
      sleep: (ms: number) => {
        sleeps.push(ms);
        time += ms;
        return Promise.resolve();
      },
    };
  }

  it('1분에 한도 이상 보내지 않는다', async () => {
    const clock = fakeClock();
    const at: number[] = [];
    const createExpense = vi.fn(() => {
      at.push(clock.now());
      return Promise.resolve({} as never);
    });
    const job = await runImport({ createExpense }, room, createImportJob(bodies(200)), { clock });
    expect(job.done).toBe(200);
    for (const start of at) {
      const inMinute = at.filter((time) => time >= start && time < start + 60_000);
      expect(inMinute.length).toBeLessThanOrEqual(PER_MINUTE);
    }
  });

  it('429 와 연결 실패는 같은 op_id·expense_id 로 다시 보낸다', async () => {
    const clock = fakeClock();
    const calls: unknown[] = [];
    const failures = [new ApiError(429, 'RATE_LIMITED', ''), new ApiError(0, 'NETWORK', '')];
    const createExpense = vi.fn((_room, _keys, opId: string, body: { expense_id: string }) => {
      calls.push([opId, body.expense_id]);
      const failure = failures.shift();
      return failure ? Promise.reject(failure) : Promise.resolve({} as never);
    });
    await runImport({ createExpense }, room, createImportJob(bodies(1)), { clock });
    expect(calls).toHaveLength(3);
    expect(new Set(calls.map((call) => JSON.stringify(call))).size).toBe(1);
    expect(clock.sleeps).toEqual([2000, 10_000]);
  });

  it('멈춘 곳부터 같은 요청으로 이어 보내고, 이미 있는 ID 는 등록된 것으로 본다', async () => {
    const clock = fakeClock();
    let latest: ImportJob = createImportJob(bodies(3));
    const first = latest;
    let locked = true;
    const sent: string[] = [];
    const createExpense = vi.fn((_room, _keys, opId: string) => {
      sent.push(opId);
      if (sent.length === 1) return Promise.reject(new ApiError(409, 'ID_TAKEN', ''));
      if (locked) return Promise.reject(new ApiError(409, 'ROOM_LOCKED', '잠김'));
      return Promise.resolve({} as never);
    });
    const options = { clock, onProgress: (job: ImportJob) => (latest = job) };
    await expect(runImport({ createExpense }, room, latest, options)).rejects.toThrow('잠김');
    expect(latest.done).toBe(1);
    locked = false;
    expect((await runImport({ createExpense }, room, latest, options)).done).toBe(3);
    const ids = first.items.map((item) => item.opId);
    expect(sent).toEqual([ids[0], ids[1], ids[1], ids[2]]);
  });

  it('멈춤을 청하면 다음 건을 보내지 않는다', async () => {
    const createExpense = vi.fn(() => Promise.resolve({} as never));
    let done = 0;
    const job = await runImport({ createExpense }, room, createImportJob(bodies(5)), {
      onProgress: (progress) => (done = progress.done),
      shouldStop: () => done === 2,
    });
    expect(job.done).toBe(2);
    expect(createExpense).toHaveBeenCalledTimes(2);
  });
});
