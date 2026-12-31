// @vitest-environment jsdom
/** 여러 장의 영수증을 차례로 읽는 화면과, 여러 건을 한 번에 확인해 등록하는 시트. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api';
import type { ReceiptAnswer, ReceiptDraft, RoomView } from '../../lib/api-types';
import type { AutoBatch } from '../../lib/expense-batch';
import { MAX_EXPENSES } from '../../lib/quick';
import { STORAGE_KEYS } from '../../lib/storage';
import { parseVoiceDrafts } from '../../lib/voice-draft';
import { AMY, HOST, sampleView } from '../../lib/__tests__/view-fixture';
import { AutoFill } from '../pages/room/AutoFill';
import { RoomBatchSheet } from '../pages/room/RoomBatchSheet';
import { QuickBatchSheet } from '../pages/quick/QuickBatchSheet';
import { api } from '../services';
import { useQuickStore } from '../stores/useQuickStore';

vi.mock('../image-tools', () => ({
  canvasImageTools: {
    open: () => Promise.resolve({ width: 10, height: 10 }),
    encode: () => Promise.resolve(new Blob(['x'], { type: 'image/webp' })),
    close: () => {},
  },
}));

/** jsdom 에는 Blob 주소가 없다. 열린 주소를 세어 닫히는지 본다. */
const urls = new Set<string>();
beforeEach(() => {
  let made = 0;
  URL.createObjectURL = () => {
    const url = `blob:photo-${(made += 1)}`;
    urls.add(url);
    return url;
  };
  URL.revokeObjectURL = (url) => urls.delete(url);
});

afterEach(() => {
  cleanup();
  expect(urls.size).toBe(0);
  vi.restoreAllMocks();
  useQuickStore.getState().reset();
  window.localStorage.clear();
});

const receipt = (merchant: string, total: string | null = '1000'): ReceiptDraft => ({
  total,
  currency: 'KRW',
  merchant,
  date: null,
  items: [],
});
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
/** Enter 를 누르며 끝까지 간다. 앞의 칸은 '다음', 마지막 칸은 '완료'이고 초점은 시트로 간다. */
const walk = (fields: readonly (string | RegExp)[]): void => {
  const box = (name: string | RegExp) => screen.getByRole('textbox', { name });
  fields.forEach((name, index) => {
    const next = fields[index + 1];
    expect(box(name).getAttribute('enterkeyhint')).toBe(next ? 'next' : 'done');
    box(name).focus();
    // 기본 동작을 막는다.
    expect(fireEvent.keyDown(box(name), { key: 'Enter' })).toBe(false);
    expect(document.activeElement).toBe(next ? box(next) : screen.getByRole('dialog'));
  });
};
/** 카드 안에서 이름이 있는 칸과 키보드의 Enter 글자. DOM 순서이며 iOS 키패드의 ∧∨ 도 이 순서로 옮긴다. */
const order = (at: number) =>
  [
    ...screen
      .getByRole('listitem', { name: `지출 ${at}` })
      .querySelectorAll<HTMLInputElement>('input[data-field]'),
  ].map((input) => [input.dataset.field, input.getAttribute('enterkeyhint')]);
/** 2행은 넓은 내용과 96px 차수다. */
const secondRow = (at: number) => {
  const title = card(at).getByRole('textbox', { name: '내용' });
  const round = card(at).getByRole('textbox', { name: '차수' });
  const row = title.closest('div')!;
  expect(row.contains(round)).toBe(true);
  expect(row.contains(card(at).getByRole('textbox', { name: /금액/ }))).toBe(false);
  expect(title.closest('label')!.className).toContain('flex-1');
  expect(round.closest('div')!.className).toContain('w-24');
};
const names = (suffix: RegExp): string[] =>
  screen
    .getAllByRole('textbox', { name: suffix })
    .map((input) => input.getAttribute('aria-label') ?? '');

describe('갤러리에서 여러 장 고르기', () => {
  const open = (scan: () => Promise<ReceiptAnswer>) => {
    const spies = { onReceipt: vi.fn(), onBatch: vi.fn(), onScanning: vi.fn() };
    const view = render(
      <AutoFill
        scan={scan}
        requiresCode={false}
        voice
        names={['지영']}
        onStart={() => {}}
        onVoice={() => {}}
        {...spies}
      />,
    );
    return { ...spies, ...view };
  };
  const pick = (label: string, count: number) =>
    fireEvent.change(screen.getByLabelText(label), {
      target: {
        files: Array.from(
          { length: count },
          (_, i) => new File(['x'], `${i}.jpg`, { type: 'image/jpeg' }),
        ),
      },
    });
  const GALLERY = '갤러리나 파일의 영수증';

  it('갤러리만 여러 장을 받고, 한 장이면 폼에 바로 채운다', async () => {
    const draft = receipt('고깃집');
    const { onReceipt, onBatch } = open(() => Promise.resolve({ draft }));
    expect(screen.getByLabelText<HTMLInputElement>(GALLERY).multiple).toBe(true);
    const camera = screen.getByLabelText<HTMLInputElement>('영수증 사진');
    expect(camera.multiple).toBe(false);
    expect(camera.getAttribute('capture')).toBe('environment');
    pick(GALLERY, 1);
    await waitFor(() => expect(onReceipt).toHaveBeenCalledWith(draft));
    expect(onBatch).not.toHaveBeenCalled();
  });

  it.each([GALLERY, '영수증 사진'])(
    '%s: 한 장에서 영수증이 여럿 나오면 폼 대신 확인 시트로 넘긴다',
    async (input) => {
      const drafts = [receipt('고깃집'), { ...receipt('카페'), uncertain: true }];
      const { onReceipt, onBatch } = open(() => Promise.resolve({ draft: drafts[0]!, drafts }));
      pick(input, 1);
      await waitFor(() => expect(onBatch).toHaveBeenCalledOnce());
      expect(onReceipt).not.toHaveBeenCalled();
      const batch = onBatch.mock.calls[0]?.[0] as AutoBatch;
      expect(batch).toMatchObject({
        source: 'receipt',
        notes: [],
        drafts: [
          { merchant: '고깃집', photo: { at: 1, nth: 1, of: 2 } },
          { merchant: '카페', uncertain: true, photo: { at: 1, nth: 2, of: 2 } },
        ],
      });
      // 원본이 아니라 인식에 보낸 압축본이다.
      expect(batch.source === 'receipt' && batch.drafts[0]?.photo?.blob.type).toBe('image/webp');
    },
  );

  it('사진 두 장에서 두 건씩 나오면 고른 순서대로 네 건을 한 시트에 모은다', async () => {
    const answer = (...names: string[]): ReceiptAnswer => {
      const drafts = names.map((name) => receipt(name));
      return { draft: drafts[0]!, drafts };
    };
    const scan = vi
      .fn<() => Promise<ReceiptAnswer>>()
      .mockResolvedValueOnce(answer('a1', 'a2'))
      .mockResolvedValueOnce(answer('b1', 'b2'));
    const { onBatch } = open(scan);
    pick(GALLERY, 2);
    await waitFor(() => expect(onBatch).toHaveBeenCalledOnce());
    const { drafts } = onBatch.mock.calls[0]?.[0] as { drafts: ReceiptDraft[] };
    expect(drafts.map(({ merchant }) => merchant)).toEqual(['a1', 'a2', 'b1', 'b2']);
  });

  it('나란히 찍은 영수증과 결제내역 캡처도 나눠 읽는다고 안내한다', () => {
    open(() => Promise.reject(new Error()));
    fireEvent.click(screen.getByRole('button', { name: /안내$/ }));
    expect(screen.getByText(/카드·은행 결제내역 캡처를 올리면 자동으로 나눠서/)).toBeTruthy();
    expect(screen.getByText(/겹치지 않게 2~3장을 나란히 찍어도 돼요/)).toBeTruthy();
  });

  it('6장을 고르면 5장만 차례로 읽고, 진행을 보이며 다른 입력을 막는다', async () => {
    const answers: ((value: { draft: ReceiptDraft }) => void)[] = [];
    const scan = vi.fn(
      () => new Promise<{ draft: ReceiptDraft }>((resolve) => answers.push(resolve)),
    );
    const { onReceipt, onBatch, onScanning } = open(scan);
    pick(GALLERY, 6);
    for (let at = 1; at <= 5; at += 1) {
      expect(await screen.findByText(`${at}/5장 인식 중…`)).toBeTruthy();
      await waitFor(() => expect(scan).toHaveBeenCalledTimes(at));
      expect(button('말로 적기').disabled).toBe(true);
      expect(button('사진 선택').disabled).toBe(true);
      await act(async () => {
        answers[at - 1]?.({ draft: receipt(`${at}`) });
        await Promise.resolve();
      });
    }
    await waitFor(() => expect(onBatch).toHaveBeenCalledOnce());
    expect(scan).toHaveBeenCalledTimes(5);
    expect(onReceipt).not.toHaveBeenCalled();
    expect(onScanning.mock.calls).toEqual([[true], [false]]);
    const batch = onBatch.mock.calls[0]?.[0] as AutoBatch;
    expect(batch).toMatchObject({
      source: 'receipt',
      notes: ['사진은 한 번에 5장까지예요. 앞의 5장만 읽었어요.'],
    });
    expect(batch.drafts).toHaveLength(5);
    expect(button('사진 선택').disabled).toBe(false);
  });

  it('한도를 넘으면 멈추고 읽은 것은 넘긴다. 하나도 못 읽었으면 그 자리에서 알린다', async () => {
    const limited = new ApiError(429, 'RATE_LIMITED', '너무 자주 했어요.');
    const scan = vi
      .fn<() => Promise<{ draft: ReceiptDraft }>>()
      .mockResolvedValueOnce({ draft: receipt('1') })
      .mockRejectedValue(limited);
    const { onBatch } = open(scan);
    pick(GALLERY, 3);
    await waitFor(() => expect(onBatch).toHaveBeenCalledOnce());
    expect(scan).toHaveBeenCalledTimes(2);
    expect(onBatch.mock.calls[0]?.[0]).toMatchObject({
      drafts: [{ merchant: '1' }],
      notes: ['너무 자주 했어요. (2장을 읽지 못했어요)'],
    });
    pick(GALLERY, 2);
    expect((await screen.findByRole('alert')).textContent).toBe(
      '너무 자주 했어요. (2장을 읽지 못했어요)',
    );
    expect(onBatch).toHaveBeenCalledOnce();
  });

  it('취소하면 읽은 것만 넘기고, 화면을 닫으면 남은 사진을 보내지 않는다', async () => {
    const scan = vi
      .fn<() => Promise<{ draft: ReceiptDraft }>>()
      .mockResolvedValueOnce({ draft: receipt('1') })
      .mockReturnValue(new Promise(() => {}));
    const { onBatch, unmount } = open(scan);
    pick(GALLERY, 4);
    await screen.findByText('2/4장 인식 중…');
    click('인식 취소');
    await waitFor(() => expect(onBatch).toHaveBeenCalledOnce());
    expect(onBatch.mock.calls[0]?.[0]).toMatchObject({
      drafts: [{ merchant: '1' }],
      notes: ['취소해서 3장은 읽지 않았어요.'],
    });
    const before = scan.mock.calls.length;
    pick(GALLERY, 2);
    await waitFor(() => expect(scan).toHaveBeenCalledTimes(before + 1));
    unmount();
    await act(() => Promise.resolve());
    expect(scan).toHaveBeenCalledTimes(before + 1);
    expect(onBatch).toHaveBeenCalledOnce();
  });
});

const spoken = (...expenses: object[]): AutoBatch => ({
  source: 'voice',
  notes: [],
  drafts: parseVoiceDrafts({ expenses }).drafts,
});
const card = (at: number) => within(screen.getByRole('listitem', { name: `지출 ${at}` }));
const cards = () =>
  within(screen.getByRole('list', { name: '지출 초안' })).getAllByRole('checkbox');
const chosen = () => screen.getByRole('status', { name: '선택한 지출' }).textContent;

describe('방: 여러 건 확인', () => {
  const MEAT = { title: '고기', roundLabel: '1차', amountKrw: 120_000, payerName: '민수' };
  const CAFE = { title: '카페', roundLabel: '2차', amountKrw: 24_000, excludedNames: ['민수'] };
  const TAXI = { title: '택시', roundLabel: '3차', amountKrw: 9000 };

  const open = (batch: AutoBatch, view: RoomView = sampleView(), isHost = true) => {
    const onClose = vi.fn();
    const onNotice = vi.fn();
    const refresh = vi.fn(() => Promise.resolve(view));
    render(
      <RoomBatchSheet
        session={{
          roomId: view.room.room_id,
          view,
          keys: { inviteKey: 'i' },
          isHost,
          handingOver: false,
          me: HOST,
          keepMe: vi.fn(),
          refresh,
          reload: vi.fn(),
        }}
        batch={batch}
        onClose={onClose}
        onNotice={onNotice}
      />,
    );
    return { onClose, onNotice, refresh };
  };

  it('고치고, 빼고, 지운 뒤 고른 것만 차례로 등록한다', async () => {
    const create = vi.spyOn(api, 'createExpense').mockResolvedValue(undefined as never);
    const { onClose, onNotice } = open(spoken(MEAT, CAFE, TAXI, { title: '편의점', amountKrw: 1 }));
    expect(chosen()).toBe('선택한 4건 합계 153,001원');
    expect(card(2).getByText('지영 결제 · 2명 (민수 빼고)')).toBeTruthy();

    click('편의점 삭제');
    click('지우기');
    fireEvent.click(screen.getByRole('checkbox', { name: '3차 · 택시 등록' }));
    expect(chosen()).toBe('선택한 2건 합계 144,000원');

    click('2차 · 카페 수정');
    const cafe = card(2);
    fireEvent.change(cafe.getByRole('textbox', { name: '내용' }), { target: { value: '디저트' } });
    fireEvent.change(cafe.getByRole('textbox', { name: '차수' }), { target: { value: '후식' } });
    fireEvent.change(cafe.getByRole('textbox', { name: '금액' }), { target: { value: '30000' } });
    const payers = within(cafe.getByRole('group', { name: '결제한 사람' }));
    fireEvent.click(payers.getByRole('button', { name: '수진' }));
    const people = within(cafe.getByRole('group', { name: '함께한 사람' }));
    fireEvent.click(people.getByRole('button', { name: '민수' }));

    click('2건 한 번에 등록');
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(create.mock.calls.map((call) => call[3])).toMatchObject([
      { title: '고기', round_label: '1차', amount_krw: 120_000, payer_id: AMY },
      { title: '디저트', round_label: '후식', amount_krw: 30_000, split: { type: 'equal' } },
    ]);
    const split = create.mock.calls[1]?.[3].split;
    expect(split?.type === 'equal' && split.member_ids).toHaveLength(3);
    expect(new Set(create.mock.calls.map((call) => call[2])).size).toBe(2);
    expect(onNotice).toHaveBeenCalledWith('지출 2건을 등록했어요.', false);
  });

  it('받을 수 없는 건이 하나라도 있으면 아무것도 보내지 않고 그 카드에 까닭을 보인다', () => {
    const create = vi.spyOn(api, 'createExpense');
    open(spoken(MEAT, { title: '카페', payerName: '철수' }));
    expect(card(2).getByText('금액 누락')).toBeTruthy();
    expect(card(2).getByText('미등록 이름')).toBeTruthy();
    // 고쳐야 할 카드는 펼쳐져 있다.
    expect(button('카페 접기').getAttribute('aria-expanded')).toBe('true');
    expect(button('1차 · 고기 수정').getAttribute('aria-expanded')).toBe('false');
    expect(chosen()).toBe('선택한 2건 합계 120,000원 · 금액 없는 1건 빼고');
    click('2건 한 번에 등록');
    expect(card(2).getByRole('alert').textContent).toBe('금액을 입력해 주세요.');
    expect(create).not.toHaveBeenCalled();
    fireEvent.change(card(2).getByRole('textbox', { name: '금액' }), { target: { value: '5000' } });
    expect(card(2).queryByRole('alert')).toBeNull();
    expect(card(2).queryByText('금액 누락')).toBeNull();
  });

  it('중간에 실패하면 등록한 건은 빠지고, 남은 건만 다시 등록한다', async () => {
    const failure = new ApiError(404, 'MEMBER_NOT_FOUND', '방에 없는 참여자가 있어요.');
    const create = vi
      .spyOn(api, 'createExpense')
      .mockResolvedValueOnce(undefined as never)
      .mockRejectedValueOnce(failure);
    const { onClose, refresh } = open(spoken(MEAT, CAFE, TAXI));
    click('3건 한 번에 등록');
    await waitFor(() => expect(cards()).toHaveLength(2));
    await waitFor(() => expect(button('2건 한 번에 등록').disabled).toBe(false));
    expect(refresh).toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('checkbox', { name: '1차 · 고기 등록' })).toBeNull();
    expect(card(1).getByRole('alert').textContent).toBe(failure.message);
    expect(
      screen.getByText(/^3건 중 1건은 등록했어요\. 남은 2건은 등록하지 못했어요\./),
    ).toBeTruthy();

    create.mockResolvedValue(undefined as never);
    click('2건 한 번에 등록');
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    const calls = create.mock.calls.slice(1);
    expect(calls.map((call) => call[3].title)).toEqual(['카페', '카페', '택시']);
    // 고치지 않았으면 같은 요청이다.
    expect(calls[0]?.[2]).toBe(calls[1]?.[2]);
    expect(calls[0]?.[3]).toEqual(calls[1]?.[3]);
  });

  it('응답만 잃고 저장된 건은 새로 받은 목록에서 확인해 남겨 두지 않는다', async () => {
    const view = sampleView();
    const create = vi.spyOn(api, 'createExpense').mockImplementation((_room, _keys, _op, body) => {
      const [first] = view.expenses;
      if (first) view.expenses = [...view.expenses, { ...first, expense_id: body.expense_id }];
      // 다시 보내지 않는 오류로 흉내 낸다.
      return Promise.reject(new ApiError(400, 'BAD_RESPONSE', '서버 응답을 읽지 못했어요.'));
    });
    const { onClose } = open(spoken(MEAT, CAFE), view);
    click('2건 한 번에 등록');
    await waitFor(() => expect(cards()).toHaveLength(1));
    await waitFor(() => expect(button('1건 한 번에 등록').disabled).toBe(false));
    expect(screen.getByRole('checkbox', { name: '2차 · 카페 등록' })).toBeTruthy();
    click('1건 한 번에 등록');
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('등록하는 동안 진행을 보이고 두 번 눌러도 한 번만 보낸다', async () => {
    const answers: (() => void)[] = [];
    const create = vi
      .spyOn(api, 'createExpense')
      .mockImplementation(() => new Promise((resolve) => answers.push(() => resolve({} as never))));
    const { onClose } = open(spoken(MEAT, CAFE));
    const register = button('2건 한 번에 등록');
    fireEvent.click(register);
    fireEvent.click(register);
    await waitFor(() => expect(chosen()).toBe('1/2건 등록 중…'));
    expect(create).toHaveBeenCalledTimes(1);
    act(() => answers[0]?.());
    await waitFor(() => expect(chosen()).toBe('2/2건 등록 중…'));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    act(() => answers[1]?.());
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });

  it('확정한 방과 상한을 넘는 건수는 보내지 않는다', () => {
    const create = vi.spyOn(api, 'createExpense');
    const view = sampleView();
    open(spoken(MEAT, CAFE), { ...view, room: { ...view.room, is_locked: true } });
    expect(button('2건 한 번에 등록').disabled).toBe(true);
    expect(screen.getByText('정산이 확정돼 지출을 넣을 수 없어요.')).toBeTruthy();
    cleanup();

    const [first] = view.expenses;
    const full = Array.from({ length: MAX_EXPENSES - 1 }, () => first!);
    open(spoken(MEAT, CAFE), { ...view, expenses: full });
    click('2건 한 번에 등록');
    expect(screen.getByRole('alert').textContent).toContain('1건만 더 넣을 수 있어요.');
    expect(create).not.toHaveBeenCalled();
  });

  it('승인 방의 참여자에게는 승인 대기로 올라간다고 알린다', async () => {
    vi.spyOn(api, 'createExpense').mockResolvedValue(undefined as never);
    const view = sampleView();
    const { onNotice } = open(
      spoken(MEAT, CAFE),
      { ...view, room: { ...view.room, require_expense_approval: true } },
      false,
    );
    expect(screen.getByText(/등록하면 승인 대기로 올라가요/)).toBeTruthy();
    click('2건 한 번에 등록');
    await waitFor(() =>
      expect(onNotice).toHaveBeenCalledWith(
        '지출 2건을 등록했어요. 총무가 승인하면 정산에 들어가요.',
        false,
      ),
    );
  });

  it('사진에서 나눈 영수증을 원본과 견줘 금액을 고친 뒤 한 번에 등록한다', async () => {
    const create = vi.spyOn(api, 'createExpense').mockResolvedValue(undefined as never);
    const blob = new Blob(['x'], { type: 'image/webp' });
    const photo = (nth: number) => ({ photo: { blob, at: 1, nth, of: 3 } });
    const { onClose } = open({
      source: 'receipt',
      notes: [],
      drafts: [
        { ...receipt('고깃집', '120000'), time: '18:32', ...photo(1) },
        { ...receipt('카페', '24000'), uncertain: true, ...photo(2) },
        { ...receipt('택시', '9000'), ...photo(3) },
      ],
    });
    expect(
      screen.getByText('사진 1장에서 지출 3건을 읽었어요. 금액을 꼭 확인해 주세요.'),
    ).toBeTruthy();
    expect(card(1).getByText('1번째 사진 · 지출 1/3 · 18:32')).toBeTruthy();
    expect(screen.getAllByText('금액 확인 필요')).toHaveLength(1);
    expect(card(2).getByText('금액 확인 필요')).toBeTruthy();

    click('카페 원본 사진 크게 보기');
    const viewer = within(screen.getByRole('dialog', { name: '원본 사진' }));
    const image = viewer.getByRole<HTMLImageElement>('img', { name: '카페 영수증 사진' });
    expect(image.src).toMatch(/^blob:/);
    // 원본 사진 시트에는 금액 칸뿐이라 '다음'이 아니라 '완료'다.
    expect(viewer.getByRole('textbox', { name: '금액' }).getAttribute('enterkeyhint')).toBe('done');
    fireEvent.click(viewer.getByRole('button', { name: '사진 확대' }));
    expect(viewer.getByRole('status').textContent).toBe('200%');
    fireEvent.change(viewer.getByRole('textbox', { name: '금액' }), { target: { value: '21000' } });
    fireEvent.click(viewer.getByRole('button', { name: '확인했어요' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '원본 사진' })).toBeNull());
    expect(screen.queryByText('금액 확인 필요')).toBeNull();

    fireEvent.click(screen.getByRole('checkbox', { name: '제목 앞에 1차·2차 붙이기' }));
    click('3건 한 번에 등록');
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(create.mock.calls.map((call) => call[3])).toMatchObject([
      { title: '고깃집', amount_krw: 120_000 },
      { title: '카페', amount_krw: 21_000 },
      { title: '택시', amount_krw: 9000 },
    ]);
  });

  it('결제내역 캡처의 5건에서 개인 결제 2건의 체크를 풀고 3건만 등록한다', async () => {
    const create = vi.spyOn(api, 'createExpense').mockResolvedValue(undefined as never);
    const blob = new Blob(['x'], { type: 'image/webp' });
    const rows = [
      ['흑돼지 식당', '120000'],
      ['개인 구독', '9900'],
      ['카페', '24000'],
      ['약국', '5000'],
      ['택시', '9000'],
    ] as const;
    const { onClose } = open({
      source: 'receipt',
      notes: [],
      drafts: rows.map(([merchant, total], index) => ({
        ...receipt(merchant, total),
        photo: { blob, at: 1, nth: index + 1, of: rows.length },
      })),
    });
    expect(chosen()).toBe('선택한 5건 합계 167,900원');
    // 확인 창 없이 한 번 눌러 뺀다.
    fireEvent.click(screen.getByRole('checkbox', { name: '개인 구독 등록' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '약국 등록' }));
    expect(chosen()).toBe('선택한 3건 합계 153,000원');
    click('3건 한 번에 등록');
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    // 방에 지출이 2건 있어 3차부터 붙는다.
    expect(create.mock.calls.map((call) => call[3].title)).toEqual([
      '3차 흑돼지 식당',
      '4차 카페',
      '5차 택시',
    ]);
  });

  describe('차수 붙이기', () => {
    const TOGGLE = '제목 앞에 1차·2차 붙이기';
    const toggle = () => screen.getByRole<HTMLInputElement>('checkbox', { name: TOGGLE });
    const capture = (): AutoBatch => ({
      source: 'receipt',
      notes: [],
      drafts: [
        { ...receipt('노래방'), paid_at: '23:10' },
        { ...receipt('회'), paid_at: '21:20' },
        { ...receipt('약국'), paid_at: '20:00' },
        { ...receipt('삼겹살'), paid_at: '19:05' },
      ],
    });
    const emptyRoom = (): RoomView => ({ ...sampleView(), expenses: [] });
    /** 카드의 차수 배지. */
    const badges = () =>
      screen
        .getAllByRole('listitem', { name: /^지출 \d+$/ })
        .map((item) => within(item).queryByText(/^\d+차$/)?.textContent ?? null);

    it('역순 캡처를 시간순으로 놓고, 빼고 넣을 때마다 번호를 다시 매겨 등록한다', async () => {
      const create = vi.spyOn(api, 'createExpense').mockResolvedValue(undefined as never);
      const { onClose } = open(capture(), emptyRoom());
      expect(toggle().checked).toBe(true);
      expect(badges()).toEqual(['1차', '2차', '3차', '4차']);
      const drug = screen.getByRole('checkbox', { name: '약국 등록' });
      fireEvent.click(drug);
      expect(badges()).toEqual(['1차', null, '2차', '3차']);
      fireEvent.click(drug);
      expect(badges()).toEqual(['1차', '2차', '3차', '4차']);
      fireEvent.click(drug);
      click('3건 한 번에 등록');
      await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
      expect(create.mock.calls.map((call) => call[3])).toMatchObject([
        { title: '1차 삼겹살', round_label: null },
        { title: '2차 회', round_label: null },
        { title: '3차 노래방', round_label: null },
      ]);
    });

    it('끄면 배지가 사라지고 제목 그대로 등록한다', async () => {
      const create = vi.spyOn(api, 'createExpense').mockResolvedValue(undefined as never);
      open(capture(), emptyRoom());
      fireEvent.click(toggle());
      expect(badges()).toEqual([null, null, null, null]);
      click('4건 한 번에 등록');
      await waitFor(() => expect(create).toHaveBeenCalledTimes(4));
      expect(create.mock.calls.map((call) => call[3].title)).toEqual([
        '삼겹살',
        '약국',
        '회',
        '노래방',
      ]);
    });

    it('중간에 끊기고 목록도 새로 받지 못해도, 남은 건은 같은 번호와 같은 요청으로 보낸다', async () => {
      const create = vi
        .spyOn(api, 'createExpense')
        .mockResolvedValueOnce(undefined as never)
        .mockRejectedValueOnce(new ApiError(400, 'BAD_RESPONSE', '멈춤'));
      const { onClose } = open(capture(), emptyRoom());
      click('4건 한 번에 등록');
      await waitFor(() => expect(button('3건 한 번에 등록').disabled).toBe(false));
      expect(badges()).toEqual(['2차', '3차', '4차']);
      create.mockResolvedValue(undefined as never);
      click('3건 한 번에 등록');
      await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
      const calls = create.mock.calls;
      expect(calls.map((call) => call[3].title)).toEqual([
        '1차 삼겹살',
        '2차 약국',
        '2차 약국',
        '3차 회',
        '4차 노래방',
      ]);
      expect(calls[1]?.[2]).toBe(calls[2]?.[2]);
    });

    it('말할 때 차수를 붙인 건에는 겹쳐 붙이지 않고, 한 건뿐이면 묻지 않는다', () => {
      open(spoken(MEAT, CAFE, { title: '택시', amountKrw: 9000 }), emptyRoom());
      expect(badges()).toEqual([null, null, '3차']);
      cleanup();
      open({ ...capture(), drafts: [receipt('회')] } as AutoBatch);
      expect(screen.queryByRole('checkbox', { name: TOGGLE })).toBeNull();
      expect(badges()).toEqual([null]);
    });
  });

  it('외화 영수증은 환율을 적어야 등록된다', async () => {
    const create = vi.spyOn(api, 'createExpense').mockResolvedValue(undefined as never);
    open({
      source: 'receipt',
      notes: ['2번째 사진: 영수증을 읽지 못했어요.'],
      drafts: [{ ...receipt('라멘', '1000'), currency: 'JPY' }],
    });
    expect(screen.getByText('2번째 사진: 영수증을 읽지 못했어요.')).toBeTruthy();
    expect(screen.getByText('외화 환산 확인 필요')).toBeTruthy();
    click('1건 한 번에 등록');
    expect(card(1).getByRole('alert').textContent).toBe('환율을 확인해 주세요.');
    fireEvent.change(screen.getByRole('textbox', { name: /^환율/ }), { target: { value: '900' } });
    click('1건 한 번에 등록');
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    expect(create.mock.calls[0]?.[3]).toMatchObject({
      amount_krw: 9000,
      fx: { currency: 'JPY', original_amount: 1000 },
    });
  });

  it('금액 → 내용 → 차수로 옮기고, 차수와 마지막 사람에서는 등록하지 않고 키보드만 닫는다', () => {
    const create = vi.spyOn(api, 'createExpense');
    open(spoken(MEAT));
    click('1차 · 고기 수정');
    expect(order(1)).toEqual([
      ['amount', 'next'],
      ['title', 'next'],
      ['roundLabel', 'done'],
    ]);
    secondRow(1);
    walk(['금액', '내용', '차수']);
    click('분할 결제');
    fireEvent.click(
      within(card(1).getByRole('group', { name: '결제한 사람' })).getByRole('button', {
        name: '지영',
      }),
    );
    walk(names(/결제 금액$/));
    click(/더 보기/);
    walk(['메모']);
    screen.getByText('혼자 먹은 것 빼기').closest('details')!.open = true;
    walk(names(/혼자 먹은 금액$/));
    click('분할 결제');
    click('직접 지정');
    walk(names(/ 몫$/));
    // 외화로 바꿔도 순서가 같다.
    fireEvent.change(screen.getByLabelText('통화'), { target: { value: 'JPY' } });
    expect(order(1).slice(0, 3)).toEqual([
      ['foreign', 'next'],
      ['title', 'next'],
      ['roundLabel', 'done'],
    ]);
    walk(['현지 금액 (JPY)', '내용', '차수']);
    walk([/^환율/]);
    expect(create).not.toHaveBeenCalled();
  });

  it('원화에서 외화로 바꾸면 금액을 비우고 환율로 가며, 원화로 되돌리면 환산한 금액을 채운다', () => {
    open(spoken(MEAT, CAFE));
    click('1차 · 고기 수정');
    click(/더 보기/);
    const currency = (value: string) =>
      fireEvent.change(screen.getByLabelText('통화'), { target: { value } });
    currency('USD');
    const rate = card(1).getByRole<HTMLInputElement>('textbox', { name: /^환율/ });
    const foreign = card(1).getByRole<HTMLInputElement>('textbox', { name: '현지 금액 (USD)' });
    expect(document.activeElement).toBe(rate);
    expect(foreign.value).toBe('');
    expect(card(1).queryByRole('textbox', { name: '금액' })).toBeNull();
    fireEvent.change(rate, { target: { value: '1400' } });
    fireEvent.change(foreign, { target: { value: '100' } });
    currency('');
    expect(card(1).getByRole<HTMLInputElement>('textbox', { name: '금액' }).value).toBe('140,000');
    // 다른 카드의 금액은 그대로다.
    expect(chosen()).toBe('선택한 2건 합계 164,000원');
  });

  describe('등록이 막히면 고칠 칸으로 데려간다', () => {
    const active = () => document.activeElement as HTMLInputElement;
    const inCard = (at: number) =>
      screen.getByRole('listitem', { name: `지출 ${at}` }).contains(active());

    it('처음 걸린 건의 카드를 펼치고 금액으로 간다. 고르지 않은 건은 건너뛴다', () => {
      const create = vi.spyOn(api, 'createExpense');
      open(spoken(MEAT, { title: '카페' }, { title: '택시' }));
      click('카페 접기');
      click('택시 접기');
      click('3건 한 번에 등록');
      expect(active().dataset.field).toBe('amount');
      expect(inCard(2)).toBe(true);
      // 뒤의 건도 까닭을 보이고 펼쳐 둔다.
      expect(button('택시 접기').getAttribute('aria-expanded')).toBe('true');
      expect(card(3).getByRole('alert').textContent).toBe('금액을 입력해 주세요.');

      fireEvent.click(screen.getByRole('checkbox', { name: '카페 등록' }));
      click('2건 한 번에 등록');
      expect(inCard(3)).toBe(true);
      expect(active().dataset.field).toBe('amount');
      expect(create).not.toHaveBeenCalled();
    });

    it("접어 둔 '더 보기' 안의 환율과 혼자 먹은 금액도 펼쳐서 간다", () => {
      open(spoken(MEAT));
      click('1차 · 고기 수정');
      click(/더 보기/);
      fireEvent.change(screen.getByLabelText('통화'), { target: { value: 'USD' } });
      fireEvent.change(card(1).getByRole('textbox', { name: '현지 금액 (USD)' }), {
        target: { value: '100' },
      });
      click(/날짜 접기$/);
      expect(card(1).queryByRole('textbox', { name: /^환율/ })).toBeNull();
      click('1건 한 번에 등록');
      expect(active().dataset.field).toBe('rate');
      expect(card(1).getByRole('alert').textContent).toBe('환율을 확인해 주세요.');

      fireEvent.change(screen.getByLabelText('통화'), { target: { value: '' } });
      fireEvent.change(card(1).getByRole('textbox', { name: '금액' }), {
        target: { value: '1000' },
      });
      fireEvent.change(
        screen.getByText('혼자 먹은 것 빼기').closest('details')!.querySelector('input')!,
        { target: { value: '5000' } },
      );
      click(/날짜 접기$/);
      click('1건 한 번에 등록');
      expect(active().dataset.field).toMatch(/^deduction:/);
      expect(active().closest('details')!.open).toBe(true);
    });

    it('외화 칸이 초점을 잃으며 값을 다듬어도 까닭이 지워지지 않는다', () => {
      open(spoken(MEAT));
      click('1차 · 고기 수정');
      click(/더 보기/);
      fireEvent.change(screen.getByLabelText('통화'), { target: { value: 'USD' } });
      const foreign = card(1).getByRole<HTMLInputElement>('textbox', { name: '현지 금액 (USD)' });
      foreign.focus();
      fireEvent.change(foreign, { target: { value: '1000' } });
      click('1건 한 번에 등록');
      expect(foreign.value).toBe('1,000.00');
      expect(active().dataset.field).toBe('rate');
      expect(card(1).getByRole('alert').textContent).toBe('환율을 확인해 주세요.');
    });
  });

  it('닫기는 앱 안에서 한 번 더 묻는다', () => {
    const { onClose } = open(spoken(MEAT, CAFE));
    click('닫기');
    expect(onClose).not.toHaveBeenCalled();
    const asked = within(screen.getByRole('alertdialog'));
    expect(asked.getByText('등록하지 않은 지출 2건이 사라져요. 닫을까요?')).toBeTruthy();
    fireEvent.click(asked.getByRole('button', { name: '계속 확인하기' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    click('닫기');
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '닫기' }));
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe('빠른 정산: 여러 건 확인', () => {
  it('고른 것만 이 기기의 목록에 한 번에 넣고, 초안은 저장하지 않는다', async () => {
    const onClose = vi.fn();
    const batch = spoken(
      { title: '고기', amountKrw: 30_000 },
      { title: '비밀초안', amountKrw: 1000 },
      { title: '택시', amountKrw: 9000 },
    );
    render(<QuickBatchSheet batch={batch} onClose={onClose} />);
    expect(window.localStorage.getItem(STORAGE_KEYS.quickDraft) ?? '').not.toContain('비밀초안');
    fireEvent.click(screen.getByRole('checkbox', { name: '비밀초안 등록' }));
    click('2건 한 번에 등록');
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    const stored = window.localStorage.getItem(STORAGE_KEYS.quickDraft) ?? '';
    expect(stored).toContain('택시');
    expect(stored).not.toContain('비밀초안');
    expect(useQuickStore.getState().draft.expenses).toMatchObject([
      { title: '1차 고기', roundLabel: '', amountKrw: 30_000 },
      { title: '2차 택시', roundLabel: '', amountKrw: 9000 },
    ]);
  });

  it('금액 → 내용 → 차수로 옮기고, 차수와 마지막 사람 칸에서는 넣지 않고 키보드만 닫는다', () => {
    const onClose = vi.fn();
    render(
      <QuickBatchSheet batch={spoken({ title: '고기', amountKrw: 9000 })} onClose={onClose} />,
    );
    click('고기 수정');
    expect(order(1)).toEqual([
      ['amount', 'next'],
      ['title', 'next'],
      ['roundLabel', 'done'],
    ]);
    secondRow(1);
    walk(['금액', '내용', '차수']);
    click('직접 지정');
    walk(useQuickStore.getState().draft.members.map(({ name }) => name));
    expect(onClose).not.toHaveBeenCalled();
    expect(useQuickStore.getState().draft.expenses).toHaveLength(0);
  });

  it('넣을 수 없으면 접어 둔 카드를 펼치고 금액이나 나눈 금액 칸으로 간다', () => {
    render(
      <QuickBatchSheet
        batch={spoken({ title: '고기', amountKrw: 9000 }, { title: '택시' })}
        onClose={vi.fn()}
      />,
    );
    const field = () => (document.activeElement as HTMLInputElement).dataset.field;
    click('택시 접기');
    click('2건 한 번에 등록');
    expect(field()).toBe('amount');
    expect(document.activeElement).toBe(card(2).getByRole('textbox', { name: '금액' }));
    expect(card(2).getByRole('alert').textContent).toBe('금액을 입력해 주세요.');

    fireEvent.change(card(2).getByRole('textbox', { name: '금액' }), { target: { value: '1000' } });
    click('고기 수정');
    fireEvent.click(card(1).getByRole('button', { name: '직접 지정' }));
    click('고기 접기');
    click('2건 한 번에 등록');
    expect(field()).toMatch(/^exact:/);
    expect(useQuickStore.getState().draft.expenses).toHaveLength(0);
  });

  it('차수 붙이기를 끄면 저절로 붙던 차수도 넣지 않는다', async () => {
    const onClose = vi.fn();
    render(
      <QuickBatchSheet
        batch={spoken({ title: '고기', amountKrw: 1000 }, { title: '택시', amountKrw: 1000 })}
        onClose={onClose}
      />,
    );
    fireEvent.click(screen.getByRole('checkbox', { name: '제목 앞에 1차·2차 붙이기' }));
    click('2건 한 번에 등록');
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(useQuickStore.getState().draft.expenses).toMatchObject([
      { title: '고기', roundLabel: '' },
      { title: '택시', roundLabel: '' },
    ]);
  });
});
