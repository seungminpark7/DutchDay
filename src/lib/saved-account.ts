/**
 * 이 기기에 기억한 내 계좌. 사용자가 '이 기기에 내 계좌 기억하기'를 켜고 저장한 때에만 쓴다.
 * 계좌번호를 localStorage 에 두지 않는 규칙(storage.ts)의 하나뿐인 예외이며, 이 키에만 가리지 않고 적는다.
 * 불러오면 폼만 채우고 보내지 않는다. 방에서 받은 계좌를 여기에 적지 않는다.
 *
 * 로그인했으면 계정의 계좌도 여기서 돌려준다. 기억하기를 켠 적 없는 기기에서는 메모리에만 두고 적지 않는다.
 */
import { accountProblem } from './banks';
import type { AccountInput } from './banks';
import { isKakaoPayLink } from './kakaopay';
import { isRecord, STORAGE_KEYS } from './storage';
import type { JsonStorage } from './storage';

export interface SavedAccount extends AccountInput {
  /** 적지 않았으면 빈 값. */
  readonly kakaopayLink: string;
}

/** 여러 기기의 계좌를 합칠 때 나중에 저장한 것을 고른다. */
export interface StoredAccount extends SavedAccount {
  readonly savedAt: number;
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

export function createSavedAccount(storage: JsonStorage, now: () => number = Date.now) {
  let remote: SavedAccount | null = null;
  let onChange: () => void = () => {};

  const write = ({ bank, accountNo, holder, kakaopayLink, savedAt }: StoredAccount): void =>
    storage.write(STORAGE_KEYS.savedAccount, { bank, accountNo, holder, kakaopayLink, savedAt });

  /** 폼에 넣어도 되는 값일 때만 돌려준다. 손상됐으면 null. */
  const local = (): StoredAccount | null => {
    const value = storage.read(STORAGE_KEYS.savedAccount);
    if (!isRecord(value)) return null;
    const account = {
      bank: text(value.bank),
      accountNo: text(value.accountNo),
      holder: text(value.holder),
    };
    if (accountProblem(account) !== null) return null;
    return {
      ...account,
      kakaopayLink: isKakaoPayLink(value.kakaopayLink) ? value.kakaopayLink : '',
      savedAt: typeof value.savedAt === 'number' ? value.savedAt : 0,
    };
  };

  return {
    /** 이 기기에 적힌 계좌만. */
    local,
    get(): SavedAccount | null {
      const stored = local();
      if (!stored) return remote;
      const { bank, accountNo, holder, kakaopayLink } = stored;
      return { bank, accountNo, holder, kakaopayLink };
    },
    /** 통째로 바꿔 쓴다. 예전에 기억한 다른 사람의 카카오페이 링크가 섞이지 않게 한다. */
    save(account: SavedAccount): void {
      write({ ...account, savedAt: now() });
      onChange();
    },
    clear(): void {
      storage.remove(STORAGE_KEYS.savedAccount);
      remote = null;
      onChange();
    },
    /** 사용자가 바꾼 것만 알린다. applyRemote 는 알리지 않는다. */
    onChange(listener: () => void): void {
      onChange = listener;
    },
    /** 계정의 계좌를 받는다. 이미 기억하기를 켠 기기에서만 기기의 값도 맞춘다. */
    applyRemote(account: StoredAccount | null): void {
      if (local()) {
        if (account) write(account);
        else storage.remove(STORAGE_KEYS.savedAccount);
      }
      remote = account && {
        bank: account.bank,
        accountNo: account.accountNo,
        holder: account.holder,
        kakaopayLink: account.kakaopayLink,
      };
    },
    /** 로그아웃: 계정에서 받은 값만 잊는다. 이 기기에 기억한 계좌는 남는다. */
    forgetRemote(): void {
      remote = null;
    },
  };
}

export type SavedAccountStore = ReturnType<typeof createSavedAccount>;
