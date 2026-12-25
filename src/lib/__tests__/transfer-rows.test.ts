import { describe, expect, it } from 'vitest';
import type { RoomView } from '../api-types';
import { buildGroupMessage } from '../messages';
import { roomShareCard } from '../share-card-data';
import { layoutShareCard } from '../share-card';
import type { Measure } from '../share-card';
import {
  canGroup,
  orderTransfers,
  plainEntry,
  transferLines,
  transferRows,
} from '../transfer-rows';
import type { TransferEntry } from '../transfer-rows';
import { token } from './memory';
import { HOST, sampleView } from './view-fixture';

const NAMED = ['민수', '수진', '지훈', '유리', '태형', '서연', '하준', '도윤'];
const friends = (count: number): string[] =>
  Array.from({ length: count }, (_, index) => `친구 ${index + 1}`);

/** 모두가 승민에게 보낸다. 이름을 ID 로도 쓴다. */
const toHost = (names: readonly string[], krw: number | ((name: string) => number) = 35_000) =>
  names.map((name): TransferEntry =>
    plainEntry({
      fromId: name,
      toId: '승민',
      fromName: name,
      toName: '승민',
      amountKrw: typeof krw === 'number' ? krw : krw(name),
    }),
  );
const lines = (entries: readonly TransferEntry[], memberIds: readonly string[], grouped = true) =>
  transferLines(transferRows(entries, { memberIds, grouped }));

describe('보낼 돈의 순서', () => {
  it('엔진의 순서와 관계없이 참여자를 등록한 순서로 늘어놓는다', () => {
    const members = ['승민', ...friends(12)];
    const shuffled = toHost(['친구 10', '친구 2', '친구 12', '친구 1', '친구 3', '친구 11']);
    expect(orderTransfers(shuffled, members, (line) => line).map((line) => line.fromName)).toEqual([
      ...['친구 1', '친구 2', '친구 3', '친구 10', '친구 11', '친구 12'],
    ]);
  });

  it('한 사람이 여럿에게 보내면 받는 사람의 등록 순서를 따르고, 모르는 ID 는 뒤로 보낸다', () => {
    const pairs = [
      { fromId: 'x', toId: 'a' },
      { fromId: 'c', toId: 'b' },
      { fromId: 'c', toId: 'a' },
    ];
    expect(orderTransfers(pairs, ['a', 'b', 'c'], (line) => line)).toEqual([
      { fromId: 'c', toId: 'a' },
      { fromId: 'c', toId: 'b' },
      { fromId: 'x', toId: 'a' },
    ]);
  });
});

describe('같은 금액 묶기', () => {
  it('3명까지는 한 사람에 한 줄, 4명부터 묶어 보낼 사람을 모두 적는다', () => {
    const three = toHost(NAMED.slice(0, 3));
    expect(canGroup(three)).toBe(false);
    expect(lines(three, ['승민', ...NAMED.slice(0, 3)])).toEqual([
      '- 민수 → 승민: 35,000원',
      '- 수진 → 승민: 35,000원',
      '- 지훈 → 승민: 35,000원',
    ]);
    const eight = toHost(NAMED);
    expect(canGroup(eight)).toBe(true);
    expect(lines(eight, ['승민', ...NAMED])).toEqual([
      '- 승민에게 각 35,000원 (8명)',
      '  민수, 수진, 지훈, 유리, 태형, 서연, 하준, 도윤',
    ]);
  });

  it('많아도 외 N명으로 줄이지 않는다', () => {
    const many = Array.from({ length: 49 }, (_, index) => `사람${index + 1}`);
    const [, names] = lines(toHost(many), ['승민', ...many]);
    expect(names?.trim().split(', ')).toEqual(many);
  });

  it('금액이나 받는 사람이 다르면 나누고, 묶음은 첫 사람의 자리에 놓는다', () => {
    const entries = toHost(NAMED.slice(0, 6), (name) => (name === '수진' ? 10_000 : 35_000));
    expect(lines(entries, ['승민', ...NAMED])).toEqual([
      '- 승민에게 각 35,000원 (5명)',
      '  민수, 지훈, 유리, 태형, 서연',
      '- 수진 → 승민: 10,000원',
    ]);
    const split = toHost(NAMED.slice(0, 6)).map((line, index) =>
      index % 2 ? { ...line, toId: '유나', toName: '유나' } : line,
    );
    expect(canGroup(split)).toBe(false);
  });

  it('확인 대기가 섞인 줄은 묶지 않는다', () => {
    const entries = toHost(NAMED.slice(0, 5)).map((line, index) =>
      index === 0 ? { ...line, amount: '35,000원 (확인 대기)', groupKrw: null } : line,
    );
    expect(lines(entries, ['승민', ...NAMED.slice(0, 5)])[0]).toBe(
      '- 민수 → 승민: 35,000원 (확인 대기)',
    );
    expect(lines(entries, ['승민', ...NAMED.slice(0, 5)])[1]).toBe('- 승민에게 각 35,000원 (4명)');
  });

  it('모두 기본 이름이고 받는 사람을 뺀 전원이 같은 금액이면 한 줄로 줄인다', () => {
    const names = friends(28);
    expect(lines(toHost(names, 34_480), ['승민', ...names])).toEqual([
      '- 승민 제외 28명 → 승민  각 34,480원',
    ]);
  });

  it.each([
    ['한 명이라도 이름을 넣었을 때', ['승민', ...friends(7), '민수'], [...friends(7), '민수']],
    ['보내지 않는 사람이 있을 때', ['승민', ...friends(9)], friends(8)],
  ])('%s 는 이름을 모두 적는다', (_, members, senders) => {
    expect(lines(toHost(senders), members)).toEqual([
      '- 승민에게 각 35,000원 (8명)',
      `  ${senders.join(', ')}`,
    ]);
  });

  it('끄면 한 사람에 한 줄씩 모두 적는다', () => {
    const names = friends(28);
    const rows = lines(toHost(names, 34_480), ['승민', ...names], false);
    expect(rows).toEqual(names.map((name) => `- ${name} → 승민: 34,480원`));
  });

  it('보낼 돈이 없으면 그렇게 적는다', () => {
    expect(lines([], ['승민'])).toEqual(['- 보낼 돈이 없어요']);
  });
});

describe('방의 메시지와 정산표', () => {
  /** 지영(총무)에게 모두가 10,000원씩 보낸다. 송금은 거꾸로 온다. */
  const crowd = (names: readonly string[]): RoomView => {
    const view = sampleView();
    const host = view.members[0]!;
    const others = names.map((name, index) => ({
      ...host,
      member_id: token(`m${index}`),
      name,
      is_host: false,
    }));
    return {
      ...view,
      members: [host, ...others],
      settlement: {
        ...view.settlement,
        transfers: others
          .map((member) => ({
            from_member_id: member.member_id,
            to_member_id: HOST,
            amount_krw: 10_000,
            confirmed_krw: 0,
            pending_krw: 0,
            remaining_krw: 10_000,
          }))
          .reverse(),
      },
    };
  };
  const measure: Measure = (text, font) => [...text].length * font.size;
  const texts = (view: RoomView, grouped?: boolean): string[] =>
    layoutShareCard(
      roomShareCard(view, {
        includeItems: false,
        payInfo: null,
        today: '2026-12-25',
        ...(grouped === undefined ? {} : { grouped }),
      }),
      measure,
    ).ops.flatMap((op) => (op.kind === 'text' ? [op.text] : []));

  it('단톡방 글은 묶어 적고, 끄면 등록 순서로 한 줄씩 적는다', () => {
    const view = crowd(NAMED);
    const options = { includeItems: false, payInfo: null };
    expect(buildGroupMessage(view, options)).toContain(
      `■ 보낼 돈\n- 지영에게 각 10,000원 (8명)\n  ${NAMED.join(', ')}\n`,
    );
    expect(buildGroupMessage(view, { ...options, grouped: false })).toContain(
      `■ 보낼 돈\n${NAMED.map((name) => `- ${name} → 지영: 10,000원`).join('\n')}\n`,
    );
  });

  it('정산표는 이름을 자르거나 두 줄로 가르지 않고 모두 적는다', () => {
    const names = [...friends(27), '민수'];
    const all = texts(crowd(names));
    const start = all.indexOf('지영에게 각 10,000원 (28명)');
    const end = all.indexOf('참여자별 분담');
    const listed = all.slice(start + 1, end).map((line) => line.replaceAll('\u00a0', ' '));
    expect(listed.join(' ').split(', ')).toEqual(names);
    // 쉼표 뒤에서만 줄을 나눈다.
    for (const line of listed.slice(0, -1)) expect(line).toMatch(/,$/);
    expect(texts(crowd(names), false)).toContain('친구 27 → 지영');
  });

  it('정산표의 전원 한 줄은 이름이 길어도 줄이지 않는다', () => {
    const view = crowd(friends(28));
    expect(texts(view)).toEqual(expect.arrayContaining(['지영 제외 28명 → 지영', '각 10,000원']));
    const long = '가나다라마바사아자차카타파하가나다라마바';
    const named = {
      ...view,
      members: view.members.map((member, index) => (index ? member : { ...member, name: long })),
    };
    const all = texts(named);
    const start = all.indexOf('보낼 사람 → 받을 사람');
    const listed = all.slice(start + 1, all.indexOf('참여자별 분담')).join('');
    expect(listed.replaceAll(' ', '')).toBe(`${long}제외28명→${long}각10,000원`);
  });
});
