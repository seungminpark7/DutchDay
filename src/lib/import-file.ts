/**
 * 엑셀(.xlsx)·CSV 파일을 글자 표로 읽는다. 파일은 이 브라우저 안에서만 읽고 서버로 보내지 않는다.
 * 파서는 이 기능을 쓸 때만 내려받는다. 두 파서 모두 수식을 계산하거나 외부 자원을 읽지 않는다.
 */
import type { Result } from './quick';

/** 카드 내역 500줄은 수십 KB다. 넉넉히 잡되 브라우저가 멈출 크기는 막는다. */
export const MAX_FILE_BYTES = 2 * 1024 * 1024;
/** 압축을 푼 뒤의 크기 상한(압축 폭탄 방지). */
export const MAX_UNZIPPED_BYTES = 30 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 1000;
export const MAX_TABLE_ROWS = 2000;
const MAX_TABLE_COLUMNS = 50;
const MAX_CELL_LENGTH = 200;

export const IMPORT_ACCEPT =
  '.xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** File 중에 쓰는 부분. */
export interface ImportFile {
  readonly size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export type Table = readonly (readonly string[])[];

const fail = (message: string): { ok: false; message: string } => ({ ok: false, message });

const startsWith = (bytes: Uint8Array, signature: readonly number[]): boolean =>
  signature.every((value, index) => bytes[index] === value);

/**
 * ZIP 목차에 적힌 원본 크기의 합. 목차를 읽을 수 없으면 null.
 * 파서(fflate)는 여기 적힌 크기만큼만 메모리를 잡으므로, 거짓으로 작게 적어도 더 커지지 않는다.
 */
export function unzippedSize(buffer: ArrayBuffer): number | null {
  const view = new DataView(buffer);
  // 목차의 끝 표시는 파일 끝에서 최대 64KB(주석) 앞에 있다.
  let end = view.byteLength - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) {
    end -= 1;
    if (view.byteLength - end > 65_557) return null;
  }
  if (end < 0) return null;
  const count = view.getUint16(end + 8, true);
  if (count > MAX_ZIP_ENTRIES) return Number.POSITIVE_INFINITY;
  let offset = view.getUint32(end + 16, true);
  let total = 0;
  for (let index = 0; index < count; index += 1) {
    if (offset + 46 > view.byteLength || view.getUint32(offset, true) !== 0x02014b50) return null;
    total += view.getUint32(offset + 24, true);
    offset +=
      46 +
      view.getUint16(offset + 28, true) +
      view.getUint16(offset + 30, true) +
      view.getUint16(offset + 32, true);
  }
  return total;
}

/** 엑셀 날짜 칸은 시간대 없는 날짜다. 라이브러리가 UTC 로 돌려주므로 UTC 로 읽는다. */
function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '' : value.toISOString().slice(0, 10);
  }
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? String(value)
    : '';
}

/** 한국 엑셀이 저장한 CSV 는 UTF-8 이 아니라 CP949 인 경우가 많다. */
function decodeText(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  if (startsWith(bytes, [0xff, 0xfe])) return new TextDecoder('utf-16le').decode(buffer);
  if (startsWith(bytes, [0xfe, 0xff])) return new TextDecoder('utf-16be').decode(buffer);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    // 웹 표준의 euc-kr 은 CP949 를 포함한다.
    return new TextDecoder('euc-kr').decode(buffer);
  }
}

async function readCsv(buffer: ArrayBuffer): Promise<unknown[][]> {
  const text = decodeText(buffer);
  const { default: Papa } = await import('papaparse');
  // header 를 쓰지 않아 파일의 글자가 객체의 키가 되는 일이 없다.
  return Papa.parse<string[]>(text, { preview: MAX_TABLE_ROWS + 1 }).data;
}

async function readXlsx(buffer: ArrayBuffer): Promise<unknown[][]> {
  const { readSheet } = await import('read-excel-file/universal');
  return readSheet(buffer);
}

/** 첫 시트를 읽는다. 빈 줄은 줄 번호를 맞추기 위해 남겨 둔다. */
export async function readTable(file: ImportFile): Promise<Result<Table>> {
  if (file.size === 0) return fail('빈 파일이에요.');
  if (file.size > MAX_FILE_BYTES) return fail('파일이 너무 커요. 2MB까지 읽을 수 있어요.');
  let rows: unknown[][];
  try {
    const buffer = await file.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    // 확장자가 아니라 내용으로 구분한다.
    if (startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0])) {
      return fail(
        '옛 엑셀(.xls)이나 암호가 걸린 파일은 읽을 수 없어요. 엑셀에서 .xlsx 나 CSV 로 다시 저장해 주세요.',
      );
    }
    if (startsWith(bytes, [0x50, 0x4b])) {
      const size = unzippedSize(buffer);
      if (size === null) return fail('파일이 손상됐거나 엑셀 파일이 아니에요.');
      if (size > MAX_UNZIPPED_BYTES) return fail('파일의 내용이 너무 많아 읽을 수 없어요.');
      rows = await readXlsx(buffer);
    } else {
      if (
        bytes.subarray(0, 1024).includes(0) &&
        !startsWith(bytes, [0xff, 0xfe]) &&
        !startsWith(bytes, [0xfe, 0xff])
      ) {
        return fail('엑셀(.xlsx)이나 CSV 파일을 골라 주세요.');
      }
      rows = await readCsv(buffer);
    }
  } catch {
    return fail('파일을 읽지 못했어요. 엑셀(.xlsx)이나 CSV 파일인지 확인해 주세요.');
  }
  if (rows.length > MAX_TABLE_ROWS) {
    return fail(`한 번에 ${MAX_TABLE_ROWS.toLocaleString('ko-KR')}줄까지 읽을 수 있어요.`);
  }
  const table = rows.map((row) =>
    row
      .slice(0, MAX_TABLE_COLUMNS)
      .map((cell) => [...cellText(cell).trim()].slice(0, MAX_CELL_LENGTH).join('')),
  );
  return table.some((row) => row.some((cell) => cell !== ''))
    ? { ok: true, value: table }
    : fail('파일에 내용이 없어요.');
}
