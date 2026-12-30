import { describe, expect, it } from 'vitest';
import { EMPTY_ACCOUNT, newAccountLabel, requestContent, reviewRequest } from '../account-request';
import type { AccountRequestDetail } from '../api-types';
import { KAKAO_LINK_PROBLEM } from '../kakaopay';
import { AMY, FAKE_ACCOUNT, KAKAO } from './view-fixture';

const BANK = { bank: '신한', accountNo: ` ${FAKE_ACCOUNT} `, holder: ' 김민수 ' };
const NONE = { bank_name: null, account_no: null, account_holder: null, kakaopay_link: null };

const detail = (patch: Partial<AccountRequestDetail> = {}): AccountRequestDetail => ({
  request_id: 'r',
  member_id: AMY,
  member_version: 1,
  created_at: 1,
  bank_name: '신한',
  account_no: FAKE_ACCOUNT,
  account_holder: '김민수',
  kakaopay_link: KAKAO,
  current: NONE,
  ...patch,
});

describe('보내는 요청', () => {
  it('적은 것만 담고 앞뒤 빈칸을 뺀다', () => {
    const bank = { bank_name: '신한', account_no: FAKE_ACCOUNT, account_holder: '김민수' };
    expect(requestContent({ ...BANK, kakaopayLink: ` ${KAKAO} ` })).toEqual({
      content: { bank, kakaopay_link: KAKAO },
    });
    expect(requestContent({ ...BANK, kakaopayLink: '' })).toEqual({ content: { bank } });
    expect(requestContent({ ...EMPTY_ACCOUNT, kakaopayLink: KAKAO })).toEqual({
      content: { kakaopay_link: KAKAO },
    });
  });

  it('직접 적은 은행 이름은 앞뒤 빈칸을 빼고 보낸다', () => {
    expect(requestContent({ ...BANK, bank: ' 산림조합 ', kakaopayLink: '' })).toMatchObject({
      content: { bank: { bank_name: '산림조합' } },
    });
    expect(requestContent({ ...BANK, bank: '가'.repeat(21), kakaopayLink: '' })).toHaveProperty(
      'problem',
    );
    expect(requestContent({ ...EMPTY_ACCOUNT, bank: '  ', kakaopayLink: KAKAO })).toEqual({
      content: { kakaopay_link: KAKAO },
    });
  });

  it('빈 요청, 덜 적은 계좌, 다른 주소의 링크는 막는다', () => {
    expect(requestContent(EMPTY_ACCOUNT)).toHaveProperty('problem');
    expect(requestContent({ ...EMPTY_ACCOUNT, bank: '신한' })).toHaveProperty('problem');
    expect(
      requestContent({ ...EMPTY_ACCOUNT, holder: '김민수', kakaopayLink: KAKAO }),
    ).toHaveProperty('problem');
    expect(requestContent({ ...BANK, kakaopayLink: 'https://example.com/a' })).toEqual({
      problem: KAKAO_LINK_PROBLEM,
    });
  });
});

describe('총무의 비교', () => {
  it('등록된 것이 없으면 요청한 줄이 모두 변경이다', () => {
    const review = reviewRequest(detail());
    expect(review.current).toEqual([]);
    expect(review.requested.map((line) => [line.label, line.changed])).toEqual([
      ['은행', true],
      ['계좌번호', true],
      ['예금주', true],
      ['카카오페이 링크', true],
    ]);
    expect(review.kept).toBeNull();
    expect(review.holderChange).toBeNull();
  });

  it('같은 값에는 변경을 붙이지 않고, 예금주가 다르면 따로 알린다', () => {
    const current = {
      bank_name: '신한',
      account_no: FAKE_ACCOUNT,
      account_holder: '박민수',
      kakaopay_link: KAKAO,
    };
    const review = reviewRequest(detail({ current, kakaopay_link: null }));
    expect(review.requested).toEqual([
      { label: '은행', value: '신한', changed: false },
      { label: '계좌번호', value: FAKE_ACCOUNT, changed: false },
      { label: '예금주', value: '김민수', changed: true },
    ]);
    expect(review.current.every((line) => !line.changed)).toBe(true);
    expect(review.holderChange).toEqual({ from: '박민수', to: '김민수' });
    expect(review.kept).toBe('계좌만 요청했어요. 나머지는 그대로예요.');
  });

  it('링크만 요청하면 계좌는 그대로라고 알린다', () => {
    const review = reviewRequest(detail({ ...NONE, kakaopay_link: KAKAO }));
    expect(review.requested.map((line) => line.label)).toEqual(['카카오페이 링크']);
    expect(review.kept).toBe('카카오페이 링크만 요청했어요. 나머지는 그대로예요.');
  });

  it('묻는 말에는 끝 4자리만 넣는다', () => {
    const label = newAccountLabel(detail());
    expect(label).toContain('0000');
    expect(label).toContain('김민수');
    expect(label).not.toContain(FAKE_ACCOUNT);
    expect(newAccountLabel(detail({ ...NONE, kakaopay_link: KAKAO }))).toBeNull();
  });
});
