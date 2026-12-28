// @vitest-environment jsdom
/** 전달 메시지 시트: 미리보기·수정·복사·공유. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoomView, TransferSheetView } from '../../lib/api-types';
import { buildGroupMessage, buildPersonalMessage } from '../../lib/messages';
import {
  AMY,
  BOB,
  FAKE_ACCOUNT,
  HOST,
  PAY_INFO,
  sampleView,
} from '../../lib/__tests__/view-fixture';
import { QuickPage } from '../pages/QuickPage';
import type { RoomSession } from '../pages/room/session';
import { SettlementTab } from '../pages/room/SettlementTab';
import { api } from '../services';
import { useQuickStore } from '../stores/useQuickStore';

let writeText: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>;

const stubShare = (share: ((data: ShareData) => Promise<void>) | undefined): void => {
  Object.defineProperty(navigator, 'share', { configurable: true, value: share });
};

beforeEach(() => {
  writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  stubShare(undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useQuickStore.getState().reset();
  window.localStorage.clear();
});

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
const tab = (current: RoomSession = session()) => (
  <SettlementTab session={current} onSend={vi.fn()} onPickName={vi.fn()} onRecord={vi.fn()} />
);

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const dialog = () => screen.getByRole('dialog');
const inSheet = (name: string | RegExp) =>
  within(dialog()).queryByRole<HTMLButtonElement>('button', { name });
const box = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: '보낼 메시지' });
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const copyButton = () => inSheet(/^복사$/)!;
const openGroup = () => click('단톡방 메시지 만들기');
const openPersonal = (name: string) => click(`${name} 개인 메시지 만들기`);

const group = (view: RoomView = sampleView()) =>
  buildGroupMessage(view, { includeItems: true, payInfo: null });
const personal = (id: string) => buildPersonalMessage(sampleView(), id, { payInfo: null });

async function copied(): Promise<string> {
  writeText.mockClear();
  fireEvent.click(copyButton());
  await waitFor(() => expect(writeText).toHaveBeenCalled());
  return writeText.mock.calls[0]![0];
}

describe('시트 열기', () => {
  it('누르면 바로 복사하지 않고 단톡방 글을 미리 보여 준다', () => {
    render(tab());
    openGroup();
    expect(dialog().getAttribute('aria-label')).toBe('단톡방 메시지');
    expect(box().value).toBe(group());
    expect(writeText).not.toHaveBeenCalled();
    // 단톡방 글에는 받는 사람 고르기가 없다.
    expect(within(dialog()).queryByRole('group', { name: '받는 사람' })).toBeNull();
    expect(inSheet('원래대로')).toBeNull();
  });

  it('개인 글은 제목에 받는 사람을 적고 그 사람의 글을 보여 준다', () => {
    render(tab());
    openPersonal('민수');
    expect(dialog().getAttribute('aria-label')).toBe('민수에게 보낼 메시지');
    expect(box().value).toBe(personal(AMY));
  });

  it('지출 항목 넣기를 끄면 목록 없는 글로 연다', () => {
    render(tab());
    fireEvent.click(screen.getByRole('switch', { name: /^지출 항목 넣기/ }));
    openGroup();
    expect(box().value).not.toContain('■ 지출 내역');
  });
});

describe('고치고 복사하기', () => {
  it('고친 글이 클립보드에 들어가고, 글이 달라지면 완료 표시를 지운다', async () => {
    render(tab());
    openGroup();
    const edited = `다들 고생했어!\n${group()}`;
    type(edited);
    expect(await copied()).toBe(edited);
    await screen.findByText('복사했어요.');
    type(`${edited}!`);
    expect(screen.queryByText('복사했어요.')).toBeNull();
  });

  it('원래대로를 누르면 지금 설정의 원본으로 되돌린다', () => {
    render(tab());
    openGroup();
    type('안녕');
    fireEvent.click(inSheet('원래대로')!);
    expect(box().value).toBe(group());
    expect(inSheet('원래대로')).toBeNull();
    // 손으로 원본과 똑같이 되돌려도 버튼은 없다.
    type('안녕');
    type(group());
    expect(inSheet('원래대로')).toBeNull();
  });

  it('비었거나 공백만 있으면 복사와 공유를 막는다', () => {
    stubShare(() => Promise.resolve());
    render(tab());
    openGroup();
    for (const blank of ['', '  \n ']) {
      type(blank);
      expect(box().value).toBe(blank);
      expect(copyButton().disabled).toBe(true);
      expect(inSheet('공유')!.disabled).toBe(true);
    }
    type('a');
    expect(copyButton().disabled).toBe(false);
  });

  it('복사에 실패하면 글칸에서 직접 복사하라고 알린다', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    document.execCommand = () => false;
    render(tab());
    openGroup();
    fireEvent.click(copyButton());
    await screen.findByText('복사하지 못했어요. 위 글을 길게 눌러 복사하세요.');
    expect(box().value).toBe(group());
  });

  it('닫으면 고친 글을 버린다', async () => {
    render(tab());
    openGroup();
    type('안녕');
    click('닫기');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    openGroup();
    expect(box().value).toBe(group());
  });

  it('고치는 동안 방 내용이 바뀌면 고친 글을 두고 알려 준다', () => {
    const { rerender } = render(tab());
    openGroup();
    type('안녕');
    const view = sampleView();
    const renamed: RoomView = { ...view, room: { ...view.room, title: '부산 여행' } };
    rerender(tab(session(renamed)));
    expect(box().value).toBe('안녕');
    expect(screen.getByText(/고치는 동안 정산 내용이 바뀌었어요/)).toBeTruthy();
    fireEvent.click(inSheet('원래대로')!);
    expect(box().value).toBe(group(renamed));
    expect(screen.queryByText(/고치는 동안 정산 내용이 바뀌었어요/)).toBeNull();
  });
});

describe('받는 사람 바꾸기', () => {
  const chips = () => within(dialog()).getByRole('group', { name: '받는 사람' });
  const chip = (name: string) => within(chips()).getByRole('button', { name });

  it('시트를 닫지 않고 바꾸며, 고친 글은 사람마다 남는다', async () => {
    render(tab());
    openPersonal('민수');
    expect(chip('민수').getAttribute('aria-pressed')).toBe('true');
    type('민수야 확인 부탁해');

    fireEvent.click(chip('수진'));
    expect(dialog().getAttribute('aria-label')).toBe('수진에게 보낼 메시지');
    expect(chip('수진').getAttribute('aria-pressed')).toBe('true');
    expect(box().value).toBe(personal(BOB));
    expect(inSheet('원래대로')).toBeNull();
    expect(await copied()).toBe(personal(BOB));

    fireEvent.click(chip('민수'));
    expect(box().value).toBe('민수야 확인 부탁해');
    fireEvent.click(inSheet('원래대로')!);
    expect(box().value).toBe(personal(AMY));
  });

  it('참여자는 내 글만 만들 수 있고 바꿀 사람이 없다', () => {
    render(tab(session(sampleView(), { isHost: false, me: AMY })));
    expect(screen.getAllByRole('button', { name: /개인 메시지 만들기$/ })).toHaveLength(1);
    openPersonal('민수');
    expect(box().value).toBe(personal(AMY));
    expect(within(dialog()).queryByRole('group', { name: '받는 사람' })).toBeNull();
  });
});

describe('공유 버튼', () => {
  it('지원하지 않는 브라우저에는 없다', () => {
    render(tab());
    openGroup();
    expect(inSheet('공유')).toBeNull();
    expect(copyButton()).toBeTruthy();
  });

  it('고친 글을 공유하고, 취소는 조용히 넘긴다', async () => {
    const share = vi
      .fn<(data: ShareData) => Promise<void>>()
      .mockRejectedValue(new DOMException('cancelled', 'AbortError'));
    stubShare(share);
    render(tab());
    openGroup();
    type('안녕');
    await act(async () => void fireEvent.click(inSheet('공유')!));
    expect(share).toHaveBeenCalledWith({ text: '안녕' });
    expect(screen.queryByText(/공유하지 못했어요/)).toBeNull();
    expect(writeText).not.toHaveBeenCalled();

    share.mockRejectedValue(new DOMException('no', 'NotAllowedError'));
    await act(async () => void fireEvent.click(inSheet('공유')!));
    expect(screen.getByText('공유하지 못했어요. 복사해서 보내 주세요.')).toBeTruthy();
  });
});

describe('계좌를 넣은 글', () => {
  const sheetReply = (): TransferSheetView => {
    const view = sampleView();
    return {
      ...PAY_INFO,
      room_id: view.room.room_id,
      revision: view.room.revision,
      basis: 'live',
      transfers: view.settlement.transfers,
    };
  };
  const toggle = () =>
    fireEvent.click(screen.getByRole('switch', { name: /^계좌번호 · 카카오페이 링크 넣기/ }));

  it('받는 동안에는 빠진 글을 보여 주지 않고 복사·공유를 막는다', async () => {
    stubShare(() => Promise.resolve());
    let resolve: (value: TransferSheetView) => void = () => {};
    vi.spyOn(api, 'getTransferSheet').mockReturnValue(
      new Promise<TransferSheetView>((done) => (resolve = done)),
    );
    render(tab());
    toggle();
    openGroup();
    expect(within(dialog()).getByText('계좌 정보를 불러오는 중…')).toBeTruthy();
    expect(box().value).toBe('');
    expect(box().readOnly).toBe(true);
    expect(copyButton().disabled).toBe(true);
    expect(inSheet('공유')!.disabled).toBe(true);
    expect(inSheet('원래대로')).toBeNull();

    await act(async () => resolve(sheetReply()));
    expect(box().value).toContain(FAKE_ACCOUNT);
    expect(box().readOnly).toBe(false);
    expect(copyButton().disabled).toBe(false);
    expect(inSheet('공유')!.disabled).toBe(false);
  });

  it('받지 못하면 시트에서 다시 불러온다', async () => {
    const load = vi.spyOn(api, 'getTransferSheet').mockRejectedValueOnce(new Error('offline'));
    load.mockResolvedValue(sheetReply());
    render(tab());
    toggle();
    openPersonal('민수');
    const retry = await within(dialog()).findByRole('button', { name: '다시 불러오기' });
    expect(copyButton().disabled).toBe(true);
    fireEvent.click(retry);
    await waitFor(() => expect(box().value).toContain(FAKE_ACCOUNT));
    expect(copyButton().disabled).toBe(false);
  });
});

it('빠른 정산도 같은 시트에서 고쳐 복사한다', async () => {
  render(
    <MemoryRouter>
      <QuickPage />
    </MemoryRouter>,
  );
  click('바로 시작');
  fireEvent.change(screen.getByRole('textbox', { name: '금액' }), { target: { value: '10000' } });
  click('지출 추가');
  openGroup();
  expect(dialog().getAttribute('aria-label')).toBe('단톡방 메시지');
  expect(box().value).toContain('■ 보낼 돈');
  const edited = `잘 먹었어!\n${box().value}`;
  type(edited);
  expect(await copied()).toBe(edited);
});
