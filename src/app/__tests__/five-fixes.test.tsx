// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountView, RoomExpense, RoomView } from '../../lib/api-types';
import { addMembers } from '../../lib/quick';
import { loadRoomDefaults, PLAIN_DEFAULTS, saveRoomDefaults } from '../../lib/room-defaults';
import { putAccount } from '../../lib/saved-account';
import { FAKE_ACCOUNT, HOST, KAKAO, sampleView } from '../../lib/__tests__/view-fixture';
import { HomePage } from '../pages/HomePage';
import { QuickPage } from '../pages/QuickPage';
import { ExpensesTab } from '../pages/room/ExpensesTab';
import { MemberSettings } from '../pages/room/MemberSettings';
import type { RoomSession } from '../pages/room/session';
import { SettingsSheet } from '../pages/room/SettingsSheet';
import { SettlementTab } from '../pages/room/SettlementTab';
import { RoomDefaultsSheet } from '../pages/RoomDefaultsSheet';
import { ShareCard } from '../pages/quick/ShareCard';
import { ACCOUNT_NOT_SAVED } from '../messages';
import { account, api, savedAccounts, storage } from '../services';
import { useQuickStore } from '../stores/useQuickStore';
import * as toasts from '../toasts';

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

/** 계좌 요청은 account-requests.test.tsx 가 확인한다. */
const NO_REQUEST = { onPickName: () => {}, onRequest: () => {}, onHandedOver: () => {} };

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const query = (name: string | RegExp) => screen.queryByRole('button', { name });
const fill = (name: string | RegExp, value: string) =>
  fireEvent.change(screen.getByRole('textbox', { name }), { target: { value } });

const session = (view: RoomView = sampleView(), patch: Partial<RoomSession> = {}): RoomSession => ({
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
  /** 시트를 열어 복사하고 닫는다. */
  const copy = async (): Promise<string> => {
    click('단톡방 메시지 만들기');
    click('복사');
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    const text = writeText.mock.calls.at(-1)?.[0] ?? '';
    writeText.mockClear();
    click('닫기');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    return text;
  };

  it('켠 때에만 단톡방 메시지에 계좌와 카카오페이 링크를 넣는다', async () => {
    await saveAccount();
    openQuick();
    const toggle = screen.getByRole('switch', { name: /내 계좌번호 넣기/ });
    // 새 방 기본 설정을 바꾸지 않았으면 끈 채로 시작한다.
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(toggle.textContent).toContain('단톡방 메시지와 표(이미지)에 함께 넣어요.');
    const button = screen.getByRole('button', { name: '단톡방 메시지 만들기' });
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

  it('새 방 기본 설정이 켜져 있으면 켠 채로 시작하고, 끄면 다시 뺀다', async () => {
    saveRoomDefaults(storage, { ...PLAIN_DEFAULTS, includePayInfo: true });
    await saveAccount();
    openQuick();
    const toggle = screen.getByRole('switch', { name: /내 계좌번호 넣기/ });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    const on = await copy();
    expect(on).toContain(FAKE_ACCOUNT);
    expect(on).toContain(`카카오페이 ${KAKAO}`);

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    const off = await copy();
    expect(off).not.toContain(FAKE_ACCOUNT);
    expect(off).not.toContain(KAKAO);
  });

  it('기본 설정이 켜져 있어도 저장한 계좌가 없으면 토글과 계좌를 넣지 않는다', async () => {
    saveRoomDefaults(storage, { ...PLAIN_DEFAULTS, includePayInfo: true });
    openQuick();
    expect(screen.queryByRole('switch', { name: /내 계좌번호 넣기/ })).toBeNull();
    expect(await copy()).not.toContain('입금 안내');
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

describe('방 설정의 새 방으로 복사: 내 대표 계좌', () => {
  const CHECKBOX = '내 대표 계좌 함께 넣기 (국민 ···0000)';
  /** 원래 방에는 총무가 아닌 참여자의 계좌와 카카오페이 링크가 있다. */
  const withOtherAccount = (): RoomView => {
    const view = sampleView();
    const [host, other, ...rest] = view.members;
    const bank = { bank_name: '신한', account_no_masked: '••••0000', account_holder: '박민수' };
    return { ...view, members: [host!, { ...other!, bank, has_kakaopay: true }, ...rest] };
  };
  const open = () =>
    render(
      <MemoryRouter>
        <Routes>
          <Route
            path="/"
            element={
              <SettingsSheet
                session={session(withOtherAccount())}
                onClose={vi.fn()}
                onPickName={vi.fn()}
                onImport={vi.fn()}
              />
            }
          />
          <Route path="/room/:roomId" element={<p>방 화면</p>} />
        </Routes>
      </MemoryRouter>,
    );
  const stubApi = () => ({
    createRoom: vi.spyOn(api, 'createRoom').mockResolvedValue(undefined as never),
    createExpense: vi.spyOn(api, 'createExpense').mockResolvedValue(undefined as never),
    patchMember: vi.spyOn(api, 'patchMember').mockResolvedValue(undefined as never),
  });
  /** 새 방 총무에게만 내 대표 계좌를 넣었는지. */
  const expectHostAccount = (calls: ReturnType<typeof stubApi>) => {
    const keys = calls.createRoom.mock.calls[0]?.[0];
    const body = calls.createRoom.mock.calls[0]?.[2];
    expect(calls.patchMember).toHaveBeenCalledExactlyOnceWith(
      body?.room_id,
      body?.members[0]?.member_id,
      keys,
      expect.objectContaining({ version: 1 }),
      ACCOUNT_BODY,
    );
  };

  it('체크박스가 기본으로 켜져 있고, 새 방 총무에게만 대표 계좌를 넣는다', async () => {
    const calls = stubApi();
    await saveAccount();
    open();
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: CHECKBOX }).checked).toBe(true);
    expect(screen.getByText(/원래 방의 계좌, 카카오페이 링크/)).toBeTruthy();
    click('새 방으로 복사');
    await screen.findByText('방 화면');
    expectHostAccount(calls);
    // 원래 방의 다른 참여자 계좌와 링크는 옮기지 않는다.
    const body = calls.createRoom.mock.calls[0]?.[2];
    expect(body?.members).toHaveLength(3);
    expect(JSON.stringify(body)).not.toMatch(/bank|account|kakaopay|신한/);
  });

  it('끄면 새 방에 계좌를 보내지 않는다', async () => {
    const calls = stubApi();
    await saveAccount();
    open();
    fireEvent.click(screen.getByRole('checkbox', { name: CHECKBOX }));
    click('새 방으로 복사');
    await screen.findByText('방 화면');
    expect(calls.createRoom).toHaveBeenCalledTimes(1);
    expect(calls.patchMember).not.toHaveBeenCalled();
  });

  it('저장한 계좌가 없으면 체크박스가 없고 계좌를 보내지 않는다', async () => {
    const calls = stubApi();
    open();
    expect(screen.queryByRole('checkbox', { name: /내 대표 계좌 함께 넣기/ })).toBeNull();
    click('새 방으로 복사');
    await screen.findByText('방 화면');
    expect(calls.patchMember).not.toHaveBeenCalled();
  });

  it('중간에 끊긴 복사를 이어서 끝내도 총무 계좌를 넣는다', async () => {
    const calls = stubApi();
    calls.createExpense.mockRejectedValueOnce(new Error('offline'));
    await saveAccount();
    open();
    fireEvent.click(screen.getByRole('switch', { name: /^지출 내역도 함께 복사/ }));
    click('새 방으로 복사');
    const resume = await screen.findByRole('button', { name: '이어서 복사' });
    expect(calls.patchMember).not.toHaveBeenCalled();
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: CHECKBOX }).checked).toBe(true);
    fireEvent.click(resume);
    await screen.findByText('방 화면');
    expect(calls.createRoom).toHaveBeenCalledTimes(1);
    expectHostAccount(calls);
  });

  it('계좌를 넣지 못해도 알리고 새 방으로 들어간다', async () => {
    const calls = stubApi();
    calls.patchMember.mockRejectedValue(new Error('offline'));
    const toast = vi.spyOn(toasts, 'showToast');
    await saveAccount();
    open();
    click('새 방으로 복사');
    await screen.findByText('방 화면');
    expect(toast).toHaveBeenCalledExactlyOnceWith(ACCOUNT_NOT_SAVED);
  });
});

describe('방 설정의 대표 계좌 바로 넣기', () => {
  const NAME = '대표 계좌 바로 넣기';

  it('내 계좌가 비어 있으면 한 번 눌러 저장하고 화면을 갱신한다', async () => {
    const patch = vi.spyOn(api, 'patchMember').mockResolvedValue(undefined as never);
    await saveAccount();
    const current = session();
    render(<MemberSettings session={current} {...NO_REQUEST} />);
    expect(query(NAME)).toBeNull();
    click('지영 관리');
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
    render(<MemberSettings session={session()} {...NO_REQUEST} />);
    click('지영 관리');
    expect(query(NAME)).toBeNull();
    cleanup();
    await saveAccount();
    const view = sampleView();
    const [host, ...rest] = view.members;
    const bank = { bank_name: '국민', account_no_masked: '••••0000', account_holder: '김지영' };
    render(
      <MemberSettings
        session={session({ ...view, members: [{ ...host!, bank }, ...rest] })}
        {...NO_REQUEST}
      />,
    );
    click('지영 관리');
    expect(query(NAME)).toBeNull();
    cleanup();
    render(<MemberSettings session={session(view, { isHost: false })} {...NO_REQUEST} />);
    expect(query(NAME)).toBeNull();
    expect(query(/ 관리$/)).toBeNull();
  });
});

describe('참여자 설정 아코디언', () => {
  const rowButtons = (name: string) =>
    within(screen.getByRole('listitem', { name }))
      .getAllByRole('button')
      .map((button) => button.textContent);

  it('닫힌 행에는 관리 버튼 하나만 있고, 한 번에 한 사람만 펼친다', () => {
    const view = sampleView();
    const [host, other] = view.members;
    render(<MemberSettings session={session(view)} {...NO_REQUEST} />);
    expect(rowButtons(host!.name)).toEqual(['관리']);
    expect(rowButtons(other!.name)).toEqual(['관리']);

    click(`${other!.name} 관리`);
    expect(rowButtons(other!.name)).toEqual([
      '닫기',
      '이름 저장',
      '계좌 · 카카오페이 등록',
      '기본 분담 비율',
      '총무 넘기기',
      '삭제',
    ]);

    click(`${host!.name} 관리`);
    expect(rowButtons(other!.name)).toEqual(['관리']);
    expect(screen.getAllByRole('textbox', { name: '새 이름' })).toHaveLength(1);

    click(`${host!.name} 닫기`);
    expect(screen.queryByRole('textbox', { name: '새 이름' })).toBeNull();
  });

  it('분담 비율·계좌 칸을 열고 닫아도 이름 칸은 하나다', () => {
    const errors = vi.spyOn(console, 'error');
    const view = sampleView();
    const [, other] = view.members;
    render(<MemberSettings session={session(view)} {...NO_REQUEST} />);
    click(`${other!.name} 관리`);
    for (const name of ['기본 분담 비율', '계좌 · 카카오페이 등록']) {
      click(name);
      click(name);
      expect(screen.getAllByRole('textbox', { name: '새 이름' })).toHaveLength(1);
    }
    // 형제끼리 key 가 겹치면 React 가 알린다.
    expect(errors).not.toHaveBeenCalled();
  });

  it('확정한 방은 계좌와 분담 비율만 고친다', () => {
    const view = sampleView();
    const [, other] = view.members;
    render(
      <MemberSettings
        {...NO_REQUEST}
        session={session({ ...view, room: { ...view.room, is_locked: true, locked_at: 1 } })}
      />,
    );
    click(`${other!.name} 관리`);
    expect(rowButtons(other!.name)).toEqual(['닫기', '계좌 · 카카오페이 등록', '기본 분담 비율']);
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

describe('승인 대기 지출 거절', () => {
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
    click('거절: 저녁');
    const panel = screen.getByRole('alertdialog', { name: '확인' });
    expect(panel.textContent).toContain('이 지출을 거절할까요? 목록에서 지워져요.');
    expect(within(panel).getByRole('button', { name: '거절하기' })).toBeTruthy();
    expect(query('승인: 저녁')).toBeNull();
    expect(query('거절: 저녁')).toBeNull();
    fireEvent.click(within(panel).getByRole('button', { name: '취소' }));
    expect(query('승인: 저녁')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '거절: 저녁' }));
  });
});

describe('로그인 계좌를 받는 중', () => {
  const view = (): AccountView => ({
    username: 'tester',
    has_recovery_code: true,
    rooms: [],
    unreadable_room_ids: [],
    saved_accounts: {
      version: 1,
      unreadable: false,
      accounts: [
        {
          id: 'saved-account-000000001',
          alias: '',
          bank_name: '국민',
          account_no: FAKE_ACCOUNT,
          account_holder: '김지영',
          kakaopay_link: KAKAO,
          is_default: true,
        },
      ],
    },
    people: { version: 0, unreadable: false, names: [], groups: [] },
  });
  let resolve: (value: AccountView) => void;
  let reject: (error: Error) => void;

  beforeEach(() => {
    document.cookie = 'dutchday_signed_in=1';
    const reply = new Promise<AccountView>((ok, fail) => {
      resolve = ok;
      reject = fail;
    });
    vi.spyOn(api, 'getAccount').mockReturnValue(reply);
    // 앱은 쿠키가 있는 채로 저장소를 만든다. 테스트에서는 쿠키를 넣은 뒤 다시 읽게 한다.
    savedAccounts.reset();
    account.refresh();
  });
  afterEach(async () => {
    resolve(view());
    await waitFor(() => expect(account.getSnapshot().busy).toBe(false));
    document.cookie = 'dutchday_signed_in=; Max-Age=0';
    window.localStorage.clear();
    savedAccounts.reset();
  });

  const screens = [
    [
      '홈의 방 만들기',
      '방 만들기',
      () => {
        render(
          <MemoryRouter>
            <HomePage />
          </MemoryRouter>,
        );
        click(/여행·모임 정산 방/);
      },
    ],
    [
      '빠른 정산의 공유 방으로 저장',
      '공유 방으로 저장',
      () => {
        useQuickStore.getState().update((draft) => addMembers(draft, ['민수']).draft);
        render(
          <MemoryRouter>
            <ShareCard fallbackTitle="N빵" submitForm={() => true} />
          </MemoryRouter>,
        );
      },
    ],
    [
      '방 설정의 새 방으로 복사',
      '새 방으로 복사',
      () => {
        render(
          <MemoryRouter>
            <SettingsSheet
              session={session()}
              onClose={() => {}}
              onPickName={() => {}}
              onImport={() => {}}
            />
          </MemoryRouter>,
        );
      },
    ],
  ] as const;

  it.each(screens)('%s 버튼은 계좌를 받을 때까지 기다린다', async (_, label, open) => {
    open();
    const waiting = screen.getByRole('button', { name: '계좌 불러오는 중…' });
    expect((waiting as HTMLButtonElement).disabled).toBe(true);
    resolve(view());
    await waitFor(() =>
      expect((screen.getByRole('button', { name: label }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
    expect(screen.getByRole('checkbox', { name: /내 대표 계좌 함께 넣기/ })).toBeTruthy();
  });

  it.each(screens)('%s: 받지 못하면 알리고 계좌 없이 만들 수 있다', async (_, label, open) => {
    open();
    reject(new Error('offline'));
    await waitFor(() =>
      expect((screen.getByRole('button', { name: label }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
    expect(screen.getByText('대표 계좌를 불러오지 못해 계좌 없이 만들어요.')).toBeTruthy();
  });
});

describe('내 기본 이름', () => {
  const saveName = () => saveRoomDefaults(storage, { ...PLAIN_DEFAULTS, myName: '김지영' });
  const myName = () => useQuickStore.getState().draft.members[0]?.name;

  it('설정에서 적으면 이 기기에 저장하고, 손대지 않은 빠른 정산에 바로 반영한다', () => {
    render(<RoomDefaultsSheet onClose={() => {}} />);
    fill('내 기본 이름', '김지영');
    expect(loadRoomDefaults(storage).myName).toBe('김지영');
    expect(myName()).toBe('김지영');
    fill('내 기본 이름', '');
    expect(loadRoomDefaults(storage).myName).toBe('');
    expect(myName()).toBe('나');
  });

  it('진행 중인 계산의 이름은 바꾸지 않는다', () => {
    useQuickStore.getState().update((draft) => addMembers(draft, ['민수']).draft);
    render(<RoomDefaultsSheet onClose={() => {}} />);
    fill('내 기본 이름', '김지영');
    expect(myName()).toBe('나');
  });

  it('새 방 만들기에 총무로 채우고, 빼면 다시 넣지 않는다', () => {
    saveName();
    render(
      <MemoryRouter>
        <HomePage />
      </MemoryRouter>,
    );
    click(/여행·모임 정산 방/);
    click('김지영 빼기');
    expect(query('김지영 빼기')).toBeNull();
  });

  it('빠른 정산을 초기화하면 저장한 이름으로 바로 시작한다', () => {
    saveName();
    useQuickStore.getState().reset();
    render(
      <MemoryRouter>
        <QuickPage />
      </MemoryRouter>,
    );
    click('바로 시작');
    expect(myName()).toBe('김지영');
    click('초기화');
    click('모두 지우기');
    click('이름 넣고 시작');
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: '내 닉네임 (총무)' }).value).toBe(
      '김지영',
    );
  });
});

describe('전달 메시지의 계좌 넣기 기본값', () => {
  const toggle = () => screen.getByRole('switch', { name: /^계좌번호 · 카카오페이 링크 넣기/ });
  const tab = () => (
    <SettlementTab session={session()} onSend={vi.fn()} onPickName={vi.fn()} onRecord={vi.fn()} />
  );

  it('처음에는 꺼져 있고 계좌를 부르지 않는다', () => {
    const load = vi.spyOn(api, 'getTransferSheet');
    render(tab());
    expect(toggle().getAttribute('aria-checked')).toBe('false');
    expect(load).not.toHaveBeenCalled();
  });

  it('켜 두면 켠 채로 열고 바로 계좌를 부른다. 화면에서 끌 수 있다', () => {
    saveRoomDefaults(storage, { ...PLAIN_DEFAULTS, includePayInfo: true });
    const load = vi.spyOn(api, 'getTransferSheet').mockReturnValue(new Promise(() => {}));
    render(tab());
    expect(toggle().getAttribute('aria-checked')).toBe('true');
    expect(load).toHaveBeenCalledTimes(1);
    fireEvent.click(toggle());
    expect(toggle().getAttribute('aria-checked')).toBe('false');
  });
});

describe('전달 메시지의 지출 항목 넣기 기본값', () => {
  const toggle = () => screen.getByRole('switch', { name: /^지출 항목 넣기/ });
  const tab = () => (
    <SettlementTab session={session()} onSend={vi.fn()} onPickName={vi.fn()} onRecord={vi.fn()} />
  );

  it('처음에는 켜져 있고, 꺼 두면 끈 채로 연다. 화면에서 켤 수 있다', () => {
    const { unmount } = render(tab());
    expect(toggle().getAttribute('aria-checked')).toBe('true');
    unmount();
    saveRoomDefaults(storage, { ...PLAIN_DEFAULTS, includeItems: false });
    render(tab());
    expect(toggle().getAttribute('aria-checked')).toBe('false');
    fireEvent.click(toggle());
    expect(toggle().getAttribute('aria-checked')).toBe('true');
  });
});
