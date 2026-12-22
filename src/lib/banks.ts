/** 계좌 입력의 고정 은행 선택지, 토스 호출 주소, 계좌 안내. */
import { textProblem, textProblemMessage } from './text';

/**
 * 저장하는 bank_name 이 곧 토스의 bank 값이다(docs/SPIKE_0A.md §은행 선택지).
 * 목록에 없는 은행(API 로 직접 넣은 값)은 토스 버튼 없이 복사만 제공한다.
 */
export const BANKS = [
  '국민',
  '신한',
  '우리',
  '하나',
  '농협',
  '기업',
  '카카오뱅크',
  '토스뱅크',
  '케이뱅크',
  '새마을',
  '우체국',
  'SC제일',
] as const;

export const HOLDER_MAX = 30;

export function tossUrl(bank: string, accountNo: string, amountKrw: number): string | null {
  if (!(BANKS as readonly string[]).includes(bank)) return null;
  const query = [
    `bank=${encodeURIComponent(bank)}`,
    `accountNo=${accountNo.replaceAll('-', '')}`,
    `amount=${amountKrw}`,
  ].join('&');
  return `supertoss://send?${query}`;
}

export function transferClipboard(bank: string, accountNo: string, amountKrw: number): string {
  return `${bank} ${accountNo} ${amountKrw.toLocaleString('ko-KR')}원`;
}

const RECENT_MS = 7 * 24 * 60 * 60 * 1000;

/** 계좌를 등록·변경한 지 7일이 안 됐으면 경고한다. */
export const changedRecently = (updatedAt: number | null, now: number): boolean =>
  updatedAt !== null && now - updatedAt < RECENT_MS;

export interface AccountInput {
  readonly bank: string;
  readonly accountNo: string;
  readonly holder: string;
}

/** 서버의 asBankAccount·asText 와 같은 규칙. 문제가 없으면 null. */
export function accountProblem({ bank, accountNo, holder }: AccountInput): string | null {
  if (!(BANKS as readonly string[]).includes(bank)) return '은행을 골라 주세요.';
  const number = accountNo.trim();
  if (!/^\d+(-\d+)*$/.test(number) || !/^\d{7,20}$/.test(number.replaceAll('-', ''))) {
    return '계좌번호는 숫자 7~20자리(하이픈 가능)로 입력해 주세요.';
  }
  const problem = textProblem(holder, HOLDER_MAX);
  if (problem === 'EMPTY') return '예금주를 입력해 주세요.';
  return problem ? textProblemMessage(problem, HOLDER_MAX) : null;
}
