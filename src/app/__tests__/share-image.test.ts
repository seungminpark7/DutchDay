// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ShareCardData } from '../../lib/share-card';
import { encodePng, renderShareImage } from '../share-image';

afterEach(() => vi.restoreAllMocks());

describe('encodePng', () => {
  it('data: 주소를 PNG Blob 으로 푼다', async () => {
    const blob = encodePng({ toDataURL: () => `data:image/png;base64,${btoa('\x89PNG')}` });
    expect(blob.type).toBe('image/png');
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });

  it('그리지 못한 캔버스는 실패로 알린다', () => {
    expect(() => encodePng({ toDataURL: () => 'data:,' })).toThrow();
  });
});

describe('renderShareImage', () => {
  /** jsdom 에는 캔버스가 없다. 그려 넣은 글자와 캔버스 높이만 받아 둔다. */
  async function draw(groupMembers: boolean): Promise<{ height: number; texts: string[] }> {
    const texts: string[] = [];
    let height = 0;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      measureText: (text: string) => ({ width: text.length * 10 }),
      fillText: (text: string) => void texts.push(text),
      fillRect: () => {},
      scale: () => {},
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (
      this: HTMLCanvasElement,
    ) {
      height = this.height;
      return 'data:image/png;base64,AA==';
    });
    const data: ShareCardData = {
      title: '회식',
      dateLabel: '12월 26일 (토)',
      totalKrw: 999_920,
      members: Array.from({ length: 29 }, (_, index) => ({
        name: index ? `친구 ${index}` : '나',
        shareKrw: 34_480,
        netKrw: index ? -34_480 : 965_440,
      })),
      groupMembers,
      transfers: [],
      accounts: [],
      items: [],
      notes: [],
    };
    await renderShareImage(data);
    return { height, texts };
  }

  it('PNG 에도 묶은 분담을 그려 낮은 그림을 만든다', async () => {
    const grouped = await draw(true);
    expect(grouped.texts).toContain('나 제외 28명');
    expect(grouped.texts).toContain('보낼 돈 각 34,480원');
    expect(grouped.texts).not.toContain('친구 28');
    const full = await draw(false);
    expect(full.texts).toContain('친구 28');
    // 캔버스는 2배 해상도다.
    expect(full.height - grouped.height).toBeGreaterThan(2 * 26 * 42);
  });
});
