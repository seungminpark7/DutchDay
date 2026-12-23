/** 재시도 전 대기. 기다리는 동안은 CPU 시간을 쓰지 않는다. 테스트는 이 모듈을 바꿔 끼운다. */
export const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
