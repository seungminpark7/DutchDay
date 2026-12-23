import { describe, expect, it } from 'vitest';
import type { ReceiptDraft, RoomExpense } from '../api-types';
import { emptySheetForm, MEMO_MAX } from '../expense-form';
import { fillFromReceipt, fillQuickFromReceipt } from '../receipt-draft';
import { PLAIN_EXPENSE, token } from './memory';

const TODAY = '2026-12-22';
const form = emptySheetForm(TODAY, token('payer'));
const draft = (patch: Partial<ReceiptDraft>): ReceiptDraft => ({
  total: null,
  currency: null,
  merchant: null,
  date: null,
  items: [],
  ...patch,
});
const fill = (patch: Partial<ReceiptDraft>, expenses: RoomExpense[] = [], base = form) =>
  fillFromReceipt(base, draft(patch), { expenses, today: TODAY });

describe('영수증 초안을 지출 입력값으로', () => {
  it('원화: 금액, 상호, 날짜, 품목 메모를 채운다', () => {
    const { patch, warnings } = fill({
      total: '45000.00',
      currency: 'KRW',
      merchant: '제주 흑돼지',
      date: '2026-12-21',
      items: [
        { name: '흑돼지', price: '36000' },
        { name: '음료', price: null },
      ],
    });
    expect(patch).toMatchObject({
      amount: '45,000',
      currency: '',
      title: '제주 흑돼지',
      date: '2026-12-21',
      memo: '흑돼지 36,000 · 음료',
    });
    expect(warnings).toEqual([]);
  });

  it('외화: 현지 금액과 이 방의 마지막 환율을 채우고 확인을 부탁한다', () => {
    const last: RoomExpense = {
      ...PLAIN_EXPENSE,
      expense_id: token('expense'),
      payer_id: token('payer'),
      amount_krw: 9000,
      split_type: 'equal',
      currency: 'JPY',
      original_amount: 1000,
      original_minor_digits: 0,
      fx_rate_snapshot: 9_000_000,
      memo: null,
      expense_date: TODAY,
      title: null,
      round_label: null,
      version: 1,
      created_at: 1,
      updated_at: 1,
      shares: [],
    };
    const known = fill({ total: '1500', currency: 'JPY' }, [last]);
    expect(known.patch).toMatchObject({ currency: 'JPY', foreign: '1,500', rate: '900' });
    expect(known.warnings).toEqual(['JPY 환율을 확인해 주세요.']);
    const unknown = fill({ total: '12.5', currency: 'USD' });
    expect(unknown.patch).toMatchObject({ currency: 'USD', foreign: '12.50', rate: '' });
    expect(unknown.warnings).toEqual(['USD 환율을 적어 주세요.']);
  });

  it('지원하지 않는 통화는 금액을 채우지 않고 메모에 남긴다', () => {
    const { patch, warnings } = fill({ total: '30', currency: 'CHF' });
    expect(patch).not.toHaveProperty('amount');
    expect(patch).not.toHaveProperty('currency');
    expect(patch.memo).toBe('30 CHF');
    expect(warnings[0]).toContain('CHF');
  });

  it('읽지 못한 칸은 건드리지 않고, 앞날의 날짜와 1원 미만 원화는 버린다', () => {
    const { patch, warnings } = fill({ total: '12.5', date: '2026-12-23' });
    expect(patch).toEqual({});
    expect(warnings).toEqual(['금액은 읽지 못했어요. 직접 적어 주세요.']);
  });

  it('수식 꼴 글자를 무력화하고 메모 길이를 지킨다', () => {
    const { patch } = fill({
      merchant: '=HYPERLINK("x")',
      items: Array.from({ length: 30 }, () => ({ name: '@'.repeat(40), price: '1000' })),
    });
    expect(patch.title).toBe('\'=HYPERLINK("x")');
    expect(patch.memo?.startsWith("'@")).toBe(true);
    expect([...(patch.memo ?? '')].length).toBeLessThanOrEqual(MEMO_MAX);
  });
});

describe('영수증 초안을 빠른 N빵 입력값으로', () => {
  const draft = { total: '45000', currency: 'KRW', merchant: '식당', date: null, items: [] };

  it('내용과 금액만 채운다', () => {
    expect(fillQuickFromReceipt(draft)).toEqual({
      patch: { amount: '45,000', title: '식당' },
      warnings: [],
    });
    expect(fillQuickFromReceipt({ ...draft, currency: null }).patch.amount).toBe('45,000');
  });

  it('외화와 읽지 못한 금액은 비워 두고 알린다', () => {
    expect(fillQuickFromReceipt({ ...draft, currency: 'JPY', total: '1200' })).toEqual({
      patch: { title: '식당' },
      warnings: ['1200 JPY 영수증이에요. 원화로 낸 금액을 적어 주세요.'],
    });
    expect(fillQuickFromReceipt({ ...draft, total: null, merchant: null })).toEqual({
      patch: {},
      warnings: ['금액은 읽지 못했어요. 직접 적어 주세요.'],
    });
  });
});
