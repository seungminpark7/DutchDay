import jsQR from 'jsqr';
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { tossUrl } from '../banks';
import { isKakaoPayLink } from '../kakaopay';
import { qrImage, QR_SCALE, QUIET_ZONE } from '../qr';

/** PNG 를 풀어 흑백 값(0 또는 255)의 배열로 만든다. 압축 흐름이 틀리면 inflate 가 던진다. */
function decode(url: string) {
  const png = Buffer.from(url.replace('data:image/png;base64,', ''), 'base64');
  const width = png.readUInt32BE(16);
  const at = png.indexOf('IDAT');
  const raw = inflateSync(png.subarray(at + 4, at + 4 + png.readUInt32BE(at - 4)));
  const stride = Math.ceil(width / 8) + 1;
  const gray = (x: number, y: number) =>
    (raw[y * stride + 1 + (x >> 3)]! >> (7 - (x % 8))) & 1 ? 255 : 0;
  return { width, depth: png[24], gray };
}

describe('qrImage', () => {
  /** 화면이 만든 PNG 를 실제 판독기로 읽는다. */
  const read = (url: string) => {
    const { width, gray } = decode(url);
    const pixels = new Uint8ClampedArray(width * width * 4).fill(255);
    for (let y = 0; y < width; y += 1) {
      for (let x = 0; x < width; x += 1) {
        pixels.fill(gray(x, y), (y * width + x) * 4, (y * width + x) * 4 + 3);
      }
    }
    return jsQR(pixels, width, width)?.data;
  };

  it('카카오페이 송금 링크를 글자 그대로 담는다', () => {
    for (const link of [
      'https://qr.kakaopay.com/TestLink0000',
      `https://qr.kakaopay.com/${'Ab0_-'.repeat(20)}`,
    ]) {
      expect(isKakaoPayLink(link)).toBe(true);
      expect(read(qrImage(link).url)).toBe(link);
    }
  });

  it('토스 송금 주소를 그대로 읽을 수 있는 흑백 PNG 를 만든다', () => {
    const url = tossUrl('카카오뱅크', '000-0000-0000-00', 1_234_567) ?? '';
    expect(url).toMatch(/^supertoss:\/\/send\?/);
    const image = qrImage(url);
    expect(image.url).toMatch(/^data:image\/png;base64,/);
    const { width, depth } = decode(image.url);
    expect([width, depth]).toEqual([image.size, 1]);
    expect(read(image.url)).toBe(url);
  });

  it('둘레에 규격의 빈 칸을 흰색으로 남긴다', () => {
    const { width, gray } = decode(qrImage('supertoss://send?amount=1').url);
    const margin = QUIET_ZONE * QR_SCALE;
    for (let y = 0; y < width; y += 1) {
      for (let x = 0; x < width; x += 1) {
        if (Math.min(x, y) >= margin && Math.max(x, y) < width - margin) continue;
        if (gray(x, y) !== 255) throw new Error(`${x},${y}`);
      }
    }
    // 위치 찾기 무늬의 모서리는 빈 칸 바로 안쪽에서 시작한다.
    expect(gray(margin, margin)).toBe(0);
  });
});
