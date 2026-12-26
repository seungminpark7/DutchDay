import { describe, expect, it } from 'vitest';
import { parseKoreanWon } from '../korean-amount';
import {
  fillFromVoice,
  fillQuickFromVoice,
  fillSheetFromVoice,
  matchPerson,
  parseVoiceDraft,
  parseVoiceDrafts,
  unknownNames,
  VOICE_MAX_DRAFTS,
} from '../voice-draft';

const people = [
  { id: 'a', name: '지영' },
  { id: 'b', name: '김민수' },
  { id: 'c', name: '수진' },
];
const context = { people, meId: 'a' };

const parse = (answer: unknown) => {
  const draft = parseVoiceDraft(answer);
  if (!draft) throw new Error('null');
  return draft;
};
const fill = (answer: unknown) => fillFromVoice(parse(answer), context);

describe('한글 금액', () => {
  it.each([
    ['8만 4천 원', 84_000],
    ['팔만사천원', 84_000],
    ['만이천', 12_000],
    ['이십오만', 250_000],
    ['천만 원', 10_000_000],
    ['1억 2천만', 120_000_000],
    ['1만 2000원', 12_000],
    ['1.2만', 12_000],
    ['3만5백', 30_500],
    ['₩84,000', 84_000],
    ['84000', 84_000],
  ])('%s → %i', (text, won) => {
    expect(parseKoreanWon(text)).toBe(won);
  });

  it.each(['', '원', '0원', '50달러', '50 USD', '백천', '만억', '삼사', '1.5', '-3000', '많이'])(
    "'%s' 은 읽지 않는다",
    (text) => {
      expect(parseKoreanWon(text)).toBeNull();
    },
  );
});

describe('답 검사', () => {
  it('지출 이야기가 아니거나 모양이 다르면 null', () => {
    for (const answer of [
      null,
      undefined,
      'text',
      [],
      {},
      { splitType: 'equal' },
      { title: '  ', payers: [], amountKrw: 0 },
      { amountKrw: -5000 },
      { payers: [{ amountKrw: 1000 }, null, 'x'] },
    ]) {
      expect(parseVoiceDraft(answer)).toBeNull();
    }
  });

  it('믿을 수 없는 값을 버리고 긴 숫자와 수식을 무력화한다', () => {
    const draft = parse({
      title: '=HYPERLINK("x")',
      roundLabel: '1차'.repeat(20),
      amountKrw: 1.5,
      memo: '계좌 000-0000-0000-00 로 보내 줘',
      splitType: 'weight',
      excludedNames: ['민수', '민수', 3, ''],
    });
    expect(draft.title.startsWith("'=")).toBe(true);
    expect([...draft.roundLabel].length).toBeLessThanOrEqual(20);
    expect(draft.amountKrw).toBeNull();
    expect(draft.memo).toBe('계좌 *** 로 보내 줘');
    expect(draft.splitType).toBeNull();
    expect(draft.excludedNames).toEqual(['민수']);
    expect(parse({ title: '집', amountKrw: 2_000_000_000_000 }).amountKrw).toBeNull();
  });
});

describe('여러 건', () => {
  const meat = { title: '고기', roundLabel: '1차', amountKrw: 120_000, payerName: '철수' };
  const cafe = { title: '카페', roundLabel: '2차', amountKrw: '2만 4천 원', payerName: '수진' };
  const titles = (answer: unknown) => parseVoiceDrafts(answer).drafts.map(({ title }) => title);

  it('말한 순서대로 건마다 따로 읽는다', () => {
    const { drafts, dropped } = parseVoiceDrafts({
      expenses: [meat, { ...cafe, excludedNames: ['민수'] }],
    });
    expect(dropped).toBe(0);
    expect(drafts).toEqual([parse(meat), parse({ ...cafe, excludedNames: ['민수'] })]);
    expect(drafts.map(({ amountKrw }) => amountKrw)).toEqual([120_000, 24_000]);
    expect(drafts.map(({ excludedNames }) => excludedNames)).toEqual([[], ['민수']]);
  });

  it('예전처럼 바깥 칸에 온 한 건, 한 건짜리 목록, 빈 목록도 읽는다', () => {
    for (const answer of [meat, { expenses: [meat] }, { ...meat, expenses: [] }, [meat]]) {
      expect(parseVoiceDrafts(answer)).toEqual({ drafts: [parse(meat)], dropped: 0 });
    }
    for (const answer of [null, 'text', {}, { expenses: 'x' }, { expenses: [{}, null, 3] }]) {
      expect(parseVoiceDrafts(answer)).toEqual({ drafts: [], dropped: 0 });
    }
  });

  it('쓸 수 없는 건만 버리고 나머지는 살린다', () => {
    expect(titles({ expenses: [meat, null, { splitType: 'equal' }, cafe] })).toEqual([
      '고기',
      '카페',
    ]);
  });

  it('바깥 칸에 따로 온 지출은 잃지 않되, 합계와 이미 있는 건은 넣지 않는다', () => {
    const taxi = { title: '택시', amountKrw: 9000 };
    expect(titles({ ...taxi, expenses: [meat, cafe] })).toEqual(['택시', '고기', '카페']);
    expect(titles({ ...meat, expenses: [meat, cafe] })).toEqual(['고기', '카페']);
    const total = { title: '회식', amountKrw: 144_000 };
    expect(titles({ ...total, expenses: [meat, cafe] })).toEqual(['고기', '카페']);
    expect(titles({ payerName: '나', expenses: [meat, cafe] })).toEqual(['고기', '카페']);
  });

  it('20건까지만 받고 뺀 건수를 알린다', () => {
    const expenses = Array.from({ length: 23 }, (_, i) => ({
      title: `${i + 1}번`,
      amountKrw: 1000,
    }));
    const { drafts, dropped } = parseVoiceDrafts({ expenses });
    expect(drafts).toHaveLength(VOICE_MAX_DRAFTS);
    expect(drafts.at(-1)?.title).toBe('20번');
    expect(dropped).toBe(3);
  });

  it('건마다 계좌번호를 가리고 수식을 무력화한다', () => {
    const { drafts } = parseVoiceDrafts({
      expenses: [
        { title: '=SUM(A1)', amountKrw: 1000 },
        { title: '저녁 000-0000-0000-00', memo: '000-0000-0000-00', amountKrw: 1000 },
      ],
    });
    expect(drafts[0]?.title).toBe("'=SUM(A1)");
    expect(JSON.stringify(drafts)).not.toContain('000-0000');
  });

  it('참여자에 없는 이름을 모든 칸에서 한 번씩 찾는다', () => {
    const draft = parse({
      payers: [{ name: '철수' }, { name: '지영' }],
      excludedNames: ['영희', '철수', '민수'],
      payerName: '나',
    });
    expect(unknownNames(draft, context)).toEqual(['영희', '철수']);
    expect(unknownNames(parse(meat), { people, meId: '' })).toEqual(['철수']);
  });
});

describe('이름 맞추기', () => {
  it('호칭, 성, 띄어쓰기를 넘어 맞추고 말하는 사람은 나로 본다', () => {
    const id = (name: string, meId = 'a') => matchPerson(name, people, meId)?.id;
    expect(id('지영')).toBe('a');
    expect(id('지영님')).toBe('a');
    expect(id('김 민수')).toBe('b');
    expect(id('민수')).toBe('b');
    expect(id('박수진')).toBe('c');
    expect(id('나')).toBe('a');
    expect(id('내가', 'c')).toBe('c');
    expect(id('나', '')).toBeUndefined();
    expect(id('철수')).toBeUndefined();
    expect(id('수')).toBeUndefined();
  });

  it("'나'라는 이름의 참여자가 있으면 그 사람이고, 둘 이상 맞으면 고르지 않는다", () => {
    expect(matchPerson('나', [{ id: 'x', name: '나' }, ...people], 'a')?.id).toBe('x');
    const twins = [
      { id: '1', name: '김민수' },
      { id: '2', name: '박민수' },
    ];
    expect(matchPerson('민수', twins, '')).toBeNull();
  });
});

describe('폼 채우기', () => {
  it('단일 결제: 금액·내용·차수·결제자·빠진 사람을 채운다', () => {
    expect(
      fill({
        title: '삼겹살',
        roundLabel: '1차',
        amountKrw: 84_000,
        payerName: '나',
        excludedNames: ['민수'],
        splitType: 'equal',
      }),
    ).toEqual({
      patch: {
        title: '삼겹살',
        roundLabel: '1차',
        amount: '84,000',
        amountFromPayers: false,
        payerId: 'a',
        payers: null,
        excludedIds: ['b'],
        splitType: 'equal',
      },
      warnings: [],
    });
  });

  it('금액을 한글로 답해도 읽는다', () => {
    expect(fill({ amountKrw: '8만 4천 원' }).patch.amount).toBe('84,000');
  });

  it('두 명 이상이 내면 분할 결제가 되고, 총액이 없으면 합으로 채운다', () => {
    const payers = [
      { name: '지영', amountKrw: 70_000 },
      { name: '민수', amountKrw: '5만원' },
    ];
    const inputs = [
      { id: 'a', amount: '70,000' },
      { id: 'b', amount: '50,000' },
    ];
    expect(fill({ payers })).toEqual({
      patch: { amount: '120,000', amountFromPayers: true, payers: inputs, payerId: 'a' },
      warnings: [],
    });
    const given = fill({ amountKrw: 120_000, payers });
    expect(given.patch).toMatchObject({ amountFromPayers: false, payers: inputs });
    expect(given.warnings).toEqual([]);
    expect(fill({ amountKrw: 130_000, payers }).warnings).toEqual([
      '나눠 낸 금액의 합이 총액과 달라요. 확인해 주세요.',
    ]);
  });

  it('한 사람이 낸 금액만 빠졌으면 나머지로 채우고, 더 빠졌으면 알린다', () => {
    const one = fill({
      amountKrw: 100_000,
      payers: [{ name: '지영', amountKrw: 70_000 }, { name: '수진' }],
    });
    expect(one.patch.payers).toEqual([
      { id: 'a', amount: '70,000' },
      { id: 'c', amount: '30,000' },
    ]);
    expect(one.warnings).toEqual([]);
    const two = fill({ amountKrw: 100_000, payers: [{ name: '지영' }, { name: '수진' }] });
    expect(two.patch.payers).toEqual([
      { id: 'a', amount: '' },
      { id: 'c', amount: '' },
    ]);
    expect(two.warnings).toEqual(['나눠 낸 사람마다 낸 금액을 적어 주세요.']);
  });

  it('복수 결제자 중 한 명만 맞으면 한 명 결제로 두고 모르는 이름을 알린다', () => {
    const { patch, warnings } = fill({
      amountKrw: 100_000,
      payers: [
        { name: '지영', amountKrw: 70_000 },
        { name: '철수', amountKrw: 30_000 },
      ],
    });
    expect(patch).toMatchObject({ payerId: 'a', payers: null, amount: '100,000' });
    expect(warnings).toEqual(['참여자에 없는 이름이 있어요: 철수']);
  });

  it('함께한 사람만 말하면 나머지를 뺀다. 모두 빠지게는 하지 않는다', () => {
    expect(fill({ title: '택시', participantNames: ['나', '수진'] }).patch.excludedIds).toEqual([
      'b',
    ]);
    const none = fill({ amountKrw: 1000, excludedNames: ['지영', '민수', '수진'] });
    expect(none.patch).not.toHaveProperty('excludedIds');
    expect(none.warnings).toEqual(['모두 빠진 것으로 들었어요. 함께한 사람을 골라 주세요.']);
    expect(fill({ amountKrw: 1000, participantNames: ['철수'] }).patch).not.toHaveProperty(
      'excludedIds',
    );
  });

  it('직접 지정: 금액이 다 나뉘면 말하지 않은 사람을 빼고, 다르면 알린다', () => {
    const exactShares = [
      { name: '지영', amountKrw: 10_000 },
      { name: '민수', amountKrw: 20_000 },
    ];
    expect(fill({ exactShares })).toEqual({
      patch: {
        amount: '30,000',
        amountFromPayers: false,
        splitType: 'exact',
        exact: { a: '10,000', b: '20,000' },
        excludedIds: ['c'],
      },
      warnings: [],
    });
    const short = fill({ amountKrw: 50_000, exactShares });
    expect(short.patch).not.toHaveProperty('excludedIds');
    expect(short.warnings).toEqual(['직접 나눈 금액의 합이 총액과 달라요. 확인해 주세요.']);
    expect(fill({ amountKrw: 50_000, splitType: 'exact' }).warnings).toEqual([
      '사람마다 나눌 금액을 적어 주세요.',
    ]);
  });

  it('외화는 원화로 바꾸지 않고 알린다', () => {
    for (const answer of [{ foreignAmount: '50 USD' }, { amountKrw: '50 USD' }]) {
      const { patch, warnings } = fill({ title: '저녁', ...answer });
      expect(patch).toEqual({ title: '저녁' });
      expect(warnings).toEqual(['외화(50 USD)로 들었어요. 원화로 낸 금액을 적어 주세요.']);
    }
  });

  it('일부만 들으면 들은 칸만 바꾸고 금액이 없다고 알린다', () => {
    expect(fill({ title: '택시', payerName: '영희' })).toEqual({
      patch: { title: '택시' },
      warnings: ['금액은 듣지 못했어요. 직접 적어 주세요.', '참여자에 없는 이름이 있어요: 영희'],
    });
  });

  it('방에서는 메모를 채우고 외화·회비를 되돌린다. 빠른 정산은 메모를 안내로 돌린다', () => {
    const draft = parse({ amountKrw: 5000, payerName: '수진', memo: '카드 결제' });
    expect(fillSheetFromVoice(draft, context).patch).toMatchObject({
      amount: '5,000',
      currency: '',
      foreign: '',
      fromPool: false,
      memo: '카드 결제',
    });
    const quick = fillQuickFromVoice(draft, context);
    expect(quick.patch).not.toHaveProperty('memo');
    expect(quick.warnings).toEqual(['메모 칸이 없어 넣지 못했어요: 카드 결제']);
    expect(fillSheetFromVoice(parse({ title: '택시' }), context).patch).toEqual({ title: '택시' });
  });
});
