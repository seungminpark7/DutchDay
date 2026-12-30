import { describe, expect, it, vi } from 'vitest';
import type { ApiClient } from '../api';
import type { SyncedAccount } from '../api-types';
import { MAX_SAVED_ACCOUNTS } from '../preset-limits';
import { PresetError } from '../preset-store';
import { createJsonStorage } from '../storage';
import {
  accountLabel,
  aliasProblem,
  createSavedAccounts,
  mergeAccounts,
  parseSavedAccounts,
  putAccount,
  removeAccount,
} from '../saved-account';
import type { SavedAccounts } from '../saved-account';
import { FAKE_ACCOUNT, KAKAO } from './view-fixture';

const ACCOUNT = { bank: '국민', accountNo: FAKE_ACCOUNT, holder: '김지영', kakaopayLink: KAKAO };
/** 숫자가 모두 0 이고 길이만 다른 계좌. */
const nth = (index: number) => ({ ...ACCOUNT, accountNo: '0'.repeat(9 + index) });
const many = (count: number): SavedAccounts =>
  Array.from({ length: count }, (_, index) => nth(index)).reduce<SavedAccounts>(putAccount, []);
const mains = (accounts: SavedAccounts): number =>
  accounts.filter((account) => account.isDefault).length;

describe('저장한 계좌', () => {
  it('첫 계좌가 대표이고, 대표는 늘 하나이며 맨 앞에 온다', () => {
    let accounts = many(3);
    expect(mains(accounts)).toBe(1);
    expect(accounts[0]).toMatchObject({ accountNo: nth(0).accountNo, isDefault: true });
    const third = accounts[2];
    accounts = putAccount(accounts, { ...nth(2), id: third?.id, isDefault: true });
    expect(mains(accounts)).toBe(1);
    expect(accounts[0]?.id).toBe(third?.id);
    accounts = removeAccount(accounts, accounts[0]?.id ?? '');
    expect([accounts.length, mains(accounts), accounts[0]?.isDefault]).toEqual([2, 1, true]);
    // 하나뿐인 대표는 해제할 수 없다.
    expect(putAccount(many(1), { ...nth(0), isDefault: false })[0]?.isDefault).toBe(true);
  });

  it(`${MAX_SAVED_ACCOUNTS}개까지 저장하고, 가득 차도 고칠 수 있다`, () => {
    const full = many(MAX_SAVED_ACCOUNTS);
    expect(() => putAccount(full, nth(9))).toThrow(PresetError);
    const edited = putAccount(full, { ...nth(9), id: full[1]?.id, alias: ' 모임통장 ' });
    expect(edited).toHaveLength(MAX_SAVED_ACCOUNTS);
    expect(edited.find((account) => account.id === full[1]?.id)).toMatchObject({
      accountNo: nth(9).accountNo,
      alias: '모임통장',
    });
  });

  it('은행과 번호가 같으면 바꿔 쓰고, 예전 카카오페이 링크가 섞이지 않는다', () => {
    const first = putAccount([], { ...ACCOUNT, alias: '모임통장' });
    const again = putAccount(first, {
      ...ACCOUNT,
      accountNo: FAKE_ACCOUNT.replaceAll('-', ''),
      holder: '박민수',
      kakaopayLink: '',
    });
    expect(again).toHaveLength(1);
    expect(again[0]).toMatchObject({ holder: '박민수', kakaopayLink: '', alias: '모임통장' });
  });

  it('예전에 하나만 저장한 값도 읽고, 손상된 값은 버린다', () => {
    expect(parseSavedAccounts({ ...ACCOUNT, savedAt: 5 })).toMatchObject([
      { ...ACCOUNT, alias: '', isDefault: true },
    ]);
    for (const broken of [
      null,
      '글자',
      [],
      { ...ACCOUNT, bank: '가'.repeat(21) },
      { ...ACCOUNT, bank: '은행\u0007' },
      { ...ACCOUNT, accountNo: 1 },
    ]) {
      expect(parseSavedAccounts(broken)).toEqual([]);
    }
    const [account] = parseSavedAccounts([
      { ...ACCOUNT, kakaopayLink: 'https://evil.test/x', alias: '가'.repeat(21) },
    ]);
    expect(account).toMatchObject({ kakaopayLink: '', alias: '' });
  });

  it('증권사와 직접 적은 은행 이름도 저장하고 다시 읽는다', () => {
    const saved = [
      { ...ACCOUNT, bank: '토스증권' },
      { ...ACCOUNT, bank: ' 산림조합 ', accountNo: nth(1).accountNo },
    ].reduce<SavedAccounts>(putAccount, []);
    expect(saved.map((account) => account.bank)).toEqual(['토스증권', '산림조합']);
    expect(parseSavedAccounts(JSON.parse(JSON.stringify(saved)))).toEqual(saved);
  });

  it('로그인하면 직접 적은 은행 이름이 계정으로 가고 그대로 돌아온다', async () => {
    const sent: SyncedAccount[][] = [];
    const api = {
      getAccount: vi.fn(() =>
        Promise.resolve({
          saved_accounts: { version: sent.length, accounts: sent.at(-1) ?? [], unreadable: false },
        }),
      ),
      putSavedAccounts: vi.fn((_version: number, accounts: SyncedAccount[]) => {
        sent.push(accounts);
        return Promise.resolve({ version: sent.length });
      }),
    } as unknown as ApiClient;
    const first = createSavedAccounts(createJsonStorage(null), api, () => true);
    await first.change((now) => putAccount(now, { ...ACCOUNT, bank: '산림조합' }));
    expect(sent.at(-1)?.[0]?.bank_name).toBe('산림조합');
    const other = createSavedAccounts(createJsonStorage(null), api, () => true);
    await other.change((now) => now);
    expect(other.getSnapshot().value.map((account) => account.bank)).toEqual(['산림조합']);
  });

  it('합칠 때 같은 계좌는 계정의 것을 쓰고, 넘친 것은 남긴다', () => {
    const base = many(4);
    const extra = [nth(0), nth(6), nth(7)].reduce<SavedAccounts>(putAccount, []);
    const { value, left } = mergeAccounts(base, extra);
    expect(value).toHaveLength(MAX_SAVED_ACCOUNTS);
    expect(mains(value)).toBe(1);
    expect(value[0]?.id).toBe(base[0]?.id);
    expect(left.map((account) => account.accountNo)).toEqual([nth(7).accountNo]);
    expect(mergeAccounts([], extra).value[0]?.id).toBe(extra[0]?.id);
  });

  it('목록에는 끝 4자리만 보이고, 별칭은 비워도 되지만 계좌번호는 적을 수 없다', () => {
    const [account] = putAccount([], { ...ACCOUNT, alias: '모임통장' });
    expect(account && accountLabel(account)).toBe('모임통장 ·0000');
    expect(account && accountLabel({ ...account, alias: '' })).toBe('국민 ·0000');
    expect(aliasProblem('')).toBeNull();
    expect(aliasProblem('가'.repeat(21))).toContain('별칭');
    expect(aliasProblem(FAKE_ACCOUNT)).toContain('별칭');
  });
});
