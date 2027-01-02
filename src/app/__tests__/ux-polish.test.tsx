// @vitest-environment jsdom
/** 1원 단위의 맞춤 방식, 끝자리 차액 문구, 초대 링크 공유, 로그인·새 계정 시트. */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { newUsernameTypingProblem } from '../../lib/account';
import { sampleView, HOST } from '../../lib/__tests__/view-fixture';
import { ShareButton } from '../components/ShareButton';
import { AccountSheet } from '../pages/AccountSheet';
import { QuickPage } from '../pages/QuickPage';
import type { RoomSession } from '../pages/room/session';
import { SettingsSheet } from '../pages/room/SettingsSheet';
import { RoomDefaultsSheet } from '../pages/RoomDefaultsSheet';
import { account } from '../services';
import { useQuickStore } from '../stores/useQuickStore';

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  // 초기화는 저장된 새 방 기본 설정을 따르므로 먼저 비운다.
  window.localStorage.clear();
  useQuickStore.getState().reset();
  Reflect.deleteProperty(navigator, 'share');
  // 닫힌 시트가 걸어 둔 history 정리를 window 가 있는 동안 끝낸다.
  await new Promise((done) => setTimeout(done, 0));
});

const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));

const openQuick = () => {
  render(
    <MemoryRouter>
      <QuickPage />
    </MemoryRouter>,
  );
  click('바로 시작');
};
const openSettings = () => {
  const view = sampleView();
  const session: RoomSession = {
    roomId: view.room.room_id,
    view,
    keys: { hostKey: 'h', inviteKey: 'i' },
    isHost: true,
    handingOver: false,
    me: HOST,
    keepMe: vi.fn(),
    refresh: vi.fn(() => Promise.resolve(view)),
    reload: vi.fn(),
  };
  render(
    <MemoryRouter>
      <SettingsSheet session={session} onClose={vi.fn()} onPickName={vi.fn()} onImport={vi.fn()} />
    </MemoryRouter>,
  );
};

it('방 설정: 로그인하지 않은 총무에게 앱 이름 없이 총무 링크를 보관하라고 안내한다', () => {
  openSettings();
  expect(button('총무 링크 다시 보관')).toBeTruthy();
  expect(
    screen.getByText('총무 링크는 메모장이나 나만의 채팅방 등에 따로 보관하세요.'),
  ).toBeTruthy();
});

describe('1원 단위에서는 맞춤 방식을 고를 수 없다', () => {
  const MODES = ['반올림', '내림', '올림'];
  it.each<[string, () => void]>([
    ['빠른 정산', openQuick],
    ['방 설정', openSettings],
    ['새 방 기본 설정', () => void render(<RoomDefaultsSheet onClose={vi.fn()} />)],
  ])('%s: 끄고, 고른 방식은 남겨 두었다가 되살린다', (_where, open) => {
    open();
    const off = () => MODES.map((name) => button(name).disabled);
    const chosen = () =>
      MODES.filter((name) => button(name).getAttribute('aria-pressed') === 'true');
    expect(off()).toEqual([true, true, true]);
    expect(chosen()).toEqual(['반올림']);
    click('100원');
    expect(off()).toEqual([false, false, false]);
    expect(button('내림').className).not.toContain('opacity-40');
    click('내림');

    click('1원');
    expect(off()).toEqual([true, true, true]);
    expect(button('내림').className).toContain('opacity-40');
    expect(chosen()).toEqual(['내림']);
    click('올림');
    expect(chosen()).toEqual(['내림']);
    click('1000원');
    expect(off()).toEqual([false, false, false]);
    expect(chosen()).toEqual(['내림']);
  });
});

describe('산출 근거의 끝자리 차액 문구', () => {
  const NOTE = '끝자리 맞춤 차액은 총무가 맡아요.';
  const spend = (amount: string): string => {
    fireEvent.change(screen.getByRole('textbox', { name: '금액' }), { target: { value: amount } });
    click('지출 추가');
    return basis();
  };
  const basis = (): string => screen.getByText(/^균등 분할에서 남는 1원은/).textContent;

  it('1원 단위면 빼고, 실제로 맞춘 때만 적는다', () => {
    openQuick();
    expect(spend('100000')).not.toContain('총무가 맡아요');
    for (const unit of ['10원', '100원', '1000원']) {
      click(unit);
      for (const mode of ['반올림', '내림', '올림']) {
        click(mode);
        expect(basis(), `${unit} ${mode}`).toContain(NOTE);
        expect(basis()).not.toContain('반올림');
      }
    }
  });

  it('고른 단위가 100원이어도 1원 단위로 되돌렸으면 뺀다', () => {
    openQuick();
    click('100원');
    click('내림');
    // 친구가 낸 적은 돈을 내림하면 다른 친구가 100원을 내게 돼, 보낼 돈이 있던 총무가 받게 된다.
    const { update } = useQuickStore.getState();
    update((draft) => ({
      ...draft,
      form: { ...draft.form, payerId: draft.members[1]!.id },
    }));
    const text = spend('30');
    expect(screen.getByText(/뒤바뀌어 1원 단위로 계산했어요/)).toBeTruthy();
    expect(text).not.toContain('총무가 맡아요');
  });
});

describe('초대 링크 공유', () => {
  const URL = 'https://example.test/#/room/r?key=k';
  const withShare = (share: (data: ShareData) => Promise<void>) =>
    Object.defineProperty(navigator, 'share', { configurable: true, value: vi.fn(share) });
  const status = () => screen.getByRole('status').textContent;

  it('지원하지 않는 브라우저에서는 보이지 않는다', () => {
    render(<ShareButton label="초대 링크 공유" url={URL} />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('화면에는 짧게 적고, 읽어 주는 이름은 무엇을 공유하는지 말한다', () => {
    withShare(() => Promise.resolve());
    render(<ShareButton label="초대 링크 공유" url={URL} />);
    expect(screen.getByRole('button', { name: '초대 링크 공유' }).textContent).toBe('공유');
  });

  it('주소만 넘기고, 여는 동안 다시 눌러도 한 번만 부른다', async () => {
    let finish = (): void => {};
    withShare(() => new Promise((done) => (finish = done)));
    render(<ShareButton label="초대 링크 공유" url={URL} />);
    click('초대 링크 공유');
    click('초대 링크 공유');
    expect(vi.mocked(navigator.share).mock.calls).toEqual([[{ url: URL }]]);
    finish();
    await new Promise((done) => setTimeout(done, 0));
    click('초대 링크 공유');
    expect(navigator.share).toHaveBeenCalledTimes(2);
  });

  it('닫은 것은 조용히 넘기고, 실패하면 복사하라고 한다', async () => {
    withShare(() => Promise.reject(new DOMException('closed', 'AbortError')));
    render(<ShareButton label="초대 링크 공유" url={URL} />);
    click('초대 링크 공유');
    await new Promise((done) => setTimeout(done, 0));
    expect(status()).toBe('');
    withShare(() => Promise.reject(new DOMException('no', 'NotAllowedError')));
    click('초대 링크 공유');
    await waitFor(() => expect(status()).toContain('복사해서 보내 주세요.'));
  });

  it('설정의 링크 구역에는 초대 링크만 공유하고 복사는 그대로 있다', () => {
    withShare(() => Promise.resolve());
    openSettings();
    const links = within(screen.getByRole('region', { name: '링크' }));
    expect(links.getByRole('button', { name: '초대 링크 복사' })).toBeTruthy();
    expect(links.getAllByRole('button', { name: /공유/ })).toHaveLength(1);
    fireEvent.click(links.getByRole('button', { name: '초대 링크 공유' }));
    const [data] = vi.mocked(navigator.share).mock.calls[0]!;
    expect(Object.keys(data!)).toEqual(['url']);
    expect(data!.url).toMatch(/\?key=i$/);
  });
});

describe('로그인 · 새 계정 시트', () => {
  const open = () => {
    render(<AccountSheet account={account.getSnapshot()} onClose={vi.fn()} />);
  };
  const title = () => screen.getByRole('dialog').getAttribute('aria-label');
  const tab = (name: string) =>
    within(screen.getByRole('group', { name: '로그인 방법' })).getByRole('button', { name });
  const type = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const described = (label: string): string => {
    const id = screen.getByLabelText(label).getAttribute('aria-describedby') ?? '';
    return document.getElementById(id)?.textContent ?? '';
  };

  it('제목이 고른 탭을 따라가고, 비밀번호 다시 정하기에서는 로그인으로 돌아온다', () => {
    open();
    expect(title()).toBe('로그인');
    fireEvent.click(tab('새 계정'));
    expect(title()).toBe('새 계정');
    expect(screen.getByRole('heading', { name: '새 계정' })).toBeTruthy();
    fireEvent.click(tab('로그인'));
    expect(title()).toBe('로그인');
    click('비밀번호를 잊으셨나요?');
    expect(title()).toBe('비밀번호 다시 정하기');
    click('로그인으로 돌아가기');
    expect(title()).toBe('로그인');
    expect(tab('로그인').getAttribute('aria-pressed')).toBe('true');
  });

  it("가입 직후의 복구 코드 화면은 제목이 '새 계정'이다", async () => {
    vi.spyOn(account, 'signUp').mockResolvedValue('CODE');
    open();
    fireEvent.click(tab('새 계정'));
    type('아이디', 'jiyoung');
    type('비밀번호', 'correct horse');
    type('비밀번호 확인', 'correct horse');
    click('새 계정 만들기');
    await screen.findByRole('region', { name: '복구 코드' });
    expect(title()).toBe('새 계정');
  });

  it('비밀번호를 다시 정한 뒤에는 로그인 탭으로 온다', async () => {
    vi.spyOn(account, 'recover').mockResolvedValue('CODE');
    open();
    click('비밀번호를 잊으셨나요?');
    expect(described('새 비밀번호')).toContain('8자 이상');
    expect(screen.getByLabelText('새 비밀번호').getAttribute('placeholder')).toBe('8자 이상');
    type('아이디', 'jiyoung');
    type('복구 코드', '0'.repeat(26));
    type('새 비밀번호', 'correct horse');
    type('새 비밀번호 확인', 'correct horse');
    click('비밀번호 다시 정하기');
    await screen.findByRole('region', { name: '복구 코드' });
    type('저장한 코드의 마지막 4글자', 'code');
    click('완료');
    expect(title()).toBe('로그인');
    expect(tab('로그인').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByLabelText<HTMLInputElement>('아이디').value).toBe('jiyoung');
  });

  it('새 비밀번호의 조건은 칸의 설명으로 이어지고 로그인 칸에는 없다', () => {
    open();
    expect(screen.getByLabelText('비밀번호').getAttribute('aria-describedby')).toBeNull();
    fireEvent.click(tab('새 계정'));
    expect(described('비밀번호')).toBe(
      '8자 이상으로 정해 주세요. 아이디와 같거나 너무 흔한 비밀번호는 쓸 수 없어요.',
    );
    expect(screen.getByLabelText('비밀번호').getAttribute('placeholder')).toBe('8자 이상');
  });

  it('쓸 수 없는 글자는 기존 결과 자리에서 바로 알리고, 짧은 것은 알리지 않는다', () => {
    open();
    type('아이디', 'my_name');
    expect(screen.queryByRole('status')).toBeNull();
    fireEvent.click(tab('새 계정'));
    const status = () => screen.getByRole('status').textContent;
    expect(status()).toContain('밑줄(_)');
    type('아이디', '1abc');
    expect(status()).toContain('첫 글자');
    type('아이디', '지영');
    expect(status()).toBe('영문 소문자와 숫자만 쓸 수 있어요.');
    for (const value of ['', 'a', 'ab', 'JiYoung', 'jiyoung ']) {
      type('아이디', value);
      expect(status(), value).toBe('');
    }
    expect(screen.queryByRole('alert')).toBeNull();
    expect(newUsernameTypingProblem('_1')).toContain('밑줄');
  });
});
