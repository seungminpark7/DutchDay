import { getPlatformProxy, unstable_splitSqlQuery } from 'wrangler';
import { CLIENT_VERSION } from '../../lib/api';
import type { Env } from '../env';
import worker from '../index';

/** 숫자를 모두 0 으로 쓴 가짜 계좌. 멤버별 계좌는 하이픈 위치와 길이로 구분한다. */
export const FAKE_ACCOUNT = '000-0000-0000-00';
export const FAKE_ACCOUNT_2 = '0000-000000-000';
export const TEST_DATE = '2026-12-22';

export interface Harness {
  readonly db: D1Database;
  readonly env: Env;
  dispose(): Promise<void>;
}

const MIGRATIONS = Object.entries(
  import.meta.glob<string>('../../../migrations/*.sql', {
    query: '?raw',
    import: 'default',
    eager: true,
  }),
).sort(([a], [b]) => (a < b ? -1 : 1));

/** 번호(1부터) from 이상 through 이하의 마이그레이션을 파일마다 한 트랜잭션으로 적용한다. */
export async function migrate(
  db: D1Database,
  from = 1,
  through = MIGRATIONS.length,
): Promise<void> {
  for (const [, sql] of MIGRATIONS.slice(from - 1, through)) {
    await db.batch(unstable_splitSqlQuery(sql).map((statement) => db.prepare(statement)));
  }
}

/** wrangler.toml 의 DB 바인딩을 메모리 D1(workerd SQLite)로 띄우고 마이그레이션을 적용한다. */
export async function createHarness(through = MIGRATIONS.length): Promise<Harness> {
  const proxy = await getPlatformProxy<{ DB: D1Database }>({
    configPath: 'wrangler.toml',
    persist: false,
    remoteBindings: false,
    envFiles: [],
  });
  const db = proxy.env.DB;
  await migrate(db, 1, through);
  return { db, env: { DB: db }, dispose: () => proxy.dispose() };
}

let sequence = 0;

/** 테스트용 결정론적 ID. 순번이 앞에 있어 만든 순서와 문자열 순서가 같다. */
export function newId(label = 'id'): string {
  sequence += 1;
  return `${String(sequence).padStart(6, '0')}-${label}-abcdefghijklmnopqrstuv`;
}

export interface Reply {
  readonly status: number;
  readonly headers: Headers;
  // 테스트에서는 응답 구조를 단언으로 확인한다.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly body: any;
}

export interface CallOptions {
  readonly body?: unknown;
  readonly key?: 'invite' | 'host' | 'none';
  readonly headers?: Record<string, string>;
  readonly opId?: string;
  readonly version?: number;
  readonly revision?: number;
}

/** 응답 뒤에 이어지는 일(ctx.waitUntil). settle 로 모두 끝날 때까지 기다린다. */
const background: Promise<unknown>[] = [];
export const settle = async (): Promise<void> => {
  await Promise.all(background.splice(0));
};

export async function send(
  env: Env,
  method: string,
  path: string,
  { headers = {}, body }: { headers?: Record<string, string>; body?: string } = {},
): Promise<Reply> {
  const response = await worker.fetch(
    new Request(`https://dutchday.test${path}`, {
      method,
      headers: { 'X-Client-Version': String(CLIENT_VERSION), ...headers },
      body: body ?? null,
    }),
    env,
    { waitUntil: (work) => void background.push(work) },
  );
  return {
    status: response.status,
    headers: response.headers,
    body: await response.json(),
  };
}

/** 방 하나를 만들고 그 방에 요청을 보내는 클라이언트. */
export class RoomClient {
  readonly env: Env;
  readonly roomId = newId('room');
  inviteKey = newId('invite');
  hostKey = newId('host');
  /** 첫 번째가 방장. */
  readonly members: string[];

  constructor(env: Env, memberCount: number) {
    this.env = env;
    this.members = Array.from({ length: memberCount }, () => newId('member'));
  }

  static async create(
    env: Env,
    memberCount = 3,
    settings: Record<string, unknown> = {},
  ): Promise<RoomClient> {
    const client = new RoomClient(env, memberCount);
    const reply = await client.createRoom(settings);
    if (reply.status !== 201) throw new Error(JSON.stringify(reply.body));
    return client;
  }

  createRoom(settings: Record<string, unknown> = {}, opId = newId('op')): Promise<Reply> {
    return send(this.env, 'POST', '/api/rooms', {
      headers: {
        'Content-Type': 'application/json',
        'X-Invite-Key': this.inviteKey,
        'X-Host-Key': this.hostKey,
        'X-Op-Id': opId,
      },
      body: JSON.stringify({
        room_id: this.roomId,
        title: '제주 여행',
        mode: 'trip',
        members: this.members.map((id, index) => ({ member_id: id, name: `멤버${index}` })),
        ...settings,
      }),
    });
  }

  call(method: string, path: string, options: CallOptions = {}): Promise<Reply> {
    const { key = 'invite', body, version, revision, opId = newId('op') } = options;
    return send(this.env, method, `/api/rooms/${this.roomId}${path}`, {
      headers: {
        ...(key === 'invite' && { 'X-Invite-Key': this.inviteKey }),
        ...(key === 'host' && { 'X-Host-Key': this.hostKey }),
        ...(method !== 'GET' && { 'X-Op-Id': opId }),
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
        ...(version !== undefined && { 'X-Base-Version': String(version) }),
        ...(revision !== undefined && { 'X-Base-Revision': String(revision) }),
        ...options.headers,
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async view(): Promise<any> {
    const reply = await this.call('GET', '');
    if (reply.status !== 200) throw new Error(JSON.stringify(reply.body));
    return reply.body;
  }

  /** 균등 분할 지출을 추가하고 expense_id 를 돌려준다. */
  async addExpense(payer: number, amountKrw: number, among = this.members): Promise<string> {
    const expenseId = newId('expense');
    const reply = await this.call('POST', '/expenses', {
      body: {
        expense_id: expenseId,
        payer_id: this.members[payer],
        amount_krw: amountKrw,
        expense_date: TEST_DATE,
        split: { type: 'equal', member_ids: among },
      },
    });
    if (reply.status !== 201) throw new Error(JSON.stringify(reply.body));
    return expenseId;
  }

  /** 앞에서부터 amounts 의 금액만큼 나눠 낸 균등 분할 지출. */
  async addSplitExpense(amounts: readonly number[]): Promise<string> {
    const expenseId = newId('expense');
    const reply = await this.call('POST', '/expenses', {
      body: {
        expense_id: expenseId,
        payer_id: this.members[0],
        payers: amounts.map((amount, index) => ({
          member_id: this.members[index],
          amount_krw: amount,
        })),
        amount_krw: amounts.reduce((sum, amount) => sum + amount, 0),
        expense_date: TEST_DATE,
        split: { type: 'equal', member_ids: this.members },
      },
    });
    if (reply.status !== 201) throw new Error(JSON.stringify(reply.body));
    return expenseId;
  }

  async setAccount(member: number, accountNo: string | null, version = 1): Promise<Reply> {
    return this.call('PATCH', `/members/${this.members[member]}`, {
      key: 'host',
      version,
      body: {
        bank: accountNo && {
          bank_name: '테스트은행',
          account_no: accountNo,
          account_holder: `예금주${member}`,
        },
      },
    });
  }

  /** 참여자의 기기에서 계좌 요청을 보낸다. device 를 빼면 늘 새 기기다. */
  async requestAccount(
    member: number,
    body: Record<string, unknown> = {
      bank: { bank_name: '국민', account_no: FAKE_ACCOUNT, account_holder: `예금주${member}` },
    },
    {
      device = newId('device'),
      requestId = newId('request'),
      ...options
    }: CallOptions & { device?: string; requestId?: string } = {},
  ): Promise<Reply & { requestId: string }> {
    const reply = await this.call('POST', '/account-requests', {
      ...options,
      headers: { 'X-Author-Key': device },
      body: { request_id: requestId, member_id: this.members[member], ...body },
    });
    return { ...reply, requestId };
  }

  /** 확인 완료로 적는 것은 방장키로, 확인 대기는 초대키로 보낸다. */
  async addTransfer(
    from: string,
    to: string,
    amountKrw: number,
    status: 'pending' | 'confirmed' = 'confirmed',
    transferId = newId('transfer'),
    type: 'settlement' | 'pool_deposit' | 'advance' = 'settlement',
  ): Promise<Reply & { transferId: string }> {
    const { room } = await this.view();
    const reply = await this.call('POST', '/transfers', {
      key: status === 'confirmed' ? 'host' : 'invite',
      revision: room.revision,
      body: {
        transfer_id: transferId,
        from_member_id: from,
        to_member_id: to,
        amount_krw: amountKrw,
        transfer_type: type,
        status,
      },
    });
    return { ...reply, transferId };
  }

  async lock(): Promise<Reply> {
    const { room } = await this.view();
    return this.call('POST', '/lock', {
      key: 'host',
      version: room.version,
      revision: room.revision,
      body: {},
    });
  }

  async unlock(): Promise<Reply> {
    const { room } = await this.view();
    return this.call('POST', '/unlock', { key: 'host', version: room.version, body: {} });
  }
}
