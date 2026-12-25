export const UPDATE_CHECK_COOLDOWN_MS = 60_000;

/**
 * 화면에 다시 보이거나 연결이 돌아오면 새 서비스 워커가 있는지 조용히 확인한다.
 * 확인만 하고 적용하지 않는다. 돌려주는 함수는 리스너를 푼다.
 */
export function watchForUpdate(
  registration: Pick<ServiceWorkerRegistration, 'update'>,
  registeredAt: number,
): () => void {
  let checkedAt = registeredAt;
  const check = async (): Promise<void> => {
    if (!navigator.onLine || Date.now() - checkedAt < UPDATE_CHECK_COOLDOWN_MS) return;
    checkedAt = Date.now();
    try {
      await registration.update();
    } catch {
      // 다음에 다시 확인한다.
    }
  };
  const onVisibility = (): void => {
    if (document.visibilityState === 'visible') void check();
  };
  const onOnline = (): void => void check();
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('online', onOnline);
  return () => {
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('online', onOnline);
  };
}

/**
 * 사용자가 '업데이트'를 누른 뒤에만 부른다. 첫 방문처럼 서비스 워커가 아직 화면을 맡지 않은 탭은
 * 라이브러리가 새로고침하지 않으므로 여기서 한다.
 */
export function applyUpdate(
  registration: Pick<ServiceWorkerRegistration, 'waiting'> | undefined,
  controlled: boolean,
  skipWaiting: () => void,
  reload: () => void,
): void {
  const waiting = registration?.waiting;
  // 화면을 맡은 서비스 워커가 바뀌면 라이브러리가 새로고침한다.
  if (!registration || (controlled && waiting)) return skipWaiting();
  // 새 버전이 이미 적용됐다.
  if (!waiting) return reload();
  waiting.addEventListener('statechange', () => {
    if (waiting.state === 'activated') reload();
  });
  skipWaiting();
}
