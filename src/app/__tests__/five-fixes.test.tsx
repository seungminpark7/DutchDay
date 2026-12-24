// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoomExpense, RoomView } from '../../lib/api-types';
import { putAccount } from '../../lib/saved-account';
import { FAKE_ACCOUNT, HOST, KAKAO, sampleView } from '../../lib/__tests__/view-fixture';
import { HomePage } from '../pages/HomePage';
import { QuickPage } from '../pages/QuickPage';
import { ExpensesTab } from '../pages/room/ExpensesTab';
import { MemberSettings } from '../pages/room/MemberSettings';
import type { RoomSession } from '../pages/room/session';
import { SettingsSheet } from '../pages/room/SettingsSheet';
import { SettlementTab } from '../pages/room/SettlementTab';
import { api, savedAccounts } from '../services';
import { useQuickStore } from '../stores/useQuickStore';

const saveAccount = () =>
  savedAccounts.change((now) =>
    putAccount(now, {
      bank: '국민',
      accountNo: FAKE_ACCOUNT,
      holder: '김지영',
      kakaopayLink: KAKAO,
    }),
  );

const ACCOUNT_BODY = {
  bank: { bank_name: '국민', account_no: FAKE_ACCOUNT, account_holder: '김지영' },
  kakaopay_link: KAKAO,
};

let writeText: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>;

beforeEach(() => {
  writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useQuickStore.getState().reset();
  window.localStorage.clear();
  savedAccounts.reset();
});

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const query = (name: string | RegExp) => screen.queryByRole('button', { name });
const fill = (name: string | RegExp, value: string) =>
  fireEvent.change(screen.getByRole('textbox', { name }), { target: { value } });

const session = (view: RoomView = sampleView(), patch: Partial<RoomSession> = {}): RoomSession => ({
  roomId: view.room.room_id,
  view,
  keys: { hostKey: 'h', inviteKey: 'i' },
  isHost: true,
  me: HOST,
  refresh: vi.fn(() => Promise.resolve(view)),
  reload: vi.fn(),
  ...patch,
});

describe('내 계좌번호 넣기', () => {
  const openQuick = () => {
    render(
      <MemoryRouter>
        <QuickPage />
      </MemoryRouter>,
    );
    click('인원 줄이기');
    click('인원 줄이기');
    click('바로 시작');
    fill('금액', '10000');
    click('지출 추가');
  };
  const copy = async (): Promise<string> => {
    click(/^카톡 정산 요약 복사|^복사/);
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    const text = writeText.mock.calls.at(-1)?.[0] ?? '';
    writeText.mockClear();
    return text;
  };

  it('켠 때에만 요약 복사에 계좌와 카카오페이 링크를 넣는다', async () => {
    await saveAccount();
    openQuick();
    const toggle = screen.getByRole('switch', { name: /내 계좌번호 넣기/ });
    expect(toggle.textContent).toContain('요약 복사와 표(이미지)에 함께 넣어요.');
    const button = screen.getByRole('button', { name: '카톡 정산 요약 복사' });
    // 토글이 복사·표 버튼보다 위에 있다.
    expect(toggle.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const off = await copy();
    expect(off).not.toContain(FAKE_ACCOUNT);
    expect(off).not.toContain(KAKAO);

    fireEvent.click(toggle);
    const on = await copy();
    expect(on).toContain(
      `■ 입금 안내\n- 나: 국민 ${FAKE_ACCOUNT} (예금주 김지영)\n  카카오페이 ${KAKAO}`,
    );

    fireEvent.click(toggle);
    expect(await copy()).not.toContain(FAKE_ACCOUNT);
  });

  it('금액 맞춤 단위를 고르면 설명이 따라 바뀐다', () => {
    openQuick();
    expect(screen.getByText('1원 단위에서는 끝자리 맞춤 없이 정확히 나눠요.')).toBeTruthy();
    click('100원');
    expect(
      screen.getByText('가장 가까운 100원 단위로 맞춰요. (예: 1,250원 → 1,300원)'),
    ).toBeTruthy();
  });
});

describe('새 방에 대표 계좌 함께 넣기', () => {
  const stubApi = () => ({
    createRoom: vi.spyOn(api, 'createRoom').mockResolvedValue(undefined as never),
    createExpense: vi.spyOn(api, 'createExpense').mockResolvedValue(undefined as never),
    patchMember: vi.spyOn(api, 'patchMember').mockResolvedValue(undefined as never),
  });
  const CHECKBOX = '내 대표 계좌 함께 넣기 (국민 ···0000)';

  const createFromHome = async () => {
    render(
      <MemoryRouter>
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/room/:roomId" element={<p>방 화면</p>} />
        </Routes>
      </MemoryRouter>,
    );
    click(/여행·모임 정산 방/);
    fill('방 이름', '제주 여행');
    fill('참여자 닉네임', '지영');
  };

  it('기본으로 켜져 있고, 방을 만든 직후 총무의 계좌로 저장한다', async () => {
    const calls = stubApi();
    await saveAccount();
    await createFromHome();
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: CHECKBOX }).checked).toBe(true);
    click('방 만들기');
    await screen.findByText('방 화면');
    const body = calls.createRoom.mock.calls[0]?.[2];
    expect(calls.patchMember).toHaveBeenCalledExactlyOnceWith(
      body?.room_id,
      body?.members[0]?.member_id,
      expect.anything(),
      expect.objectContaining({ version: 1 }),
      ACCOUNT_BODY,
    );
  });

  it('끄면 계좌를 보내지 않는다', async () => {
    const calls = stubApi();
    await saveAccount();
    await createFromHome();
    fireEvent.click(screen.getByRole('checkbox', { name: CHECKBOX }));
    click('방 만들기');
    await screen.findByText('방 화면');
    expect(calls.patchMember).not.toHaveBeenCalled();
  });

  it('저장한 계좌가 없으면 체크박스가 없다', async () => {
    await createFromHome();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it.each([true, false])('빠른 정산을 공유 방으로 저장할 때 (넣기 %s)', async (include) => {
    const calls = stubApi();
    await saveAccount();
    render(
      <MemoryRouter>
        <Routes>
          <Route path="/" element={<QuickPage />} />
          <Route path="/room/:roomId" element={<p>방 화면</p>} />
        </Routes>
      </MemoryRouter>,
    );
    click('바로 시작');
    if (!include) fireEvent.click(screen.getByRole('checkbox', { name: CHECKBOX }));
    const me = useQuickStore.getState().draft.members[0]?.id;
    click('공유 방으로 저장');
    await screen.findByText('방 화면');
    expect(calls.patchMember).toHaveBeenCalledTimes(include ? 1 : 0);
    if (include) {
      expect(calls.patchMember.mock.calls[0]?.[1]).toBe(me);
      expect(calls.patchMember.mock.calls[0]?.[4]).toEqual(ACCOUNT_BODY);
    }
  });
});

describe('방 설정의 대표 계좌 바로 넣기', () => {
  const NAME = '대표 계좌 바로 넣기';

  it('내 계좌가 비어 있으면 한 번 눌러 저장하고 화면을 갱신한다', async () => {
    const patch = vi.spyOn(api, 'patchMember').mockResolvedValue(undefined as never);
    await saveAccount();
    const current = session();
    render(<MemberSettings session={current} />);
    expect(screen.getAllByRole('button', { name: NAME })).toHaveLength(1);
    click(NAME);
    await waitFor(() => expect(current.refresh).toHaveBeenCalled());
    expect(patch).toHaveBeenCalledExactlyOnceWith(
      current.roomId,
      HOST,
      current.keys,
      expect.objectContaining({ version: 1 }),
      ACCOUNT_BODY,
    );
  });

  it('계좌가 이미 있거나, 저장한 계좌가 없거나, 총무가 아니면 없다', async () => {
    render(<MemberSettings session={session()} />);
    expect(query(NAME)).toBeNull();
    cleanup();
    await saveAccount();
    const view = sampleView();
    const [host, ...rest] = view.members;
    const bank = { bank_name: '국민', account_no_masked: '••••0000', account_holder: '김지영' };
    render(
      <MemberSettings session={session({ ...view, members: [{ ...host!, bank }, ...rest] })} />,
    );
    expect(query(NAME)).toBeNull();
    cleanup();
    render(<MemberSettings session={session(view, { isHost: false })} />);
    expect(query(NAME)).toBeNull();
  });
});

describe('정산 확정의 자리', () => {
  const tab = (current: RoomSession) => (
    <SettlementTab session={current} onSend={vi.fn()} onPickName={vi.fn()} onRecord={vi.fn()} />
  );
  const locked = (): RoomView => {
    const view = sampleView();
    return { ...view, room: { ...view.room, is_locked: true, locked_at: 1 } };
  };

  it('총무의 정산 탭 맨 아래에서 확정한다', async () => {
    const lock = vi.spyOn(api, 'lockRoom').mockResolvedValue(undefined as never);
    const { container } = render(tab(session()));
    const headings = [...container.querySelectorAll('h2')].map((node) => node.textContent);
    expect(headings.at(-1)).toBe('정산 확정');
    click('정산 확정하기');
    click('확정하기');
    await waitFor(() => expect(lock).toHaveBeenCalled());
  });

  it('확정한 뒤에는 보관 만료일과 확정 풀기를 보인다', async () => {
    const unlock = vi.spyOn(api, 'unlockRoom').mockResolvedValue(undefined as never);
    render(tab(session(locked())));
    expect(screen.getByText(/^확정된 방이에요\..*까지 보관한 뒤 삭제돼요\.$/)).toBeTruthy();
    click('확정 풀기');
    click('풀기');
    await waitFor(() => expect(unlock).toHaveBeenCalled());
  });

  it('참여자와 지출 탭, 설정 시트에는 없다', () => {
    render(tab(session(sampleView(), { isHost: false })));
    expect(screen.queryByRole('heading', { name: '정산 확정' })).toBeNull();
    cleanup();
    render(<ExpensesTab session={session()} onAdd={vi.fn()} onEdit={vi.fn()} />);
    expect(query(/정산 확정|확정 풀기/)).toBeNull();
    cleanup();
    render(
      <MemoryRouter>
        <SettingsSheet
          session={session()}
          onClose={vi.fn()}
          onPickName={vi.fn()}
          onImport={vi.fn()}
        />
      </MemoryRouter>,
    );
    expect(screen.queryByRole('region', { name: '정산 확정' })).toBeNull();
    expect(query('정산 확정하기')).toBeNull();
    expect(screen.getByRole('button', { name: '방 즉시 삭제' })).toBeTruthy();
  });
});

describe('승인 대기 지출 반려', () => {
  it('두 버튼 줄이 확인 물음으로 바뀌고, 취소하면 돌아온다', () => {
    const view = sampleView();
    const [first] = view.expenses;
    const waiting: RoomExpense = { ...first!, approval_status: 'pending' };
    render(
      <ExpensesTab
        session={session({ ...view, expenses: [waiting] })}
        onAdd={vi.fn()}
        onEdit={vi.fn()}
      />,
    );
    click('반려: 저녁');
    const panel = screen.getByRole('alertdialog', { name: '확인' });
    expect(panel.textContent).toContain('이 지출을 반려할까요? 목록에서 지워져요.');
    expect(within(panel).getByRole('button', { name: '반려하기' })).toBeTruthy();
    expect(query('승인: 저녁')).toBeNull();
    expect(query('반려: 저녁')).toBeNull();
    fireEvent.click(within(panel).getByRole('button', { name: '취소' }));
    expect(query('승인: 저녁')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '반려: 저녁' }));
  });
});
