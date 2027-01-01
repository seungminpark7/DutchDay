/**
 * 화면과 오류 안내에는 'Google API'로 적는다. 'Gemini'는 주석과 기술 식별자에만 쓴다.
 * 특정 메신저의 이름(카톡, 카카오톡)도 적지 않는다. 카카오페이는 송금 수단의 이름이라 그대로 쓴다.
 */
import { readdirSync, readFileSync } from 'node:fs';
import ts from 'typescript';
import { expect, it } from 'vitest';

/** 주석과 식별자를 뺀, 사람이 읽을 수 있는 글자. */
function textsOf(path: string, source: string): string[] {
  const kind = path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, false, kind);
  const texts: string[] = [];
  const visit = (node: ts.Node): void => {
    // 매뉴얼의 검색어는 찾을 때만 쓰고 화면에 나오지 않는다.
    if (ts.isPropertyAssignment(node) && node.name.getText(file) === 'keywords') return;
    if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node) || ts.isJsxText(node)) {
      texts.push(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return texts;
}

/** 헤더(X-Gemini-Api-Key), 모델 이름, 저장 키, 검색 동의어, 요청의 필드 이름(gemini_api_key)은 해당하지 않는다. */
const isOldName = (text: string): boolean => {
  const words = text.replace(/\bgemini_\w+/g, '');
  return /gemini\s+api/i.test(words) || (/gemini/i.test(words) && /[가-힣]/.test(words));
};

it('옛 이름을 가려낸다', () => {
  const old = textsOf(
    'a.tsx',
    "/* Gemini API */ const a = <p>내 Gemini\n API 키</p>; f('X-Gemini-Api-Key');",
  );
  expect(old.filter(isOldName)).toHaveLength(1);
  expect(textsOf('a.ts', 'f(`내 Gemini 키 ${1}`)').filter(isOldName)).toHaveLength(1);
});

const paths = readdirSync('src', { recursive: true, encoding: 'utf8' })
  .map((path) => path.replaceAll('\\', '/'))
  .filter((path) => /\.tsx?$/.test(path) && !path.includes('__tests__'));

it('화면과 응답의 글자에 옛 이름(Gemini API)이 남아 있지 않다', () => {
  expect(paths).toContain('app/pages/AccountSheet.tsx');
  expect(paths).toContain('data/manual.ts');
  const found = paths.flatMap((path) =>
    textsOf(path, readFileSync(`src/${path}`, 'utf8'))
      .filter(isOldName)
      .map((text) => `${path}: ${text.trim()}`),
  );
  expect(found).toEqual([]);
});

it('화면과 응답의 글자에 특정 메신저의 이름이 없다', () => {
  expect(paths).toContain('app/pages/room/SettingsSheet.tsx');
  expect(paths).toContain('data/manual.ts');
  const named = (text: string): boolean => /카톡|카카오톡|나와의 채팅/.test(text);
  expect(textsOf('a.tsx', '/* 카톡 */ const a = <p>카카오톡으로</p>;').filter(named)).toHaveLength(
    1,
  );
  expect(
    textsOf('a.ts', "f({ title: '카톡으로', keywords: ['카톡'] });").filter(named),
  ).toHaveLength(1);
  const found = paths.flatMap((path) =>
    textsOf(path, readFileSync(`src/${path}`, 'utf8'))
      .filter(named)
      .map((text) => `${path}: ${text.trim()}`),
  );
  expect(found).toEqual([]);
});
