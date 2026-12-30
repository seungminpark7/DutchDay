// @vitest-environment jsdom
/** 은행 고르기(세 묶음과 직접 입력)와, 계좌를 적는 세 화면에서 직접 적은 이름이 저장·복원되는지. */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BANK_NAME_MAX, OTHER_BANKS, SECURITIES_BANKS, TOSS_BANKS } from '../../lib/banks';
import { putAccount } from '../../lib/saved-account';
import type { AccountDetails } from '../../lib/saved-account';
import { AMY, FAKE_ACCOUNT, HOST, sampleView } from '../../lib/__tests__/view-fixture';
import { AccountFields } from '../components/AccountFields';
import { MyAccountsSheet } from '../pages/MyAccountsSheet';
import { AccountRequestSheet } from '../pages/room/AccountRequestSheet';
import { MemberSettings } from '../pages/room/MemberSettings';
import type { RoomSession } from '../pages/room/session';
import { api, savedAccounts } from '../services';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
  savedAccounts.reset();
});

const DIRECT_LABEL = '은행 · 증권사 이름';

const bankSelect = () => screen.getByRole<HTMLSelectElement>('combobox', { name: '은행' });
const nameInput = () => screen.queryByRole<HTMLInputElement>('textbox', { name: DIRECT_LABEL });
const pick = (label: string) => {
  const option = within(bankSelect()).getByRole<HTMLOptionElement>('option', { name: label });
  fireEvent.change(bankSelect(), { target: { value: option.value } });
};
const fill = (name: string, value: string) =>
  fireEvent.change(screen.getByRole('textbox', { name }), { target: { value } });
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const picked = () => bankSelect().selectedOptions[0]?.textContent;

const session = (patch: Partial<RoomSession> = {}): RoomSession => {
  const view = patch.view ?? sampleView();
  return {
    roomId: view.room.room_id,
    view,
    keys: { hostKey: 'h', inviteKey: 'i' },
    isHost: true,
    handingOver: false,
    me: HOST,
    keepMe: vi.fn(),
    refresh: vi.fn(() => Promise.resolve(view)),
    reload: vi.fn(),
    ...patch,
  };
};
const NO_REQUEST = { onPickName: () => {}, onRequest: () => {}, onHandedOver: () => {} };

function Fields({ initial = '' }: { initial?: string }) {
  const [value, setValue] = useState<AccountDetails>({
    bank: initial,
    accountNo: '',
    holder: '',
    kakaopayLink: '',
  });
  return (
    <>
      <AccountFields value={value} onChange={(patch) => setValue({ ...value, ...patch })} />
      <button type="button" onClick={() => setValue({ ...value, bank: '신한' })}>
        밖에서 채우기
      </button>
    </>
  );
}

describe('은행 고르기', () => {
  it('세 묶음과 맨 아래의 직접 입력으로 나눈다', () => {
    render(<Fields />);
    const groups = [...bankSelect().querySelectorAll('optgroup')].map((group) => [
      group.label,
      [...group.querySelectorAll('option')].map((option) => option.textContent),
    ]);
    expect(groups).toEqual([
      ['주요 은행 (토스 송금 지원)', [...TOSS_BANKS]],
      ['증권사', [...SECURITIES_BANKS]],
      ['기타 은행 · 상호금융', [...OTHER_BANKS]],
    ]);
    const last = bankSelect().lastElementChild;
    expect([last?.tagName, last?.textContent]).toEqual(['OPTION', '직접 입력']);
    expect(nameInput()).toBeNull();
  });

  it('직접 입력을 고르면 이름 칸이 열리고, 적는 도중 목록의 이름이 돼도 남는다', () => {
    render(<Fields />);
    pick('직접 입력');
    expect(nameInput()?.value).toBe('');
    expect(nameInput()?.maxLength).toBe(BANK_NAME_MAX);
    fill(DIRECT_LABEL, '하나');
    expect(picked()).toBe('직접 입력');
    fill(DIRECT_LABEL, '하나저축');
    expect(nameInput()?.value).toBe('하나저축');
    pick('토스증권');
    expect(nameInput()).toBeNull();
  });

  it('목록에 없는 값은 직접 입력으로 열고, 밖에서 목록의 이름을 채우면 닫는다', () => {
    render(<Fields initial="산림조합" />);
    expect(picked()).toBe('직접 입력');
    expect(nameInput()?.value).toBe('산림조합');
    click('밖에서 채우기');
    expect(picked()).toBe('신한');
    expect(nameInput()).toBeNull();
  });
});

describe('내 계좌', () => {
  const save = () => click('계좌 저장');
  const stored = () => savedAccounts.getSnapshot().value.map((account) => account.bank);

  it('직접 적은 이름은 앞뒤 빈칸 없이 저장하고, 불러와 고칠 수 있다', async () => {
    render(<MyAccountsSheet onClose={() => {}} />);
    pick('직접 입력');
    fill('계좌번호', FAKE_ACCOUNT);
    fill('예금주', '김지영');
    save();
    expect(screen.getByRole('alert').textContent).toContain('은행');
    fill(DIRECT_LABEL, ' 산림조합 ');
    save();
    await waitFor(() => expect(stored()).toEqual(['산림조합']));
    await waitFor(() => expect(nameInput()).toBeNull());

    click(/산림조합 ·0000 수정/);
    expect(picked()).toBe('직접 입력');
    expect(nameInput()?.value).toBe('산림조합');
    fill(DIRECT_LABEL, '새마을금고');
    save();
    await waitFor(() => expect(stored()).toEqual(['새마을금고']));
  });

  it('증권사를 골라 저장하고, 수정을 그만두면 직접 입력 칸도 닫는다', async () => {
    render(<MyAccountsSheet onClose={() => {}} />);
    pick('키움증권');
    fill('계좌번호', FAKE_ACCOUNT);
    fill('예금주', '김지영');
    save();
    await waitFor(() => expect(stored()).toEqual(['키움증권']));
    click(/키움증권 ·0000 수정/);
    pick('직접 입력');
    click('수정 그만두기');
    expect(nameInput()).toBeNull();
    expect(bankSelect().value).toBe('');
  });
});

describe('방의 계좌', () => {
  it('총무가 직접 적은 이름으로 참여자 계좌를 등록한다', async () => {
    const patch = vi.spyOn(api, 'patchMember').mockResolvedValue(undefined as never);
    render(<MemberSettings session={session()} {...NO_REQUEST} />);
    click('민수 관리');
    click('계좌 · 카카오페이 등록');
    pick('직접 입력');
    fill(DIRECT_LABEL, ' 산림조합 ');
    fill('계좌번호', FAKE_ACCOUNT);
    fill('예금주', '김민수');
    click('계좌 저장');
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch.mock.calls[0]?.[4]).toEqual({
      bank: { bank_name: '산림조합', account_no: FAKE_ACCOUNT, account_holder: '김민수' },
    });
  });

  it('직접 적어 등록한 계좌는 수정 화면에 그대로 보인다', () => {
    const view = sampleView();
    const bank = { bank_name: '산림조합', account_no_masked: '••••0000', account_holder: '김민수' };
    const members = view.members.map((member) =>
      member.member_id === AMY ? { ...member, bank } : member,
    );
    render(<MemberSettings session={session({ view: { ...view, members } })} {...NO_REQUEST} />);
    click('민수 관리');
    click('계좌 · 카카오페이 수정');
    expect(picked()).toBe('직접 입력');
    expect(nameInput()?.value).toBe('산림조합');
  });

  it('참여자는 저장한 계좌를 불러와 직접 적은 이름 그대로 요청한다', async () => {
    await savedAccounts.change((now) =>
      putAccount(now, {
        bank: '산림조합',
        accountNo: FAKE_ACCOUNT,
        holder: '김민수',
        kakaopayLink: '',
      }),
    );
    const create = vi.spyOn(api, 'createAccountRequest').mockResolvedValue({} as never);
    const current = session({ isHost: false, me: AMY, keys: { inviteKey: 'i' } });
    const member = current.view.members.find((item) => item.member_id === AMY)!;
    render(
      <MemoryRouter>
        <AccountRequestSheet session={current} member={member} onClose={() => {}} />
      </MemoryRouter>,
    );
    click(/불러오기/);
    expect(picked()).toBe('직접 입력');
    expect(nameInput()?.value).toBe('산림조합');
    fill(DIRECT_LABEL, ' 산림조합 중앙회 ');
    click('총무에게 요청 보내기');
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]?.[3]).toMatchObject({
      bank: { bank_name: '산림조합 중앙회', account_no: FAKE_ACCOUNT },
    });
  });
});
