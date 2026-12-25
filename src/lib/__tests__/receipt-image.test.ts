import { describe, expect, it, vi } from 'vitest';
import {
  compressReceipt,
  fitSize,
  PHOTO_INPUT,
  RECEIPT_INPUT,
  RECEIPT_MAX_BYTES,
  RECEIPT_MAX_SOURCE_BYTES,
} from '../receipt-image';
import type { ImageTools, ReceiptSource } from '../receipt-image';

const photo = new Blob(['x'], { type: 'image/jpeg' });

/** 픽셀 수 × 품질에 비례하는 크기를 돌려주는 가짜 Canvas. */
function fakeTools({
  source = { width: 3000, height: 4000 },
  bytesPerPixel = 0.1,
  webp = true,
}: { source?: ReceiptSource; bytesPerPixel?: number; webp?: boolean } = {}) {
  const close = vi.fn();
  const encode = vi.fn<ImageTools<ReceiptSource>['encode']>((_image, size, mime, quality) => {
    const type = mime === 'image/webp' && !webp ? 'image/png' : mime;
    const bytes = Math.round(size.width * size.height * bytesPerPixel * quality);
    return Promise.resolve(new Blob([new Uint8Array(bytes)], { type }));
  });
  const open = vi.fn(() => Promise.resolve(source));
  return { open, encode, close };
}

describe('영수증 사진 줄이기', () => {
  it('입력은 갤러리 대신 뒤 카메라를 연다', () => {
    expect(RECEIPT_INPUT).toEqual({ type: 'file', accept: 'image/*', capture: 'environment' });
    // 갤러리에서만 여러 장을 고른다.
    expect(PHOTO_INPUT).toEqual({ type: 'file', accept: 'image/*', multiple: true });
  });

  it('비율을 지켜 줄이고 작은 사진은 키우지 않는다', () => {
    expect(fitSize({ width: 3000, height: 4000 }, 1600)).toEqual({ width: 1200, height: 1600 });
    expect(fitSize({ width: 800, height: 600 }, 1600)).toEqual({ width: 800, height: 600 });
    expect(fitSize({ width: 10_000, height: 1 }, 1600)).toEqual({ width: 1600, height: 1 });
  });

  it('WebP 로 압축하고 연 이미지를 닫는다', async () => {
    const tools = fakeTools();
    const result = await compressReceipt(photo, tools);
    expect(result).toMatchObject({ mime: 'image/webp', width: 1200, height: 1600 });
    expect(result.blob.size).toBeLessThanOrEqual(RECEIPT_MAX_BYTES);
    expect(tools.encode).toHaveBeenCalledTimes(1);
    expect(tools.close).toHaveBeenCalledTimes(1);
  });

  it('WebP 를 지원하지 않으면 JPEG 로 한다', async () => {
    const tools = fakeTools({ webp: false });
    expect((await compressReceipt(photo, tools)).mime).toBe('image/jpeg');
    expect(tools.encode.mock.calls.map((call) => call[2])).toEqual(['image/webp', 'image/jpeg']);
  });

  it('크면 품질을 먼저 낮추고, 그래도 크면 크기를 줄인다', async () => {
    const tools = fakeTools({ bytesPerPixel: 1 });
    const result = await compressReceipt(photo, tools);
    expect(result.blob.size).toBeLessThanOrEqual(RECEIPT_MAX_BYTES);
    expect(result.height).toBeLessThan(1600);
    expect(tools.encode.mock.calls.slice(0, 4).map((call) => call[3])).toEqual([
      0.8, 0.65, 0.5, 0.35,
    ]);
  });

  it.each([
    ['NOT_IMAGE', new Blob(['x'], { type: 'application/pdf' }), fakeTools()],
    ['TOO_LARGE', { type: 'image/jpeg', size: RECEIPT_MAX_SOURCE_BYTES + 1 } as Blob, fakeTools()],
    ['TOO_LARGE', photo, fakeTools({ bytesPerPixel: 100 })],
    ['UNREADABLE', photo, { ...fakeTools(), open: () => Promise.reject(new Error()) }],
    ['UNREADABLE', photo, fakeTools({ source: { width: 0, height: 0 } })],
    ['ENCODE_FAILED', photo, { ...fakeTools(), encode: () => Promise.resolve(null) }],
  ])('%s 오류', async (code, file, tools) => {
    await expect(compressReceipt(file, tools)).rejects.toMatchObject({ code });
  });
});
