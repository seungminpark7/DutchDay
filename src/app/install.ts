/** 홈 화면에 앱으로 추가하기. 이미 앱으로 열었으면 안내하지 않는다. */

/** Chromium 만 보내는 이벤트라 lib.dom 에 없다. */
interface InstallPromptEvent extends Event {
  prompt(): Promise<unknown>;
}

export type InstallState =
  /** 앱으로 실행 중이거나 방금 설치했다. */
  | 'hidden'
  /** 브라우저의 설치 창을 띄울 수 있다. */
  | 'prompt'
  /** 브라우저 메뉴에서 직접 추가해야 한다. */
  | 'guide';

type InstallWindow = Pick<Window, 'addEventListener' | 'matchMedia'> & {
  readonly navigator: object;
};

/** iPhone·iPad. iPadOS 의 Safari 는 Mac 이라고 알려서 터치 지점 수로 가른다. */
export function isIos({
  userAgent,
  maxTouchPoints,
}: Pick<Navigator, 'userAgent' | 'maxTouchPoints'>): boolean {
  return /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);
}

/** 홈 화면에 추가해 앱으로 연 iPhone·iPad. standalone 은 iOS 의 Safari 만 주는 값이다. */
export const isIosApp = (
  browser: Pick<Navigator, 'userAgent' | 'maxTouchPoints'> & { readonly standalone?: boolean },
): boolean => browser.standalone === true && isIos(browser);

export function createInstallFlow(target: InstallWindow) {
  const standalone = target.matchMedia('(display-mode: standalone)');
  /** iOS Safari 만 주는 값. */
  const { navigator }: { navigator: { readonly standalone?: boolean } } = target;
  const listeners = new Set<() => void>();
  let event: InstallPromptEvent | null = null;
  let installed = false;

  const notify = (): void => {
    for (const listener of listeners) listener();
  };
  target.addEventListener('beforeinstallprompt', (caught) => {
    // 브라우저가 스스로 띄우는 배너 대신 버튼을 누를 때 띄운다.
    caught.preventDefault();
    event = caught as InstallPromptEvent;
    // 앱을 지웠으면 브라우저가 이 이벤트를 다시 보낸다.
    installed = false;
    notify();
  });
  target.addEventListener('appinstalled', () => {
    event = null;
    installed = true;
    notify();
  });
  standalone.addEventListener('change', notify);

  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    getState(): InstallState {
      if (installed || standalone.matches || navigator.standalone === true) return 'hidden';
      return event ? 'prompt' : 'guide';
    },
    /** 브라우저의 설치 창을 띄운다. 띄울 수 없으면 false 이고 안내를 대신 보여 준다. */
    async prompt(): Promise<boolean> {
      if (!event) return false;
      const current = event;
      // 이벤트 하나로는 한 번만 띄울 수 있다. 취소했으면 다음에는 안내를 보여 준다.
      event = null;
      try {
        await current.prompt();
        return true;
      } catch {
        return false;
      } finally {
        notify();
      }
    },
  };
}
