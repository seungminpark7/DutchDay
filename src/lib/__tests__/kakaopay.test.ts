import { expect, it } from 'vitest';
import { isKakaoPayLink } from '../kakaopay';

it('qr.kakaopay.com 의 https 링크만 받는다', () => {
  expect(isKakaoPayLink('https://qr.kakaopay.com/TestLink0000')).toBe(true);
  for (const link of [
    'http://qr.kakaopay.com/TestLink0000',
    'https://qr.kakaopay.com.evil.test/TestLink0000',
    'https://qr.kakaopay.com@evil.test/TestLink0000',
    'https://qr.kakaopay.com/TestLink0000#x',
    'https://qr.kakaopay.com/TestLink0000\n',
    'https://link.kakaopay.com/TestLink0000',
    'javascript:alert(1)',
    '',
    null,
    undefined,
  ]) {
    expect(isKakaoPayLink(link), String(link)).toBe(false);
  }
});
