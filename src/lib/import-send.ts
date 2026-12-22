/**
 * 지출 여러 건을 순서대로 등록한다. 건마다 op_id 와 expense_id 를 미리 정해 두므로, 끊긴 뒤 이어서
 * 보내도 두 번 등록되지 않는다.
 */
import { ApiError } from './api';
import type { ApiClient, RoomKeys } from './api';
import type { CreateExpenseBody, PatchExpenseBody } from './api-types';
import { createToken } from './ids';

/** 서버의 분당 한도(120, wrangler.toml)보다 작게 보내 화면의 다른 요청이 막히지 않게 한다. */
export const PER_MINUTE = 90;
const MINUTE = 60_000;
/** 연결 실패와 429 는 같은 요청을 다시 보낸다. */
const RETRY_WAITS = [2_000, 10_000, 30_000, 60_000];

export interface ImportItem {
  readonly opId: string;
  readonly body: CreateExpenseBody;
}

export interface ImportJob {
  readonly items: readonly ImportItem[];
  readonly done: number;
}

export const createImportJob = (bodies: readonly PatchExpenseBody[]): ImportJob => ({
  items: bodies.map((body) => ({
    opId: createToken(),
    body: { expense_id: createToken(), ...body },
  })),
  done: 0,
});

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

const browserClock: Clock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

const isTemporary = (error: unknown): boolean =>
  error instanceof ApiError && (error.status === 0 || error.status === 429 || error.status >= 500);

/**
 * 남은 건을 모두 보낸다. 한 건이 끝날 때마다 onProgress 로 알린다. 실패하면 던지며, 마지막으로 알린
 * job 으로 다시 부르면 이어서 보낸다. shouldStop 이 참이면 그 자리에서 멈춘다.
 */
export async function runImport(
  api: Pick<ApiClient, 'createExpense'>,
  { roomId, keys }: { roomId: string; keys: RoomKeys },
  job: ImportJob,
  {
    onProgress = () => {},
    shouldStop = () => false,
    clock = browserClock,
  }: {
    onProgress?: (job: ImportJob) => void;
    shouldStop?: () => boolean;
    clock?: Clock;
  } = {},
): Promise<ImportJob> {
  let current = job;
  /** 최근 1분 안에 보낸 요청의 시각. */
  let sent: number[] = [];
  for (let item = current.items[current.done]; item; item = current.items[current.done]) {
    for (let attempt = 0; ; attempt += 1) {
      if (shouldStop()) return current;
      sent = sent.filter((at) => at > clock.now() - MINUTE);
      const [oldest] = sent;
      if (oldest !== undefined && sent.length >= PER_MINUTE) {
        await clock.sleep(oldest + MINUTE - clock.now());
        attempt -= 1;
        continue;
      }
      sent.push(clock.now());
      try {
        await api.createExpense(roomId, keys, item.opId, item.body);
        break;
      } catch (error) {
        // 서버의 op_id 기록은 언젠가 지워지지만 지출은 남는다. ID 가 이미 있으면 등록된 것이다.
        if (error instanceof ApiError && error.code === 'ID_TAKEN') break;
        const wait = RETRY_WAITS[attempt];
        if (!isTemporary(error) || wait === undefined) throw error;
        await clock.sleep(wait);
      }
    }
    current = { ...current, done: current.done + 1 };
    onProgress(current);
  }
  return current;
}
