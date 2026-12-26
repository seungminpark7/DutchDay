import type { AccountRequestView, RoomMember } from '../../../lib/api-types';

const join = (parts: readonly (string | false | null)[]): string | null =>
  parts.filter(Boolean).join(' · ') || null;

/** '국민 ****0000 · 김지영 · 카카오페이'. 등록된 것이 없으면 null. */
export const accountSummary = ({ bank, has_kakaopay }: RoomMember): string | null =>
  join([
    bank && `${bank.bank_name} ${bank.account_no_masked} · ${bank.account_holder}`,
    has_kakaopay && '카카오페이',
  ]);

export const requestSummary = (request: AccountRequestView): string | null =>
  join([
    request.account_no_masked !== null &&
      `${request.bank_name} ${request.account_no_masked} · ${request.account_holder}`,
    request.has_kakaopay && '카카오페이',
  ]);

export const requestLabel = (member: RoomMember): string =>
  accountSummary(member) === null ? '계좌 등록 요청' : '계좌 변경 요청';
