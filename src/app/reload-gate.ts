/** 사용자가 업데이트를 누르기 전에는 reload 를 부르지 않는다. */
export function createReloadGate(reload: () => void) {
  let accepted = false;
  let changed = false;
  return {
    /** 새 서비스 워커가 이미 적용됐으면 바로 새로고침하고 false. 아니면 적용을 요청해야 한다. */
    accept(): boolean {
      accepted = true;
      if (changed) reload();
      return !changed;
    },
    /** 적용을 요청한 탭이면 새로고침하고 true. */
    controllerChanged(): boolean {
      changed = true;
      if (accepted) reload();
      return accepted;
    },
  };
}
