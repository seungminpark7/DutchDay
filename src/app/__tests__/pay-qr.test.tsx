// @vitest-environment jsdom
/** 송금 QR: 받는 사람에게 있는 수단(토스·카카오페이)에 따라 보여 주고 바꾼다. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TransferSheetView } from '../../lib/api-types';
import { tossUrl } from '../../lib/banks';
import { qrImage } from '../../lib/qr';
import { putAccount } from '../../lib/saved-account';
import { AMY, FAKE_ACCOUNT, HOST, KAKAO, sampleView } from '../../lib/__tests__/view-fixture';
import { QuickPage } from '../pages/QuickPage';
import type { RoomSession } from '../pages/room/session';
import { TransferSheet } from '../pages/room/TransferSheet';
import { api, savedAccounts } from '../services';
import { useQuickStore } from '../stores/useQuickStore';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useQuickStore.getState().reset();
  window.localStorage.clear();
  savedAccounts.reset();
});

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const query = (name: string) => screen.queryByRole('button', { name });
const tabs = () => screen.queryByRole('group', { name: 'QR 종류' });
const code = (name: '토스' | '카카오페이') =>
  screen.queryByRole<HTMLImageElement>('img', { name: `${name} 송금 QR 코드` });
const GUIDE = '카메라로 찍고 금액을 입력해 주세요.';

const account = (bank = '국민'): TransferSheetView['accounts'][number] => ({
  member_id: HOST,
  bank_name: bank,
  account_no: FAKE_ACCOUNT,
  account_holder: '김지영',
  account_updated_at: null,
});
const kakao = (link = KAKAO, updatedAt: number | null = null) => ({
  member_id: HOST,
  link,
  updated_at: updatedAt,
});

/** 민수가 지영(총무)에게 보내는 송금 시트를 연다. 기본은 받을 총무의 화면이고, guest 면 보내는 민수다. */
const open = async (
  pay: Pick<TransferSheetView, 'accounts' | 'kakaopay'>,
  { guest = false } = {},
) => {
  const view = sampleView();
  vi.spyOn(api, 'getTransferSheet').mockResolvedValue({
    ...pay,
    room_id: view.room.room_id,
    revision: view.room.revision,
    basis: 'live',
    transfers: view.settlement.transfers,
  });
  const session: RoomSession = {
    roomId: view.room.room_id,
    view,
    keys: { inviteKey: 'i', ...(!guest && { hostKey: 'h' }) },
    isHost: !guest,
    handingOver: false,
    me: guest ? AMY : HOST,
    keepMe: vi.fn(),
    refresh: vi.fn(() => Promise.resolve(view)),
    reload: vi.fn(),
  };
  render(
    <TransferSheet session={session} from={AMY} to={HOST} onClose={vi.fn()} onNotice={vi.fn()} />,
  );
  await screen.findByRole('button', { name: guest ? '송금했어요' : '받았어요' });
  const amount = view.settlement.transfers[0]!.remaining_krw;
  return { amount, toss: tossUrl('국민', FAKE_ACCOUNT, amount)! };
};

describe('송금 시트의 QR', () => {
  it('계좌와 카카오페이가 모두 있으면 토스로 열고 눌러서 바꾼다', async () => {
    const { amount, toss } = await open({ accounts: [account()], kakaopay: [kakao()] });
    click('QR 보여주기');
    expect(code('토스')?.src).toBe(qrImage(toss).url);
    expect(code('카카오페이')).toBeNull();
    expect(tabs()).toBeTruthy();

    click('카카오페이');
    expect(code('카카오페이')?.src).toBe(qrImage(KAKAO).url);
    expect(code('토스')).toBeNull();
    expect(screen.getByText(GUIDE)).toBeTruthy();
    expect(code('카카오페이')?.parentElement?.textContent).toContain(
      `${amount.toLocaleString('ko-KR')}원`,
    );
    // 카카오페이 QR 에는 계좌의 은행·예금주를 적지 않는다.
    expect(screen.queryByText(/예금주/)).toBeNull();

    click('토스');
    expect(code('토스')).toBeTruthy();
    expect(screen.getByText('국민 · 예금주 김지영')).toBeTruthy();
    expect(screen.queryByText(GUIDE)).toBeNull();
  });

  it('계좌만 있으면 탭 없이 토스 QR 만 보인다', async () => {
    const { toss } = await open({ accounts: [account()], kakaopay: [] });
    click('QR 보여주기');
    expect(code('토스')?.src).toBe(qrImage(toss).url);
    expect(tabs()).toBeNull();
    expect(query('카카오페이')).toBeNull();
  });

  it.each([
    ['받을 총무', false],
    ['보내는 사람', true],
  ])('카카오페이 링크만 있어도 QR 을 띄운다: %s', async (_who, guest) => {
    await open({ accounts: [], kakaopay: [kakao()] }, { guest });
    click('QR 보여주기');
    expect(code('카카오페이')?.src).toBe(qrImage(KAKAO).url);
    expect(code('토스')).toBeNull();
    expect(tabs()).toBeNull();
    expect(screen.getByText(GUIDE)).toBeTruthy();
  });

  it('토스가 모르는 은행이면 카카오페이 QR 만 보인다', async () => {
    await open({ accounts: [account('어떤은행')], kakaopay: [kakao()] });
    click('QR 보여주기');
    expect(code('카카오페이')).toBeTruthy();
    expect(tabs()).toBeNull();
  });

  it.each(['토스증권', '산업', '산림조합'])(
    '토스를 지원하지 않는 %s 계좌는 토스 버튼 없이 복사만 준다',
    async (bank) => {
      await open({ accounts: [account(bank)], kakaopay: [] }, { guest: true });
      expect(screen.queryByRole('link', { name: '토스로 송금' })).toBeNull();
      expect(query('QR 보여주기')).toBeNull();
      expect(query('계좌번호 복사')).toBeTruthy();
      expect(screen.getByText(`${bank} ${FAKE_ACCOUNT}`)).toBeTruthy();
    },
  );

  it.each([
    'https://qr.kakaopay.com.evil.test/TestLink0000',
    'http://qr.kakaopay.com/TestLink0000',
    'https://qr.kakaopay.com/TestLink0000?amount=1',
  ])('검사를 통과하지 못한 링크는 QR 로 만들지 않는다: %s', async (link) => {
    await open({ accounts: [], kakaopay: [kakao(link)] });
    expect(query('QR 보여주기')).toBeNull();
    cleanup();

    await open({ accounts: [account()], kakaopay: [kakao(link)] });
    click('QR 보여주기');
    expect(code('토스')).toBeTruthy();
    expect(code('카카오페이')).toBeNull();
    expect(tabs()).toBeNull();
  });

  it('최근에 바뀐 카카오페이 링크는 보내는 사람의 그 QR 에서도 알린다', async () => {
    const pay = { accounts: [account()], kakaopay: [kakao(KAKAO, Date.now())] };
    await open(pay, { guest: true });
    click('QR 보여주기');
    expect(screen.queryByRole('alert')).toBeNull();
    click('카카오페이');
    expect(screen.getByRole('alert').textContent).toContain('카카오페이');
  });
});

describe('빠른 정산의 QR', () => {
  const start = async (kakaopayLink: string) => {
    await savedAccounts.change((now) =>
      putAccount(now, { bank: '국민', accountNo: FAKE_ACCOUNT, holder: '김지영', kakaopayLink }),
    );
    render(
      <MemoryRouter>
        <QuickPage />
      </MemoryRouter>,
    );
    click('바로 시작');
    fireEvent.change(screen.getByRole('textbox', { name: '금액' }), { target: { value: '40000' } });
    click('지출 추가');
    click('QR 보여주기');
    await waitFor(() => expect(code('토스')).toBeTruthy());
  };

  it('내 계좌에 카카오페이가 있으면 두 QR 을 바꿔 보여 준다', async () => {
    await start(KAKAO);
    click('카카오페이');
    expect(code('카카오페이')?.src).toBe(qrImage(KAKAO).url);
    expect(screen.getByText(GUIDE)).toBeTruthy();
    click('토스');
    expect(code('토스')).toBeTruthy();
  });

  it('카카오페이가 없으면 토스 QR 만 보인다', async () => {
    await start('');
    expect(tabs()).toBeNull();
    expect(code('카카오페이')).toBeNull();
  });
});
