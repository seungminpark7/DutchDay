import { strFromU8, unzipSync } from 'fflate';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MANUAL_PARTS, MANUAL_PPTX, MANUAL_SECTIONS } from '../../data/manual';
import { OTHER_BANKS, SECURITIES_BANKS, TOSS_BANKS } from '../banks';
import { isBlankQuery, normalizeSearch, searchManual } from '../manual-search';

const find = (query: string): string[] =>
  searchManual(MANUAL_SECTIONS, query).map(({ section }) => section.id);

describe('매뉴얼 검색', () => {
  it('띄어쓰기, 문장부호, 대소문자를 무시하고 부분 일치로 찾는다', () => {
    expect(normalizeSearch('외화 · 인분 (CSV)')).toBe('외화인분csv');
    const spaced = find('총무 링크');
    expect(spaced[0]).toBe('room-links');
    expect(spaced).toContain('create-room');
    expect(find('총무링크')).toEqual(spaced);
    expect(find(' 총 무 링 크 ')).toEqual(spaced);
    expect(find('gemini')).toEqual(find('GEMINI'));
    expect(find('gemini')).toContain('add-expense');
  });

  it('제목에서 찾은 항목을 본문에서만 찾은 항목보다 앞에 둔다', () => {
    const hits = find('회비');
    expect(hits[0]).toBe('prepaid');
    expect(hits).toContain('room-settings');
  });

  it('실제 버튼 이름으로 찾는다', () => {
    expect(find('받음 확인')).toContain('transfer');
    expect(find('확정풀기')[0]).toBe('finalize');
    expect(find('이름 넣고 시작')).toContain('quick-start');
  });

  it.each([
    ['n빵', 'settlement'],
    ['N빵', 'quick-expense'],
    ['더치페이', 'settlement'],
    ['송금 줄이기', 'room-defaults'],
    ['영수증', 'add-expense'],
    ['ocr', 'add-expense'],
    ['캡처', 'add-expense'],
    ['복구', 'account'],
    ['비번', 'account'],
    ['복구', 'removed-rooms'],
    ['되돌리기', 'removed-rooms'],
    ['보관함', 'data-retention'],
    ['휴지통', 'data-retention'],
    ['Google API', 'account'],
    ['Google API', 'add-expense'],
    ['구글 API', 'account'],
    ['Gemini', 'account'],
    ['Gemini API', 'account'],
    ['Gemini API 키', 'add-expense'],
    ['제미나이', 'account'],
    ['환율', 'expense-tools'],
    ['환전', 'expense-tools'],
    ['선입금', 'prepaid'],
    ['csv', 'expense-tools'],
    ['엑셀', 'share-result'],
    ['보관', 'data-retention'],
    ['새 방 알림', 'notifications'],
    ['이 기기에서 알림 받기', 'room-defaults'],
    ['삭제', 'data-retention'],
    ['무료', 'choose-mode'],
  ])('같은 뜻의 말로도 찾는다: %s → %s', (query, id) => {
    expect(find(query)).toContain(id);
  });

  it.each(['보관함', '지운 방 보관함', '휴지통', '되돌리기'])(
    '지운 방을 찾는 말은 보관함 항목이 맨 앞이다: %s',
    (query) => {
      expect(find(query)[0]).toBe('removed-rooms');
    },
  );

  it('비밀번호의 다른 말로는 지운 방 보관함을 찾지 않는다', () => {
    expect(find('비번')).not.toContain('removed-rooms');
  });

  it('적은 말이 그대로 있는 항목을 동의어로 찾은 항목보다 앞에 둔다', () => {
    const hits = find('선입금');
    expect(hits[0]).toBe('prepaid');
    expect(hits.length).toBeGreaterThan(1);
  });

  it('띄어 쓴 낱말이 떨어져 있어도 모두 들어 있으면 찾는다', () => {
    expect(find('카드 환율')).toContain('expense-tools');
    expect(find('영수증 우주선')).toEqual([]);
  });

  it('조합 중인 낱자는 빼고 찾는다', () => {
    expect(find('총무 링크ㅂ')).toEqual(find('총무 링크'));
  });

  it('찾은 말이 있는 줄을 함께 돌려준다', () => {
    const hit = searchManual(MANUAL_SECTIONS, '90일').find(
      ({ section }) => section.id === 'data-retention',
    );
    expect(hit?.excerpt).toContain('90일');
  });

  it.each(['', '   ', '·', 'ㄱ'])('빈 검색어(%j)는 찾지 않는다', (query) => {
    expect(isBlankQuery(query)).toBe(true);
    expect(find(query)).toEqual([]);
  });

  it.each(['권한', '양도', '내 이름 바꾸기'])('%s(으)로 총무의 방 설정을 찾는다', (query) => {
    expect(find(query)).toContain('room-settings');
  });

  it('없는 말은 빈 목록이다', () => {
    expect(isBlankQuery('우주선')).toBe(false);
    expect(find('우주선')).toEqual([]);
  });
});

describe('매뉴얼 자료', () => {
  it('항목의 id 가 겹치지 않고 파트마다 항목이 있다', () => {
    const ids = MANUAL_SECTIONS.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    ids.forEach((id) => expect(id).toMatch(/^[a-z][a-z-]*$/));
    // 'part-' 는 파트 바로가기의 주소다(ManualPage).
    ids.forEach((id) => expect(id).not.toMatch(/^part-/));
    for (const { id } of MANUAL_PARTS) {
      expect(MANUAL_SECTIONS.some(({ part }) => part === id)).toBe(true);
    }
  });

  it('지원 은행의 수와 이름은 화면의 선택지와 같다', () => {
    const banks = MANUAL_SECTIONS.find(({ id }) => id === 'bank-accounts');
    expect(banks?.steps.slice(0, 3).map(({ title, text }) => [title, text])).toEqual([
      [`주요 은행 ${TOSS_BANKS.length}곳`, TOSS_BANKS.join(', ')],
      [`증권사 ${SECURITIES_BANKS.length}곳`, SECURITIES_BANKS.join(', ')],
      [`기타 은행 · 상호금융 ${OTHER_BANKS.length}곳`, OTHER_BANKS.join(', ')],
    ]);
    const total = TOSS_BANKS.length + SECURITIES_BANKS.length + OTHER_BANKS.length;
    expect(banks?.summary).toContain(`${total}곳`);
  });

  it('public/manual 에는 쓰는 그림 26장과 원본 PPTX 만 있다', () => {
    const images = MANUAL_SECTIONS.flatMap(({ image }) => (image ? [image] : []));
    expect(images).toHaveLength(26);
    const used = [MANUAL_PPTX.href, ...images.map(({ src }) => src)].map((path) =>
      decodeURIComponent(path).replace('/manual/', ''),
    );
    expect(readdirSync('public/manual').sort()).toEqual(used.sort());
    for (const { src, width, height } of images) {
      const file = readFileSync(`public${src}`);
      expect(file.subarray(0, 21).toString('latin1')).toMatch(/^RIFF[\s\S]{4}WEBPVP8L[\s\S]{4}\/$/);
      // 무손실 webp 는 서명 바로 뒤에 너비와 높이를 1 뺀 14비트씩으로 적는다.
      const size = file.readUInt32LE(21);
      expect([(size & 0x3fff) + 1, ((size >> 14) & 0x3fff) + 1]).toEqual([780, 1688]);
      expect([width, height]).toEqual([780, 1688]);
    }
  });

  it('PPTX 원본은 v3 이고 웹과 같은 말을 쓴다', () => {
    expect(MANUAL_PPTX.fileName).toBe('DutchDay_사용자_매뉴얼_v3.pptx');
    const files = unzipSync(readFileSync(`public/manual/${MANUAL_PPTX.fileName}`), {
      filter: ({ name }) => /^ppt\/(slides|notesSlides)\/[^/]+\.xml$/.test(name),
    });
    const pages = Object.values(files).map((file) =>
      [...strFromU8(file).matchAll(/<a:t>([^<]*)/g)].map(([, text]) => text).join(''),
    );
    const all = pages.join('\n');
    expect(all).toContain('내 Google API 키를 등록해 AI 입력을 켜요');
    expect(all).not.toMatch(/gemini/i);
    expect(all).not.toMatch(/카톡|카카오톡|나와의 채팅/);
    const page = pages.find((text) => text.includes('항목어떻게 보관하나요?'));
    expect(page).toContain('지운 방 보관함목록에서 지운 방을 30일간, 최대 30개 보관해요');
    const settings = pages.find((text) => text.includes('방 화면 오른쪽 위의 톱니바퀴를'));
    const handover = MANUAL_SECTIONS.find(({ id }) => id === 'room-settings')?.steps.find(
      ({ title }) => title === '총무 넘기기',
    );
    expect(settings).toContain(handover!.title + handover!.text.replace(/ (?=‘)|\.$/g, ''));
    // 복구 코드 확인 안내는 웹과 PPTX 의 문장이 같다.
    const signUp = MANUAL_SECTIONS.find(({ id }) => id === 'sign-up')!;
    const renew = MANUAL_SECTIONS.find(({ id }) => id === 'account')!.steps.at(-1)!;
    for (const text of [signUp.note!, signUp.steps.at(-1)!.text, renew.text]) {
      expect(text).toContain('6글자');
      expect(all).toContain(text.replace(/\.$/, ''));
    }
    const alerts = pages.find((text) => text.startsWith('시작하기이 기기에서 알림 받기'));
    expect(alerts).toContain('‘내 계정 → 새 방 기본 설정 → 이 기기에서 알림 받기’를 켜요');
    expect(alerts).toContain('‘최근 정산 방’ 제목 줄에서 한 번에 켜고 꺼요');
    // 없어진 홈 위쪽 알림 버튼의 상태와 이름.
    expect(all + JSON.stringify(MANUAL_SECTIONS)).not.toMatch(
      /홈 위쪽의 종|허용됨|미설정|이 기기 알림 (설정|끄기)/,
    );
    // 슬라이드의 제목은 줄을 바꾸거나 띄어 적기도 해 공백을 빼고 견준다.
    const packed = all.replace(/\s/g, '');
    const missing = MANUAL_SECTIONS.filter(
      ({ title }) => !packed.includes(title.replace(/\s/g, '')),
    );
    expect(missing.map(({ title }) => title)).toEqual([]);
  });
});
