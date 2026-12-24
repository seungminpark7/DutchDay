import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const read = (path: string): string =>
  readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');

it('정적 자산의 보안 헤더: 모든 경로에 붙고 스크립트는 이 사이트의 파일만 허용한다', () => {
  const lines = read('public/_headers')
    .split('\n')
    .filter((line) => line !== '' && !line.startsWith('#'));
  expect(lines[0]).toBe('/*');
  const headers = new Map(
    lines.slice(1).map((line) => {
      const at = line.indexOf(':');
      return [line.slice(0, at).trim().toLowerCase(), line.slice(at + 1).trim()];
    }),
  );
  const csp = new Map(
    (headers.get('content-security-policy') ?? '').split('; ').map((directive) => {
      const [name = '', ...values] = directive.split(' ');
      return [name, values.join(' ')];
    }),
  );
  expect(csp.get('default-src')).toBe("'self'");
  expect(csp.get('script-src')).toBe("'self'");
  // 말로 적기는 일회용 토큰으로 Gemini Live API 에 바로 붙는다.
  expect(csp.get('connect-src')).toBe("'self' wss://generativelanguage.googleapis.com");
  expect(csp.get('frame-ancestors')).toBe("'none'");
  expect(csp.get('object-src')).toBe("'none'");
  expect(csp.get('base-uri')).toBe("'none'");
  expect(headers.get('x-frame-options')).toBe('DENY');
  expect(headers.get('x-content-type-options')).toBe('nosniff');
  expect(headers.get('referrer-policy')).toBe('no-referrer');
  // 영수증 촬영은 카메라를 쓴다.
  expect(headers.get('permissions-policy')).toContain('camera=(self)');
  expect(headers.get('permissions-policy')).toContain('microphone=(self)');
});

it('실기기 시험 페이지는 인라인 스크립트를 쓰므로 CSP 없이 올린다', () => {
  expect(read('.github/workflows/deploy-spike.yml')).toContain('rm -f public/_headers');
});
