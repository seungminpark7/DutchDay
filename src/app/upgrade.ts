/**
 * API 가 426 Upgrade Required 를 돌려줄 때의 갱신 흐름.
 * 작성 중인 폼은 입력할 때마다 저장되므로, 여기서는 저장이 가능한지만 확인하고 새 서비스 워커를
 * 적용한 뒤 한 번만 새로고침한다.
 */

export interface WorkerLike {
  readonly state: string;
  postMessage(message: unknown): void;
  addEventListener(type: 'statechange', listener: () => void): void;
}

export interface RegistrationLike {
  readonly waiting: WorkerLike | null;
  readonly installing: WorkerLike | null;
  update(): Promise<unknown>;
}

export interface UpgradeDependencies {
  /** 새로고침해도 작성 중인 내용이 남는지. */
  canReload(): boolean;
  getRegistration(): Promise<RegistrationLike | undefined>;
  onControllerChange(listener: () => void): void;
  reload(): void;
  /** 방금 이 이유로 새로고침했는지. 같은 426 이 반복되면 멈춘다. */
  reloadedRecently(): boolean;
  markReloaded(): void;
}

const WAIT_MS = 10_000;

/** 설치가 끝난 새 워커. 없거나 설치에 실패하면 null. */
function installedWorker(registration: RegistrationLike): Promise<WorkerLike | null> {
  if (registration.waiting) return Promise.resolve(registration.waiting);
  const worker = registration.installing;
  if (!worker) return Promise.resolve(null);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), WAIT_MS);
    worker.addEventListener('statechange', () => {
      if (worker.state === 'installing') return;
      clearTimeout(timer);
      resolve(worker.state === 'redundant' ? null : worker);
    });
  });
}

export function createUpgradeFlow(deps: UpgradeDependencies) {
  let running: Promise<void> | null = null;
  let reloaded = false;
  const reloadOnce = (): void => {
    if (reloaded) return;
    reloaded = true;
    deps.markReloaded();
    deps.reload();
  };

  const run = async (): Promise<void> => {
    if (!deps.canReload() || deps.reloadedRecently()) return;
    const registration = await deps.getRegistration().catch(() => undefined);
    await registration?.update().catch(() => undefined);
    const worker = registration ? await installedWorker(registration) : null;
    if (!worker) return reloadOnce();
    deps.onControllerChange(reloadOnce);
    worker.postMessage({ type: 'SKIP_WAITING' });
    // controllerchange 가 오지 않는 브라우저를 위한 대비.
    setTimeout(reloadOnce, WAIT_MS);
  };

  return (): Promise<void> => {
    running ??= run().finally(() => {
      running = null;
    });
    return running;
  };
}

const RELOAD_KEY = 'dutchday:upgrade-reload';
const RECENT_MS = 60_000;

export function browserUpgradeFlow(canReload: () => boolean) {
  return createUpgradeFlow({
    canReload,
    getRegistration: async () => navigator.serviceWorker?.getRegistration(),
    onControllerChange: (listener) =>
      navigator.serviceWorker.addEventListener('controllerchange', listener, { once: true }),
    reload: () => window.location.reload(),
    reloadedRecently: () => {
      try {
        return Date.now() - Number(window.sessionStorage.getItem(RELOAD_KEY)) < RECENT_MS;
      } catch {
        // 기록할 수 없으면 반복 새로고침을 막을 수 없으므로 하지 않는다.
        return true;
      }
    },
    markReloaded: () => {
      try {
        window.sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
      } catch {
        // reloadedRecently 가 true 를 돌려주므로 여기까지 오지 않는다.
      }
    },
  });
}
