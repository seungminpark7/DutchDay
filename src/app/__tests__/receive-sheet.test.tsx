// @vitest-environment jsdom
/** 총무가 자기가 받을 돈을 볼 때의 송금 시트: 바로 확인 완료, 내 계좌 등록, 이중 기록 안내. */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api';
import type { RoomView, TransferSheetView } from '../../lib/api-types';
import { AMY, BOB, FAKE_ACCOUNT, HOST, KAKAO, sampleView } from '../../lib/__tests__/view-fixture';
import type { RoomSession } from '../pages/room/session';
import { TransferSheet } from '../pages/room/TransferSheet';
import { api, savedAccounts } from '../services';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
  savedAccounts.reset();
});

type Pay = Pick<TransferSheetView, 'accounts' | 'kakaopay'>;
const ACCOUNT: Pay['accounts'][number] = {
  member_id: HOST,
  bank_name: '국민',
  account_no: FAKE_ACCOUNT,
  account_holder: '김지영',
  account_updated_at: null,
};
const WITH_ACCOUNT: Pay = { accounts: [ACCOUNT], kakaopay: [] };
const NOTHING: Pay = { accounts: [], kakaopay: [] };
const KAKAO_ONLY: Pay = {
  accounts: [],
  kakaopay: [{ member_id: HOST, link: KAKAO, updated_at: null }],
};

const button = (name: string) => screen.getByRole('button', { name });
const query = (name: string) => screen.queryByRole('button', { name });
const click = (name: string) => fireEvent.click(button(name));

interface Options {
  me?: string;
  isHost?: boolean;
  from?: string;
  to?: string;
  /** 이미 확인 대기로 올라온 금액. */
  pending?: number;
}

/** 서버 대신 pay 를 돌려준다. 계좌를 등록하면 방의 revision 과 pay 가 함께 바뀐다. */
async function open(
  pay: Pay,
  { me = HOST, isHost = true, from = AMY, to = HOST, pending = 0 }: Options = {},
) {
  const first = sampleView();
  const [line, ...rest] = first.settlement.transfers;
  first.settlement = {
    ...first.settlement,
    transfers: [
      { ...line!, pending_krw: pending, remaining_krw: line!.amount_krw - pending },
      ...rest,
    ],
  };
  const server = { pay, view: first };
  const load = vi.spyOn(api, 'getTransferSheet').mockImplementation(() =>
    Promise.resolve({
      ...server.pay,
      room_id: server.view.room.room_id,
      revision: server.view.room.revision,
      basis: 'live',
      transfers: server.view.settlement.transfers,
    }),
  );
  const create = vi
    .spyOn(api, 'createTransfer')
    .mockResolvedValue({ revision: 4 } as Awaited<ReturnType<typeof api.createTransfer>>);
  const onClose = vi.fn();
  const onNotice = vi.fn();
  function Room() {
    const [view, setView] = useState<RoomView>(first);
    const session: RoomSession = {
      roomId: view.room.room_id,
      view,
      keys: { inviteKey: 'i', ...(isHost && { hostKey: 'h' }) },
      isHost,
      handingOver: false,
      me,
      keepMe: vi.fn(),
      refresh: () => {
        setView(server.view);
        return Promise.resolve(server.view);
      },
      reload: vi.fn(),
    };
    return (
      <TransferSheet session={session} from={from} to={to} onClose={onClose} onNotice={onNotice} />
    );
  }
  render(<Room />);
  await screen.findByRole('button', { name: /^(받았어요|송금했어요)$/ });
  return { server, load, create, onClose, onNotice };
}

describe('총무가 받을 돈', () => {
  it("'받았어요'는 확인 완료로 바로 기록하고, 말은 받는 사람에게 맞춘다", async () => {
    const { create, onClose, onNotice } = await open(WITH_ACCOUNT);
    expect(query('송금했어요')).toBeNull();
    click('받았어요');
    const ask = screen.getByRole('alertdialog', { name: '받았나요?' });
    expect(ask.textContent).toContain('민수 님에게 받을 남은 금액 14,500원');
    expect(ask.textContent).toContain('나눠 받았으면 받은 만큼만 적어 주세요.');
    expect(ask.textContent).not.toMatch(/보냈|보낸|보낼/);

    const amount = within(ask).getByRole('textbox', { name: '받은 금액' });
    fireEvent.change(amount, { target: { value: '' } });
    expect(within(ask).getByRole('alert').textContent).toBe('받은 금액을 적어 주세요.');
    fireEvent.change(amount, { target: { value: '4000' } });
    click('네, 받았어요');
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]?.[3]).toMatchObject({
      from_member_id: AMY,
      to_member_id: HOST,
      amount_krw: 4000,
      transfer_type: 'settlement',
      status: 'confirmed',
    });
    expect(onNotice).toHaveBeenCalledWith('받은 돈을 기록했어요. 정산에 바로 반영돼요.');
  });

  it('그사이 방이 바뀌었으면 기록하지 않고 받는 말로 다시 묻는다', async () => {
    const { create, onClose } = await open(WITH_ACCOUNT);
    create.mockRejectedValueOnce(new ApiError(409, 'REVISION_CONFLICT', 'x'));
    click('받았어요');
    click('네, 받았어요');
    expect((await screen.findByRole('alert')).textContent).toContain('방 내용이 바뀌었어요');
    expect(screen.getByRole('alertdialog', { name: '받았나요?' })).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('보내는 사람의 버튼과 안내는 숨기고 QR·계좌·금액 복사는 남긴다', async () => {
    await open({ ...WITH_ACCOUNT, kakaopay: KAKAO_ONLY.kakaopay });
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.queryByText('보내기 전 이름을 확인해 주세요.')).toBeNull();
    expect(screen.queryByText(/카카오페이에서 붙여넣어/)).toBeNull();
    expect(query('송금 · 복사')).toBeNull();
    expect(button('계좌 · 복사').getAttribute('aria-pressed')).toBe('true');
    expect(button('계좌번호 복사')).toBeTruthy();
    expect(query('내 계좌 등록하기')).toBeNull();
    click('QR 보여주기');
    expect(screen.getByRole('img', { name: '토스 송금 QR 코드' })).toBeTruthy();
  });

  it('방금 등록·변경한 내 계좌와 카카오페이는 받는 본인에게 경고하지 않는다', async () => {
    await open({
      ...WITH_ACCOUNT,
      accounts: [{ ...ACCOUNT, account_updated_at: Date.now() }],
      kakaopay: KAKAO_ONLY.kakaopay.map((item) => ({ ...item, updated_at: Date.now() })),
    });
    expect(screen.queryByRole('alert')).toBeNull();
    click('QR 보여주기');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/등록·변경된/)).toBeNull();
  });

  it('카카오페이만 있으면 QR 을 먼저 보이고 계좌 등록은 보조로 안내한다', async () => {
    await open(KAKAO_ONLY);
    expect(screen.getByRole('img', { name: '카카오페이 송금 QR 코드' })).toBeTruthy();
    expect(screen.queryByText(/내 계좌가 아직 없어요/)).toBeNull();
    expect(screen.getByText('계좌도 등록하면 계좌이체로도 받을 수 있어요.')).toBeTruthy();
    expect(button('내 계좌 등록하기')).toBeTruthy();
  });

  it('계좌가 없으면 송금 시트 위에서 등록하고, 저장하면 새 계좌를 보여 준다', async () => {
    const { server, load } = await open(NOTHING);
    expect(screen.getByText(/^내 계좌가 아직 없어요/)).toBeTruthy();
    expect(screen.queryByText(/총무에게 등록을 부탁/)).toBeNull();
    const patch = vi.spyOn(api, 'patchMember').mockImplementation(() => {
      const { view } = server;
      server.pay = WITH_ACCOUNT;
      server.view = {
        ...view,
        room: { ...view.room, revision: view.room.revision + 1 },
        members: view.members.map((member) =>
          member.member_id === HOST ? { ...member, version: 2 } : member,
        ),
      };
      return Promise.resolve({ revision: 4 } as Awaited<ReturnType<typeof api.patchMember>>);
    });

    click('내 계좌 등록하기');
    const form = screen.getByRole('dialog', { name: '내 계좌 등록' });
    // 송금 시트는 그대로 아래에 있다.
    expect(screen.getByRole('dialog', { name: '민수 → 지영' })).toBeTruthy();
    fireEvent.change(within(form).getByLabelText('은행'), { target: { value: '국민' } });
    fireEvent.change(within(form).getByLabelText('계좌번호'), { target: { value: FAKE_ACCOUNT } });
    fireEvent.change(within(form).getByLabelText('예금주'), { target: { value: '김지영' } });
    expect(JSON.stringify({ ...window.localStorage })).not.toContain(FAKE_ACCOUNT);
    fireEvent.click(within(form).getByRole('button', { name: '계좌 저장' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: '내 계좌 등록' })).toBeNull());
    expect(patch.mock.calls[0]?.[1]).toBe(HOST);
    expect(await screen.findByText(`국민 ${FAKE_ACCOUNT}`)).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(2);
    expect(query('내 계좌 등록하기')).toBeNull();
    expect(button('받았어요')).toBeTruthy();
    expect(JSON.stringify({ ...window.localStorage })).not.toContain(FAKE_ACCOUNT);
  });

  it("이미 확인 대기로 올라온 돈이 있으면 새로 적지 말고 '받음 확인'을 누르라고 한다", async () => {
    await open(WITH_ACCOUNT, { pending: 4500 });
    const note = /이미 4,500원이 확인 대기 중이에요\. 같은 돈이면 여기서 새로 기록하지 말고/;
    const shown = () =>
      screen.getAllByText((_text, node) => node?.tagName === 'P' && note.test(node.textContent));
    expect(shown()).toHaveLength(1);
    expect(shown()[0]?.textContent).toContain("'받음 확인'을 눌러 주세요");
    click('받았어요');
    expect(shown()).toHaveLength(1);
    // 남은 만큼만 적을 수 있다.
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: '받은 금액' }).value).toBe(
      '10,000',
    );
  });
});

describe('보내는 사람의 흐름은 그대로다', () => {
  it.each<[string, Options]>([
    ['보내는 참여자', { me: AMY, isHost: false }],
    ['보내는 사람이 나인 총무', { me: AMY }],
    ['다른 사람의 송금을 적는 총무', { me: BOB }],
  ])('%s: 확인 대기로 기록한다', async (_who, options) => {
    const { create, onNotice } = await open(WITH_ACCOUNT, options);
    expect(screen.getByRole('link', { name: '토스로 송금' })).toBeTruthy();
    expect(screen.getByText('보내기 전 이름을 확인해 주세요.')).toBeTruthy();
    expect(button('송금 · 복사')).toBeTruthy();
    click('송금했어요');
    expect(screen.getByRole('alertdialog', { name: '보냈나요?' })).toBeTruthy();
    click('네, 보냈어요');
    await waitFor(() => expect(onNotice).toHaveBeenCalled());
    expect(create.mock.calls[0]?.[3]).not.toHaveProperty('status');
    expect(onNotice).toHaveBeenCalledWith('송금을 기록했어요. 총무가 확인하면 완료돼요.');
  });

  it('받는 사람의 계좌가 없으면 총무에게 부탁하라고 하고 등록 버튼은 없다', async () => {
    await open(NOTHING, { me: AMY, isHost: false });
    expect(screen.getByText(/지영 님의 계좌가 아직 없어요/)).toBeTruthy();
    expect(query('내 계좌 등록하기')).toBeNull();
  });
});
