/** vitest 에는 PWA 플러그인이 없다. 이 모듈을 쓰는 테스트는 vi.mock 으로 바꿔 끼운다. */
export function useRegisterSW(): never {
  throw new Error('virtual:pwa-register/react 는 vi.mock 으로 바꿔야 합니다.');
}
