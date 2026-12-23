import { describe, expect, it } from 'vitest';
import { encodePng } from '../share-image';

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
