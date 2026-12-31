// @vitest-environment jsdom
/** Enter('다음')로 칸을 옮기는 규칙. */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { EMPTY_ACCOUNT } from '../../lib/account-request';
import { sampleView, HOST } from '../../lib/__tests__/view-fixture';
import { AccountFields } from '../components/AccountFields';
import { AmountInput, AmountList } from '../components/AmountInput';
import { focusField, focusNextOnEnter, focusNextOr } from '../focus-next';
import { MyAccountsSheet } from '../pages/MyAccountsSheet';
import { QuickPage } from '../pages/QuickPage';
import { AccountForm } from '../pages/room/AccountForm';
import { ExpenseSheet } from '../pages/room/ExpenseSheet';
import type { RoomSession } from '../pages/room/session';
import { api } from '../services';
import { useQuickStore } from '../stores/useQuickStore';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useQuickStore.getState().reset();
  window.localStorage.clear();
});

const box = (name: string | RegExp) => screen.getByRole<HTMLInputElement>('textbox', { name });
/** 그 칸에서 Enter 를 누른다. 기본 동작을 막았으면 true. */
const enter = (input: HTMLElement, init: object = {}): boolean => {
  input.focus();
  return !fireEvent.keyDown(input, { key: 'Enter', ...init });
};
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const fill = (name: string | RegExp, value: string) =>
  fireEvent.change(box(name), { target: { value } });

const quick = () =>
  render(
    <MemoryRouter>
      <QuickPage />
    </MemoryRouter>,
  );

/** 방의 '지출 추가' 시트. 저장 요청은 끝나지 않는다. */
const sheet = () => {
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
  const create = vi.spyOn(api, 'createExpense').mockReturnValue(new Promise(() => {}));
  render(
    <ExpenseSheet
      session={session}
      target="new"
      onClose={vi.fn()}
      onBatch={vi.fn()}
      onNotice={vi.fn()}
    />,
  );
  return create;
};

describe('focusNextOnEnter', () => {
  const fields = () =>
    render(
      <div onKeyDown={focusNextOnEnter}>
        <input aria-label="첫째" />
        <input aria-label="막힌 칸" disabled />
        <fieldset disabled>
          <input aria-label="막힌 묶음" />
        </fieldset>
        <details>
          <summary>접힘</summary>
          <input aria-label="접힌 칸" />
        </details>
        <input type="checkbox" aria-label="체크" />
        <details open>
          <summary>펼침</summary>
          <input aria-label="펼친 칸" />
        </details>
        <input aria-label="마지막" />
      </div>,
    );

  it('막힌 칸, 닫힌 details, 체크박스를 건너뛰고 마지막에서는 키보드만 닫는다', () => {
    fields();
    expect(enter(box('첫째'))).toBe(true);
    expect(document.activeElement).toBe(box('펼친 칸'));
    expect(enter(box('펼친 칸'))).toBe(true);
    expect(document.activeElement).toBe(box('마지막'));
    expect(enter(box('마지막'))).toBe(true);
    expect(document.activeElement).toBe(document.body);
  });

  it.each([
    ['조합 중', { isComposing: true }],
    ['Safari 의 조합 확정', { keyCode: 229 }],
    ['누르고 있어 반복된', { repeat: true }],
    ['다른 키', { key: 'a' }],
  ])('%s 입력에는 옮기지 않는다', (_name, init) => {
    fields();
    expect(enter(box('첫째'), init)).toBe(false);
    expect(document.activeElement).toBe(box('첫째'));
  });

  it('시트 안의 마지막 칸이면 초점은 시트에 남아 Esc 로 닫을 수 있다', () => {
    render(
      <div role="dialog" tabIndex={-1} onKeyDown={focusNextOnEnter}>
        <input aria-label="마지막" />
      </div>,
    );
    enter(box('마지막'));
    expect(document.activeElement).toBe(screen.getByRole('dialog'));
  });
});

describe('숨긴 칸과 묶음 밖의 칸', () => {
  it('hidden, inert, display:none 인 칸과 그 안의 칸은 건너뛴다', () => {
    render(
      <div onKeyDown={focusNextOnEnter}>
        <input aria-label="첫째" />
        <input data-testid="skip" hidden />
        <div hidden>
          <input data-testid="skip" />
        </div>
        <div inert>
          <input data-testid="skip" />
        </div>
        <input data-testid="skip" style={{ display: 'none' }} />
        <div style={{ display: 'none' }}>
          <p>
            <input data-testid="skip" />
          </p>
        </div>
        <input aria-label="마지막" />
      </div>,
    );
    enter(box('첫째'));
    expect(document.activeElement).toBe(box('마지막'));
    const skipped = screen.getAllByTestId<HTMLInputElement>('skip');
    expect(skipped).toHaveLength(5);
    for (const input of skipped) {
      box('첫째').focus();
      focusField(input);
      expect(document.activeElement).toBe(document.body);
    }
  });

  it('묶음에 없는 칸에서는 묶음의 첫 칸으로 가지 않는다', () => {
    render(
      <>
        <div data-testid="group">
          <input aria-label="안" />
        </div>
        <input aria-label="밖" />
      </>,
    );
    box('밖').focus();
    const onLast = vi.fn();
    focusNextOr(screen.getByTestId('group'), box('밖'), onLast);
    expect(onLast).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(box('밖'));
  });

  it('체크박스에서 누른 Enter 로는 옮기지 않는다', () => {
    render(
      <div onKeyDown={focusNextOnEnter}>
        <input type="checkbox" aria-label="체크" />
        <input aria-label="다음" />
      </div>,
    );
    const check = screen.getByRole('checkbox');
    expect(enter(check)).toBe(false);
    expect(document.activeElement).toBe(check);
  });
});

describe('입력 칸마다의 이동', () => {
  it("금액 칸의 키보드 글자는 '완료'가 기본이고, 정한 곳만 '다음'이다", () => {
    render(
      <>
        <AmountInput label="기본" value="" onChange={() => {}} />
        <AmountInput label="이어짐" value="" enterKeyHint="next" onChange={() => {}} />
      </>,
    );
    expect(box('기본').getAttribute('enterkeyhint')).toBe('done');
    expect(box('이어짐').getAttribute('enterkeyhint')).toBe('next');
  });

  it('계좌: 번호 → 예금주 → 카카오페이로 가고 마지막은 저장하지 않는다', () => {
    function Fields() {
      const [value, setValue] = useState(EMPTY_ACCOUNT);
      return <AccountFields value={value} onChange={(patch) => setValue({ ...value, ...patch })} />;
    }
    render(<Fields />);
    fireEvent.change(screen.getByLabelText('은행'), { target: { value: 'direct' } });
    const order = ['은행 · 증권사 이름', '계좌번호', '예금주', '카카오페이 송금 링크 (선택)'];
    order.forEach((name, index) => {
      expect(box(name).getAttribute('enterkeyhint')).toBe(
        index === order.length - 1 ? 'done' : 'next',
      );
      enter(box(name));
      const next = order[index + 1];
      expect(document.activeElement).toBe(next ? box(next) : document.body);
    });
  });

  const ACCOUNT = ['계좌번호', '예금주', '카카오페이 송금 링크 (선택)'];
  const ALIAS = '계좌 별칭 (선택)';

  it('내 계좌: 카카오페이 다음에 별칭으로 가고, 별칭에서 저장하지 않고 키보드만 닫는다', () => {
    render(<MyAccountsSheet onClose={() => {}} />);
    walk([...ACCOUNT, ALIAS]);
    expect(document.activeElement).toBe(screen.getByRole('dialog'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('방의 계좌: 별칭은 저장하기를 켠 때만 이어지고, 끄면 카카오페이에서 끝난다', () => {
    const view = sampleView();
    const run = vi.fn();
    render(
      <AccountForm
        session={{ roomId: view.room.room_id, view, keys: {} } as RoomSession}
        member={view.members[0]!}
        write={{ busy: false, error: null, setError: () => {}, run }}
        onDone={() => {}}
      />,
    );
    walk(ACCOUNT);
    expect(document.activeElement).toBe(document.body);
    fireEvent.click(screen.getByRole('checkbox', { name: /계좌 저장하기/ }));
    walk([...ACCOUNT, ALIAS]);
    expect(document.activeElement).toBe(document.body);
    fireEvent.click(screen.getByRole('checkbox', { name: /계좌 저장하기/ }));
    walk(ACCOUNT);
    expect(run).not.toHaveBeenCalled();
  });

  it("방의 '더 보기': 차수·환율·메모는 '완료'이고, Enter 의 기본 동작을 막고 저장한다", () => {
    const create = sheet();
    click(/더 보기/);
    fireEvent.change(screen.getByLabelText('통화'), { target: { value: 'JPY' } });
    const names = ['차수', /^환율/, /^실제 카드 청구액/, '메모'];
    for (const name of names) {
      expect(box(name).getAttribute('enterkeyhint')).toBe('done');
      // 금액이 비어 저장은 막히고, 고칠 칸으로 초점이 간다.
      expect(enter(box(name))).toBe(true);
      expect(document.activeElement).toBe(box('현지 금액 (JPY)'));
    }
    expect(enter(box('내용'))).toBe(true);
    fill('현지 금액 (JPY)', '5000');
    fill(/^환율/, '900');
    expect(enter(box(/^환율/))).toBe(true);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('빠른 정산의 이름 넣기: 마지막 친구에서 시작하지 않고 키보드만 닫는다', () => {
    quick();
    click('이름 넣고 시작');
    enter(box('내 닉네임 (총무)'));
    expect(document.activeElement).toBe(box('친구 1 이름'));
    const last = screen.getAllByRole('textbox', { name: /^친구 \d+ 이름$/ }).at(-1)!;
    expect(last.getAttribute('enterkeyhint')).toBe('done');
    enter(last);
    expect(document.activeElement).toBe(document.body);
    expect(screen.getByRole('button', { name: '시작하기' })).toBeTruthy();
  });

  it('빠른 정산의 지출: 방과 같이 금액 → 내용으로 가고, 내용과 차수에서 넣는다', () => {
    quick();
    click('바로 시작');
    const saved = () => useQuickStore.getState().draft.expenses;
    expect(box('금액').getAttribute('enterkeyhint')).toBe('next');
    for (const name of ['내용', '차수']) {
      expect(box(name).getAttribute('enterkeyhint')).toBe('done');
    }
    fill('금액', '30000');
    // 한글을 조합하는 중의 Enter 로는 옮기지 않는다.
    enter(box('금액'), { isComposing: true });
    expect(document.activeElement).toBe(box('금액'));
    expect(enter(box('금액'))).toBe(true);
    expect(document.activeElement).toBe(box('내용'));
    // 누르고 있던 Enter 가 옮긴 칸에서 저장을 누르지 않는다.
    enter(box('내용'), { repeat: true });
    enter(box('내용'), { isComposing: true });
    expect(saved()).toHaveLength(0);
    expect(enter(box('내용'))).toBe(true);
    expect(saved()).toHaveLength(1);

    fill('금액', '20000');
    fill('차수', '뒤풀이');
    expect(enter(box('차수'))).toBe(true);
    expect(saved().map(({ roundLabel }) => roundLabel)).toEqual(['1차', '뒤풀이']);
  });

  it('빠른 정산과 방의 지출은 적는 칸의 순서와 키보드 글자가 같다', () => {
    const order = () => {
      const fields = [...document.querySelectorAll<HTMLInputElement>('input[data-field]')];
      return fields.map((input) => [input.dataset.field, input.getAttribute('enterkeyhint')]);
    };
    const room = [
      ['amount', 'next'],
      ['title', 'done'],
    ];
    sheet();
    expect(order()).toEqual(room);
    cleanup();
    quick();
    click('바로 시작');
    // 차수는 내용 뒤에 둔다. 방에서는 '더 보기' 안에 있다.
    expect(order()).toEqual([...room, ['roundLabel', 'done']]);
  });

  it('방의 지출: 열 때는 어느 칸에도 초점을 두지 않아 사진·음성 버튼을 가리지 않는다', () => {
    sheet();
    expect(document.activeElement).toBe(screen.getByRole('dialog', { name: '지출 추가' }));
  });

  it('방의 지출: 원화와 외화 금액 모두 내용으로 가고, 내용에서 저장한다', () => {
    const create = sheet();
    fireEvent.change(box('금액'), { target: { value: '30000' } });
    enter(box('금액'));
    expect(document.activeElement).toBe(box('내용'));
    expect(create).not.toHaveBeenCalled();

    click(/더 보기/);
    fireEvent.change(screen.getByLabelText('통화'), { target: { value: 'JPY' } });
    const foreign = box('현지 금액 (JPY)');
    expect(foreign.getAttribute('enterkeyhint')).toBe('next');
    enter(foreign);
    expect(document.activeElement).toBe(box('내용'));
    expect(create).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('통화'), { target: { value: '' } });
    fireEvent.change(box('금액'), { target: { value: '30000' } });
    fireEvent.change(box('내용'), { target: { value: '저녁' } });
    enter(box('내용'));
    expect(create).toHaveBeenCalledTimes(1);
  });
});

/** 이어진 금액 칸들: 앞의 칸은 '다음', 마지막 칸만 '완료'다. Enter 를 누르며 끝까지 간다. */
const walk = (names: readonly string[]) => {
  names.forEach((name, index) => {
    const next = names[index + 1];
    expect(box(name).getAttribute('enterkeyhint')).toBe(next ? 'next' : 'done');
    if (!next) return;
    // 조합 중이거나 누르고 있어 반복된 Enter 로는 옮기지 않는다.
    enter(box(name), { isComposing: true });
    enter(box(name), { repeat: true });
    expect(document.activeElement).toBe(box(name));
    expect(enter(box(name))).toBe(true);
    expect(document.activeElement).toBe(box(next));
  });
  enter(box(names.at(-1)!));
};

describe('여러 사람의 금액', () => {
  it('빠른 정산의 분할 결제와 직접 지정: 다음 사람으로 가고 마지막 사람에서 넣는다', () => {
    quick();
    click('바로 시작');
    const saved = () => useQuickStore.getState().draft.expenses;
    const payers = within(screen.getByRole('group', { name: '결제한 사람' }));
    fill('금액', '30000');
    fireEvent.click(payers.getByRole('button', { name: '분할 결제' }));
    for (const name of ['친구 1', '친구 2']) {
      fireEvent.click(payers.getByRole('button', { name }));
    }
    const names = ['나 결제 금액', '친구 1 결제 금액', '친구 2 결제 금액'];
    for (const name of names) fill(name, '10000');
    walk(names);
    expect(saved()).toHaveLength(1);

    fill('금액', '40000');
    click('직접 지정');
    const shares = ['나', '친구 1', '친구 2', '친구 3'];
    for (const name of shares) fill(name, '10000');
    walk(shares);
    expect(saved()).toHaveLength(2);
  });

  it('방의 직접 지정과 혼자 먹은 금액: 마지막 사람에서만 저장한다', () => {
    const create = sheet();
    fill('금액', '30000');
    click(/더 보기/);
    fireEvent.click(screen.getByText('혼자 먹은 것 빼기'));
    screen.getByText('혼자 먹은 것 빼기').closest('details')!.open = true;
    const names = (suffix: string) =>
      screen
        .getAllByRole('textbox', { name: new RegExp(`${suffix}$`) })
        .map((input) => input.getAttribute('aria-label')!);
    const deductions = names('혼자 먹은 금액');
    expect(deductions.length).toBeGreaterThan(1);
    // 비운 금액은 없는 것이라 저장까지 간다.
    walk(deductions);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('막힌 칸은 건너뛰고, 뒤에 적을 칸이 없으면 마지막으로 본다', () => {
    const onEnter = vi.fn();
    const item = (id: string) => ({
      id,
      label: id,
      value: '',
      field: `exact:${id}` as const,
      onChange: () => {},
    });
    render(<AmountList items={['가', '나', '다', '라'].map(item)} onEnter={onEnter} />);
    box('나').disabled = true;
    box('라').disabled = true;
    enter(box('가'));
    expect(document.activeElement).toBe(box('다'));
    expect(onEnter).not.toHaveBeenCalled();
    enter(box('다'));
    expect(onEnter).toHaveBeenCalledTimes(1);
  });
});

describe('빠른 정산에서 지출을 넣은 뒤의 초점', () => {
  const start = () => {
    quick();
    click('바로 시작');
  };
  const count = () => useQuickStore.getState().draft.expenses.length;
  const add = (title: string, by: () => void) => {
    fill('금액', '30000');
    fill('내용', title);
    box('내용').focus();
    by();
  };
  const byEnter = () => void enter(box('내용'));
  const byButton = () => click('지출 추가');

  it("Enter 로 넣으면 첫 칸인 '금액'으로 옮겨 이어 적는다", () => {
    start();
    add('저녁', byEnter);
    expect(count()).toBe(1);
    expect(document.activeElement).toBe(box('금액'));
    expect(box('금액').value).toBe('');
    expect(box('차수').placeholder).toBe('2차');
    add('노래방', byEnter);
    expect(count()).toBe(2);
    expect(document.activeElement).toBe(box('금액'));
  });

  it('직접 지정의 마지막 칸에서 Enter 로 넣어도 같다', () => {
    start();
    fill('금액', '4000');
    click('직접 지정');
    for (const name of ['나', '친구 1', '친구 2', '친구 3']) fill(name, '1000');
    enter(box('친구 3'));
    expect(count()).toBe(1);
    expect(document.activeElement).toBe(box('금액'));
  });

  it("'지출 추가'를 누르면 키보드를 닫고 어느 칸으로도 옮기지 않는다", () => {
    start();
    add('저녁', byButton);
    expect(count()).toBe(1);
    expect(document.activeElement).toBe(document.body);
  });

  it.each([
    ['Enter', byEnter],
    ['버튼', () => click('수정 완료')],
  ])('%s 로 수정을 마치면 키보드를 닫는다', (_, by) => {
    start();
    add('저녁', byButton);
    fireEvent.click(screen.getByRole('button', { name: /수정$/ }));
    add('저녁 식사', by);
    expect(useQuickStore.getState().draft.expenses.map(({ title }) => title)).toEqual([
      '저녁 식사',
    ]);
    expect(document.activeElement).toBe(document.body);
  });

  it('Enter 로 넣다 검증에 걸리면 걸린 칸으로 옮긴다', () => {
    start();
    fill('내용', '저녁');
    enter(box('내용'));
    expect(count()).toBe(0);
    expect(document.activeElement).toBe(box('금액'));
    expect(screen.getByRole('alert').textContent).toContain('금액을 입력해 주세요.');
  });
});

describe('검증에 걸린 칸으로 옮기기', () => {
  /** jsdom 에는 scrollIntoView 가 없다. */
  const scrolled = vi.fn();
  beforeEach(() => {
    scrolled.mockClear();
    Element.prototype.scrollIntoView = function (this: Element, options) {
      scrolled(this, options);
    };
  });
  afterEach(() => {
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  });
  const expectAt = (name: string | RegExp, message: string) => {
    expect(screen.getByRole('alert').textContent).toContain(message);
    expect(document.activeElement).toBe(box(name));
    expect(scrolled).toHaveBeenLastCalledWith(box(name), { block: 'center' });
  };

  it('빠른 정산: 총 금액, 분할 결제, 직접 지정, 내용', () => {
    quick();
    click('바로 시작');
    click('지출 추가');
    expectAt('금액', '금액을 입력해 주세요.');

    fill('금액', '30000');
    const payers = within(screen.getByRole('group', { name: '결제한 사람' }));
    fireEvent.click(payers.getByRole('button', { name: '분할 결제' }));
    fireEvent.click(payers.getByRole('button', { name: '친구 1' }));
    fireEvent.click(payers.getByRole('button', { name: '친구 2' }));
    fill('나 결제 금액', '10000');
    fill('친구 1 결제 금액', '0');
    click('지출 추가');
    expectAt('친구 1 결제 금액', '사람마다 금액을');
    fill('친구 1 결제 금액', '10000');
    fill('친구 2 결제 금액', '5000');
    click('지출 추가');
    expectAt('친구 2 결제 금액', '분할 결제한 금액의 합이');

    fireEvent.click(payers.getByRole('button', { name: '분할 결제' }));
    click('직접 지정');
    fill('나', '10000');
    click('지출 추가');
    expectAt('친구 1', '나눈 금액의 합이');
    for (const name of ['친구 1', '친구 2', '친구 3']) fill(name, '1000');
    click('지출 추가');
    expectAt('친구 3', '나눈 금액의 합이');

    fill('내용', '000-000000-000');
    click('지출 추가');
    expectAt('내용', '계좌번호');
    expect(useQuickStore.getState().draft.expenses).toHaveLength(0);
  });

  it('방의 지출: 원화와 외화 금액, 접어 둔 칸까지 펼쳐서 옮긴다', () => {
    const create = sheet();
    click('추가하기');
    expectAt('금액', '금액을 입력해 주세요.');

    fill('금액', '30000');
    click('분할 결제');
    const people = within(screen.getByRole('group', { name: '결제한 사람' }));
    fireEvent.click(people.getAllByRole('button', { pressed: false })[0]!);
    const paid = screen.getAllByRole<HTMLInputElement>('textbox', { name: /결제 금액$/ });
    expect(paid).toHaveLength(2);
    fireEvent.change(paid[0]!, { target: { value: '10000' } });
    click('추가하기');
    expectAt(paid[1]!.getAttribute('aria-label')!, '사람마다 금액을');
    fireEvent.change(paid[1]!, { target: { value: '10000' } });
    click('추가하기');
    expectAt(paid[1]!.getAttribute('aria-label')!, '분할 결제한 금액의 합이');
    click('분할 결제');

    click(/더 보기/);
    click('직접 지정');
    click(/접기/);
    click('추가하기');
    const shares = screen.getAllByRole('textbox', { name: / 몫$/ });
    expectAt(shares[0]!.getAttribute('aria-label')!, '나눈 금액의 합이');

    click('균등');
    const [first] = screen.getAllByRole('textbox', { name: /혼자 먹은 금액$/, hidden: true });
    fireEvent.change(first!, { target: { value: '90000' } });
    click(/접기/);
    click('추가하기');
    expectAt(first!.getAttribute('aria-label')!, '혼자 먹은 금액이 지출 금액보다');

    fireEvent.change(screen.getByLabelText('통화'), { target: { value: 'JPY' } });
    fill('현지 금액 (JPY)', '');
    click('추가하기');
    expectAt('현지 금액 (JPY)', '현지 금액을 확인해 주세요.');
    fill('현지 금액 (JPY)', '5000');
    fill(/^환율/, '');
    click(/접기/);
    click('추가하기');
    expectAt(/^환율/, '환율을 확인해 주세요.');
    expect(create).not.toHaveBeenCalled();
  });

  it('적는 칸이 없는 문제에는 초점을 옮기지 않고, 맨 아래의 오류 글을 보인다', () => {
    sheet();
    fill('금액', '30000');
    click('분할 결제');
    click('추가하기');
    expect(screen.getByRole('alert').textContent).toContain('두 명 이상');
    expect(document.activeElement).toBe(screen.getByRole('dialog', { name: '지출 추가' }));
    expect(scrolled.mock.calls).toEqual([
      [screen.getByRole('alert').parentElement, { block: 'nearest' }],
    ]);
  });
});
