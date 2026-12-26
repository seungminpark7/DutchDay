// @vitest-environment jsdom
/** 인원이 많을 때: 인원 직접 입력, 참여자 접기, 빈 닉네임 안내, 한 줄로 넘기기, 같은 금액 묶어 보기. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { token } from '../../lib/__tests__/memory';
import { HOST, sampleView } from '../../lib/__tests__/view-fixture';
import type { ShareCardData } from '../../lib/share-card';
import { NameAdder } from '../components/NameAdder';
import { ParticipantPicker } from '../components/ParticipantPicker';
import { HomePage } from '../pages/HomePage';
import { QuickPage } from '../pages/QuickPage';
import { SettlementTab } from '../pages/room/SettlementTab';
import { useQuickStore } from '../stores/useQuickStore';

vi.mock('virtual:pwa-register/react', () => ({
  useRegisterSW: () => ({ needRefresh: [false, () => {}], updateServiceWorker: () => {} }),
}));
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
  useQuickStore.getState().reset();
  window.localStorage.clear();
});

const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
const box = (name: string | RegExp) => screen.getByRole<HTMLInputElement>('textbox', { name });
const group = (name: string) => screen.getByRole('group', { name });
const openQuick = () =>
  render(
    <MemoryRouter>
      <QuickPage />
    </MemoryRouter>,
  );
const count = () => box('인원 직접 입력');
const type = (value: string) => fireEvent.change(count(), { target: { value } });
/** 인원을 적고 바로 시작한다. */
const start = (people: number) => {
  openQuick();
  type(String(people));
  click('바로 시작');
};
/** 칩이 놓인 줄이 옆으로 넘기는 줄인지. */
const scrolls = (name: string, chip: string): boolean =>
  within(group(name))
    .getByRole('button', { name: chip })
    .parentElement!.classList.contains('overflow-x-auto');

describe('인원 직접 입력', () => {
  it('숫자 키패드를 띄우고, 적은 인원으로 시작한다', () => {
    openQuick();
    expect(count().inputMode).toBe('numeric');
    type('29');
    expect(group('인원').textContent).toContain('29명');
    click('인원 늘리기');
    expect(count().value).toBe('30');
    click('바로 시작');
    expect(screen.getByRole('heading', { name: '함께한 사람 30명' })).toBeTruthy();
  });

  it('누르면 빈 칸에서 시작해 지금 인원을 흐리게 보여 주고, 적지 않으면 그대로 둔다', () => {
    openQuick();
    fireEvent.focus(count());
    expect([count().value, count().placeholder]).toEqual(['', '4']);
    fireEvent.blur(count());
    expect(count().value).toBe('4');
    // 초점이 남은 채 버튼을 눌러도 다음 숫자가 지금 인원 뒤에 붙지 않는다.
    act(() => count().focus());
    type('29');
    click('인원 늘리기');
    expect(document.activeElement).not.toBe(count());
    expect(count().value).toBe('30');
    act(() => count().focus());
    expect([count().value, count().placeholder]).toEqual(['', '30']);
  });

  it.each([
    ['0', '2'],
    ['1', '2'],
    ['51', '50'],
    ['99999', '50'],
  ])('%s 을 적으면 %s 명으로 맞추고 알린다', (typed, fixed) => {
    openQuick();
    fireEvent.focus(count());
    type(typed);
    expect(group('인원').textContent).toContain(`2~50명만 넣을 수 있어 ${fixed}명으로 맞췄어요.`);
    fireEvent.blur(count());
    expect(count().value).toBe(fixed);
  });

  it('비우거나 숫자가 아닌 글을 적으면 적기 전의 인원으로 돌아간다', () => {
    openQuick();
    for (const typed of ['', 'abc', ' ']) {
      fireEvent.focus(count());
      type('7');
      type(typed);
      expect(count().value).toBe('');
      fireEvent.blur(count());
      expect(count().value).toBe('4');
    }
    expect(group('인원').textContent).not.toContain('맞췄어요');
  });
});

describe('참여자 목록 접기', () => {
  const chips = () => screen.queryAllByRole('button', { name: /^친구 \d+ 빼기$/ }).length;

  it('7명까지는 모두 보인다', () => {
    start(7);
    expect(chips()).toBe(6);
    expect(screen.queryByRole('button', { name: /모두 보기/ })).toBeNull();
  });

  it('8명부터 6명만 보이고 펼치고 접는다. 접힌 채로도 사람을 추가한다', () => {
    start(8);
    expect(chips()).toBe(6);
    click('참여자 8명 모두 보기');
    expect(chips()).toBe(7);
    expect(button('접기').getAttribute('aria-expanded')).toBe('true');
    click('접기');
    expect(chips()).toBe(6);
    fireEvent.change(box('사람 추가'), { target: { value: '민수' } });
    click('추가');
    expect(chips()).toBe(6);
    expect(button('참여자 9명 모두 보기')).toBeTruthy();
    expect(screen.getByRole('heading', { name: '함께한 사람 9명' })).toBeTruthy();
  });

  it('새 방 만들기의 참여자도 접는다', () => {
    render(
      <MemoryRouter>
        <HomePage />
      </MemoryRouter>,
    );
    click(/여행·모임 정산 방/);
    const added = () => screen.queryAllByRole('button', { name: /^사람\d+ 빼기$/ }).length;
    for (let index = 1; index <= 8; index += 1) {
      fireEvent.change(box('참여자 닉네임'), { target: { value: `사람${index}` } });
      click('추가');
      expect(added()).toBe(index === 8 ? 6 : index);
    }
    click('참여자 8명 모두 보기');
    expect(added()).toBe(8);
  });
});

describe('빈 닉네임으로 추가', () => {
  function Host({ onAdd }: { onAdd: () => void }) {
    const [value, setValue] = useState('');
    return (
      <NameAdder
        label="사람 추가"
        placeholder=""
        value={value}
        onChange={setValue}
        onAdd={onAdd}
        error={null}
      />
    );
  }

  it.each(['', '   ', ' , '])('"%s" 이면 알리고 입력 칸으로 돌아간다', (value) => {
    const onAdd = vi.fn();
    render(<Host onAdd={onAdd} />);
    if (value) fireEvent.change(box('사람 추가'), { target: { value } });
    click('추가');
    expect(screen.getByRole('alert').textContent).toBe('닉네임을 입력해 주세요.');
    expect(document.activeElement).toBe(box('사람 추가'));
    expect(onAdd).not.toHaveBeenCalled();
    fireEvent.change(box('사람 추가'), { target: { value: '민수' } });
    expect(screen.queryByRole('alert')).toBeNull();
    click('추가');
    expect(onAdd).toHaveBeenCalledOnce();
  });

  it('빠른 정산 화면에서도 알린다', () => {
    start(4);
    click('추가');
    expect(screen.getByRole('alert').textContent).toBe('닉네임을 입력해 주세요.');
    expect(document.activeElement).toBe(box('사람 추가'));
  });
});

describe('결제한 사람과 함께한 사람', () => {
  it('7명까지는 줄을 바꿔 모두 보이고, 8명부터 한 줄로 넘긴다', () => {
    start(7);
    expect(scrolls('결제한 사람', '나')).toBe(false);
    expect(scrolls('함께한 사람', '나')).toBe(false);
    expect(screen.queryByRole('button', { name: '펼쳐 보기' })).toBeNull();
    fireEvent.change(box('사람 추가'), { target: { value: '민수' } });
    click('추가');
    expect(scrolls('결제한 사람', '나')).toBe(true);
    expect(scrolls('함께한 사람', '나')).toBe(true);
    click('펼쳐 보기');
    expect(scrolls('함께한 사람', '나')).toBe(false);
    expect(scrolls('결제한 사람', '나')).toBe(true);
    click('접기');
    expect(scrolls('함께한 사람', '나')).toBe(true);
  });

  function Host({ size }: { size: number }) {
    const [excludedIds, setExcludedIds] = useState<string[]>([]);
    const people = Array.from({ length: size }, (_, i) => ({ id: `p${i}`, name: `사람${i}` }));
    return (
      <ParticipantPicker people={people} excludedIds={excludedIds} onChange={setExcludedIds} />
    );
  }

  it('8명부터 빠진 사람의 이름을 적는다', () => {
    render(<Host size={8} />);
    const left = () => screen.queryByRole('status', { name: '빠진 사람' })?.textContent;
    expect(left()).toBeUndefined();
    click('사람7');
    click('사람2');
    expect(left()).toBe('빠진 사람: 사람2, 사람7');
    expect(group('함께한 사람').textContent).toContain('함께한 사람 6명');
    click('사람7');
    expect(left()).toBe('빠진 사람: 사람2');
    cleanup();
    render(<Host size={7} />);
    click('사람2');
    expect(left()).toBeUndefined();
  });
});

describe('같은 금액 묶어 보기', () => {
  const toggle = () =>
    within(screen.getByRole('dialog')).queryByRole('switch', { name: /^같은 금액 묶어 보기/ });
  const message = () => box('보낼 메시지').value;
  const spend = (people: number) => {
    start(people);
    fireEvent.change(box('금액'), { target: { value: String(people * 1000) } });
    click('지출 추가');
  };
  const close = async () => {
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '닫기' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  };

  it('빠른 정산: 기본으로 묶고, 끄면 메시지와 표가 함께 한 줄씩 적는다', async () => {
    spend(12);
    click('단톡방 메시지 만들기');
    expect(toggle()?.getAttribute('aria-checked')).toBe('true');
    expect(message()).toContain('- 나 제외 11명 → 나  각 1,000원');
    fireEvent.click(toggle()!);
    const names = Array.from({ length: 11 }, (_, index) => `친구 ${index + 1}`);
    expect(message()).toContain(names.map((name) => `- ${name} → 나: 1,000원`).join('\n'));
    await close();

    click('표(이미지) 공유');
    await waitFor(() => expect(drawn.at(-1)?.transfers).toHaveLength(11));
    fireEvent.click(toggle()!);
    await waitFor(() =>
      expect(drawn.at(-1)?.transfers).toEqual([
        { kind: 'everyone', toName: '나', amount: '1,000원', count: 11 },
      ]),
    );
  });

  const checked = () => toggle()?.getAttribute('aria-checked');
  const KEY = 'dutchday:group-amounts:v1';

  it('마지막 선택을 저장해 두 시트와 새로 연 화면, 다른 정산이 함께 따른다', async () => {
    spend(12);
    expect(window.localStorage.getItem(KEY)).toBeNull();
    click('표(이미지) 공유');
    expect(checked()).toBe('true');
    await waitFor(() => expect(drawn.at(-1)?.groupMembers).toBe(true));
    fireEvent.click(toggle()!);
    expect(window.localStorage.getItem(KEY)).toBe('false');
    await waitFor(() => expect(drawn.at(-1)?.groupMembers).toBe(false));
    await close();
    click('단톡방 메시지 만들기');
    expect(checked()).toBe('false');
    await close();

    // 새로고침한 뒤의 다른 빠른 정산.
    cleanup();
    useQuickStore.getState().reset();
    spend(9);
    click('단톡방 메시지 만들기');
    expect(checked()).toBe('false');
    expect(message()).toContain('- 친구 8 → 나: 1,000원');
    fireEvent.click(toggle()!);
    await close();
    click('표(이미지) 공유');
    expect(checked()).toBe('true');
  });

  it('저장소를 쓸 수 없어도 켠 채로 시작해 바꾼 값을 두 시트가 함께 쓴다', async () => {
    spend(12);
    const blocked = () => {
      throw new DOMException('blocked', 'SecurityError');
    };
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked);
    click('단톡방 메시지 만들기');
    expect(checked()).toBe('true');
    fireEvent.click(toggle()!);
    expect(checked()).toBe('false');
    await close();
    click('표(이미지) 공유');
    expect(checked()).toBe('false');
    // 다음 테스트에 값이 남지 않게 되돌린다.
    fireEvent.click(toggle()!);
    expect(checked()).toBe('true');
    vi.restoreAllMocks();
  });

  it('송금은 묶을 수 없고 분담만 묶일 때는 표에만 토글을 낸다', async () => {
    const view = sampleView();
    const host = view.members[0]!;
    const others = ['민수', '수진', '지훈', '유리'].map((name, index) => ({
      ...host,
      member_id: token(`m${index}`),
      name,
      is_host: false,
    }));
    const members = [host, ...others];
    const settled = {
      ...view,
      members,
      settlement: {
        ...view.settlement,
        balances: members.map((member) => ({
          ...view.settlement.balances[0]!,
          member_id: member.member_id,
          share_krw: 10_000,
          net_krw: 0,
        })),
        transfers: [],
      },
    };
    render(
      <SettlementTab
        session={{
          roomId: view.room.room_id,
          view: settled,
          keys: { hostKey: 'h', inviteKey: 'i' },
          isHost: true,
          me: HOST,
          refresh: vi.fn(() => Promise.resolve(settled)),
          reload: vi.fn(),
        }}
        onSend={vi.fn()}
        onPickName={vi.fn()}
        onRecord={vi.fn()}
      />,
    );
    click('단톡방 메시지 만들기');
    expect(toggle()).toBeNull();
    await close();
    click('표(이미지) 공유');
    expect(checked()).toBe('true');
  });

  it('묶을 것이 없으면 토글을 내지 않는다', () => {
    spend(4);
    click('단톡방 메시지 만들기');
    expect(toggle()).toBeNull();
    expect(message()).toContain('- 친구 3 → 나: 1,000원');
  });

  it('방의 정산 현황에서도 메시지와 표에 토글을 낸다', async () => {
    const view = sampleView();
    const host = view.members[0]!;
    const others = ['민수', '수진', '지훈', '유리'].map((name, index) => ({
      ...host,
      member_id: token(`m${index}`),
      name,
      is_host: false,
    }));
    const crowd = {
      ...view,
      members: [host, ...others],
      settlement: {
        ...view.settlement,
        transfers: others.map((member) => ({
          from_member_id: member.member_id,
          to_member_id: HOST,
          amount_krw: 10_000,
          confirmed_krw: 0,
          pending_krw: 0,
          remaining_krw: 10_000,
        })),
      },
    };
    render(
      <SettlementTab
        session={{
          roomId: view.room.room_id,
          view: crowd,
          keys: { hostKey: 'h', inviteKey: 'i' },
          isHost: true,
          me: HOST,
          refresh: vi.fn(() => Promise.resolve(crowd)),
          reload: vi.fn(),
        }}
        onSend={vi.fn()}
        onPickName={vi.fn()}
        onRecord={vi.fn()}
      />,
    );
    click('단톡방 메시지 만들기');
    expect(message()).toContain('- 지영에게 각 10,000원 (4명)\n  민수, 수진, 지훈, 유리');
    fireEvent.click(toggle()!);
    expect(message()).toContain('- 유리 → 지영: 10,000원');
    await close();
    click('표(이미지) 공유');
    expect(toggle()?.getAttribute('aria-checked')).toBe('false');
    await waitFor(() => expect(drawn.at(-1)?.transfers).toHaveLength(4));
  });
});
