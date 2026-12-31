// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { saveGroup, savePeopleNames } from '../../lib/people';
import { MemoryRouter } from 'react-router-dom';
import { PeoplePicker } from '../components/PeoplePicker';
import { QuickPage } from '../pages/QuickPage';
import { people } from '../services';
import { useQuickStore } from '../stores/useQuickStore';

afterEach(async () => {
  cleanup();
  // 닫힌 시트가 걸어 둔 history 정리를 window 가 있는 동안 끝낸다.
  await new Promise((done) => setTimeout(done, 0));
  useQuickStore.getState().reset();
  await people.change(() => ({ names: [], groups: [] }));
  window.localStorage.clear();
});

const NAMES = ['가', '나', '다', '라', '마', '바', '사'];
const shown = (suffix: RegExp) => screen.queryAllByRole('button', { name: suffix });

describe('자주 쓰는 참여자 칩', () => {
  it('그룹 4개와 6명까지만 보이고, 더 보기와 접기로 오간다', async () => {
    await people.change((now) => savePeopleNames(now, NAMES.join(',')));
    for (const group of ['1조', '2조', '3조', '4조', '5조']) {
      await people.change((now) => saveGroup(now, group, ['가']));
    }
    render(<PeoplePicker current={[]} onPick={() => ''} />);
    expect(shown(/그룹 1명 넣기$/)).toHaveLength(4);
    expect(shown(/^. 넣기$/)).toHaveLength(6);
    expect(screen.getByRole('button', { name: '가 넣기' }).textContent).toBe('가');

    fireEvent.click(screen.getByRole('button', { name: '더 보기' }));
    expect(shown(/그룹 1명 넣기$/)).toHaveLength(5);
    expect(shown(/^. 넣기$/)).toHaveLength(7);

    fireEvent.click(screen.getByRole('button', { name: '접기' }));
    expect(shown(/^. 넣기$/)).toHaveLength(6);
  });
});

describe("빠른 정산의 '지금 넣은 참여자 저장'", () => {
  const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
  const fill = (name: string, value: string) =>
    fireEvent.change(screen.getByRole('textbox', { name }), { target: { value } });
  const manage = () => {
    click('자주 쓰는 참여자 관리');
    return within(screen.getByRole('dialog', { name: '자주 쓰는 참여자' }));
  };
  const SAVE = /^지금 넣은 참여자/;
  const open = () => {
    render(
      <MemoryRouter>
        <QuickPage />
      </MemoryRouter>,
    );
    click('이름 넣고 시작');
  };

  it("친구를 적지 않았으면 기본값 '나'를 저장하라고 하지 않는다", () => {
    open();
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: /^내 닉네임/ }).value).toBe('나');
    expect(manage().queryByRole('button', { name: SAVE })).toBeNull();
  });

  it('친구 칸에 적은 이름만 저장한다', async () => {
    open();
    fill('친구 1 이름', ' 지영 ');
    fill('친구 3 이름', '민수');
    const sheet = manage();
    fireEvent.click(sheet.getByRole('button', { name: '지금 넣은 참여자 2명 저장' }));
    await waitFor(() => expect(people.getSnapshot().value.names).toEqual(['지영', '민수']));
  });

  it("시작한 뒤의 '함께한 사람'에서도 나를 빼고 저장한다", async () => {
    open();
    for (const [index, name] of ['지영', '민수', '하나'].entries()) {
      fill(`친구 ${index + 1} 이름`, name);
    }
    click('시작하기');
    const sheet = manage();
    fireEvent.click(sheet.getByRole('button', { name: '지금 넣은 참여자 3명 저장' }));
    await waitFor(() => expect(people.getSnapshot().value.names).toEqual(['지영', '민수', '하나']));
  });

  it('저장해 둔 이름이 내 이름과 같아도 두 번 넣지 않는다', async () => {
    await people.change((now) => savePeopleNames(now, '나,지영'));
    open();
    click('나 넣기');
    expect(screen.getByText(/^넣을 사람이 없어요\./)).toBeTruthy();
    click('지영 넣기');
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: '친구 1 이름' }).value).toBe(
      '지영',
    );
  });
});
