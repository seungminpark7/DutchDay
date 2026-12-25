import { describe, expect, it } from 'vitest';
import { addMember, createDraft, MAX_MEMBERS } from '../quick';
import {
  clampHeadcount,
  fillSlots,
  friendSlots,
  headcountDigits,
  isPristine,
  startDraft,
} from '../quick-setup';

const names = (result: ReturnType<typeof startDraft>): string[] =>
  result.ok ? result.value.members.map((member) => member.name) : [result.message];

describe('빠른 정산 인원 스테퍼', () => {
  it('2명에서 방의 상한까지만 고른다', () => {
    expect([0, 1, 4, 99].map(clampHeadcount)).toEqual([2, 2, 4, MAX_MEMBERS]);
  });

  it('직접 적은 글에서 첫 숫자만 읽는다', () => {
    const typed = ['29', '29명', '２９', '007', '0', '-5', '3.7', '12345', '', ' ', '명', 'e'];
    expect(typed.map(headcountDigits)).toEqual([
      ...['29', '29', '29', '7', '0', '5', '3', '123', '', '', '', ''],
    ]);
  });

  it('인원을 바꿔도 적은 이름은 남는다', () => {
    expect(friendSlots(['민수'], 4)).toEqual(['민수', '', '']);
    expect(friendSlots(['민수', '', '준호'], 3)).toEqual(['민수', '']);
  });

  it("바로 시작하면 '친구 1, 2…' 로 채운다", () => {
    expect(names(startDraft(createDraft(), '나', friendSlots([], 4)))).toEqual([
      '나',
      '친구 1',
      '친구 2',
      '친구 3',
    ]);
  });

  it('적은 이름과 겹치는 번호는 건너뛰고, 같은 이름은 거부한다', () => {
    expect(names(startDraft(createDraft(), '지영', ['친구 2', '', '']))).toEqual([
      '지영',
      '친구 2',
      '친구 3',
      '친구 4',
    ]);
    expect(startDraft(createDraft(), '지영', ['지영']).ok).toBe(false);
  });

  it('자주 쓰는 참여자는 빈 칸부터 채우고 모자라면 늘린다', () => {
    const { slots, result } = fillSlots('지영', ['', '준호'], ['지영', '민수', '수진']);
    expect(slots).toEqual(['민수', '준호', '수진']);
    expect([result.added, result.skipped]).toEqual([2, 1]);
  });

  it('새 계산만 처음으로 본다', () => {
    const draft = createDraft();
    expect(isPristine(draft)).toBe(true);
    const added = addMember(draft, '민수');
    expect(added.ok && isPristine(added.value)).toBe(false);
  });
});
