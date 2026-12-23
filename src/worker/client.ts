/**
 * 횟수를 셀 때 쓰는 접속 주소의 이름.
 *
 * IPv6 는 한 사람이 /64 대역(주소 2^64개)을 통째로 쓰므로 앞 64비트만 남긴다. IPv4 는 그대로 쓴다.
 * 주소는 Cloudflare 가 넣는 CF-Connecting-IP 에서만 읽는다. 읽을 수 없는 값은 고치지 않고 그대로 쓴다.
 */
export function networkOf(address: string): string {
  const text = address.trim().toLowerCase();
  if (!/^[0-9a-f:]+(?:\d{1,3}(?:\.\d{1,3}){3})?$/.test(text) || !text.includes(':')) return text;
  const [head = '', tail] = text.split('::');
  const groups = (part: string): string[] => (part === '' ? [] : part.split(':'));
  const left = groups(head);
  const right = groups(tail ?? '');
  // 끝에 붙은 IPv4 표기는 16비트 두 묶음의 자리를 차지한다.
  const ipv4 = [...left, ...right].at(-1)?.includes('.') === true ? [...left, ...right].at(-1) : '';
  const missing = 8 - left.length - right.length - (ipv4 ? 1 : 0);
  const full = [
    ...left,
    ...(tail === undefined ? [] : Array.from({ length: Math.max(0, missing) }, () => '0')),
    ...right,
  ].map((group) => group.replace(/^0+(?=.)/, ''));
  // ::ffff:192.0.2.1 처럼 IPv4 를 IPv6 로 적은 주소는 같은 사람의 IPv4 로 센다.
  if (ipv4 && full.slice(0, 5).every((group) => group === '0') && full[5] === 'ffff') return ipv4;
  return `${full.slice(0, 4).join(':')}::/64`;
}

export const clientOf = (request: Request): string =>
  networkOf(request.headers.get('CF-Connecting-IP') ?? 'unknown');
