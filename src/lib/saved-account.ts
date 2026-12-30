/**
 * 방마다 불러올 수 있는 내 계좌. 최대 5개이고 그중 하나가 대표다.
 *
 * 사용자가 '저장하기'를 고른 계좌만 둔다. 계좌번호를 localStorage 에 두지 않는 규칙(storage.ts)의
 * 하나뿐인 예외이며, 로그인했으면 localStorage 를 쓰지 않는다(preset-store.ts).
 * 불러오면 폼만 채우고 보내지 않는다. 방에서 받은 계좌를 여기에 적지 않는다.
 */
import type { ApiClient } from './api';
import type { AccountView, PatchMemberBody, SyncedAccount } from './api-types';
import { accountProblem } from './banks';
import type { AccountInput } from './banks';
import { createToken, isToken } from './ids';
import { isKakaoPayLink } from './kakaopay';
import { ALIAS_MAX, MAX_SAVED_ACCOUNTS } from './preset-limits';
import { createPresetStore, PresetError } from './preset-store';
import type { PresetStore, RemotePresets } from './preset-store';
import { isRecord, STORAGE_KEYS } from './storage';
import type { JsonStorage } from './storage';
import { textProblem, textProblemMessage } from './text';

/** 방의 계좌 폼에 넣는 값. */
export interface AccountDetails extends AccountInput {
  /** 적지 않았으면 빈 값. */
  readonly kakaopayLink: string;
}

export interface SavedAccount extends AccountDetails {
  readonly id: string;
  /** 적지 않았으면 빈 값. 화면에는 은행 이름을 보여 준다. */
  readonly alias: string;
  readonly isDefault: boolean;
}

export type SavedAccounts = readonly SavedAccount[];
export type SavedAccountStore = PresetStore<SavedAccounts>;

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const digits = (value: string): string => value.replaceAll('-', '');
const same = (a: AccountInput, b: AccountInput): boolean =>
  a.bank === b.bank && digits(a.accountNo) === digits(b.accountNo);

/** 대표를 하나로 맞추고 맨 앞에 둔다. 대표가 없으면 첫 번째가 대표다. */
function arrange(accounts: SavedAccounts): SavedAccounts {
  const main = accounts.find((account) => account.isDefault) ?? accounts[0];
  return accounts
    .map((account) => ({ ...account, isDefault: account === main }))
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
}

/** 폼에 넣어도 되는 계좌만 남긴다. 예전에는 하나만 저장했으므로 객체 하나도 받는다. */
export function parseSavedAccounts(value: unknown): SavedAccounts {
  const list = (Array.isArray(value) ? value : [value]).flatMap((item: unknown) => {
    if (!isRecord(item)) return [];
    const account = {
      bank: text(item.bank).trim(),
      accountNo: text(item.accountNo),
      holder: text(item.holder),
    };
    if (accountProblem(account) !== null) return [];
    return [
      {
        id: isToken(item.id) ? item.id : 'legacy-saved-account-0001',
        alias: aliasProblem(text(item.alias)) === null ? text(item.alias).trim() : '',
        ...account,
        kakaopayLink: isKakaoPayLink(item.kakaopayLink) ? item.kakaopayLink : '',
        isDefault: item.isDefault === true,
      },
    ];
  });
  return arrange(list.slice(0, MAX_SAVED_ACCOUNTS));
}

/** 별칭은 비워도 된다. */
export function aliasProblem(alias: string): string | null {
  const problem = textProblem(alias, ALIAS_MAX);
  return problem === null || problem === 'EMPTY'
    ? null
    : `별칭: ${textProblemMessage(problem, ALIAS_MAX)}`;
}

/** 목록에 보이는 이름. 번호는 끝 4자리만 보여 준다. */
export const accountLabel = ({ alias, bank, accountNo }: SavedAccount): string =>
  `${alias || bank} ·${digits(accountNo).slice(-4)}`;

/** 저장한 계좌를 알아볼 만큼만 보인다. 별칭이 아니라 은행 이름을 쓴다. */
export const shortAccount = ({ bank, accountNo }: AccountInput): string =>
  `${bank} ···${digits(accountNo).slice(-4)}`;

/** 저장한 계좌를 방의 참여자 계좌로 보내는 본문. 링크가 없으면 방의 링크를 건드리지 않는다. */
export const memberAccountPatch = (account: AccountDetails): PatchMemberBody => ({
  bank: {
    bank_name: account.bank.trim(),
    account_no: account.accountNo,
    account_holder: account.holder,
  },
  ...(isKakaoPayLink(account.kakaopayLink) && { kakaopay_link: account.kakaopayLink }),
});

/** 방금 만든 방의 총무에게 계좌를 넣는다. 새로 만든 참여자의 버전은 1이다. */
export async function putNewHostAccount(
  api: Pick<ApiClient, 'patchMember'>,
  room: { roomId: string; inviteKey: string; hostKey: string; memberId: string },
  account: AccountDetails,
): Promise<void> {
  const { roomId, inviteKey, hostKey, memberId } = room;
  await api.patchMember(
    roomId,
    memberId,
    { inviteKey, hostKey },
    { opId: createToken(), version: 1 },
    memberAccountPatch(account),
  );
}

const FULL = `계좌는 ${MAX_SAVED_ACCOUNTS}개까지 저장할 수 있어요. 안 쓰는 계좌를 먼저 삭제해 주세요.`;

/**
 * id 가 있으면 그 계좌를 고치고, 없으면 더한다. 은행과 번호가 같은 계좌가 있으면 그 자리에 바꿔 쓴다.
 * 통째로 바꿔 쓰므로 예전에 저장한 다른 사람의 카카오페이 링크가 섞이지 않는다.
 */
export function putAccount(
  accounts: SavedAccounts,
  input: AccountDetails & { id?: string | undefined; alias?: string; isDefault?: boolean },
): SavedAccounts {
  const old =
    accounts.find((account) => account.id === input.id) ??
    accounts.find((account) => same(account, input));
  const next: SavedAccount = {
    id: old?.id ?? createToken(),
    alias: (input.alias ?? old?.alias ?? '').trim(),
    bank: input.bank.trim(),
    accountNo: input.accountNo.trim(),
    holder: input.holder.trim(),
    kakaopayLink: input.kakaopayLink,
    isDefault: input.isDefault ?? old?.isDefault ?? false,
  };
  // 번호를 고쳐 다른 계좌와 같아졌으면 하나로 합친다.
  const others = accounts.filter((account) => account !== old && !same(account, next));
  if (others.length >= MAX_SAVED_ACCOUNTS) throw new PresetError(FULL);
  const cleared = next.isDefault
    ? others.map((account) => ({ ...account, isDefault: false }))
    : others;
  return arrange([...cleared, next]);
}

/** 대표를 지우면 남은 첫 번째가 대표가 된다. */
export const removeAccount = (accounts: SavedAccounts, id: string): SavedAccounts =>
  arrange(accounts.filter((account) => account.id !== id));

/** 계정에 이미 있는 계좌는 계정의 값을 쓴다. 대표도 계정의 것이 먼저다. */
export function mergeAccounts(
  base: SavedAccounts,
  extra: SavedAccounts,
): { value: SavedAccounts; left: SavedAccounts } {
  const fresh = extra.filter((account) => !base.some((item) => same(item, account)));
  const room = MAX_SAVED_ACCOUNTS - base.length;
  const added = fresh.slice(0, room).map((account) => ({
    ...account,
    id: base.some((item) => item.id === account.id) ? createToken() : account.id,
    isDefault: base.length === 0 && account.isDefault,
  }));
  return { value: arrange([...base, ...added]), left: arrange(fresh.slice(room)) };
}

const toSynced = (account: SavedAccount): SyncedAccount => ({
  id: account.id,
  alias: account.alias,
  bank_name: account.bank,
  account_no: account.accountNo,
  account_holder: account.holder,
  kakaopay_link: account.kakaopayLink || null,
  is_default: account.isDefault,
});

export const remoteAccounts = ({
  saved_accounts: { version, accounts, unreadable },
}: AccountView): RemotePresets<SavedAccounts> => ({
  version,
  unreadable,
  value: arrange(
    accounts.map((account) => ({
      id: account.id,
      alias: account.alias,
      bank: account.bank_name,
      accountNo: account.account_no,
      holder: account.account_holder,
      kakaopayLink: account.kakaopay_link ?? '',
      isDefault: account.is_default,
    })),
  ),
});

export const createSavedAccounts = (
  storage: JsonStorage,
  api: ApiClient,
  signedIn: () => boolean,
): SavedAccountStore =>
  createPresetStore<SavedAccounts>({
    storage,
    key: STORAGE_KEYS.savedAccount,
    empty: [],
    isEmpty: (accounts) => accounts.length === 0,
    parse: parseSavedAccounts,
    signedIn,
    load: async () => remoteAccounts(await api.getAccount()),
    put: (version, accounts) => api.putSavedAccounts(version, accounts.map(toSynced)),
  });
