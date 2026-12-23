/** 전달 메시지와 엑셀 테스트가 함께 쓰는 방. 계좌번호는 숫자를 모두 0 으로 쓴다. */
import type { BalanceView, RoomExpense, RoomMember, RoomView } from '../api-types';
import type { PayInfo } from '../messages';
import { PLAIN_EXPENSE, token } from './memory';

export const HOST = token('host');
export const AMY = token('amy');
export const BOB = token('bob');
export const FAKE_ACCOUNT = '000-0000-0000-00';
export const KAKAO = 'https://qr.kakaopay.com/TestLink0000';

const member = (id: string, name: string, patch: Partial<RoomMember> = {}): RoomMember => ({
  member_id: id,
  name,
  is_host: id === HOST,
  sort_order: 0,
  bank: null,
  account_updated_at: null,
  default_weight: 10,
  has_kakaopay: false,
  version: 1,
  deleted_at: null,
  ...patch,
});

const expense = (
  label: string,
  amounts: Record<string, number>,
  patch: Partial<RoomExpense> = {},
): RoomExpense => ({
  ...PLAIN_EXPENSE,
  expense_id: token(label),
  payer_id: HOST,
  amount_krw: Object.values(amounts).reduce((sum, value) => sum + value, 0),
  split_type: 'equal',
  memo: null,
  expense_date: '2026-12-21',
  title: label,
  round_label: null,
  version: 1,
  created_at: 1,
  updated_at: 1,
  shares: Object.entries(amounts).map(([member_id, amount_krw]) => ({
    member_id,
    amount_krw,
    weight: null,
    deducted_amount: 0,
  })),
  ...patch,
});

const balance = (id: string, paid: number, share: number): BalanceView => ({
  member_id: id,
  paid_krw: paid,
  share_krw: share,
  sent_krw: 0,
  received_krw: 0,
  raw_net_krw: paid - share,
  net_krw: paid - share,
});

/** 지영(총무)이 모두 냈다: 저녁 30,000(셋), 택시 9,000(지영·민수). */
export function sampleView(patch: Partial<RoomView> = {}): RoomView {
  return {
    room: {
      room_id: token('room'),
      title: '제주 여행',
      mode: 'trip',
      rounding_unit: 1,
      rounding_mode: 'nearest',
      transfer_mode: 'hub',
      require_expense_approval: false,
      version: 1,
      revision: 3,
      is_locked: false,
      locked_at: null,
      expires_at: 0,
    },
    members: [member(HOST, '지영'), member(AMY, '민수'), member(BOB, '수진')],
    expenses: [
      expense('저녁', { [HOST]: 10000, [AMY]: 10000, [BOB]: 10000 }),
      expense('택시', { [HOST]: 4500, [AMY]: 4500 }),
    ],
    transfers: [],
    settlement: {
      basis: 'live',
      snapshot_id: null,
      settled_at: null,
      applied_unit: 1,
      fallback_applied: false,
      balances: [balance(HOST, 39000, 14500), balance(AMY, 0, 14500), balance(BOB, 0, 10000)],
      transfers: [
        {
          from_member_id: AMY,
          to_member_id: HOST,
          amount_krw: 14500,
          confirmed_krw: 0,
          pending_krw: 0,
          remaining_krw: 14500,
        },
        {
          from_member_id: BOB,
          to_member_id: HOST,
          amount_krw: 10000,
          confirmed_krw: 0,
          pending_krw: 0,
          remaining_krw: 10000,
        },
      ],
    },
    ...patch,
  };
}

export const PAY_INFO: PayInfo = {
  accounts: [
    {
      member_id: HOST,
      bank_name: '국민',
      account_no: FAKE_ACCOUNT,
      account_holder: '김지영',
      account_updated_at: null,
    },
  ],
  kakaopay: [{ member_id: HOST, link: KAKAO, updated_at: null }],
};
