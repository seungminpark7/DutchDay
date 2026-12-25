import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api';
import type { ReceiptDraft } from '../api-types';
import { MAX_RECEIPTS, ReceiptError } from '../receipt-image';
import { scanNotes, scanReceipts } from '../receipt-queue';

const receipt = (merchant: string): ReceiptDraft => ({
  total: '1000',
  currency: 'KRW',
  merchant,
  date: null,
  items: [],
});
const names = ({ drafts }: { drafts: readonly ReceiptDraft[] }) =>
  drafts.map(({ merchant }) => merchant);
const signal = () => new AbortController().signal;

describe('영수증 여러 장 읽기', () => {
  it('한 번에 한 장씩 고른 순서로 읽고 진행을 알린다', async () => {
    let running = 0;
    const steps: number[] = [];
    const result = await scanReceipts(
      ['a', 'b', 'c'],
      async (file) => {
        running += 1;
        expect(running).toBe(1);
        await Promise.resolve();
        running -= 1;
        return receipt(file);
      },
      { signal: signal(), onProgress: (at) => steps.push(at) },
    );
    expect(names(result)).toEqual(['a', 'b', 'c']);
    expect(steps).toEqual([1, 2, 3]);
    expect(result).toMatchObject({ failures: [], stopped: null });
    expect(scanNotes(result, 3)).toEqual([]);
  });

  it('사진 하나를 읽지 못해도 나머지를 읽고 까닭을 남긴다', async () => {
    const errors: Record<string, Error> = {
      b: new ApiError(422, 'OCR_NO_RECEIPT', '영수증을 읽지 못했어요.'),
      c: new ReceiptError('UNREADABLE'),
      d: new ApiError(502, 'OCR_FAILED', '인식 실패'),
    };
    const result = await scanReceipts(
      ['a', 'b', 'c', 'd', 'e'],
      (file) => (errors[file] ? Promise.reject(errors[file]) : Promise.resolve(receipt(file))),
      { signal: signal() },
    );
    expect(names(result)).toEqual(['a', 'e']);
    expect(result.stopped).toBeNull();
    expect(scanNotes(result, 5)).toEqual([
      '2번째 사진: 영수증을 읽지 못했어요.',
      '3번째 사진: 사진을 읽지 못했어요. 다시 찍거나 다른 사진을 골라 주세요.',
      '4번째 사진: 인식 실패',
    ]);
  });

  it.each([
    [429, 'RATE_LIMITED'],
    [429, 'OCR_QUOTA'],
    [403, 'OCR_CODE_INVALID'],
    [400, 'GEMINI_KEY_INVALID'],
    [503, 'OCR_DISABLED'],
    [409, 'ROOM_LOCKED'],
  ])('%i %s 면 남은 사진을 보내지 않고, 읽은 것은 돌려준다', async (status, code) => {
    const error = new ApiError(status, code, '멈춤');
    const scan = vi.fn((file: string) =>
      file === 'c' ? Promise.reject(error) : Promise.resolve(receipt(file)),
    );
    const result = await scanReceipts(['a', 'b', 'c', 'd'], scan, { signal: signal() });
    expect(scan).toHaveBeenCalledTimes(3);
    expect(names(result)).toEqual(['a', 'b']);
    expect(result.stopped).toEqual({ left: 2, error });
    expect(scanNotes(result, 4)).toEqual(['멈춤 (2장을 읽지 못했어요)']);
  });

  it('취소하면 읽던 사진을 기다리지 않고 멈추고, 읽은 것은 돌려준다', async () => {
    const controller = new AbortController();
    const scan = vi.fn((file: string) =>
      file === 'b' ? new Promise<ReceiptDraft>(() => {}) : Promise.resolve(receipt(file)),
    );
    const result = scanReceipts(['a', 'b', 'c'], scan, {
      signal: controller.signal,
      onProgress: (at) => {
        if (at === 2) queueMicrotask(() => controller.abort());
      },
    });
    expect(names(await result)).toEqual(['a']);
    expect(scan).toHaveBeenCalledTimes(2);
    expect(scanNotes(await result, 3)).toEqual(['취소해서 2장은 읽지 않았어요.']);
  });

  it('5장보다 많이 골랐으면 앞의 5장만 읽었다고 알린다', async () => {
    expect(MAX_RECEIPTS).toBe(5);
    const result = await scanReceipts([], () => Promise.reject(new Error()), { signal: signal() });
    expect(scanNotes(result, 5)).toEqual([]);
    expect(scanNotes(result, 6)).toEqual(['사진은 한 번에 5장까지예요. 앞의 5장만 읽었어요.']);
  });
});
