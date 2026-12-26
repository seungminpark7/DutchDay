import { describe, expect, it } from 'vitest';
import { CARD_WIDTH, cardFileName, layoutShareCard, MAX_CARD_ITEMS } from '../share-card';
import type { CardLayout, Measure, ShareCardData } from '../share-card';
import { roomShareCard } from '../share-card-data';
import { AMY, FAKE_ACCOUNT, HOST, PAY_INFO, sampleView } from './view-fixture';

/** 글자마다 글꼴 크기만큼 차지한다고 본다. 한글의 실제 폭보다 넓게 잡는다. */
const measure: Measure = (text, font) => [...text].length * font.size;

const texts = ({ ops }: CardLayout): string[] =>
  ops.flatMap((op) => (op.kind === 'text' ? [op.text] : []));

const DATA: ShareCardData = {
  title: '제주 여행',
  dateLabel: '12월 23일 (수)',
  totalKrw: 30_000,
  members: [
    { name: '지영', shareKrw: 15_000, netKrw: 15_000 },
    { name: '민수', shareKrw: 15_000, netKrw: -15_000 },
  ],
  groupMembers: true,
  transfers: [{ kind: 'line', fromName: '민수', toName: '지영', amount: '15,000원' }],
  accounts: [],
  items: [],
  notes: [],
};

describe('layoutShareCard', () => {
  it('모임명, 총 지출, 보낼 사람과 받을 사람, DutchDay 표기를 담는다', () => {
    const all = texts(layoutShareCard(DATA, measure));
    expect(all).toContain('제주 여행');
    expect(all).toContain('30,000원');
    expect(all).toContain('민수 → 지영');
    expect(all).toContain('받을 돈 15,000원');
    expect(all).toContain('보낼 돈 15,000원');
    expect(all.at(-1)).toBe('DutchDay');
    expect(all).not.toContain('입금 계좌');
    expect(all).not.toContain('지출 내역');
  });

  it('잔액이 0 이면 화면과 같은 말로 적고, 송금을 마친 사람은 구분한다', () => {
    const members = [
      { name: '지영', shareKrw: 15_000, netKrw: 0, settled: true },
      { name: '민수', shareKrw: 15_000, netKrw: 0 },
    ];
    const all = texts(layoutShareCard({ ...DATA, members, transfers: [] }, measure));
    expect(all).toContain('송금 완료');
    expect(all).toContain('주고받을 돈 없음');
    expect(all).not.toContain('정산 없음');
  });

  it('긴 이름은 줄이되 금액은 자르지 않고, 모든 글자가 카드 안에 있다', () => {
    const long = '아주긴닉네임을가진친구아주긴닉네임';
    const layout = layoutShareCard(
      {
        ...DATA,
        title: `${long} ${long} ${long}`,
        transfers: [{ kind: 'line', fromName: long, toName: long, amount: '1,000,000,000,000원' }],
        accounts: [
          { name: long, lines: ['카카오페이 https://qr.kakaopay.com/AbCdEfGh0123456789'] },
        ],
      },
      measure,
    );
    expect(texts(layout)).toContain('1,000,000,000,000원');
    for (const op of layout.ops) {
      if (op.kind !== 'text') continue;
      const width = measure(op.text, op.font);
      const left =
        op.align === 'right' ? op.x - width : op.align === 'center' ? op.x - width / 2 : op.x;
      expect(left, op.text).toBeGreaterThanOrEqual(0);
      expect(left + width, op.text).toBeLessThanOrEqual(CARD_WIDTH);
      expect(op.y).toBeLessThan(layout.height);
    }
  });

  it('지출이 많으면 나머지를 건수와 합계로 줄인다', () => {
    const items = Array.from({ length: MAX_CARD_ITEMS + 3 }, (_, index) => ({
      label: `지출 ${index}`,
      detail: '지영 결제 · 2명',
      amountKrw: 1000,
    }));
    const all = texts(layoutShareCard({ ...DATA, items }, measure));
    expect(all).toContain('외 3건 3,000원');
    expect(all).not.toContain(`지출 ${MAX_CARD_ITEMS}`);
  });

  it('파일 이름에 못 쓰는 글자를 뺀다', () => {
    expect(cardFileName('12/23 "회식": 정산?')).toBe('DutchDay_12 23 회식 정산.png');
    expect(cardFileName('///')).toBe('DutchDay_정산표.png');
  });
});

describe('roomShareCard', () => {
  const view = sampleView();
  const build = (options: { includeItems: boolean; payInfo: typeof PAY_INFO | null }) =>
    JSON.stringify(roomShareCard(view, { ...options, today: '2026-12-23' }));

  it('계좌번호와 카카오페이 링크는 넣기로 한 때만 들어간다', () => {
    const without = build({ includeItems: true, payInfo: null });
    expect(without).not.toContain(FAKE_ACCOUNT);
    expect(without).not.toContain('qr.kakaopay.com');
    const withAccounts = build({ includeItems: false, payInfo: PAY_INFO });
    expect(withAccounts).toContain(FAKE_ACCOUNT);
    expect(withAccounts).toContain('qr.kakaopay.com');
  });

  it('확정하고 송금을 모두 확인한 사람만 송금 완료다', () => {
    const paid = (is_locked: boolean) =>
      sampleView({
        room: { ...view.room, is_locked },
        settlement: {
          ...view.settlement,
          balances: view.settlement.balances.map((row) => ({ ...row, net_krw: 0 })),
          transfers: view.settlement.transfers
            .slice(0, 1)
            .map((line) => ({ ...line, confirmed_krw: line.amount_krw, remaining_krw: 0 })),
        },
      });
    const settled = (is_locked: boolean) =>
      roomShareCard(paid(is_locked), {
        includeItems: false,
        payInfo: null,
        today: '2026-12-23',
      }).members.map((member) => member.settled);
    // 수진은 주고받을 돈이 처음부터 없었다.
    expect(settled(true)).toEqual([true, true, false]);
    expect(settled(false)).toEqual([false, false, false]);
  });

  it('여러 명이 낸 지출은 짧게 적는다', () => {
    const [first] = view.expenses;
    if (!first) throw new Error('fixture');
    const payers = [
      { member_id: HOST, amount_krw: 20_000 },
      { member_id: AMY, amount_krw: 10_000 },
    ];
    const card = roomShareCard(sampleView({ expenses: [{ ...first, payers }] }), {
      includeItems: true,
      payInfo: null,
      today: '2026-12-23',
    });
    expect(card.items[0]?.detail).toBe('지영 외 1명 결제 · 3명');
  });

  it('지출 내역은 고른 때만 넣는다', () => {
    expect(
      roomShareCard(view, { includeItems: false, payInfo: null, today: '2026-12-23' }).items,
    ).toEqual([]);
    expect(
      roomShareCard(view, { includeItems: true, payInfo: null, today: '2026-12-23' }).items.length,
    ).toBeGreaterThan(0);
  });
});
