/**
 * 참여자의 계좌 요청. 보내는 본문과, 총무가 지금 계좌와 견줘 볼 줄을 만든다.
 * 계좌번호 원문을 다루므로 여기서도 화면에서도 저장하지 않는다.
 */
import type { AccountOriginal, AccountRequestDetail, CreateAccountRequestBody } from './api-types';
import { accountProblem } from './banks';
import { isKakaoPayLink, KAKAO_LINK_PROBLEM } from './kakaopay';
import { shortAccount } from './saved-account';
import type { AccountDetails } from './saved-account';

export const EMPTY_ACCOUNT: AccountDetails = {
  bank: '',
  accountNo: '',
  holder: '',
  kakaopayLink: '',
};

type RequestContent = Pick<CreateAccountRequestBody, 'bank' | 'kakaopay_link'>;

/** 적은 것만 보낸다. 계좌 칸을 모두 비웠으면 카카오페이 링크만, 링크를 비웠으면 계좌만 요청한다. */
export function requestContent(
  form: AccountDetails,
): { readonly content: RequestContent } | { readonly problem: string } {
  const link = form.kakaopayLink.trim();
  const accountNo = form.accountNo.trim();
  const holder = form.holder.trim();
  const bank = form.bank.trim();
  const noAccount = bank === '' && accountNo === '' && holder === '';
  if (noAccount && link === '') return { problem: '계좌나 카카오페이 링크를 적어 주세요.' };
  if (link !== '' && !isKakaoPayLink(link)) return { problem: KAKAO_LINK_PROBLEM };
  const problem = noAccount ? null : accountProblem(form);
  if (problem !== null) return { problem };
  return {
    content: {
      ...(!noAccount && {
        bank: { bank_name: bank, account_no: accountNo, account_holder: holder },
      }),
      ...(link !== '' && { kakaopay_link: link }),
    },
  };
}

export interface AccountLine {
  readonly label: string;
  readonly value: string;
  /** 지금 계좌와 다른 값. */
  readonly changed: boolean;
}

const LINES = [
  ['은행', 'bank_name'],
  ['계좌번호', 'account_no'],
  ['예금주', 'account_holder'],
  ['카카오페이 링크', 'kakaopay_link'],
] as const;

const linesOf = (account: AccountOriginal, before: AccountOriginal = account): AccountLine[] =>
  LINES.flatMap(([label, key]) => {
    const value = account[key];
    return value === null ? [] : [{ label, value, changed: value !== before[key] }];
  });

export interface RequestReview {
  /** 등록된 것이 없으면 빈 배열. */
  readonly current: readonly AccountLine[];
  /** 요청에 있는 것만. */
  readonly requested: readonly AccountLine[];
  /** 요청에 없어 그대로 남는 것. 계좌와 링크를 모두 보냈으면 null. */
  readonly kept: string | null;
  /** 이미 등록된 예금주와 다른 이름. */
  readonly holderChange: { readonly from: string; readonly to: string } | null;
}

/** 총무가 받은 원문으로 만든다. 방 조회의 가려진 값은 쓰지 않는다. */
export function reviewRequest(detail: AccountRequestDetail): RequestReview {
  const { current } = detail;
  const from = current.account_holder;
  const to = detail.account_holder;
  return {
    current: linesOf(current),
    requested: linesOf(detail, current),
    kept:
      detail.account_no === null
        ? '카카오페이 링크만 요청했어요. 나머지는 그대로예요.'
        : detail.kakaopay_link === null
          ? '계좌만 요청했어요. 나머지는 그대로예요.'
          : null,
    holderChange: from !== null && to !== null && from !== to ? { from, to } : null,
  };
}

/** 승인하기 전에 묻는 말에 넣는 새 계좌. '새 계좌(신한 ···0000, 김민수)'. 링크만이면 null. */
export const newAccountLabel = (detail: AccountRequestDetail): string | null =>
  detail.account_no === null
    ? null
    : `새 계좌(${shortAccount({
        bank: detail.bank_name ?? '',
        accountNo: detail.account_no,
        holder: detail.account_holder ?? '',
      })}, ${detail.account_holder})`;
