import { describe, expect, it } from 'vitest';
import { formatAmountInput, isMinusTyped, MAX_AMOUNT_KRW, parseAmount } from '../amount';
import { isSubmitEnter } from '../ime';

/** "|" 로 커서를 표시해 읽기 쉽게 만든다. */
function edit(after: string, previous: string, inputType = 'insertText'): string {
  const caret = after.indexOf('|');
  const result = formatAmountInput(after.replace('|', ''), caret, previous, inputType);
  return `${result.value.slice(0, result.caret)}|${result.value.slice(result.caret)}`;
}

describe('금액 입력', () => {
  it('천 단위 콤마를 넣고 커서는 같은 숫자 뒤에 둔다', () => {
    expect(edit('1000|', '100')).toBe('1,000|');
    expect(edit('19|,000', '1,000')).toBe('19|,000');
    expect(edit('1|9,000', '9,000')).toBe('1|9,000');
    expect(edit('12,3945|,678', '12,394,678')).toBe('123,945|,678');
  });

  it('가운데 숫자를 지워도 커서가 끝으로 튀지 않는다', () => {
    expect(edit('1,|34', '1,234', 'deleteContentBackward')).toBe('1|34');
  });

  it('콤마를 지우면 옆의 숫자가 지워진다', () => {
    expect(edit('1|000', '1,000', 'deleteContentBackward')).toBe('|0');
    expect(edit('12|345', '12,345', 'deleteContentBackward')).toBe('1|,345');
    expect(edit('12|345', '12,345', 'deleteContentForward')).toBe('1,2|45');
  });

  it('숫자 아닌 글자와 앞자리 0 은 버린다', () => {
    expect(edit('12a|', '12')).toBe('12|');
    expect(edit('05|', '0')).toBe('5|');
    expect(edit('|', '5', 'deleteContentBackward')).toBe('|');
  });

  it('하이픈이 섞인 붙여넣기(계좌번호 꼴)와 상한 초과는 받지 않는다', () => {
    expect(edit('000-000000-000|', '1,000')).toBe('1,000|');
    const max = MAX_AMOUNT_KRW.toLocaleString('en-US');
    expect(edit(`${max}9|`, max)).toBe(`${max}|`);
  });

  it('값을 정수로 읽는다', () => {
    expect(parseAmount('1,234,000')).toBe(1_234_000);
    expect(parseAmount('')).toBeNull();
  });
});

describe('한글 조합 Enter', () => {
  it('조합 중인 Enter 는 등록이 아니다', () => {
    expect(isSubmitEnter({ key: 'Enter', isComposing: true })).toBe(false);
    expect(isSubmitEnter({ key: 'Enter', isComposing: false, keyCode: 229 })).toBe(false);
    expect(isSubmitEnter({ key: 'Enter', isComposing: false, keyCode: 13 })).toBe(true);
    expect(isSubmitEnter({ key: 'a' })).toBe(false);
  });
});

it("음수를 적으려 한 '-' 와 붙여넣은 계좌번호의 하이픈을 구분한다", () => {
  for (const raw of ['-', '-5000', '5,000-', '5-,000']) expect(isMinusTyped(raw)).toBe(true);
  expect(isMinusTyped('1-2', 'insertText')).toBe(true);
  expect(isMinusTyped('000-0000-0000-00', 'insertFromPaste')).toBe(false);
  expect(isMinusTyped('5,000', 'insertText')).toBe(false);
});
