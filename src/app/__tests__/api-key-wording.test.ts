/** 화면과 오류 안내에는 'Google API'로 적는다. 'Gemini'는 주석과 기술 식별자에만 쓴다. */
import { readdirSync, readFileSync } from 'node:fs';
import ts from 'typescript';
import { expect, it } from 'vitest';

/** 주석과 식별자를 뺀, 사람이 읽을 수 있는 글자. */
function textsOf(path: string, source: string): string[] {
  const kind = path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, false, kind);
  const texts: string[] = [];
  const visit = (node: ts.Node): void => {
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

it('화면과 응답의 글자에 옛 이름(Gemini API)이 남아 있지 않다', () => {
  const paths = readdirSync('src', { recursive: true, encoding: 'utf8' })
    .map((path) => path.replaceAll('\\', '/'))
    .filter((path) => /\.tsx?$/.test(path) && !path.includes('__tests__'));
  expect(paths).toContain('app/pages/AccountSheet.tsx');
  expect(paths).toContain('data/manual.ts');
  const found = paths.flatMap((path) =>
    textsOf(path, readFileSync(`src/${path}`, 'utf8'))
      .filter(isOldName)
      .map((text) => `${path}: ${text.trim()}`),
  );
  expect(found).toEqual([]);
});
