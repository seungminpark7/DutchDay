/** 금액 입력의 천 단위 콤마 포맷. 커서가 숫자 기준으로 같은 자리에 남게 한다. */

/** 서버의 건당 상한(src/worker/limits.ts MAX_AMOUNT_KRW)과 같다. */
export const MAX_AMOUNT_KRW = 1_000_000_000_000;

export interface AmountEdit {
  readonly value: string;
  readonly caret: number;
}

const digitsOf = (text: string): string => text.replace(/\D/g, '');

export function formatDigits(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+$)/g, ',');
}

/** 빈 칸은 null. */
export function parseAmount(value: string): number | null {
  const digits = digitsOf(value);
  return digits === '' ? null : Number(digits);
}

/** 콤마 포맷한 문자열에서 앞에 숫자가 count 개 오는 위치. */
function caretAfter(formatted: string, count: number): number {
  let seen = 0;
  let index = 0;
  while (index < formatted.length && seen < count) {
    if (formatted[index] !== ',') seen += 1;
    index += 1;
  }
  return index;
}

/**
 * @param raw 브라우저가 편집을 적용한 직후의 입력값
 * @param caret 그때의 커서 위치
 * @param previous 편집 전의 포맷된 값
 * @param inputType InputEvent.inputType
 */
export function formatAmountInput(
  raw: string,
  caret: number,
  previous: string,
  inputType?: string,
): AmountEdit {
  const rejected = { value: previous, caret: Math.min(caret, previous.length) };
  // 하이픈이 섞인 붙여넣기는 계좌번호일 수 있으므로 금액으로 받지 않는다.
  if (raw.includes('-')) return rejected;

  let digits = digitsOf(raw);
  let before = digitsOf(raw.slice(0, caret)).length;

  // 콤마만 지워진 경우에는 그 옆의 숫자를 지운다. 그러지 않으면 값이 되살아나 지워지지 않는다.
  if (digits === digitsOf(previous) && raw.length < previous.length) {
    if (inputType === 'deleteContentBackward' && before > 0) {
      digits = digits.slice(0, before - 1) + digits.slice(before);
      before -= 1;
    } else if (inputType === 'deleteContentForward') {
      digits = digits.slice(0, before) + digits.slice(before + 1);
    }
  }

  const zeros = digits.length - digits.replace(/^0+(?=\d)/, '').length;
  digits = digits.slice(zeros);
  before = Math.max(0, before - zeros);
  if (Number(digits) > MAX_AMOUNT_KRW) return rejected;

  const value = formatDigits(digits);
  return { value, caret: caretAfter(value, before) };
}

/** 음수를 적으려 한 '-' 인지. 붙여넣은 계좌번호의 하이픈(숫자 사이)은 아니다. */
export const isMinusTyped = (raw: string, inputType?: string): boolean =>
  raw.includes('-') && (inputType === 'insertText' || !/\d-+\d/.test(raw));
