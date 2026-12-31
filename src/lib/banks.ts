/** 계좌 입력의 고정 은행 선택지, 토스 호출 주소, 계좌 안내. */
import { textProblem, textProblemMessage } from './text';

/**
 * 저장하는 bank_name 이 곧 토스의 bank 값이다(docs/SPIKE_0A.md §은행 선택지). 토스 호출은 TOSS_BANKS 만
 * 지원하고, 그 밖의 기관과 직접 입력한 이름은 토스 버튼 없이 복사만 제공한다.
 */
export const TOSS_BANKS = [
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

export const SECURITIES_BANKS = [
  '미래에셋증권',
  '삼성증권',
  '신한투자증권',
  '카카오페이증권',
  '키움증권',
  '토스증권',
  '하나증권',
  '한국투자증권',
  'KB증권',
  'NH투자증권',
] as const;

export const OTHER_BANKS = [
  '경남',
  '광주',
  '부산',
  '산업',
  '수협',
  '신협',
  '씨티',
  '저축은행',
  '전북',
  '제주',
  'iM뱅크',
] as const;

/** 화면에서 고를 수 있는 이름. 목록에 없는 곳은 직접 적는다. */
export const BANKS = [...TOSS_BANKS, ...SECURITIES_BANKS, ...OTHER_BANKS] as const;

export const BANK_NAME_MAX = 20;
export const HOLDER_MAX = 30;

export function tossUrl(bank: string, accountNo: string, amountKrw: number): string | null {
  if (!(TOSS_BANKS as readonly string[]).includes(bank)) return null;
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

/**
 * 송금하기 전에 보여 줄 한 문장. 계좌와 카카오페이 중 7일 안에 바뀐 것의 이름을 함께 적고, 날짜는 그중
 * 가장 늦은 것이다. 바뀐 것이 없으면 null. 안 보여 주는 수단은 null 로 넘긴다. receiving 은 내 계좌를
 * 내가 보는 때다.
 */
export function recentChangeNotice(
  accountAt: number | null,
  kakaoAt: number | null,
  now: number,
  receiving = false,
): string | null {
  const changed = [
    { label: '계좌', at: accountAt },
    { label: '카카오페이', at: kakaoAt },
  ].filter((item) => changedRecently(item.at, now));
  if (changed.length === 0) return null;
  const date = new Date(Math.max(...changed.map((item) => item.at ?? 0)));
  const labels = changed.map((item) => item.label).join('·');
  const advice = receiving ? '내 것이 맞는지 확인해 주세요.' : '보내기 전 이름을 확인해 주세요.';
  return `${date.getMonth() + 1}월 ${date.getDate()}일 등록·변경된 ${labels}예요. ${advice}`;
}

export interface AccountInput {
  readonly bank: string;
  readonly accountNo: string;
  readonly holder: string;
}

/** 서버의 asBankAccount·asText 와 같은 규칙(은행·예금주는 보낼 때 앞뒤 공백을 뗀다). 문제가 없으면 null. */
export function accountProblem({ bank, accountNo, holder }: AccountInput): string | null {
  const bankProblem = textProblem(bank, BANK_NAME_MAX);
  if (bankProblem === 'EMPTY') return '은행을 고르거나 이름을 적어 주세요.';
  if (bankProblem) return `은행 이름: ${textProblemMessage(bankProblem, BANK_NAME_MAX)}`;
  const number = accountNo.trim();
  if (!/^\d+(-\d+)*$/.test(number) || !/^\d{7,20}$/.test(number.replaceAll('-', ''))) {
    return '계좌번호는 숫자 7~20자리(하이픈 가능)로 입력해 주세요.';
  }
  const problem = textProblem(holder, HOLDER_MAX);
  if (problem === 'EMPTY') return '예금주를 입력해 주세요.';
  return problem ? textProblemMessage(problem, HOLDER_MAX) : null;
}
