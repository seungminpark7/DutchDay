import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, createApiClient } from '../../lib/api';
import { createUpgradeFlow } from '../upgrade';
import type { RegistrationLike, UpgradeDependencies, WorkerLike } from '../upgrade';

afterEach(() => {
  vi.useRealTimers();
});

function setup(registration?: Partial<RegistrationLike>, overrides = {}) {
  let changed: (() => void) | undefined;
  const deps = {
    canReload: vi.fn(() => true),
    getRegistration: vi.fn(async () =>
      registration
        ? { waiting: null, installing: null, update: async () => undefined, ...registration }
        : undefined,
    ),
    onControllerChange: vi.fn((listener: () => void) => {
      changed = listener;
    }),
    reload: vi.fn(),
    reloadedRecently: vi.fn(() => false),
    markReloaded: vi.fn(),
    ...overrides,
  } satisfies UpgradeDependencies;
  return { deps, run: createUpgradeFlow(deps), change: () => changed?.() };
}

function worker(state = 'installed') {
  return {
    state,
    postMessage: vi.fn<(message: unknown) => void>(),
    addEventListener: vi.fn<WorkerLike['addEventListener']>(),
  };
}

describe('426 갱신', () => {
  it('새 워커를 활성화하고, controllerchange 뒤에 한 번만 새로고침한다', async () => {
    vi.useFakeTimers();
    const waiting = worker();
    const update = vi.fn(async () => undefined);
    const { deps, run, change } = setup({ waiting, update });
    await Promise.all([run(), run()]);
    expect(update).toHaveBeenCalledTimes(1);
    expect(waiting.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'SKIP_WAITING' });
    expect(deps.reload).not.toHaveBeenCalled();
    change();
    change();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(deps.reload).toHaveBeenCalledTimes(1);
    expect(deps.markReloaded).toHaveBeenCalledTimes(1);
  });

  it('설치 중인 워커는 설치가 끝나기를 기다린다', async () => {
    let listener = (): void => {};
    const installing = {
      state: 'installing',
      postMessage: vi.fn(),
      addEventListener: (_type: 'statechange', next: () => void) => {
        listener = next;
      },
    };
    const { run } = setup({ installing });
    const running = run();
    await vi.waitFor(() => expect(listener.toString()).toContain('state'));
    expect(installing.postMessage).not.toHaveBeenCalled();
    installing.state = 'installed';
    listener();
    await running;
    expect(installing.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
  });

  it('서비스 워커가 없으면 바로 새로고침한다', async () => {
    const { deps, run } = setup();
    await run();
    expect(deps.reload).toHaveBeenCalledTimes(1);
  });

  it('방금 새로고침했거나 저장할 수 없으면 새로고침하지 않는다', async () => {
    for (const override of [{ reloadedRecently: () => true }, { canReload: () => false }]) {
      const { deps, run } = setup(undefined, override);
      await run();
      expect(deps.reload).not.toHaveBeenCalled();
    }
  });

  it('API 가 426 을 돌려주면 JSON 이 아니어도 갱신을 시작한다', async () => {
    const onUpgradeRequired = vi.fn();
    const api = createApiClient(async () => new Response('Upgrade Required', { status: 426 }), {
      onUpgradeRequired,
    });
    await expect(api.getRoom('room', {})).rejects.toMatchObject(
      new ApiError(426, 'UPGRADE_REQUIRED', '새 버전이 필요해요. 업데이트한 뒤 다시 해 주세요.'),
    );
    expect(onUpgradeRequired).toHaveBeenCalledTimes(1);
  });
});
