import { describe, expect, it } from 'vitest';
import { buildGroupMessage, buildPersonalMessage } from '../messages';
import { AMY, BOB, FAKE_ACCOUNT, HOST, KAKAO, PAY_INFO, sampleView } from './view-fixture';

const view = sampleView();
const secrets = [FAKE_ACCOUNT, KAKAO, '김지영', 'qr.kakaopay.com'];

/** 확정 뒤 민수가 4,500원을 보내 확인받고, 5,000원은 확인을 기다린다. 수진은 다 보냈다. */
const locked = sampleView({
  settlement: {
    ...view.settlement,
    basis: 'snapshot',
    snapshot_id: 'snapshot',
    settled_at: Date.parse('2026-12-22T03:00:00Z'),
    applied_unit: 100,
    transfers: [
      {
        from_member_id: AMY,
        to_member_id: HOST,
        amount_krw: 14500,
        confirmed_krw: 4500,
        pending_krw: 5000,
        remaining_krw: 5000,
      },
      {
        from_member_id: BOB,
        to_member_id: HOST,
        amount_krw: 10000,
        confirmed_krw: 10000,
        pending_krw: 0,
        remaining_krw: 0,
      },
    ],
  },
});

describe('단톡방 전체 메시지', () => {
  it('제목, 총 지출, 보낼 돈, 지출 항목을 담고 계좌·링크는 넣지 않는다', () => {
    const text = buildGroupMessage(view, { includeItems: true, payInfo: null });
    expect(text).toContain('[DutchDay 정산] 제주 여행\n총 지출 39,000원 · 2건 · 3명');
    expect(text).toContain('■ 보낼 돈\n- 민수 → 지영: 14,500원\n- 수진 → 지영: 10,000원');
    expect(text).toContain('■ 지출\n- 저녁 30,000원 (지영 결제, 3명)');
    expect(text).toContain('확정 전이라');
    expect(text).not.toContain('■ 받는 곳');
    for (const secret of [...secrets, 'http', 'key=']) expect(text).not.toContain(secret);
  });

  it('payInfo 를 넘기면 받는 곳을 적고, 항목 요약은 뺄 수 있다', () => {
    const text = buildGroupMessage(view, { includeItems: false, payInfo: PAY_INFO });
    expect(text).toContain(
      `■ 받는 곳\n- 지영: 국민 ${FAKE_ACCOUNT} (예금주 김지영)\n  카카오페이 ${KAKAO}`,
    );
    expect(text).not.toContain('■ 지출');
    const empty = buildGroupMessage(view, {
      includeItems: false,
      payInfo: { accounts: [], kakaopay: [] },
    });
    expect(empty).toContain('- 지영: 등록한 계좌가 없어요');
  });

  it('확정한 방은 스냅샷의 남은 금액과 확인 대기를 적고, 끝난 줄은 뺀다', () => {
    const text = buildGroupMessage(locked, { includeItems: false, payInfo: null });
    expect(text).toContain('12월 22일 (화) 확정');
    expect(text).toContain('- 민수 → 지영: 5,000원 (확인 대기 5,000원)');
    expect(text).not.toContain('수진 → 지영');
    expect(text).toContain('100원 단위로 맞췄어요');
    expect(text).not.toContain('확정 전이라');
  });

  it('카카오페이가 아닌 링크는 넣지 않는다', () => {
    const text = buildGroupMessage(view, {
      includeItems: false,
      payInfo: {
        accounts: [],
        kakaopay: [{ member_id: HOST, link: 'https://evil.test/x', updated_at: null }],
      },
    });
    expect(text).not.toContain('evil.test');
  });
});

describe('개인별 메시지', () => {
  it('참여한 지출의 근거와 보낼 돈만 담는다', () => {
    const text = buildPersonalMessage(view, BOB, { payInfo: null });
    expect(text).toContain('수진 님 정산 내역');
    expect(text).toContain('- 12/21 저녁: 30,000원 · 3명\n  → 내 몫 10,000원 (지영 결제)');
    expect(text).not.toContain('택시');
    expect(text).toContain('- 내가 낸 돈 0원\n- 내 분담 10,000원');
    expect(text).toContain('■ 보낼 돈 10,000원\n- 지영에게 10,000원');
    expect(text).not.toContain('민수');
    for (const secret of secrets) expect(text).not.toContain(secret);
  });

  it('보내는 사람에게만 받는 사람의 계좌를 넣는다', () => {
    const sender = buildPersonalMessage(view, AMY, { payInfo: PAY_INFO });
    expect(sender).toContain(
      `- 지영에게 14,500원\n  국민 ${FAKE_ACCOUNT} (예금주 김지영)\n  카카오페이 ${KAKAO}`,
    );
    const receiver = buildPersonalMessage(view, HOST, { payInfo: PAY_INFO });
    expect(receiver).toContain('■ 받을 돈 24,500원\n- 민수에게서 14,500원\n- 수진에게서 10,000원');
    expect(receiver).toContain('(내가 결제)');
    for (const secret of secrets) expect(receiver).not.toContain(secret);
  });

  it('확정한 방: 남은 금액과 확인 대기, 다 보낸 사람', () => {
    expect(buildPersonalMessage(locked, AMY, { payInfo: null })).toContain(
      '■ 보낼 돈 5,000원\n- 지영에게 5,000원 (확인 대기 5,000원)',
    );
    expect(buildPersonalMessage(locked, BOB, { payInfo: PAY_INFO })).toContain(
      '■ 주고받을 돈이 없어요',
    );
  });

  it('인분, 선차감, 환불, 외화를 근거에 적는다', () => {
    const base = view.expenses[0];
    if (!base) throw new Error('fixture');
    const special = sampleView({
      expenses: [
        {
          ...base,
          split_type: 'weight',
          currency: 'JPY',
          original_amount: -3000,
          original_minor_digits: 0,
          fx_rate_snapshot: 10_000_000,
          amount_krw: -30000,
          shares: [{ member_id: AMY, amount_krw: -20000, weight: 20, deducted_amount: -5000 }],
        },
      ],
    });
    expect(buildPersonalMessage(special, AMY, { payInfo: null })).toContain(
      '환불 30,000원 · 1명\n  → 내 몫 -20,000원 (3,000 JPY, 2인분, 혼자 먹은 5,000원 포함, 지영 결제)',
    );
  });
});
