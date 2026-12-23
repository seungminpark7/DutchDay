import jsQR from 'jsqr';
import { describe, expect, it } from 'vitest';
import { tossUrl } from '../banks';
import { qrPath, QUIET_ZONE } from '../qr';
import type { QrPath } from '../qr';

/** 경로를 픽셀로 옮겨 실제 QR 판독기로 읽는다. */
function read({ size, path }: QrPath, scale = 4): string | undefined {
  const width = size * scale;
  const pixels = new Uint8ClampedArray(width * width * 4).fill(255);
  for (const [, x, y, run] of path.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) {
    for (let row = Number(y) * scale; row < (Number(y) + 1) * scale; row += 1) {
      for (
        let column = Number(x) * scale;
        column < (Number(x) + Number(run)) * scale;
        column += 1
      ) {
        pixels.fill(0, (row * width + column) * 4, (row * width + column) * 4 + 3);
      }
    }
  }
  return jsQR(pixels, width, width)?.data;
}

describe('qrPath', () => {
  it('토스 송금 주소를 그대로 읽을 수 있는 코드를 만든다', () => {
    const url = tossUrl('카카오뱅크', '000-0000-0000-00', 1_234_567) ?? '';
    expect(url).toMatch(/^supertoss:\/\/send\?/);
    expect(read(qrPath(url))).toBe(url);
  });

  it('둘레에 규격의 빈 칸을 남긴다', () => {
    const { size, path } = qrPath('supertoss://send?amount=1');
    const points = [...path.matchAll(/M(\d+) (\d+)h(\d+)/g)].map(([, x, y, run]) => ({
      left: Number(x),
      top: Number(y),
      right: Number(x) + Number(run),
    }));
    expect(Math.min(...points.map((point) => point.left))).toBe(QUIET_ZONE);
    expect(Math.min(...points.map((point) => point.top))).toBe(QUIET_ZONE);
    expect(Math.max(...points.map((point) => point.right))).toBe(size - QUIET_ZONE);
  });
});
