import { describe, expect, it } from 'vitest';
import {
  addPeople,
  mergePeople,
  NO_PEOPLE,
  parsePeople,
  removeGroup,
  removePerson,
  saveGroup,
  savePeopleNames,
} from '../people';
import type { People } from '../people';
import { MAX_GROUPS, MAX_PEOPLE } from '../preset-limits';
import { PresetError } from '../preset-store';

const names = (count: number, prefix = '친구'): string[] =>
  Array.from({ length: count }, (_, index) => `${prefix}${index}`);
const CLUB: People = saveGroup(savePeopleNames(NO_PEOPLE, '하나, 두리, 세찬'), '등산', [
  '하나',
  '두리',
]);

describe('자주 쓰는 참여자', () => {
  it('쉼표로 여러 명을 넣고, 이미 있는 이름은 그대로 둔다', () => {
    expect(savePeopleNames(CLUB, '세찬， 네모').names).toEqual(['하나', '두리', '세찬', '네모']);
    expect(() => savePeopleNames(CLUB, ' , ')).toThrow(PresetError);
    expect(() => savePeopleNames(CLUB, '가'.repeat(21))).toThrow(PresetError);
    const full: People = { names: names(MAX_PEOPLE), groups: [] };
    expect(() => savePeopleNames(full, '한 명 더')).toThrow('100명');
    expect(savePeopleNames(full, '친구0')).toEqual(full);
  });

  it('그룹은 같은 이름이면 바꿔 쓰고, 처음 보는 이름은 참여자에도 넣는다', () => {
    const next = saveGroup(CLUB, '등산', ['세찬', '다섯']);
    expect(next.groups).toEqual([{ name: '등산', members: ['세찬', '다섯'] }]);
    expect(next.names).toContain('다섯');
    expect(() => saveGroup(CLUB, '빈 그룹', [])).toThrow(PresetError);
    expect(() => saveGroup(CLUB, ' ', ['하나'])).toThrow(PresetError);
    const full = names(MAX_GROUPS, '모임').reduce<People>(
      (people, name) => saveGroup(people, name, ['하나']),
      NO_PEOPLE,
    );
    expect(() => saveGroup(full, '하나 더', ['하나'])).toThrow('30개');
    expect(saveGroup(full, '모임0', ['하나']).groups).toHaveLength(MAX_GROUPS);
    expect(removeGroup(CLUB, '등산')).toEqual({ ...CLUB, groups: [] });
  });

  it('참여자를 지우면 그룹에서도 빠지고, 빈 그룹은 사라진다', () => {
    const one = removePerson(CLUB, '하나');
    expect(one).toEqual({ names: ['두리', '세찬'], groups: [{ name: '등산', members: ['두리'] }] });
    expect(removePerson(one, '두리').groups).toEqual([]);
  });

  it('손상된 값은 쓸 수 있는 것만 남긴다', () => {
    expect(parsePeople('글자')).toEqual(NO_PEOPLE);
    expect(
      parsePeople({
        names: ['하나', '하나', 1, '가'.repeat(21), ' 빈칸 '],
        groups: [
          { name: '등산', members: ['하나', '없는 사람'] },
          { name: '등산', members: ['하나'] },
          { name: '빈', members: ['없는 사람'] },
          null,
        ],
      }),
    ).toEqual({ names: ['하나'], groups: [{ name: '등산', members: ['하나'] }] });
  });

  it('합치면 같은 그룹의 참여자를 모으고, 넘친 것은 남긴다', () => {
    const { value, left } = mergePeople(CLUB, saveGroup(NO_PEOPLE, '등산', ['두리', '네모']));
    expect(value.names).toEqual(['하나', '두리', '세찬', '네모']);
    expect(value.groups).toEqual([{ name: '등산', members: ['하나', '두리', '네모'] }]);
    expect(left).toEqual(NO_PEOPLE);

    const full: People = { names: names(MAX_PEOPLE - 1), groups: [] };
    const over = mergePeople(full, CLUB);
    expect(over.value.names).toHaveLength(MAX_PEOPLE);
    // 넘친 그룹의 참여자는 그룹과 함께 이 기기에 남는다.
    expect(over.left).toEqual({
      names: ['하나', '두리', '세찬'],
      groups: [{ name: '등산', members: ['하나', '두리'] }],
    });
  });

  it('한 번에 넣을 때 중복을 빼고 방의 상한에서 멈춘다', () => {
    expect(addPeople(['하나'], ['하나', '두리', '두리', '세찬'], 50)).toEqual({
      names: ['하나', '두리', '세찬'],
      added: 2,
      skipped: 1,
    });
    const nearly = names(49);
    expect(addPeople(nearly, ['하나', '두리'], 50)).toMatchObject({ added: 1, skipped: 1 });
    expect(addPeople(names(50), ['하나'], 50)).toMatchObject({ added: 0, skipped: 1 });
  });
});
