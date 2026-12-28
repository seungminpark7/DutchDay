import { describe, expect, it, vi } from 'vitest';
import { pwaOptions } from '../../../pwa.config.ts';
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { createReloadGate } from '../reload-gate';

describe('PWA 설정', () => {
  it('prompt 방식이며 /api/* 는 캐시하지 않는다', () => {
    expect(pwaOptions.registerType).toBe('prompt');
    const rules = pwaOptions.workbox?.runtimeCaching ?? [];
    expect(rules.map((rule) => rule.handler)).toEqual(['NetworkOnly']);
    const match = rules[0]?.urlPattern;
    if (typeof match !== 'function') throw new Error('urlPattern');
    const test = (path: string, sameOrigin = true) =>
      match({ url: new URL(path, 'https://dutchday.test'), sameOrigin } as never);
    expect(test('/api/rooms/abc')).toBe(true);
    expect(test('/assets/index.js')).toBe(false);
  });

  it('매뉴얼의 그림과 PPTX 는 미리 내려받지 않는다', () => {
    const { globIgnores = [], globPatterns = [] } = pwaOptions.workbox ?? {};
    expect(globIgnores).toContain('manual/**');
    expect(globPatterns.join()).not.toMatch(/webp|pptx/);
  });

  it('사용자가 누르기 전에는 새로고침하지 않는다', () => {
    const reload = vi.fn();
    const gate = createReloadGate(reload);
    // 다른 탭에서 업데이트해 서비스 워커만 바뀐 경우.
    expect(gate.controllerChanged()).toBe(false);
    expect(reload).not.toHaveBeenCalled();
    expect(gate.accept()).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('이 탭에서 누르면 적용을 요청하고, 적용되면 새로고침한다', () => {
    const reload = vi.fn();
    const gate = createReloadGate(reload);
    expect(gate.accept()).toBe(true);
    expect(reload).not.toHaveBeenCalled();
    expect(gate.controllerChanged()).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

/** WCAG 2.x 상대 휘도와 대비. */
function contrast(a: string, b: string): number {
  const luminance = (hex: string): number => {
    const [r = 0, g = 0, blue = 0] = [1, 3, 5].map((start) => {
      const channel = parseInt(hex.slice(start, start + 2), 16) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * blue;
  };
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (high + 0.05) / (low + 0.05);
}

const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');

const color = (name: string): string => {
  const found = new RegExp(`--color-${name}: (#[0-9a-f]{6});`).exec(css)?.[1];
  if (!found) throw new Error(name);
  return found;
};

describe('컬러 토큰 대비', () => {
  it.each(['ink', 'sub', 'accent', 'send', 'receive'])(
    '%s 글자는 카드와 배경에서 4.5:1 이상',
    (name) => {
      expect(contrast(color(name), color('card'))).toBeGreaterThanOrEqual(4.5);
      expect(contrast(color(name), color('page'))).toBeGreaterThanOrEqual(4.5);
    },
  );

  it('primary 버튼의 흰 글자는 일반 글자 기준 4.5:1 이상', () => {
    expect(contrast('#ffffff', color('primary'))).toBeGreaterThanOrEqual(4.5);
  });
});

describe('로고 바탕', () => {
  it('페이지 색과 같은 1x1 래스터 그림이다', () => {
    const css = readFileSync('src/app/styles.css', 'utf8');
    const block = css.slice(css.indexOf('@utility logo-plate'), css.indexOf('@media (prefers'));
    expect(block).not.toContain('gradient(');
    const png = Buffer.from(/data:image\/png;base64,([^']+)/.exec(block)![1]!, 'base64');
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1, 1]);
    const at = png.indexOf('IDAT');
    const raw = inflateSync(png.subarray(at + 4, at + 4 + png.readUInt32BE(at - 4)));
    const page = /--color-page: #([0-9a-f]{6})/.exec(css)![1];
    expect(raw.subarray(1, 4).toString('hex')).toBe(page);
  });
});
