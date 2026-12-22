/** 글자 입력 규칙. src/worker/validate.ts 의 asText 와 같아야 서버가 거부하지 않는다. */

export const TITLE_MAX = 60;
export const NAME_MAX = 20;
export const ROUND_LABEL_MAX = 20;

const CONTROL_CHARS = /\p{Cc}|\p{Cf}(?<![\u200c\u200d])/u;

/** 9자리 이상 이어지는 숫자(하이픈·공백 구분 포함). 계좌번호·전화번호로 본다. */
const ACCOUNT_LIKE = /\d(?:[- ]?\d){8,}/g;

export function containsAccountNumber(text: string): boolean {
  return text.search(ACCOUNT_LIKE) !== -1;
}

/** localStorage 에 쓰기 직전에 거른다. */
export function redactAccountNumbers(text: string): string {
  return text.replace(ACCOUNT_LIKE, '***');
}

export type TextProblem = 'EMPTY' | 'TOO_LONG' | 'CONTROL' | 'ACCOUNT';

/** 앞뒤 공백을 뗀 값을 검사한다. 문제가 없으면 null. */
export function textProblem(value: string, max: number): TextProblem | null {
  const text = value.trim();
  if (text === '') return 'EMPTY';
  if ([...text].length > max) return 'TOO_LONG';
  if (CONTROL_CHARS.test(text)) return 'CONTROL';
  if (containsAccountNumber(text)) return 'ACCOUNT';
  return null;
}

export function textProblemMessage(problem: TextProblem, max: number): string {
  switch (problem) {
    case 'EMPTY':
      return '내용을 입력해 주세요.';
    case 'TOO_LONG':
      return `${max}자까지 입력할 수 있어요.`;
    case 'CONTROL':
      return '사용할 수 없는 문자가 있어요.';
    case 'ACCOUNT':
      return '계좌번호나 전화번호처럼 긴 숫자는 넣을 수 없어요.';
  }
}
