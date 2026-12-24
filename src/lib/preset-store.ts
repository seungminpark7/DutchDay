/**
 * 저장한 계좌와 자주 쓰는 참여자를 두는 곳.
 *
 * - 로그인하지 않았으면 이 기기의 localStorage 에만 둔다. accountOnly 인 것은 두지도 않는다.
 * - 로그인했으면 계정(서버)에만 두고 받은 값은 메모리에만 있다. localStorage 에는 절대 쓰지 않는다.
 *   이 기기에 원래 있던 값은 건드리지 않고 보여 주지도 않는다. 합치기를 고른 때에만 계정으로 옮긴다.
 */
import { ApiError } from './api';
import type { JsonStorage } from './storage';

/** 상한을 넘는 등 바꿀 수 없는 까닭. message 를 그대로 보여 준다. */
export class PresetError extends Error {}

export interface RemotePresets<T> {
  /** 서버의 버전. 저장한 적이 없으면 0. */
  readonly version: number;
  readonly value: T;
  /** 저장된 값이 깨져 읽지 못했다. */
  readonly unreadable: boolean;
}

export interface PresetSnapshot<T> {
  readonly value: T;
  /** 로그인했지만 아직 계정에서 받지 못했다. */
  readonly loading: boolean;
  readonly unreadable: boolean;
}

export interface PresetStoreOptions<T> {
  readonly storage: JsonStorage;
  readonly key: string;
  readonly empty: T;
  readonly isEmpty: (value: T) => boolean;
  /** 손상된 값을 걸러 쓸 수 있는 것만 남긴다. */
  readonly parse: (value: unknown) => T;
  readonly signedIn: () => boolean;
  /** 계정에만 두는 값. 로그인하지 않았으면 늘 비어 있고 바꿀 수 없다. 메모리 말고는 어디에도 쓰지 않는다. */
  readonly accountOnly?: boolean;
  /** 계정의 값을 읽고 쓴다. */
  readonly load: () => Promise<RemotePresets<T>>;
  readonly put: (baseVersion: number, value: T) => Promise<{ version: number }>;
}

export function createPresetStore<T>(options: PresetStoreOptions<T>) {
  const { storage, key, empty, isEmpty, parse, signedIn, accountOnly = false, load, put } = options;
  const listeners = new Set<() => void>();
  let remote: RemotePresets<T> | null = null;
  /** 다른 계정으로 바뀐 뒤에 늦게 온 답을 버린다. */
  let session = 0;
  let onExpired: () => void = () => {};

  const local = (): T => (accountOnly ? empty : parse(storage.read(key)));
  const setLocal = (value: T): void => {
    if (accountOnly) return;
    if (isEmpty(value)) storage.remove(key);
    else storage.write(key, value);
  };

  const take = (): PresetSnapshot<T> =>
    signedIn()
      ? {
          value: remote?.value ?? empty,
          loading: remote === null,
          unreadable: remote?.unreadable ?? false,
        }
      : { value: local(), loading: false, unreadable: false };
  let snapshot = take();
  const notify = (): void => {
    snapshot = take();
    for (const listener of listeners) listener();
  };

  const accept = (next: RemotePresets<T>): RemotePresets<T> => {
    // 저장보다 먼저 보낸 조회의 답이 늦게 와도 새 값을 되돌리지 않는다.
    if (remote === null || next.version >= remote.version) remote = next;
    return remote;
  };

  const changeRemote = async (edit: (now: T) => T): Promise<void> => {
    const started = session;
    const current = (): boolean => started === session;
    for (let retried = false; ; retried = true) {
      const base = remote ?? (await load());
      if (!current()) return;
      const value = edit(base.value);
      try {
        const { version } = await put(base.version, value);
        if (current()) accept({ version, value, unreadable: false });
        return;
      } catch (error) {
        const conflict = error instanceof ApiError && error.code === 'VERSION_CONFLICT';
        if (!conflict || retried) throw error;
        // 다른 기기가 먼저 바꿨다. 새 값을 받아 같은 변경을 다시 적용한다.
        if (current()) remote = null;
      }
    }
  };

  /** edit 는 두 번 불릴 수 있다. 바꿀 수 없으면 PresetError 를 던진다. */
  const change = async (edit: (now: T) => T): Promise<void> => {
    if (!signedIn()) {
      if (accountOnly) throw new PresetError('로그인한 뒤에 저장할 수 있어요.');
      setLocal(edit(local()));
      return notify();
    }
    try {
      await changeRemote(edit);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) onExpired();
      throw error;
    } finally {
      notify();
    }
  };

  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    getSnapshot: (): PresetSnapshot<T> => snapshot,
    change,
    hasLocal: (): boolean => !isEmpty(local()),
    /** 이 기기에 있던 값을 계정으로 옮긴다. 상한을 넘은 것은 left 로 이 기기에 남는다. */
    async moveToAccount(merge: (base: T, extra: T) => { value: T; left: T }): Promise<void> {
      const extra = local();
      if (isEmpty(extra)) return;
      let left = extra;
      await change((now) => {
        const merged = merge(now, extra);
        left = merged.left;
        return merged.value;
      });
      setLocal(left);
    },
    setRemote(next: RemotePresets<T>): void {
      accept(next);
      notify();
    },
    /** 로그인·로그아웃: 계정에서 받은 값을 잊는다. */
    reset(): void {
      session += 1;
      remote = null;
      notify();
    },
    onExpired(listener: () => void): void {
      onExpired = listener;
    },
  };
}

export type PresetStore<T> = ReturnType<typeof createPresetStore<T>>;
