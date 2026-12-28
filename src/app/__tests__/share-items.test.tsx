// @vitest-environment jsdom
/** 방과 빠른 정산의 '지출 항목 넣기' 카드 토글을 글과 표(이미지)가 따르는지, 방 복사의 인원 안내. */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoomView } from '../../lib/api-types';
import { ApiError } from '../../lib/api';
import { loadRoomDefaults, PLAIN_DEFAULTS, saveRoomDefaults } from '../../lib/room-defaults';
import type { ShareCardData } from '../../lib/share-card';
import { token } from '../../lib/__tests__/memory';
import { HOST, sampleView } from '../../lib/__tests__/view-fixture';
import { QuickPage } from '../pages/QuickPage';
import { RoomDefaultsSheet } from '../pages/RoomDefaultsSheet';
import type { RoomSession } from '../pages/room/session';
import { SettingsSheet } from '../pages/room/SettingsSheet';
import { SettlementTab } from '../pages/room/SettlementTab';
import { writeMessage } from '../pages/room/useRoom';
import { account, api, storage } from '../services';
import { useQuickStore } from '../stores/useQuickStore';

const { drawn } = vi.hoisted(() => ({ drawn: [] as ShareCardData[] }));
vi.mock('../share-image', () => ({
  canShareFile: () => false,
  renderShareImage: (data: ShareCardData) => {
    drawn.push(data);
    return Promise.resolve(new Blob(['png']));
  },
}));

beforeEach(() => {
  drawn.length = 0;
  URL.createObjectURL = () => 'blob:preview';
  URL.revokeObjectURL = () => {};
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useQuickStore.getState().reset();
  window.localStorage.clear();
});

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const session = (view: RoomView = sampleView()): RoomSession => ({
  roomId: view.room.room_id,
  view,
  keys: { hostKey: 'h', inviteKey: 'i' },
  isHost: true,
  handingOver: false,
  me: HOST,
  keepMe: vi.fn(),
  refresh: vi.fn(() => Promise.resolve(view)),
  reload: vi.fn(),
});

const outer = () => screen.getByRole('switch', { name: /^지출 항목 넣기/ });
const checked = (element: HTMLElement) => element.getAttribute('aria-checked') === 'true';

/** 열린 시트에는 토글이 하나도 없어야 한다. */
const sheetSwitches = () => within(screen.getByRole('dialog')).queryAllByRole('switch');
/** 표를 열어 미리보기에 지출 내역이 on 대로 그려졌는지 본다. */
async function openExpecting(on: boolean): Promise<void> {
  drawn.length = 0;
  click('표(이미지) 공유');
  expect(sheetSwitches()).toEqual([]);
  await screen.findByRole('img', { name: '정산표 이미지 미리보기' });
  expect(drawn.at(-1)?.items.length !== 0).toBe(on);
}
async function closeSheet(): Promise<void> {
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '닫기' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
}

describe('방 정산 현황의 표(이미지)', () => {
  const open = () =>
    render(
      <SettlementTab
        session={session()}
        onSend={vi.fn()}
        onPickName={vi.fn()}
        onRecord={vi.fn()}
      />,
    );

  it.each([true, false])('기본 설정이 %s 면 카드 토글과 표가 함께 따른다', async (on) => {
    saveRoomDefaults(storage, { ...PLAIN_DEFAULTS, includeItems: on });
    open();
    expect(checked(outer())).toBe(on);
    await openExpecting(on);
  });

  it('카드 토글을 바꾸면 다음에 여는 표가 따르고, 기본 설정은 바꾸지 않는다', async () => {
    open();
    expect(outer().textContent).toContain('단톡방 글과 표(이미지)에 지출 목록을 함께 적어요.');
    fireEvent.click(outer());
    await openExpecting(false);
    await closeSheet();
    fireEvent.click(outer());
    await openExpecting(true);
    expect(loadRoomDefaults(storage).includeItems).toBe(true);
  });
});

describe('빠른 정산의 지출 항목 넣기', () => {
  const open = () => {
    render(
      <MemoryRouter>
        <QuickPage />
      </MemoryRouter>,
    );
    click('바로 시작');
    fireEvent.change(screen.getByRole('textbox', { name: '금액' }), { target: { value: '10000' } });
    click('지출 추가');
  };
  /** 단톡방 메시지에 지출 내역이 on 대로 든 채 열리는지 보고 닫는다. */
  const messageExpecting = async (on: boolean): Promise<void> => {
    click('단톡방 메시지 만들기');
    expect(sheetSwitches()).toEqual([]);
    const text = screen.getByRole<HTMLTextAreaElement>('textbox', { name: '보낼 메시지' }).value;
    expect(text).toContain('총 지출 10,000원');
    expect(text.includes('■ 지출 내역')).toBe(on);
    await closeSheet();
  };
  const bothExpect = async (on: boolean): Promise<void> => {
    await messageExpecting(on);
    await openExpecting(on);
    await closeSheet();
  };

  it.each([true, false])('기본 설정이 %s 면 카드 토글과 글·표가 함께 따른다', async (on) => {
    saveRoomDefaults(storage, { ...PLAIN_DEFAULTS, includeItems: on });
    open();
    expect(checked(outer())).toBe(on);
    await bothExpect(on);
  });

  it('카드 토글을 바꾸면 다음에 여는 글과 표가 따르고, 기본 설정은 바꾸지 않는다', async () => {
    open();
    expect(outer().textContent).toContain('단톡방 글과 표(이미지)에 지출 목록을 함께 적어요.');
    fireEvent.click(outer());
    await bothExpect(false);
    fireEvent.click(outer());
    await bothExpect(true);
    expect(loadRoomDefaults(storage).includeItems).toBe(true);
  });

  it('화면을 연 뒤에 기본 설정이 바뀌면 카드 토글도 따른다', async () => {
    open();
    expect(checked(outer())).toBe(true);
    account.changeRoomDefaults({ includeItems: false });
    await waitFor(() => expect(checked(outer())).toBe(false));
    await bothExpect(false);
  });
});

it('새 방 기본 설정은 표에도 적용된다고 알린다', () => {
  render(<RoomDefaultsSheet onClose={vi.fn()} />);
  expect(outer().textContent).toContain(
    '단체 메시지와 정산표 이미지에 지출 내역을 기본으로 넣어요.',
  );
});

describe('새 방으로 복사: 최대 인원', () => {
  const NOTICE = /이전 참여자까지 합쳐 50명을 넘어 지출과 함께 복사할 수 없어요/;
  /** 지금 참여자 50명과, 저녁 지출에 남은 삭제된 참여자 1명. */
  const crowded = (): RoomView => {
    const view = sampleView();
    const past = view.members[2]!;
    const extra = Array.from({ length: 48 }, (_, index) => ({
      ...past,
      member_id: token(`p${index}`),
      name: `사람${index}`,
    }));
    return {
      ...view,
      members: [...view.members.slice(0, 2), { ...past, deleted_at: 1 }, ...extra],
    };
  };
  const open = (view: RoomView) =>
    render(
      <MemoryRouter>
        <SettingsSheet
          session={session(view)}
          onClose={vi.fn()}
          onPickName={vi.fn()}
          onImport={vi.fn()}
        />
      </MemoryRouter>,
    );
  const include = () => screen.getByRole('switch', { name: /^지출 내역도 함께 복사/ });
  const button = () => screen.getByRole<HTMLButtonElement>('button', { name: '새 방으로 복사' });

  it('지출을 함께 고르면 이유를 알리고 요청을 보내지 않는다. 끄면 복사할 수 있다', async () => {
    const create = vi.spyOn(api, 'createRoom').mockReturnValue(new Promise(() => {}));
    open(crowded());
    expect(button().disabled).toBe(false);
    fireEvent.click(include());
    expect(screen.getByText(NOTICE).textContent).toContain(
      '지출 내역 복사를 끄면 지금 참여자만 복사할 수 있어요.',
    );
    expect(button().disabled).toBe(true);
    fireEvent.click(button());
    expect(create).not.toHaveBeenCalled();

    fireEvent.click(include());
    expect(screen.queryByText(NOTICE)).toBeNull();
    fireEvent.click(button());
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]?.[2].members).toHaveLength(50);
  });

  it('50명 이하면 안내가 없다', () => {
    open(sampleView());
    fireEvent.click(include());
    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(button().disabled).toBe(false);
  });
});

it('삭제된 참여자의 잔액 때문에 거부되면 서버의 안내를 그대로 보여 준다', () => {
  const message = '이미 삭제된 참여자의 잔액이 생겨 바꿀 수 없어요.';
  expect(writeMessage(new ApiError(409, 'DELETED_MEMBER_BALANCE_NONZERO', message))).toBe(message);
});
