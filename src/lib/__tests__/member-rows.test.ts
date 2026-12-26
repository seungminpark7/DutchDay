import { describe, expect, it } from 'vitest';
import { canGroupMembers, groupTitle, memberRows, shareRange } from '../member-rows';
import type { CardMember } from '../member-rows';
import { layoutShareCard } from '../share-card';
import type { Measure, ShareCardData } from '../share-card';

const measure: Measure = (text, font) => [...text].length * font.size;

const NAMED = ['민수', '수진', '지훈', '유리', '태형', '서연'];
const friends = (count: number, from = 1): string[] =>
  Array.from({ length: count }, (_, index) => `친구 ${index + from}`);
const host = (name = '승민', netKrw = 965_440): CardMember => ({
  name,
  shareKrw: 34_480,
  netKrw,
});
const senders = (names: readonly string[], netKrw = -34_480, shareKrw = 34_480): CardMember[] =>
  names.map((name) => ({ name, shareKrw, netKrw }));

const card = (members: readonly CardMember[], groupMembers = true): ShareCardData => ({
  title: '회식',
  dateLabel: '12월 26일 (토)',
  totalKrw: 1_000_000,
  members,
  groupMembers,
  transfers: [],
  accounts: [],
  items: [],
  notes: [],
});
/** '참여자별 분담' 아래의 글자. */
const section = (members: readonly CardMember[], grouped = true): string[] => {
  const all = layoutShareCard(card(members, grouped), measure).ops.flatMap((op) =>
    op.kind === 'text' ? [op.text.replaceAll('\u00a0', ' ')] : [],
  );
  return all.slice(all.indexOf('참여자별 분담') + 1, -1);
};

describe('참여자별 분담 묶기', () => {
  it('3명까지는 한 사람에 한 줄이다', () => {
    const members = [host(), ...senders(NAMED.slice(0, 3))];
    expect(canGroupMembers(members)).toBe(false);
    expect(section(members)).toEqual([
      ...['승민', '받을 돈 965,440원', '분담 34,480원'],
      ...NAMED.slice(0, 3).flatMap((name) => [name, '보낼 돈 34,480원', '분담 34,480원']),
    ]);
  });

  it('실명은 4명부터 묶고 그룹 아래에 이름을 모두 적는다', () => {
    const names = [...NAMED, ...Array.from({ length: 30 }, (_, index) => `사람${index + 1}`)];
    const members = [host(), ...senders(names)];
    expect(canGroupMembers(members)).toBe(true);
    const all = section(members);
    expect(all.slice(0, 6)).toEqual([
      '승민',
      '받을 돈 965,440원',
      '분담 34,480원',
      '36명',
      '보낼 돈 각 34,480원',
      '분담 각 34,480원',
    ]);
    const listed = all.slice(6);
    expect(listed.length).toBeGreaterThan(1);
    expect(listed.join(' ').split(', ')).toEqual(names);
    expect(all.join(' ')).not.toContain('외 ');
  });

  it('기본 이름뿐이고 받는 사람만 빠지면 한 줄로 줄인다', () => {
    expect(section([host(), ...senders(friends(28))])).toEqual([
      ...['승민', '받을 돈 965,440원', '분담 34,480원'],
      ...['승민 제외 28명', '보낼 돈 각 34,480원', '분담 각 34,480원'],
    ]);
    const two = [host(), host('지영', 100), ...senders(friends(27))];
    expect(section(two)).toContain('승민, 지영 제외 27명');
  });

  it.each([
    ['이름을 넣은 사람이 섞이면', [host(), ...senders([...friends(5), '민수'])]],
    [
      '받는 사람이 아닌 두 명이 빠지면',
      [host(), ...senders(friends(1, 8), -1), ...senders(friends(6))],
    ],
    [
      '받는 사람이 4명 이상이면',
      [...friends(4, 20).map((name) => host(name, 51_720)), ...senders(friends(6))],
    ],
  ])('%s 묶은 사람의 이름을 모두 적는다', (_, members) => {
    const group = memberRows(members, true).find((row) => row.kind === 'group');
    expect(group?.except).toBeNull();
    expect(section(members).join(' ')).toContain(group!.names.join(', '));
  });

  it('1원씩 다른 분담액은 범위로, 같으면 하나로 적는다', () => {
    const members = [
      host(),
      ...senders(friends(14), -34_480, 34_483),
      ...senders(friends(14, 15), -34_480, 34_482),
    ];
    const all = section(members);
    expect(all).toContain('분담 각 34,482~34,483원');
    expect(all).toContain('보낼 돈 각 34,480원');
    expect(shareRange(19_760, 19_760)).toBe('분담 각 19,760원');
  });

  it('주고받을 금액이 다르면 따로 묶고, 적은 쪽은 한 줄씩 적는다', () => {
    const members = [
      host(),
      ...senders(friends(4), -20_000),
      ...senders(['민수'], -5_000),
      ...senders(friends(4, 5), -10_000),
      ...senders(['수진', '지훈'], -7_000),
    ];
    const rows = memberRows(members, true).map((row) =>
      row.kind === 'group' ? row.names.length : row.member.name,
    );
    expect(rows).toEqual(['승민', 4, '민수', 4, '수진', '지훈']);
  });

  it('받을 돈은 금액이 같아도 묶지 않는다', () => {
    const members = [
      ...friends(5).map((name) => host(name, 10_000)),
      ...senders(['민수'], -50_000),
    ];
    expect(canGroupMembers(members)).toBe(false);
  });

  it('잔액이 0 인 사람은 송금을 마친 쪽과 아닌 쪽을 나눠 묶는다', () => {
    const done = senders(NAMED.slice(0, 4), 0).map((member) => ({ ...member, settled: true }));
    const none = senders(friends(4), 0);
    const all = section([...done, ...none]);
    expect(all).toContain('송금 완료');
    expect(all).toContain('주고받을 돈 없음');
    expect(all.filter((line) => line === '4명')).toHaveLength(2);
    expect(section(senders(friends(5), 0))[0]).toBe('전원 5명');
    expect(groupTitle(5, [])).toBe('전원 5명');
  });

  it('이름이 길어 한 줄에 못 들어가면 줄이지 않고 금액을 다음 줄에 적는다', () => {
    const long = '가나다라마바사아자차카타파하가나다라마바';
    const all = section([host(long), ...senders(friends(8))]);
    const start = all.indexOf('보낼 돈 각 34,480원');
    expect(all.slice(3, start).join('').replaceAll(' ', '')).toBe(`${long}제외8명`);
  });

  it('끄면 모두 한 사람에 한 줄씩 적는다', () => {
    const members = [host(), ...senders(friends(28))];
    const all = section(members, false);
    expect(all).toHaveLength(29 * 3);
    expect(all).toContain('친구 28');
    expect(all).toContain('분담 34,480원');
    expect(all.join(' ')).not.toMatch(/각|제외/);
  });

  it('묶으면 표가 낮아진다', () => {
    const members = [host(), ...senders(friends(28))];
    const height = (grouped: boolean) => layoutShareCard(card(members, grouped), measure).height;
    // 28명의 두 줄(42px)이 묶음 한 자리로 줄어든다.
    expect(height(false) - height(true)).toBeGreaterThan(26 * 42);
  });
});
