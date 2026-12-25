/**
 * 시트를 닫으면 sheet-history 가 setTimeout(0) 으로 히스토리를 맞춘다. 마지막 테스트가 끝나자마자 jsdom 이
 * 사라지면 그 타이머가 없는 window 를 읽어 실행 전체가 실패하므로, 남은 타이머가 돈 뒤에 파일을 끝낸다.
 */
import { afterAll } from 'vitest';

/** 테스트가 가짜 타이머를 켜 둔 채 끝나도 기다릴 수 있게 미리 잡아 둔다. */
const realSetTimeout = globalThis.setTimeout;
/** sync → history.go → popstate → sync 가 모두 끝나는 데 재 보니 8번이 걸렸다. 느린 CI 를 생각해 넉넉히 둔다. */
const TURNS = 50;

if (typeof window !== 'undefined') {
  afterAll(async () => {
    for (let turn = 0; turn < TURNS; turn += 1) {
      await new Promise((resolve) => realSetTimeout(resolve, 0));
    }
  });
}
