/** 매뉴얼 안에서 찾기. 화면이 받은 자료만 훑으며 서버를 부르지 않는다. */
import type { ManualSection } from '../data/manual';

/** 같은 뜻으로 찾는 말. 하나를 적으면 묶음의 나머지로도 찾는다. */
const SYNONYMS: readonly (readonly string[])[] = [
  ['n빵', '엔빵', '더치페이', '송금 줄이기', '송금 횟수 줄이기', '최소 송금'],
  ['영수증', 'OCR', '캡처', '캡쳐', '사진'],
  ['복구 코드', '비밀번호', '비번'],
  ['보관함', '휴지통', '복구', '되돌리기'],
  // 화면에는 Google API 로 적는다. 예전 이름으로도 찾는다.
  ['Google API', '구글 API', 'Gemini', '제미나이'],
  ['외화', '환율', '카드', '환전'],
  ['회비', '선입금', '미리 보낸 돈', '공금'],
  ['엑셀', 'CSV', 'xlsx'],
  ['삭제', '보관'],
];

/** 띄어쓰기, 문장부호, 대소문자를 무시한다. */
export const normalizeSearch = (text: string): string =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');

/** 한글을 조합하는 중에 끝에 남는 낱자('송ㄱ')는 빼고 찾는다. */
const normalizeQuery = (text: string): string =>
  normalizeSearch(text.replace(/[ㄱ-ㅎㅏ-ㅣ]+(?=\s|$)/g, ''));

const GROUPS = SYNONYMS.map((group) => group.map(normalizeSearch));

/** 두 글자부터는 적는 도중('더치')에도 묶음을 찾는다. */
function synonymsOf(word: string): string[] {
  const groups = GROUPS.filter((group) =>
    group.some((term) => term === word || (word.length >= 2 && term.startsWith(word))),
  );
  return [...new Set(groups.flat())].filter((term) => term !== word);
}

export interface ManualHit {
  readonly section: ManualSection;
  /** 찾은 말이 들어 있는 줄. 제목에서 찾았으면 요약이다. */
  readonly excerpt: string;
}

interface Field {
  readonly text: string;
  readonly weight: number;
  /** 결과에 그대로 보여 줄 수 있는 줄. */
  readonly shown?: string;
}

function fieldsOf(section: ManualSection): Field[] {
  const { title, summary, steps, compare, note, keywords, buttonLabels } = section;
  const lines = [
    ...steps.map((step) => `${step.title}: ${step.text}`),
    ...(compare
      ? [compare.title, ...compare.items.map((item) => `${item.title} – ${item.text}`)]
      : []),
    ...(note === undefined ? [] : [note]),
  ];
  return [
    { text: title, weight: 8 },
    ...buttonLabels.map((text) => ({ text, weight: 5, shown: `버튼: ${text}` })),
    ...keywords.map((text) => ({ text, weight: 4 })),
    { text: summary, weight: 3, shown: summary },
    ...lines.map((text) => ({ text, weight: 2, shown: text })),
  ].map((field) => ({ ...field, text: normalizeSearch(field.text) }));
}

interface Match {
  readonly score: number;
  readonly shown?: string;
}

/** 가장 잘 맞는 칸의 점수. 보여 줄 줄은 본문을 버튼 이름보다 먼저 고른다. */
function matchWord(fields: readonly Field[], word: string): Match | null {
  const found = fields.filter((field) => field.text.includes(word));
  if (found.length === 0) return null;
  const best = Math.max(...found.map((field) => field.weight));
  const line =
    found.find((field) => field.shown !== undefined && field.weight < 4) ??
    found.find((field) => field.shown !== undefined);
  return { score: best * 10 + Math.min(found.length, 9), shown: line?.shown };
}

/** 적은 말 그대로 맞으면 동의어로 맞은 것보다 늘 앞에 둔다. */
const DIRECT = 1000;

function matchTerm(fields: readonly Field[], word: string): Match | null {
  const direct = matchWord(fields, word);
  if (direct) return { ...direct, score: direct.score + DIRECT };
  let best: Match | null = null;
  for (const term of synonymsOf(word)) {
    const match = matchWord(fields, term);
    if (match && match.score > (best?.score ?? 0)) best = match;
  }
  return best;
}

/** 띄어 쓴 낱말이 모두 들어 있는가. */
function matchWords(fields: readonly Field[], words: readonly string[]): Match | null {
  const matches = words.map((word) => matchTerm(fields, word));
  if (!matches.every((item) => item !== null)) return null;
  return {
    score: Math.min(...matches.map((item) => item.score)),
    shown: matches.find((item) => item.shown !== undefined)?.shown,
  };
}

/**
 * 빈 검색어면 빈 목록이다. 전체를 붙인 말로 먼저 찾고, 한 항목도 없을 때만 낱말마다 찾는다.
 * 점수가 같으면 매뉴얼의 순서를 지킨다.
 */
export function searchManual(sections: readonly ManualSection[], query: string): ManualHit[] {
  const whole = normalizeQuery(query);
  if (whole === '') return [];
  const collect = (match: (fields: readonly Field[]) => Match | null) =>
    sections.flatMap((section) => {
      const found = match(fieldsOf(section));
      return found ? [{ section, ...found }] : [];
    });
  let hits = collect((fields) => matchTerm(fields, whole));
  if (hits.length === 0) {
    const words = query
      .split(/\s+/)
      .map(normalizeQuery)
      .filter((word) => word !== '');
    if (words.length > 1) hits = collect((fields) => matchWords(fields, words));
  }
  return hits
    .sort((a, b) => b.score - a.score)
    .map(({ section, shown }) => ({ section, excerpt: shown ?? section.summary }));
}

/** 띄어쓰기나 문장부호만 적은 것은 아직 찾지 않은 것으로 본다. */
export const isBlankQuery = (query: string): boolean => normalizeQuery(query) === '';
