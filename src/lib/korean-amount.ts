/** 금액과 한글 단위: 200000 → '20만원', 12500 → '1만 2천 5백원', 그리고 그 반대. */

const UNITS = ['', '만', '억', '조'] as const;

/** 1~9999 를 천·백 단위로 끊는다. 십의 자리 아래는 숫자로 둔다. */
function group(value: number): string {
  const thousands = Math.floor(value / 1000);
  const hundreds = Math.floor((value % 1000) / 100);
  const rest = value % 100;
  return [thousands && `${thousands}천`, hundreds && `${hundreds}백`, rest && String(rest)]
    .filter(Boolean)
    .join(' ');
}

/** 양의 정수가 아니면 빈 값. */
export function koreanWon(amount: number): string {
  if (!Number.isSafeInteger(amount) || amount <= 0) return '';
  const parts: string[] = [];
  let rest = amount;
  for (const unit of UNITS) {
    const value = unit === '조' ? rest : rest % 10_000;
    if (value > 0) parts.unshift(`${group(value)}${unit}`);
    rest = Math.floor(rest / 10_000);
  }
  return `${parts.join(' ')}원`;
}

const DIGITS = '영일이삼사오육칠팔구';
const SMALL: Readonly<Record<string, number>> = { 십: 10, 백: 100, 천: 1000 };
const LARGE: Readonly<Record<string, number>> = { 만: 1e4, 억: 1e8, 조: 1e12 };

/**
 * 말하거나 적은 원화 금액을 읽는다. '8만 4천 원' → 84000, '만이천' → 12000, '84,000원' → 84000.
 * 다른 통화나 모르는 글자가 섞였거나 1원 이상의 정수가 아니면 null.
 */
export function parseKoreanWon(text: string): number | null {
  const compact = text.replace(/[\s,₩￦]/g, '').replace(/(?:원|KRW)(?:정)?$/i, '');
  if (compact === '') return null;
  let total = 0;
  /** 만·억·조 아래에서 모으는 값. */
  let section = 0;
  /** 아직 단위를 만나지 못한 숫자. */
  let pending: number | null = null;
  let largest = Infinity;
  let smallest = Infinity;
  for (const [token] of compact.matchAll(/\d+(?:\.\d+)?|[^\d]/g)) {
    const small = SMALL[token];
    const large = LARGE[token];
    const digit = DIGITS.indexOf(token);
    if (/^\d/.test(token) || digit >= 0) {
      if (pending !== null) return null;
      pending = digit >= 0 ? digit : Number(token);
    } else if (small !== undefined) {
      // '천만'처럼 숫자 없이 단위만 말하면 1 이다. 큰 단위가 뒤에 오면 잘못 읽은 것이다.
      if (small >= smallest) return null;
      section += (pending ?? 1) * small;
      pending = null;
      smallest = small;
    } else if (large !== undefined) {
      if (large >= largest) return null;
      const value = section + (pending ?? 0);
      total += (value === 0 && pending === null ? 1 : value) * large;
      section = 0;
      pending = null;
      largest = large;
      smallest = Infinity;
    } else {
      return null;
    }
  }
  // '1.2만'의 소수 계산에서 생기는 아주 작은 오차만 없앤다.
  const raw = total + section + (pending ?? 0);
  const won = Math.round(raw);
  return Math.abs(raw - won) < 1e-6 && Number.isSafeInteger(won) && won > 0 ? won : null;
}
