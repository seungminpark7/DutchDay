import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MANUAL_PARTS, MANUAL_PPTX, MANUAL_SECTIONS } from '../../data/manual';
import { isBlankQuery, normalizeSearch, searchManual } from '../manual-search';

const find = (query: string): string[] =>
  searchManual(MANUAL_SECTIONS, query).map(({ section }) => section.id);

describe('매뉴얼 검색', () => {
  it('띄어쓰기, 문장부호, 대소문자를 무시하고 부분 일치로 찾는다', () => {
    expect(normalizeSearch('외화 · 인분 (CSV)')).toBe('외화인분csv');
    const spaced = find('총무 링크');
    expect(spaced[0]).toBe('create-room');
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
    ['환율', 'expense-tools'],
    ['환전', 'expense-tools'],
    ['선입금', 'prepaid'],
    ['csv', 'expense-tools'],
    ['엑셀', 'share-result'],
    ['보관', 'data-retention'],
    ['삭제', 'data-retention'],
    ['무료', 'choose-mode'],
  ])('같은 뜻의 말로도 찾는다: %s → %s', (query, id) => {
    expect(find(query)).toContain(id);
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
    for (const { id } of MANUAL_PARTS) {
      expect(MANUAL_SECTIONS.some(({ part }) => part === id)).toBe(true);
    }
  });

  it('public/manual 에는 쓰는 그림 13장과 원본 PPTX 만 있다', () => {
    const images = MANUAL_SECTIONS.flatMap(({ image }) => (image ? [image] : []));
    expect(images).toHaveLength(13);
    const used = [MANUAL_PPTX.href, ...images.map(({ src }) => src)].map((path) =>
      decodeURIComponent(path).replace('/manual/', ''),
    );
    expect(readdirSync('public/manual').sort()).toEqual(used.sort());
    for (const { src } of images) {
      const head = readFileSync(`public${src}`).subarray(0, 12).toString('latin1');
      expect(head).toMatch(/^RIFF[\s\S]{4}WEBP$/);
    }
  });
});
