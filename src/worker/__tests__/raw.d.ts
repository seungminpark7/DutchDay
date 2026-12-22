/** 테스트에서만 쓰는 Vite 기능의 타입. */
declare module '*?raw' {
  const text: string;
  export default text;
}

interface ImportMeta {
  glob<T>(
    pattern: string,
    options: { query: string; import: string; eager: true },
  ): Record<string, T>;
}
