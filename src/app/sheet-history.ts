/**
 * 뒤로가기와 히스토리를 맞춘다. 앱 안에서 history.go 를 부르는 곳은 여기뿐이다.
 *
 * - 시트 하나에 히스토리 엔트리 하나를 주소 그대로 쌓고, 화면에서 닫으면 그 엔트리만 되돌린다.
 *   라우터는 이 엔트리를 모른다.
 * - 홈으로 갈 때는 새 엔트리를 쌓지 않고 첫 화면까지 되감는다(goHome). 라우터가 적는 idx 로 센다.
 *
 * popstate 는 라우터와 main.tsx 의 링크 수집보다 먼저 받아야 한다. 이 모듈은 두 곳보다 먼저 읽힌다.
 */

/** history.state 에 적는 값. 아래에서부터 몇 번째 시트의 엔트리인지. */
const MARK = 'dutchdaySheet';

interface Entry {
  readonly close: () => void;
}

/** 열린 시트. 뒤가 맨 위다. */
const stack: Entry[] = [];
/**
 * 우리가 되돌리는 중. 시트를 되돌리는 popstate 는 아무에게도 알리지 않고, 화면을 되감는 popstate 는
 * 첫 화면인 홈에 닿았을 때만 라우터에 알린다.
 */
let returning: { readonly sheets: boolean; readonly waiting: (() => void)[] } | undefined;
/** 홈으로 가는 중. 그동안에는 시트 엔트리를 쌓거나 되돌리지 않는다. */
let goingHome: Promise<void> | undefined;
/** 마지막으로 본 화면의 라우터 순번. */
let lastIndex = 0;
/** 라우터가 마지막으로 그린 화면의 키(location.key). */
let shown: string | undefined;
let timer: number | undefined;
/** 시트 아래 화면의 라우터 순번과 주소. 되돌아간 곳이 같은 화면인지 가린다. */
let screen: { idx: unknown; url: string } = { idx: undefined, url: '' };

type State = Record<string, unknown> | null;
const state = (): State => window.history.state as State;
const depth = (): number => {
  const value = state()?.[MARK];
  return typeof value === 'number' ? value : 0;
};

const screenIndex = (): number => {
  const idx = state()?.idx;
  return typeof idx === 'number' ? idx : 0;
};

/** 지금 엔트리의 라우터 키. 시트의 엔트리는 아래 화면의 것을 그대로 갖는다. */
const screenKey = (): string => {
  const key = state()?.key;
  return typeof key === 'string' ? key : 'default';
};

const atHome = (): boolean => /^(#\/?)?(\?.*)?$/.test(window.location.hash);

const remember = (): void => {
  screen = { idx: state()?.idx, url: window.location.href };
};

/** 열린 시트 수와 히스토리를 맞춘다. 한 화면에서 여러 번 열고 닫아도 결과만 반영한다. */
function sync(): void {
  timer = undefined;
  if (returning || goingHome) return;
  const now = depth();
  if (stack.length < now) return back(now - stack.length);
  // 새로고침한 뒤처럼 엔트리가 이미 있어도 시트 아래 화면은 알아 둔다.
  if (stack.length === now) return remember();
  // 새 주소를 직접 연 엔트리(state 없음)와 우리 엔트리의 바닥을 구분한다.
  if (state() === null) window.history.replaceState({ [MARK]: 0 }, '');
  remember();
  for (let next = now + 1; next <= stack.length; next += 1) {
    window.history.pushState({ ...state(), [MARK]: next }, '', window.location.href);
  }
}

/** React 가 화면을 다 바꾼 뒤에 맞춘다. */
const later = (): void => {
  timer ??= window.setTimeout(sync, 0);
};

/** 되감은 popstate 가 오지 않으면 기다리기를 그만둔다. */
const REWIND_MS = 1000;

/** 열린 시트의 엔트리를 되돌린다. */
function back(steps: number): void {
  remember();
  const mine = { sheets: true, waiting: [] as (() => void)[] };
  returning = mine;
  window.history.go(-steps);
  window.setTimeout(() => {
    // 아직 시트의 엔트리면 늦을 뿐이다. 여기서 또 되돌리면 이전 화면으로 나간다. 그 사이에 옮긴 화면이
    // 되돌리기를 취소한 때에만 그만 기다린다.
    if (returning !== mine || depth() > 0) return;
    returning = undefined;
    mine.waiting.forEach((done) => done());
    later();
  }, REWIND_MS);
}

/** 그 사이에 주소를 바꿨으면(옛 키 지우기) 아래 엔트리에도 옮긴다. */
const keepUrl = (): void => {
  if (window.location.href !== screen.url) window.history.replaceState(state(), '', screen.url);
};

window.addEventListener(
  'popstate',
  (event) => {
    // 주소를 직접 바꾸면 순번 없는 엔트리가 생긴다. 라우터가 읽기 전에 이어서 매긴다.
    if (typeof state()?.idx !== 'number') {
      window.history.replaceState({ ...state(), idx: lastIndex + 1 }, '');
    }
    lastIndex = screenIndex();
    if (returning) {
      const { sheets, waiting } = returning;
      returning = undefined;
      if (sheets) {
        // 되돌리는 사이에 라우터가 화면을 옮겼으면 그 이동은 되돌려졌다. 라우터에도 알린다.
        if (shown === undefined || shown === screenKey()) event.stopImmediatePropagation();
        keepUrl();
      } else if (screenIndex() > 0 || !atHome()) {
        // 홈이 아닌 화면은 잠깐도 그리지 않는다. 곧 홈으로 바꾼다.
        event.stopImmediatePropagation();
      }
      waiting.forEach((done) => done());
      return later();
    }
    const now = depth();
    const sameScreen = state() !== null && state()?.idx === screen.idx;
    if (stack.length > now && sameScreen) {
      event.stopImmediatePropagation();
      // 주소를 직접 바꾼 시트(키 재발급)의 새 주소는 replaceSheetUrl 이 알려 둔 것이다.
      keepUrl();
      // 한 번 뒤로 가면 맨 위 하나만 닫힌다. 닫기를 거절한 시트는 sync 가 엔트리를 다시 쌓는다.
      for (const entry of stack.slice(now).reverse()) entry.close();
    }
    // 닫힌 시트가 남긴 엔트리에 닿았으면 sync 가 한 칸 더 되돌린다.
    later();
  },
  true,
);

/** 시트가 열릴 때 부른다. 돌려주는 함수는 시트가 사라질 때 부른다. */
export function openSheetEntry(close: () => void): () => void {
  const entry: Entry = { close };
  stack.push(entry);
  later();
  return () => {
    const at = stack.indexOf(entry);
    if (at === -1) return;
    stack.splice(at, 1);
    later();
  };
}

/**
 * 라우터가 화면을 옮긴 뒤에 그 화면의 키로 부른다. 순번을 적어 두고, 남은 시트 엔트리가 있으면 정리한다.
 * 시트를 되돌리는 사이에 옮긴 화면이면 히스토리는 이미 아래 화면에 있다. 라우터가 지금 주소를 다시 읽게 한다.
 */
export function noteScreen(key: string): void {
  shown = key;
  lastIndex = screenIndex();
  if (!returning && !goingHome && key !== screenKey()) {
    window.dispatchEvent(new PopStateEvent('popstate', { state: state() }));
  }
  later();
}

/** 시트를 연 채로 주소를 바꿀 때 쓴다. 시트 아래 엔트리도 같은 주소가 된다. */
export function replaceSheetUrl(url: string): void {
  window.history.replaceState(state(), '', url);
  remember();
}

/** 시트 안에서 다른 화면으로 옮기기 전에 쌓은 엔트리를 모두 되돌린다. */
export function leaveSheetHistory(): Promise<void> {
  stack.length = 0;
  if (!returning) {
    const now = depth();
    if (now === 0) return Promise.resolve();
    back(now);
  }
  // 이미 되돌리던 것이 있었으면 남은 엔트리까지 이어서 되돌린다.
  return new Promise<void>((done) => returning?.waiting.push(done)).then(leaveSheetHistory);
}

/** 화면 엔트리를 steps 만큼 되감는다. 닿지 못하면 false. */
function rewind(steps: number): Promise<boolean> {
  return new Promise((done) => {
    const giveUp = window.setTimeout(() => {
      returning = undefined;
      done(false);
    }, REWIND_MS);
    returning = {
      sheets: false,
      waiting: [
        () => {
          window.clearTimeout(giveUp);
          done(true);
        },
      ],
    };
    window.history.go(-steps);
  });
}

/**
 * 홈으로 간다. 새 엔트리를 쌓지 않고 첫 화면까지 되감는다. 첫 화면이 홈이 아니면(방 링크로 바로
 * 들어온 때) replaceHome 으로 홈으로 바꾼다. 그래서 홈에서 뒤로가기를 눌러도 나온 화면이 열리지 않는다.
 */
export function goHome(replaceHome: () => void | Promise<void>): Promise<void> {
  goingHome ??= (async () => {
    try {
      await leaveSheetHistory();
      // 주소를 직접 바꾼 적이 있으면 시트 엔트리가 사이에 남아 한 번에 닿지 않을 수 있다.
      for (let turn = 0; turn < 5 && screenIndex() > 0; turn += 1) {
        if (!(await rewind(screenIndex()))) break;
      }
      if (screenIndex() > 0 || !atHome()) await replaceHome();
    } finally {
      goingHome = undefined;
      later();
    }
  })();
  return goingHome;
}
