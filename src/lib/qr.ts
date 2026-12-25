/** QR 코드를 PNG 로 만든다. 계좌와 금액이 든 글은 화면 밖으로 보내지 않는다.
 *
 * SVG 는 강제 다크모드가 색을 뒤집어 대비가 낮아지므로, 검정·흰색 픽셀을 직접 적은 그림으로 만든다.
 */
import qrcode from 'qrcode-generator';

/** 코드 둘레의 빈 칸(모듈 수). 규격의 최소값이다. */
export const QUIET_ZONE = 4;

/** 모듈 한 칸의 픽셀 수. 휴대폰의 배율에서도 흐려지지 않게 넉넉히 둔다. */
export const QR_SCALE = 8;

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let value = n;
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

const uint32 = (value: number): number[] => [24, 16, 8, 0].map((shift) => (value >>> shift) & 0xff);

function chunk(type: string, data: readonly number[]): number[] {
  const body = [...type].map((letter) => letter.charCodeAt(0)).concat(data);
  let crc = 0xffffffff;
  for (const byte of body) crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return [...uint32(data.length), ...body, ...uint32((crc ^ 0xffffffff) >>> 0)];
}

/** 압축하지 않은 zlib 흐름. 그림이 작아 압축할 까닭이 없다. */
function stored(data: readonly number[]): number[] {
  const out = [0x78, 0x01];
  for (let at = 0; at < data.length; at += 0xffff) {
    const block = data.slice(at, at + 0xffff);
    const size = block.length;
    out.push(at + size >= data.length ? 1 : 0, size & 0xff, size >> 8);
    out.push(~size & 0xff, (~size >> 8) & 0xff, ...block);
  }
  let low = 1;
  let high = 0;
  for (const byte of data) {
    low = (low + byte) % 65521;
    high = (high + low) % 65521;
  }
  return out.concat(uint32(((high << 16) | low) >>> 0));
}

export interface QrImage {
  /** 1비트 흑백 PNG 의 data URL. */
  readonly url: string;
  /** 빈 칸을 포함한 한 변의 픽셀 수. */
  readonly size: number;
}

/** text 는 ASCII 여야 한다(토스 주소는 퍼센트 인코딩돼 있고, 카카오페이 링크는 ASCII 만 받는다). */
export function qrImage(text: string): QrImage {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const count = qr.getModuleCount();
  const size = (count + QUIET_ZONE * 2) * QR_SCALE;
  const isDark = (x: number, y: number): boolean => {
    const column = Math.floor(x / QR_SCALE) - QUIET_ZONE;
    const row = Math.floor(y / QR_SCALE) - QUIET_ZONE;
    return row >= 0 && row < count && column >= 0 && column < count && qr.isDark(row, column);
  };
  const pixels: number[] = [];
  for (let y = 0; y < size; y += 1) {
    pixels.push(0); // 필터 없음
    for (let x = 0; x < size; x += 8) {
      let byte = 0;
      // 1 은 흰색, 0 은 검정이다. 남는 비트는 흰색으로 둔다.
      for (let bit = 0; bit < 8; bit += 1) byte |= (isDark(x + bit, y) ? 0 : 1) << (7 - bit);
      pixels.push(byte);
    }
  }
  const png = [
    ...[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    ...chunk('IHDR', [...uint32(size), ...uint32(size), 1, 0, 0, 0, 0]),
    ...chunk('IDAT', stored(pixels)),
    ...chunk('IEND', []),
  ];
  const binary = png.map((byte) => String.fromCharCode(byte)).join('');
  return { url: `data:image/png;base64,${btoa(binary)}`, size };
}
