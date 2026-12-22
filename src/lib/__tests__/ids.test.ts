import { describe, expect, it } from 'vitest';
import { createToken, isToken } from '../ids';

describe('createToken', () => {
  it('128비트를 base64url 22자로 만들고 서버 토큰 규칙을 지킨다', () => {
    for (let index = 0; index < 200; index += 1) {
      const value = createToken();
      expect(value).toMatch(/^[A-Za-z0-9_-]{22}$/);
      expect(isToken(value)).toBe(true);
    }
  });

  it('겹치지 않는다', () => {
    const values = new Set(Array.from({ length: 2000 }, createToken));
    expect(values.size).toBe(2000);
  });

  it('짧거나 반복뿐인 값은 토큰이 아니다', () => {
    expect(isToken('abcdefghij')).toBe(false);
    expect(isToken('a'.repeat(30))).toBe(false);
    expect(isToken('abcdefgh ijklmnopqrstuvw')).toBe(false);
  });
});
