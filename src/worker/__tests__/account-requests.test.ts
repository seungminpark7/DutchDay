/** 참여자의 계좌 요청과 총무의 승인(docs/BACKEND_0C.md §13). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ACCOUNT_REQUEST_LIMITS } from '../limits';
import { createHarness, FAKE_ACCOUNT, FAKE_ACCOUNT_2, newId, RoomClient, send } from './harness';
import type { CallOptions, Harness, Reply } from './harness';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.dispose());

const LINK = 'https://qr.kakaopay.com/TestLink0000';
const LINK_2 = 'https://qr.kakaopay.com/TestLink1111';
const BANK = { bank_name: '신한', account_no: FAKE_ACCOUNT_2, account_holder: '새예금주' };
const DEVICE_A = newId('device');
const DEVICE_B = newId('device');

const outcome = ({ status, body }: Reply): [number, string | undefined] => [
  status,
  body.error?.code,
];

const approve = (
  client: RoomClient,
  requestId: string,
  memberVersion = 1,
  options: CallOptions = {},
): Promise<Reply> =>
  client.call('PATCH', `/account-requests/${requestId}`, {
    key: 'host',
    body: { member_version: memberVersion },
    ...options,
  });

const remove = (
  client: RoomClient,
  requestId: string,
  device: string | null,
  options: CallOptions = {},
): Promise<Reply> =>
  client.call('DELETE', `/account-requests/${requestId}`, {
    key: device === null ? 'host' : 'invite',
    ...(device !== null && { headers: { 'X-Author-Key': device } }),
    ...options,
  });

const listFor = async (client: RoomClient, device: string | null): Promise<unknown[]> =>
  (
    await client.call('GET', '', {
      key: device === null ? 'host' : 'invite',
      ...(device !== null && { headers: { 'X-Author-Key': device } }),
    })
  ).body.account_requests;

const originals = (client: RoomClient, options: CallOptions = { key: 'host' }): Promise<Reply> =>
  client.call('GET', '/account-requests', options);

const memberRow = (client: RoomClient, member: number) =>
  h.db
    .prepare('SELECT * FROM members WHERE member_id = ?')
    .bind(client.members[member])
    .first<Record<string, unknown>>();

const waiting = (client: RoomClient): Promise<number | null> =>
  h.db
    .prepare('SELECT COUNT(*) AS n FROM member_account_requests WHERE room_id = ?')
    .bind(client.roomId)
    .first<number>('n');

const actions = async (client: RoomClient): Promise<unknown[]> =>
  (
    await h.db
      .prepare('SELECT action, actor FROM audit_logs WHERE room_id = ? ORDER BY revision')
      .bind(client.roomId)
      .all<{ action: string; actor: string }>()
  ).results.map(({ action, actor }) => `${action}:${actor}`);

describe('요청과 조회', () => {
  it('총무와 요청한 기기에만 끝 4자리로 보이고, 다른 참여자에게는 있다는 것도 알리지 않는다', async () => {
    const client = await RoomClient.create(h.env);
    const sent = await client.requestAccount(
      1,
      { bank: BANK, kakaopay_link: LINK },
      { device: DEVICE_A },
    );
    expect(sent.status).toBe(201);
    const view = {
      request_id: sent.requestId,
      member_id: client.members[1],
      bank_name: '신한',
      account_no_masked: '****0000',
      account_holder: '새예금주',
      has_kakaopay: true,
      created_at: expect.any(Number) as number,
    };
    expect(await listFor(client, DEVICE_A)).toEqual([{ ...view, is_mine: true }]);
    expect(await listFor(client, null)).toEqual([{ ...view, is_mine: false }]);
    expect(await listFor(client, DEVICE_B)).toEqual([]);
    expect((await client.view()).account_requests).toEqual([]);

    const { author_key_hash: hash } = (await h.db
      .prepare('SELECT author_key_hash FROM member_account_requests WHERE request_id = ?')
      .bind(sent.requestId)
      .first<{ author_key_hash: string }>())!;
    for (const key of ['host', 'invite'] as const) {
      const { body } = await client.call('GET', '', { key, headers: { 'X-Author-Key': DEVICE_A } });
      const text = JSON.stringify(body);
      for (const secret of [FAKE_ACCOUNT_2, LINK, hash, 'author_key_hash', 'kakaopay_link']) {
        expect(text, `${key} ${secret}`).not.toContain(secret);
      }
    }
    // 승인 전에는 방의 계좌도 송금 시트도 그대로다.
    expect((await memberRow(client, 1))?.account_no).toBeNull();
    expect(JSON.stringify((await client.call('GET', '/transfer-sheet')).body)).not.toContain(LINK);
  });

  it('원문은 총무 링크로만 받고 지금 계좌를 함께 준다', async () => {
    const client = await RoomClient.create(h.env);
    await client.setAccount(1, FAKE_ACCOUNT);
    const { requestId } = await client.requestAccount(1, { bank: BANK }, { device: DEVICE_A });
    expect(outcome(await originals(client, { headers: { 'X-Author-Key': DEVICE_A } }))).toEqual([
      403,
      'HOST_KEY_REQUIRED',
    ]);
    expect((await originals(client, { key: 'none' })).status).toBe(403);
    const reply = await originals(client);
    expect(reply.headers.get('Cache-Control')).toBe('no-store');
    expect(reply.body).toEqual({
      room_id: client.roomId,
      revision: 3,
      requests: [
        {
          request_id: requestId,
          member_id: client.members[1],
          member_version: 2,
          ...BANK,
          kakaopay_link: null,
          created_at: expect.any(Number) as number,
          current: {
            bank_name: '테스트은행',
            account_no: FAKE_ACCOUNT,
            account_holder: '예금주1',
            kakaopay_link: null,
          },
        },
      ],
    });
    // 없는 메서드와 하위 경로.
    expect((await client.call('PATCH', '/account-requests', { body: {} })).status).toBe(405);
    expect((await client.call('GET', `/account-requests/${requestId}`)).status).toBe(405);
  });

  it.each(['토스증권', 'iM뱅크', '산림조합', '가'.repeat(20)])(
    '목록의 기관과 직접 적은 이름을 받아 승인까지 간다: %s',
    async (bank_name) => {
      const client = await RoomClient.create(h.env);
      const sent = await client.requestAccount(1, { bank: { ...BANK, bank_name } });
      expect(sent.status).toBe(201);
      expect((await approve(client, sent.requestId)).status).toBe(200);
      expect((await memberRow(client, 1))?.bank_name).toBe(bank_name);
    },
  );

  it('잘못된 본문은 고치지 않고 거부한다', async () => {
    const client = await RoomClient.create(h.env);
    const cases: [Record<string, unknown>, string][] = [
      [{}, 'INVALID_INPUT'],
      [{ bank: null }, 'INVALID_INPUT'],
      [{ kakaopay_link: null }, 'INVALID_INPUT'],
      [{ bank: BANK, kakaopay_link: null }, 'INVALID_INPUT'],
      [{ bank: { ...BANK, bank_name: '' } }, 'INVALID_INPUT'],
      [{ bank: { ...BANK, bank_name: '   ' } }, 'INVALID_INPUT'],
      [{ bank: { ...BANK, bank_name: ' 신한' } }, 'INVALID_INPUT'],
      [{ bank: { ...BANK, bank_name: '가'.repeat(21) } }, 'INVALID_INPUT'],
      [{ bank: { ...BANK, bank_name: '신한\u0007' } }, 'INVALID_INPUT'],
      [{ bank: { ...BANK, bank_name: '신한\n은행' } }, 'INVALID_INPUT'],
      [{ bank: { ...BANK, account_no: '000' } }, 'INVALID_INPUT'],
      [{ bank: { ...BANK, account_holder: ' 공백' } }, 'INVALID_INPUT'],
      [{ bank: { bank_name: '신한' } }, 'INVALID_INPUT'],
      [{ kakaopay_link: 'https://qr.kakaopay.com.evil.test/x' }, 'KAKAOPAY_LINK_INVALID'],
      [{ bank: BANK, name: '이름' }, 'INVALID_INPUT'],
    ];
    for (const [body, code] of cases) {
      const reply = await client.requestAccount(1, body);
      expect(outcome(reply), JSON.stringify(body)).toEqual([400, code]);
    }
    const noDevice = await client.requestAccount(1, undefined, { device: 'short' });
    expect(outcome(noDevice)).toEqual([400, 'AUTHOR_KEY_REQUIRED']);
    expect(await waiting(client)).toBe(0);
    expect((await client.view()).room.revision).toBe(1);
  });

  it('총무, 없는 멤버, 삭제한 멤버, 다른 방의 멤버에게는 보낼 수 없다', async () => {
    const client = await RoomClient.create(h.env);
    const other = await RoomClient.create(h.env);
    expect(outcome(await client.requestAccount(0))).toEqual([409, 'ACCOUNT_REQUEST_HOST_MEMBER']);
    await client.call('DELETE', `/members/${client.members[2]}`, { key: 'host', version: 1 });
    expect(outcome(await client.requestAccount(2))).toEqual([404, 'MEMBER_NOT_FOUND']);
    const foreign = await client.requestAccount(1, {
      bank: BANK,
      member_id: other.members[1],
    });
    expect(outcome(foreign)).toEqual([404, 'MEMBER_NOT_FOUND']);
    expect(await waiting(client)).toBe(0);
  });
});

describe('승인', () => {
  it('요청 행의 계좌로 바꾸고, 그 멤버의 나머지 요청을 함께 지운다', async () => {
    const client = await RoomClient.create(h.env);
    await client.setAccount(1, FAKE_ACCOUNT);
    const first = await client.requestAccount(1, { bank: BANK, kakaopay_link: LINK });
    await client.requestAccount(1, { kakaopay_link: LINK_2 });
    const other = await client.requestAccount(2, { bank: BANK });

    const reply = await approve(client, first.requestId, 2);
    expect(reply.status).toBe(200);
    expect(await memberRow(client, 1)).toMatchObject({
      ...BANK,
      kakaopay_link: LINK,
      version: 3,
    });
    // 다른 멤버의 계좌와 요청은 그대로다.
    expect((await memberRow(client, 2))?.account_no).toBeNull();
    expect(await listFor(client, null)).toMatchObject([{ request_id: other.requestId }]);
    expect((await actions(client)).slice(-1)).toEqual(['account_request.approve:host']);
  });

  it('요청에 없는 쪽과 값이 같은 쪽은 변경 시각까지 그대로 둔다', async () => {
    const client = await RoomClient.create(h.env);
    await client.setAccount(1, FAKE_ACCOUNT);
    await h.db
      .prepare('UPDATE members SET account_updated_at = 1 WHERE member_id = ?')
      .bind(client.members[1])
      .run();
    const link = await client.requestAccount(1, { kakaopay_link: LINK });
    expect((await approve(client, link.requestId, 2)).status).toBe(200);
    const linked = await memberRow(client, 1);
    expect(linked).toMatchObject({ account_no: FAKE_ACCOUNT, account_updated_at: 1 });
    expect(linked?.kakaopay_updated_at).toBeGreaterThan(1);

    // 링크는 그대로 보내고 계좌만 바꾼다.
    await h.db
      .prepare('UPDATE members SET kakaopay_updated_at = 1 WHERE member_id = ?')
      .bind(client.members[1])
      .run();
    const bank = await client.requestAccount(1, { bank: BANK, kakaopay_link: LINK });
    expect((await approve(client, bank.requestId, 3)).status).toBe(200);
    const changed = await memberRow(client, 1);
    expect(changed).toMatchObject({ ...BANK, kakaopay_link: LINK, kakaopay_updated_at: 1 });
    expect(changed?.account_updated_at).toBeGreaterThan(1);
  });

  it('바꿔치기: 본문의 계좌는 받지 않고, 취소한 요청의 ID 는 다른 계좌로 다시 쓸 수 없다', async () => {
    const client = await RoomClient.create(h.env);
    const { requestId } = await client.requestAccount(1, { bank: BANK }, { device: DEVICE_A });
    const forged = await client.call('PATCH', `/account-requests/${requestId}`, {
      key: 'host',
      body: { member_version: 1, bank: { ...BANK, account_no: FAKE_ACCOUNT } },
    });
    expect(outcome(forged)).toEqual([400, 'INVALID_INPUT']);

    // 총무가 원문을 본 뒤 요청한 기기가 내용을 바꾸려 한다.
    expect((await remove(client, requestId, DEVICE_A)).status).toBe(200);
    const swap = { bank: { ...BANK, account_no: FAKE_ACCOUNT } };
    const reused = await client.requestAccount(1, swap, { device: DEVICE_A, requestId });
    expect(outcome(reused)).toEqual([409, 'ID_TAKEN']);
    const fresh = await client.requestAccount(1, swap, { device: DEVICE_A });
    expect(fresh.status).toBe(201);
    expect(outcome(await approve(client, requestId))).toEqual([409, 'ACCOUNT_REQUEST_CHANGED']);
    expect((await memberRow(client, 1))?.account_no).toBeNull();
    expect(await waiting(client)).toBe(1);
  });

  it('원문을 본 뒤 멤버 정보가 바뀌었으면 거부한다', async () => {
    const client = await RoomClient.create(h.env);
    const { requestId } = await client.requestAccount(1, { bank: BANK });
    await client.setAccount(1, FAKE_ACCOUNT);
    expect(outcome(await approve(client, requestId, 1))).toEqual([409, 'VERSION_CONFLICT']);
    expect((await memberRow(client, 1))?.account_no).toBe(FAKE_ACCOUNT);
    expect((await approve(client, requestId, 2)).status).toBe(200);
    for (const version of [undefined, 0, '2', 1.5]) {
      const bad = await approve(client, requestId, 1, { body: { member_version: version } });
      expect(outcome(bad)).toEqual([400, 'INVALID_INPUT']);
    }
  });

  it('총무 링크가 필요하고, 다른 방의 요청은 승인하지 못한다', async () => {
    const client = await RoomClient.create(h.env);
    const other = await RoomClient.create(h.env);
    const { requestId } = await client.requestAccount(1, { bank: BANK }, { device: DEVICE_A });
    const guest = await approve(client, requestId, 1, {
      key: 'invite',
      headers: { 'X-Author-Key': DEVICE_A },
    });
    expect(outcome(guest)).toEqual([403, 'HOST_KEY_REQUIRED']);
    expect(outcome(await approve(other, requestId))).toEqual([409, 'ACCOUNT_REQUEST_CHANGED']);
    expect(outcome(await remove(other, requestId, null))).toEqual([409, 'ACCOUNT_REQUEST_CHANGED']);
    expect(await waiting(client)).toBe(1);
  });
});

describe('거절과 취소', () => {
  it('총무는 거절하고, 요청한 기기만 취소한다', async () => {
    const client = await RoomClient.create(h.env);
    const a = await client.requestAccount(1, { bank: BANK }, { device: DEVICE_A });
    const strangers: Record<string, string>[] = [{ 'X-Author-Key': DEVICE_B }, {}];
    for (const headers of strangers) {
      const reply = await client.call('DELETE', `/account-requests/${a.requestId}`, { headers });
      expect(outcome(reply)).toEqual([403, 'ACCOUNT_REQUEST_NOT_MINE']);
    }
    expect((await remove(client, a.requestId, DEVICE_A)).status).toBe(200);
    const b = await client.requestAccount(1, { bank: BANK }, { device: DEVICE_A });
    expect((await remove(client, b.requestId, null)).status).toBe(200);
    expect(await waiting(client)).toBe(0);
    expect((await memberRow(client, 1))?.account_no).toBeNull();
    expect(await actions(client)).toEqual([
      'account_request.create:invite',
      'account_request.cancel:invite',
      'account_request.create:invite',
      'account_request.reject:host',
    ]);
    // 이미 처리한 요청은 409 라서 화면이 방을 다시 읽는다.
    for (const reply of [
      await remove(client, b.requestId, DEVICE_A),
      await remove(client, b.requestId, null),
      await approve(client, b.requestId),
    ]) {
      expect(outcome(reply)).toEqual([409, 'ACCOUNT_REQUEST_CHANGED']);
    }
  });
});

describe('동시성과 멱등성', () => {
  it('승인과 취소가 동시에 와도 하나만 성공한다', async () => {
    for (let round = 0; round < 5; round += 1) {
      const client = await RoomClient.create(h.env);
      const { requestId } = await client.requestAccount(1, { bank: BANK }, { device: DEVICE_A });
      const [approved, cancelled] = await Promise.all(
        round % 2 === 0
          ? [approve(client, requestId), remove(client, requestId, DEVICE_A)]
          : [remove(client, requestId, DEVICE_A), approve(client, requestId)].reverse(),
      );
      const codes = [approved, cancelled].map((reply) => outcome(reply as Reply));
      expect(codes.map(([status]) => status).sort()).toEqual([200, 409]);
      expect(codes).toContainEqual([409, 'ACCOUNT_REQUEST_CHANGED']);
      expect((await memberRow(client, 1))?.account_no).toBe(
        approved?.status === 200 ? FAKE_ACCOUNT_2 : null,
      );
      expect(await waiting(client)).toBe(0);
    }
  });

  it('같은 op_id 의 재시도는 처리가 끝난 뒤에도 성공으로 답하고 한 번만 적용한다', async () => {
    const client = await RoomClient.create(h.env);
    const requestId = newId('request');
    const twice = async (send: (opId: string) => Promise<Reply>): Promise<Reply[]> => {
      const opId = newId('op');
      return [await send(opId), await send(opId)];
    };
    const created = await twice((opId) =>
      client.requestAccount(1, { bank: BANK }, { device: DEVICE_A, requestId, opId }),
    );
    expect(created.map(({ status, body }) => [status, body.replayed])).toEqual([
      [201, false],
      [200, true],
    ]);
    expect(await waiting(client)).toBe(1);
    const approved = await twice((opId) => approve(client, requestId, 1, { opId }));
    expect(approved.map(({ body }) => body.replayed)).toEqual([false, true]);
    expect((await memberRow(client, 1))?.version).toBe(2);

    const next = await client.requestAccount(1, { kakaopay_link: LINK }, { device: DEVICE_A });
    const cancelled = await twice((opId) => remove(client, next.requestId, DEVICE_A, { opId }));
    expect(cancelled.map(({ body }) => body.replayed)).toEqual([false, true]);
    expect((await client.view()).room.revision).toBe(5);
  });

  it('같은 기기의 두 요청이 동시에 와도 하나만 남고 까닭을 바르게 알린다', async () => {
    const client = await RoomClient.create(h.env);
    const replies = await Promise.all(
      [1, 2, 3].map(() => client.requestAccount(1, { bank: BANK }, { device: DEVICE_A })),
    );
    expect(replies.map(({ status }) => status).sort()).toEqual([201, 409, 409]);
    for (const reply of replies.filter(({ status }) => status === 409)) {
      expect(reply.body.error.code).toBe('ACCOUNT_REQUEST_EXISTS');
    }
    expect(await waiting(client)).toBe(1);
  });
});

describe('상한', () => {
  const fillRequests = (client: RoomClient, count: number): Promise<unknown> =>
    h.db
      .prepare(
        `WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < ?1)
         INSERT INTO member_account_requests (request_id, room_id, member_id, kakaopay_link,
           author_key_hash, created_at)
         SELECT ?2 || '-q' || i, ?2,
           (SELECT member_id FROM members WHERE room_id = ?2 AND sort_order = 1 + (i - 1) / 3),
           ?3, printf('%064d', i), 1 FROM s`,
      )
      .bind(count, client.roomId, LINK)
      .run();
  /** 이력 40줄. 방의 revision 과 겹치지 않는 번호를 쓴다. */
  const fillAudit = (client: RoomClient, revision: number, at: number, actor: string) =>
    h.db
      .prepare(
        `WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < 40)
         INSERT INTO audit_logs (room_id, revision, action, entity_id, actor, created_at)
         SELECT ?, ? + i, 'account_request.create', 'x' || i, ?, ? FROM s`,
      )
      .bind(client.roomId, revision, actor, at)
      .run();

  it('기기마다 멤버당 1건, 멤버당 3건까지다', async () => {
    const client = await RoomClient.create(h.env);
    const first = await client.requestAccount(1, { bank: BANK }, { device: DEVICE_A });
    const again = await client.requestAccount(1, { kakaopay_link: LINK }, { device: DEVICE_A });
    expect(outcome(again)).toEqual([409, 'ACCOUNT_REQUEST_EXISTS']);
    expect((await client.requestAccount(2, undefined, { device: DEVICE_A })).status).toBe(201);
    for (let count = 1; count < ACCOUNT_REQUEST_LIMITS.member; count += 1) {
      expect((await client.requestAccount(1)).status).toBe(201);
    }
    expect(outcome(await client.requestAccount(1))).toEqual([409, 'ACCOUNT_REQUEST_LIMIT']);
    await remove(client, first.requestId, DEVICE_A);
    expect((await client.requestAccount(1)).status).toBe(201);
  });

  it('방마다 50건까지다', async () => {
    const client = await RoomClient.create(h.env, 20);
    await fillRequests(client, ACCOUNT_REQUEST_LIMITS.room - 1);
    expect((await client.requestAccount(19)).status).toBe(201);
    expect(outcome(await client.requestAccount(18))).toEqual([409, 'ACCOUNT_REQUEST_LIMIT']);
  });

  it('방마다 24시간에 30건까지 만들고, 하루가 지난 것과 총무가 한 것은 세지 않는다', async () => {
    const client = await RoomClient.create(h.env);
    const now = Date.now();
    await fillAudit(client, 10_000, now - 24 * 60 * 60 * 1000 - 1000, 'invite');
    await fillAudit(client, 20_000, now, 'host');
    // 취소해도 만든 횟수는 줄지 않는다.
    for (let made = 0; made < ACCOUNT_REQUEST_LIMITS.day; made += 1) {
      const next = await client.requestAccount(1, undefined, { device: DEVICE_A });
      expect(next.status).toBe(201);
      await remove(client, next.requestId, DEVICE_A);
    }
    expect(outcome(await client.requestAccount(1))).toEqual([429, 'ACCOUNT_REQUEST_DAILY_LIMIT']);
    // 총무의 직접 입력은 막히지 않는다.
    expect((await client.setAccount(1, FAKE_ACCOUNT)).status).toBe(200);
  });
});

describe('방의 다른 기능과 함께', () => {
  it('확정된 방에서도 요청·취소·승인·거절하고, 기다리는 요청은 확정을 막지 않는다', async () => {
    const client = await RoomClient.create(h.env);
    await client.addExpense(0, 30_000);
    const before = await client.requestAccount(1, { bank: BANK });
    expect((await client.lock()).status).toBe(200);
    const { room } = await client.view();
    const mine = await client.requestAccount(2, { bank: BANK }, { device: DEVICE_A });
    expect(mine.status).toBe(201);
    expect((await remove(client, mine.requestId, DEVICE_A)).status).toBe(200);
    const rejected = await client.requestAccount(2, { bank: BANK });
    expect((await remove(client, rejected.requestId, null)).status).toBe(200);
    expect((await approve(client, before.requestId)).status).toBe(200);
    const after = await client.view();
    expect(after.members[1].bank).toMatchObject({ bank_name: '신한' });
    expect(after.room).toMatchObject({ is_locked: true, expires_at: room.expires_at });
  });

  it('참여자를 삭제하면 그 사람의 요청만 지운다. 요청은 삭제를 막지 않는다', async () => {
    const client = await RoomClient.create(h.env);
    const gone = await client.requestAccount(1);
    await client.requestAccount(1);
    await client.requestAccount(2);
    const reply = await client.call('DELETE', `/members/${client.members[1]}`, {
      key: 'host',
      version: 1,
    });
    expect(reply.status).toBe(200);
    expect(await listFor(client, null)).toMatchObject([{ member_id: client.members[2] }]);
    expect(outcome(await approve(client, gone.requestId))).toEqual([
      409,
      'ACCOUNT_REQUEST_CHANGED',
    ]);
    expect((await memberRow(client, 1))?.account_no).toBeNull();
  });

  it.each([
    ['역할만', false],
    ['총무 키까지', true],
  ])('%s 넘기면 새 총무의 요청만 지운다. 옛 총무의 요청은 그 뒤로 받는다', async (_, rekey) => {
    const client = await RoomClient.create(h.env);
    const gone = await client.requestAccount(1, { bank: BANK });
    await client.requestAccount(1, { kakaopay_link: LINK });
    const kept = await client.requestAccount(2, { bank: BANK });
    const newHost = newId('host');
    const delegated = await client.call('PATCH', '', {
      key: 'host',
      version: 1,
      body: { host_member_id: client.members[1], ...(rekey && { new_host_key: newHost }) },
    });
    expect(delegated.status).toBe(200);
    if (rekey) client.hostKey = newHost;
    expect(await listFor(client, null)).toMatchObject([{ request_id: kept.requestId }]);
    expect(outcome(await approve(client, gone.requestId, 2))).toEqual([
      409,
      'ACCOUNT_REQUEST_CHANGED',
    ]);
    expect((await memberRow(client, 1))?.account_no).toBeNull();
    expect(outcome(await client.requestAccount(1))).toEqual([409, 'ACCOUNT_REQUEST_HOST_MEMBER']);
    expect((await client.requestAccount(0)).status).toBe(201);
    expect((await approve(client, kept.requestId)).status).toBe(200);
  });

  it('총무를 넘기지 못하면 요청도 그대로다', async () => {
    const client = await RoomClient.create(h.env);
    await client.requestAccount(1);
    const reply = await client.call('PATCH', '', {
      key: 'host',
      version: 9,
      body: { host_member_id: client.members[1] },
    });
    expect(outcome(reply)).toEqual([409, 'VERSION_CONFLICT']);
    expect(await waiting(client)).toBe(1);
  });

  it('총무의 요청이 남아 있어도 승인은 거부하고 거절은 된다', async () => {
    const client = await RoomClient.create(h.env);
    const requestId = newId('request');
    // 이 규칙이 생기기 전에 위임한 방에 남은 요청. API 로는 만들 수 없다.
    await h.db
      .prepare(
        `INSERT INTO member_account_requests (request_id, room_id, member_id, bank_name, account_no,
           account_holder, author_key_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
      )
      .bind(
        ...[requestId, client.roomId, client.members[0]],
        ...[BANK.bank_name, BANK.account_no, BANK.account_holder, 'a'.repeat(64)],
      )
      .run();
    expect(outcome(await approve(client, requestId))).toEqual([409, 'ACCOUNT_REQUEST_HOST_MEMBER']);
    expect(await memberRow(client, 0)).toMatchObject({ account_no: null, version: 1 });
    expect(await waiting(client)).toBe(1);
    expect((await remove(client, requestId, null)).status).toBe(200);
  });

  it('초대 링크를 재발급하면 모두 지우고, 총무 링크만 재발급하면 남긴다', async () => {
    const client = await RoomClient.create(h.env);
    const other = await RoomClient.create(h.env);
    await client.requestAccount(1);
    await client.requestAccount(2);
    await other.requestAccount(1);
    const reissue = (version: number, body: Record<string, string>): Promise<Reply> =>
      client.call('POST', '/reissue-keys', { key: 'host', version, body });

    const newHost = newId('host');
    expect((await reissue(1, { new_host_key: newHost })).status).toBe(200);
    client.hostKey = newHost;
    expect(await waiting(client)).toBe(2);

    const oldInvite = client.inviteKey;
    const newInvite = newId('invite');
    expect((await reissue(2, { new_invite_key: newInvite })).status).toBe(200);
    expect(await waiting(client)).toBe(0);
    expect(await waiting(other)).toBe(1);
    // 옛 링크로는 다시 보낼 수 없다.
    expect((await client.requestAccount(1)).status).toBe(401);
    client.inviteKey = newInvite;
    expect((await client.requestAccount(1)).status).toBe(201);
    expect(oldInvite).not.toBe(newInvite);
  });

  it('옛 화면의 방 조회에는 필드 하나만 늘고, 버전이 낮으면 지금처럼 426 이다', async () => {
    const client = await RoomClient.create(h.env);
    const view = await client.view();
    expect(Object.keys(view).sort()).toEqual([
      'account_requests',
      'expenses',
      'members',
      'ocr_enabled',
      'ocr_requires_code',
      'room',
      'settlement',
      'transfers',
      'voice_enabled',
    ]);
    // 키가 없는 옛 요청(X-Author-Key 없음)도 그대로 조회된다.
    expect((await client.call('GET', '')).status).toBe(200);
    const old = await send(h.env, 'GET', `/api/rooms/${client.roomId}/account-requests`, {
      headers: { 'X-Client-Version': '5', 'X-Host-Key': client.hostKey },
    });
    expect(old.status).toBe(426);
  });
});
