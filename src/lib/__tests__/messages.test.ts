import { describe, expect, it } from 'vitest';
import { buildGroupMessage, buildPersonalMessage } from '../messages';
import { buildSummaryText } from '../summary';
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
    expect(text).toContain('■ 지출 내역\n- 저녁 30,000원 (지영 결제, 3명)');
    expect(text).toContain('확정 전이라');
    expect(text).not.toContain('■ 입금 안내');
    for (const secret of [...secrets, 'http', 'key=']) expect(text).not.toContain(secret);
  });

  it('payInfo 를 넘기면 입금 안내를 적고, 항목 요약은 뺄 수 있다', () => {
    const text = buildGroupMessage(view, { includeItems: false, payInfo: PAY_INFO });
    expect(text).toContain(
      `■ 입금 안내\n- 지영: 국민 ${FAKE_ACCOUNT} (예금주 김지영)\n  카카오페이 ${KAKAO}`,
    );
    expect(text).not.toContain('■ 지출');
    const empty = buildGroupMessage(view, {
      includeItems: false,
      payInfo: { accounts: [], kakaopay: [] },
    });
    expect(empty).toContain('- 지영: 계좌 미등록');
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
    expect(text).toContain(
      '■ 함께한 지출 (1건)\n- 저녁 10,000원\n  (전체 30,000원 · 3명 · 지영 결제)',
    );
    expect(text).not.toContain('택시');
    expect(text).toContain('■ 정산 요약\n- 사용한 돈 10,000원\n- 결제한 돈 0원\n\n');
    expect(text).toContain('■ 보낼 돈 10,000원\n- 지영 님: 10,000원');
    expect(text).not.toContain('민수');
    for (const secret of secrets) expect(text).not.toContain(secret);
  });

  it('보내는 사람에게만 받는 사람의 계좌를 넣는다', () => {
    const sender = buildPersonalMessage(view, AMY, { payInfo: PAY_INFO });
    expect(sender).toContain(
      `- 지영 님: 14,500원\n  국민 ${FAKE_ACCOUNT} (예금주 김지영)\n  카카오페이 ${KAKAO}`,
    );
    const receiver = buildPersonalMessage(view, HOST, { payInfo: PAY_INFO });
    expect(receiver).toContain('■ 받을 돈 24,500원\n- 민수 님: 14,500원\n- 수진 님: 10,000원');
    expect(receiver).toContain('· 지영 결제)');
    expect(receiver).not.toMatch(/내가|내 몫|내 분담|에게|부담|→/);
    for (const secret of secrets) expect(receiver).not.toContain(secret);
  });

  it('확정한 방: 남은 금액과 확인 대기, 다 보낸 사람', () => {
    expect(buildPersonalMessage(locked, AMY, { payInfo: null })).toContain(
      '■ 보낼 돈 5,000원\n- 지영 님: 5,000원 (확인 대기 5,000원)',
    );
    expect(buildPersonalMessage(locked, BOB, { payInfo: PAY_INFO })).toContain(
      '■ 정산 결과\n- 주고받을 돈이 없어요',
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
      '- 저녁 -20,000원\n  (전체 환불 30,000원 · 1명 · 3,000 JPY · 2인분 · 따로 쓴 금액 5,000원 포함 · 지영 환불 수령)',
    );
  });

  it('결제만 하고 부담은 없는 지출, 참여한 지출이 없는 사람', () => {
    const base = view.expenses[0];
    if (!base) throw new Error('fixture');
    const others = sampleView({
      expenses: [{ ...base, shares: base.shares.filter((share) => share.member_id === AMY) }],
    });
    expect(buildPersonalMessage(others, HOST, { payInfo: null })).toContain(
      '■ 함께한 지출 (1건)\n- 저녁 참여 없음\n  (전체 30,000원 · 1명 · 지영 결제)',
    );
    expect(buildPersonalMessage(others, BOB, { payInfo: null })).toContain(
      '■ 함께한 지출\n- 참여한 지출이 없어요\n\n※',
    );
  });
});

describe('지출 날짜 표시', () => {
  const group = (target: typeof view) =>
    buildGroupMessage(target, { includeItems: true, payInfo: null });
  const personal = (target: typeof view, id: string) =>
    buildPersonalMessage(target, id, { payInfo: null });
  /** 저녁은 12월 21일 그대로 두고 택시만 25일로 옮긴다. */
  const twoDays = sampleView({
    expenses: view.expenses.map((item) =>
      item.title === '택시' ? { ...item, expense_date: '2026-12-25' } : item,
    ),
  });

  it('하루짜리 모임은 두 글 모두 날짜를 적지 않는다', () => {
    expect(group(view)).toContain(
      '■ 지출 내역\n- 저녁 30,000원 (지영 결제, 3명)\n- 택시 9,000원 (지영 결제, 2명)',
    );
    expect(personal(view, AMY)).toContain(
      '■ 함께한 지출 (2건)\n- 저녁 10,000원\n  (전체 30,000원 · 3명 · 지영 결제)\n' +
        '- 택시 4,500원\n  (전체 9,000원 · 2명 · 지영 결제)',
    );
    for (const text of [group(view), personal(view, AMY)]) expect(text).not.toMatch(/\d+\/\d+/);
  });

  it('이틀 이상이면 두 글 모두 지출 줄에 M/D 를 적는다', () => {
    expect(group(twoDays)).toContain(
      '■ 지출 내역\n- 12/21 저녁 30,000원 (지영 결제, 3명)\n- 12/25 택시 9,000원 (지영 결제, 2명)',
    );
    expect(personal(twoDays, AMY)).toContain(
      '■ 함께한 지출 (2건)\n- 12/21 저녁 10,000원\n  (전체 30,000원 · 3명 · 지영 결제)\n' +
        '- 12/25 택시 4,500원\n  (전체 9,000원 · 2명 · 지영 결제)',
    );
  });

  it('개인 글은 그 글에 적는 지출의 날짜로 판단한다', () => {
    expect(personal(twoDays, BOB)).toContain('■ 함께한 지출 (1건)\n- 저녁 10,000원\n');
  });

  it('승인 대기 지출의 날짜는 세지 않는다', () => {
    const base = view.expenses[0];
    if (!base) throw new Error('fixture');
    const waiting = sampleView({
      expenses: [
        ...view.expenses,
        { ...base, expense_date: '2026-12-25', approval_status: 'pending' as const },
      ],
    });
    for (const text of [group(waiting), personal(waiting, AMY)]) {
      expect(text).toContain('- 저녁 ');
      expect(text).not.toMatch(/\d+\/\d+/);
    }
  });
});

describe('개인 메시지의 순서와 단위 맞춤', () => {
  /** 100원 단위: 보낼 사람 한 명과 받을 사람 한 명의 순잔액을 바꾼다. */
  const rounded = (patch: Record<string, { net_krw: number; raw_net_krw: number }>) =>
    sampleView({
      settlement: {
        ...view.settlement,
        applied_unit: 100,
        balances: view.settlement.balances.map((row) => ({ ...row, ...patch[row.member_id] })),
      },
    });
  const personal = (target: typeof view, id: string) =>
    buildPersonalMessage(target, id, { payInfo: null });

  it('결론, 정산 요약, 함께한 지출 순서이고 사용한 돈이 결제한 돈보다 위다', () => {
    for (const [id, conclusion] of [
      [AMY, '■ 보낼 돈'],
      [HOST, '■ 받을 돈'],
    ] as const) {
      const text = personal(view, id);
      const order = [
        '정산 내역',
        conclusion,
        '■ 정산 요약',
        '- 사용한 돈',
        '- 결제한 돈',
        '■ 함께한 지출',
        '※',
      ].map((part) => text.indexOf(part));
      expect(order).not.toContain(-1);
      expect(order).toEqual([...order].sort((a, b) => a - b));
    }
    const done = personal(locked, BOB);
    expect(done.indexOf('■ 정산 결과')).toBeLessThan(done.indexOf('■ 정산 요약'));
  });

  it('보낼 사람은 보낼 돈이 늘면 +, 줄면 -', () => {
    const more = rounded({ [AMY]: { raw_net_krw: -14467, net_krw: -14500 } });
    expect(personal(more, AMY)).toContain('- 결제한 돈 0원\n- 단위 맞춤 +33원');
    const less = rounded({ [AMY]: { raw_net_krw: -14533, net_krw: -14500 } });
    expect(personal(less, AMY)).toContain('- 단위 맞춤 -33원');
  });

  it('받을 사람은 받을 돈이 늘면 +, 줄면 -', () => {
    const more = rounded({ [HOST]: { raw_net_krw: 24467, net_krw: 24500 } });
    expect(personal(more, HOST)).toContain('- 단위 맞춤 +33원');
    const less = rounded({ [HOST]: { raw_net_krw: 24533, net_krw: 24500 } });
    expect(personal(less, HOST)).toContain('- 단위 맞춤 -33원');
  });
});

describe('환불과 승인 대기', () => {
  const base = view.expenses[0];
  if (!base) throw new Error('fixture');

  it('환불은 단톡방, 개인, 빠른 정산 글에서 모두 환불 수령으로 적는다', () => {
    const refund = sampleView({ expenses: [{ ...base, amount_krw: -30000 }] });
    expect(buildGroupMessage(refund, { includeItems: true, payInfo: null })).toContain(
      '- 저녁 환불 30,000원 (지영 환불 수령, 3명)',
    );
    expect(buildPersonalMessage(refund, HOST, { payInfo: null })).toContain('· 지영 환불 수령)');
    const quick = buildSummaryText({
      title: '송년회',
      memberCount: 3,
      expenses: [{ label: '저녁', amountKrw: -30000, payerName: '지영', participantCount: 3 }],
      transfers: [],
      appliedUnit: 1,
    });
    expect(quick).toContain('- 저녁 환불 30,000원 (지영 환불 수령, 3명)');
  });

  it('여러 명이 낸 지출은 짧게 적고, 개인 글에는 그 사람이 낸 금액을 덧붙인다', () => {
    const split = sampleView({
      expenses: [
        {
          ...base,
          payers: [
            { member_id: HOST, amount_krw: 20_000 },
            { member_id: AMY, amount_krw: 10_000 },
          ],
        },
      ],
    });
    expect(buildGroupMessage(split, { includeItems: true, payInfo: null })).toContain(
      '- 저녁 30,000원 (지영 외 1명 결제, 3명)',
    );
    expect(buildPersonalMessage(split, AMY, { payInfo: null })).toContain(
      '지영 외 1명 결제 · 결제한 금액 10,000원',
    );
    expect(buildPersonalMessage(split, BOB, { payInfo: null })).not.toContain('결제한 금액');
  });

  it('승인 대기 지출은 합계와 항목에서 빼고 건수만 알린다', () => {
    const waiting = sampleView({
      expenses: [
        ...view.expenses,
        { ...base, title: '몰래 쓴 돈', approval_status: 'pending' as const },
      ],
    });
    for (const text of [
      buildGroupMessage(waiting, { includeItems: true, payInfo: null }),
      buildPersonalMessage(waiting, AMY, { payInfo: null }),
    ]) {
      expect(text).not.toContain('몰래 쓴 돈');
      expect(text).toContain('※ 총무 승인을 기다리는 지출 1건은 넣지 않았어요');
    }
    expect(buildGroupMessage(waiting, { includeItems: true, payInfo: null })).toContain(
      '총 지출 39,000원 · 2건 · 3명',
    );
    expect(buildGroupMessage(view, { includeItems: true, payInfo: null })).not.toContain('승인');
  });
});
