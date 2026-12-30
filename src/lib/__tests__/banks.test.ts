import { describe, expect, it } from 'vitest';
import {
  accountProblem,
  BANKS,
  changedRecently,
  OTHER_BANKS,
  recentChangeNotice,
  SECURITIES_BANKS,
  TOSS_BANKS,
  tossUrl,
  transferClipboard,
} from '../banks';
import { isKakaoInApp, kakaoExternalUrl } from '../links';

const ACCOUNT = '000-0000-0000-00';
/** 은행 이름 칸에 잘못 적은 계좌번호. */
const FAKE_LONG = '000000000';

describe('은행과 송금', () => {
  it('목록은 토스 12곳, 증권사, 기타 순서이고 겹치지 않는다', () => {
    expect(TOSS_BANKS).toEqual([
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
    ]);
    expect(SECURITIES_BANKS).toHaveLength(10);
    expect(OTHER_BANKS).toHaveLength(11);
    expect(BANKS).toEqual([...TOSS_BANKS, ...SECURITIES_BANKS, ...OTHER_BANKS]);
    expect(new Set(BANKS).size).toBe(BANKS.length);
  });

  it('고정 은행은 토스 주소를 만들고, 계좌번호의 하이픈은 뺀다', () => {
    expect(tossUrl('국민', ACCOUNT, 12000)).toBe(
      `supertoss://send?bank=${encodeURIComponent('국민')}&accountNo=0000000000000&amount=12000`,
    );
    for (const bank of TOSS_BANKS) expect(tossUrl(bank, ACCOUNT, 1)).not.toBeNull();
    for (const bank of [...SECURITIES_BANKS, ...OTHER_BANKS, '산림조합']) {
      expect(tossUrl(bank, ACCOUNT, 1), bank).toBeNull();
    }
    expect(transferClipboard('국민', ACCOUNT, 12000)).toBe(`국민 ${ACCOUNT} 12,000원`);
  });

  it('계좌 입력은 서버 규칙과 같이 거른다', () => {
    const input = { bank: '국민', accountNo: ACCOUNT, holder: '홍길동' };
    expect(accountProblem(input)).toBeNull();
    for (const bank of [...BANKS, '산림조합', ' 산림조합 ', '가'.repeat(20)]) {
      expect(accountProblem({ ...input, bank }), bank).toBeNull();
    }
    for (const bank of ['', '   ', '가'.repeat(21), '은행\u0007', '은행\u202e', FAKE_LONG]) {
      expect(accountProblem({ ...input, bank }), bank).toContain('은행');
    }
    expect(accountProblem({ ...input, accountNo: '000000' })).toContain('7~20');
    expect(accountProblem({ ...input, accountNo: '000--0000000' })).toContain('7~20');
    expect(accountProblem({ ...input, holder: ' ' })).toContain('예금주');
  });

  it('최근에 바뀐 계좌와 카카오페이를 한 문장으로 알린다', () => {
    const at = (day: number) => new Date(2026, 11, day, 12).getTime();
    const tail = '보내기 전 이름을 확인해 주세요.';
    expect(recentChangeNotice(at(23), at(24), at(25))).toBe(
      `12월 24일 등록·변경된 계좌·카카오페이예요. ${tail}`,
    );
    expect(recentChangeNotice(at(24), at(1), at(25))).toBe(
      `12월 24일 등록·변경된 계좌예요. ${tail}`,
    );
    expect(recentChangeNotice(null, at(24), at(25))).toBe(
      `12월 24일 등록·변경된 카카오페이예요. ${tail}`,
    );
    expect(recentChangeNotice(at(1), null, at(25))).toBeNull();
  });

  it('7일 안에 바뀐 계좌를 알린다', () => {
    const day = 24 * 60 * 60 * 1000;
    expect(changedRecently(10 * day, 16 * day)).toBe(true);
    expect(changedRecently(10 * day, 17 * day)).toBe(false);
    expect(changedRecently(null, 0)).toBe(false);
  });

  it('카카오톡 인앱을 알아보고, 주소 전체(총무 키 포함)를 넘긴다', () => {
    expect(isKakaoInApp('Mozilla/5.0 ... KAKAOTALK 25.1.0')).toBe(true);
    expect(isKakaoInApp('Mozilla/5.0 Safari')).toBe(false);
    const url = 'https://dutchday.test/#/room/abc?key=k&host=h';
    const external = kakaoExternalUrl(url);
    expect(external.startsWith('kakaotalk://web/openExternal?url=')).toBe(true);
    expect(decodeURIComponent(external.split('url=')[1] ?? '')).toBe(url);
  });
});
