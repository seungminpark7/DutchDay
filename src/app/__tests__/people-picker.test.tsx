// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { saveGroup, savePeopleNames } from '../../lib/people';
import { PeoplePicker } from '../components/PeoplePicker';
import { people } from '../services';

afterEach(() => {
  cleanup();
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
