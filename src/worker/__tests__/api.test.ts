import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createHarness,
  FAKE_ACCOUNT,
  FAKE_ACCOUNT_2,
  newId,
  RoomClient,
  send,
  TEST_DATE,
} from './harness';
import type { Harness } from './harness';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.dispose());

const BANK = { bank_name: '테스트은행', account_no: FAKE_ACCOUNT, account_holder: '예금주0' };

describe('계좌 마스킹', () => {
  it('방 조회는 멤버별 끝 4자리만 돌려주고 전체 번호는 어디에도 없다', async () => {
    const client = await RoomClient.create(h.env);
    expect((await client.setAccount(0, FAKE_ACCOUNT)).status).toBe(200);
    expect((await client.setAccount(1, FAKE_ACCOUNT_2)).status).toBe(200);

    const reply = await client.call('GET', '');
    expect(reply.body.members.map((member: { bank: unknown }) => member.bank)).toEqual([
      { bank_name: '테스트은행', account_no_masked: '****0000', account_holder: '예금주0' },
      { bank_name: '테스트은행', account_no_masked: '****0000', account_holder: '예금주1' },
      null,
    ]);
    expect(reply.body.members[0].account_updated_at).toBeTypeOf('number');
    expect(reply.body.members[2].account_updated_at).toBeNull();
    expect(reply.body.room).not.toHaveProperty('bank');
    const text = JSON.stringify(reply.body);
    for (const secret of [FAKE_ACCOUNT, FAKE_ACCOUNT_2, '"account_no"']) {
      expect(text).not.toContain(secret);
    }
    expect(reply.headers.get('Cache-Control')).toBe('no-store');
  });

  it.each(['hub', 'min'])('송금 시트(%s)는 받는 사람의 계좌만 전체 번호로 준다', async (mode) => {
    const client = await RoomClient.create(h.env, 3, { transfer_mode: mode });
    // 0번과 1번이 낸 돈이 있고 2번은 내지 않았다.
    await client.addExpense(0, 60_000);
    await client.addExpense(1, 33_000);
    await client.setAccount(0, FAKE_ACCOUNT);
    await client.setAccount(1, FAKE_ACCOUNT_2);
    await client.setAccount(2, '00-00-000000');

    const sheet = await client.call('GET', '/transfer-sheet');
    expect(sheet.headers.get('Cache-Control')).toBe('no-store');
    const recipients = new Set(
      sheet.body.transfers.map((line: { to_member_id: string }) => line.to_member_id),
    );
    const accounts = sheet.body.accounts as { member_id: string; account_no: string }[];
    expect(accounts.map((account) => account.member_id).sort()).toEqual([...recipients].sort());
    // 보내기만 하는 2번의 계좌는 내보내지 않는다.
    expect(JSON.stringify(sheet.body)).not.toContain('00-00-000000');
    for (const account of accounts) {
      const index = client.members.indexOf(account.member_id);
      expect(account.account_no).toBe([FAKE_ACCOUNT, FAKE_ACCOUNT_2][index]);
    }
  });

  it('계좌가 없는 받는 사람은 목록에서 빠진다', async () => {
    const client = await RoomClient.create(h.env, 2);
    await client.addExpense(0, 1000);
    const sheet = await client.call('GET', '/transfer-sheet');
    expect(sheet.body.transfers).toHaveLength(1);
    expect(sheet.body.accounts).toEqual([]);
  });

  it('응답에 키나 키 해시가 없고 DB 에는 해시만 있다', async () => {
    const client = await RoomClient.create(h.env);
    const row = await h.db
      .prepare('SELECT * FROM rooms WHERE room_id = ?')
      .bind(client.roomId)
      .first<Record<string, string>>();
    expect(row?.invite_key_hash).toMatch(/^[0-9a-f]{64}$/);
    const stored = JSON.stringify(row);
    const shown = JSON.stringify(await client.view());
    for (const secret of [client.inviteKey, client.hostKey]) {
      expect(stored).not.toContain(secret);
      expect(shown).not.toContain(secret);
    }
    expect(shown).not.toContain('hash');
  });

  it('송금 시트도 초대키 없이는 볼 수 없다', async () => {
    const client = await RoomClient.create(h.env);
    expect((await client.call('GET', '/transfer-sheet', { key: 'none' })).status).toBe(401);
  });

  it('계좌를 지우면 변경 시각은 남고, 일부만 보내거나 버전이 낡으면 거부한다', async () => {
    const client = await RoomClient.create(h.env);
    await client.setAccount(1, FAKE_ACCOUNT);
    const member = client.members[1] as string;
    const patch = (version: number, body: unknown): ReturnType<RoomClient['call']> =>
      client.call('PATCH', `/members/${member}`, { key: 'host', version, body });
    expect((await patch(2, { bank: { bank_name: '테스트은행' } })).status).toBe(400);
    expect((await patch(2, {})).status).toBe(400);
    expect((await patch(2, { bank: null, is_host: true })).status).toBe(400);
    expect((await patch(1, { bank: null })).body.error.code).toBe('VERSION_CONFLICT');
    expect((await patch(2, { bank: null })).status).toBe(200);
    const view = (await client.view()).members[1];
    expect(view.bank).toBeNull();
    expect(view.account_updated_at).toBeTypeOf('number');
  });

  it('다른 방의 멤버 계좌는 바꿀 수 없다', async () => {
    const a = await RoomClient.create(h.env);
    const b = await RoomClient.create(h.env);
    const reply = await a.call('PATCH', `/members/${b.members[0]}`, {
      key: 'host',
      version: 1,
      body: { bank: BANK },
    });
    expect(reply.status).toBe(404);
    expect((await b.view()).members[0].bank).toBeNull();
  });

  it('멤버를 삭제하면 계좌도 지운다', async () => {
    const client = await RoomClient.create(h.env);
    await client.setAccount(1, FAKE_ACCOUNT);
    await client.call('DELETE', `/members/${client.members[1]}`, { key: 'host', version: 2 });
    const row = await h.db
      .prepare('SELECT * FROM members WHERE member_id = ?')
      .bind(client.members[1])
      .first();
    expect(row).toMatchObject({ bank_name: null, account_no: null, account_holder: null });
    expect((await client.setAccount(1, FAKE_ACCOUNT, 3)).status).toBe(404);
  });
});

describe('지출 날짜·차수·제목', () => {
  const post = (
    client: RoomClient,
    extra: Record<string, unknown>,
  ): ReturnType<RoomClient['call']> =>
    client.call('POST', '/expenses', {
      body: {
        expense_id: newId('e'),
        payer_id: client.members[0],
        amount_krw: 1000,
        split: { type: 'equal', member_ids: client.members },
        ...extra,
      },
    });

  it('저장하고 날짜 순으로 돌려주며, 수정과 비우기가 된다', async () => {
    const client = await RoomClient.create(h.env);
    await post(client, { expense_date: '2026-12-24', title: '저녁', round_label: '2차' });
    await post(client, { expense_date: '2026-12-23' });
    const before = (await client.view()).expenses;
    expect(before).toMatchObject([
      { expense_date: '2026-12-23', title: null, round_label: null },
      { expense_date: '2026-12-24', title: '저녁', round_label: '2차' },
    ]);
    const reply = await client.call('PATCH', `/expenses/${before[1].expense_id}`, {
      version: 1,
      body: { expense_date: '2026-12-22', title: null, round_label: '1차' },
    });
    expect(reply.status).toBe(200);
    expect((await client.view()).expenses[0]).toMatchObject({
      expense_date: '2026-12-22',
      title: null,
      round_label: '1차',
    });
  });

  it.each([
    undefined,
    null,
    '2026-02-30',
    '2026-13-01',
    '26-12-22',
    '2026-12-22T00:00:00Z',
    20261222,
  ])('expense_date %s 를 거부한다', async (date) => {
    const client = await RoomClient.create(h.env);
    expect((await post(client, { expense_date: date })).status).toBe(400);
  });

  it('윤년 날짜는 받고, 너무 긴 제목·차수는 거부한다', async () => {
    const client = await RoomClient.create(h.env);
    expect((await post(client, { expense_date: '2028-02-29' })).status).toBe(201);
    const date = { expense_date: TEST_DATE };
    expect((await post(client, { ...date, title: '가'.repeat(61) })).status).toBe(400);
    expect((await post(client, { ...date, round_label: '가'.repeat(21) })).status).toBe(400);
  });
});

describe('방장키 권한', () => {
  const HOST_ONLY: [string, string, unknown][] = [
    ['PATCH', '', { title: '새 이름' }],
    ['POST', '/members', { member_id: 'x', name: '새멤버' }],
    ['PATCH', '/members/:member', { bank: BANK }],
    ['PATCH', '/members/:member', { kakaopay_link: null }],
    ['PATCH', '', { host_member_id: 'x' }],
    ['PATCH', '', { host_member_id: 'x', new_host_key: 'x' }],
    ['PATCH', '', { require_expense_approval: true }],
    ['DELETE', '', undefined],
    ['POST', '/lock', {}],
    ['POST', '/unlock', {}],
    ['POST', '/reissue-keys', { new_invite_key: 'x' }],
    ['DELETE', '/members/:member', undefined],
  ];

  it.each(HOST_ONLY)('%s %s 는 방장키가 없거나 틀리면 403', async (method, path, body) => {
    const client = await RoomClient.create(h.env);
    const before = await client.view();
    const target = path.replace(':member', client.members[1] as string);
    const attempts = [
      { key: 'invite' as const },
      { key: 'none' as const },
      { key: 'invite' as const, headers: { 'X-Host-Key': newId('wrong') } },
      { key: 'none' as const, headers: { 'X-Host-Key': client.inviteKey } },
    ];
    for (const attempt of attempts) {
      const reply = await client.call(method, target, {
        ...attempt,
        version: 1,
        revision: 1,
        ...(body !== undefined && { body }),
      });
      expect(reply.status).toBe(403);
      expect(reply.body.error.code).toBe('HOST_KEY_REQUIRED');
    }
    expect(await client.view()).toEqual(before);
  });

  it('초대키가 틀리면 401, 다른 방의 키도 쓸 수 없다', async () => {
    const a = await RoomClient.create(h.env);
    const b = await RoomClient.create(h.env);
    for (const key of [newId('wrong'), b.inviteKey, b.hostKey]) {
      const reply = await a.call('GET', '', { key: 'none', headers: { 'X-Invite-Key': key } });
      expect(reply.status).toBe(401);
    }
  });

  it('URL 쿼리로 보낸 키는 인정하지 않는다', async () => {
    const client = await RoomClient.create(h.env);
    const reply = await send(
      h.env,
      'GET',
      `/api/rooms/${client.roomId}?key=${client.inviteKey}&host=${client.hostKey}`,
    );
    expect(reply.status).toBe(401);
  });

  it('키를 재발급하면 옛 키는 즉시 막히고, 새 키로 재시도하면 성공으로 답한다', async () => {
    const client = await RoomClient.create(h.env);
    const old = { invite: client.inviteKey, host: client.hostKey };
    const body = { new_invite_key: newId('invite2'), new_host_key: newId('host2') };
    const opId = newId('op');
    const reply = await client.call('POST', '/reissue-keys', {
      key: 'host',
      version: 1,
      opId,
      body,
    });
    expect(reply.status).toBe(200);
    expect((await client.call('GET', '')).status).toBe(401);
    const oldHost = await client.call('PATCH', '', {
      key: 'host',
      version: 2,
      body: { title: 'x' },
    });
    expect(oldHost.status).toBe(403);

    client.inviteKey = body.new_invite_key;
    client.hostKey = body.new_host_key;
    expect(old.invite).not.toBe(client.inviteKey);
    expect((await client.call('GET', '')).status).toBe(200);
    const retry = await client.call('POST', '/reissue-keys', {
      key: 'host',
      version: 1,
      opId,
      body,
    });
    expect(retry.body.replayed).toBe(true);
  });
});

describe('입력 검증', () => {
  it.each([
    ['짧은 room_id', { room_id: 'short' }],
    ['무작위가 아닌 room_id', { room_id: 'a'.repeat(32) }],
    ['멤버 없음', { members: [] }],
    ['빈 제목', { title: ' ' }],
    ['모르는 mode', { mode: 'party' }],
    ['잘못된 반올림 단위', { rounding_unit: 50 }],
    ['모르는 필드', { is_admin: true }],
  ])('방 생성: %s 를 거부한다', async (_, patch) => {
    const reply = await new RoomClient(h.env, 2).createRoom(patch);
    expect(reply.status).toBe(400);
  });

  it('128비트보다 짧은 키를 거부한다', async () => {
    const client = new RoomClient(h.env, 2);
    client.hostKey = 'abcdefgh12345678';
    expect((await client.createRoom()).status).toBe(400);
  });

  it.each([0, 1.5, '1000', 1e13, -1e13, null])('지출 금액 %s 를 거부한다', async (amount) => {
    const client = await RoomClient.create(h.env);
    const reply = await client.call('POST', '/expenses', {
      body: {
        expense_id: newId('e'),
        payer_id: client.members[0],
        amount_krw: amount,
        expense_date: TEST_DATE,
        split: { type: 'equal', member_ids: client.members },
      },
    });
    expect(reply.status).toBe(400);
    expect(reply.body.error.code).toBe('AMOUNT_INVALID');
  });

  it('분담 합계가 다르면 엔진 코드로 거부하고, 모르는 분담 방식은 400', async () => {
    const client = await RoomClient.create(h.env);
    const post = (split: unknown): ReturnType<RoomClient['call']> =>
      client.call('POST', '/expenses', {
        body: {
          expense_id: newId('e'),
          payer_id: client.members[0],
          amount_krw: 1000,
          expense_date: TEST_DATE,
          split,
        },
      });
    const mismatch = await post({
      type: 'exact',
      shares: [{ member_id: client.members[0], amount_krw: 999 }],
    });
    expect([mismatch.status, mismatch.body.error.code]).toEqual([400, 'SPLIT_SUM_MISMATCH']);
    expect((await post({ type: 'percent', shares: [] })).status).toBe(400);
    // 다른 방식의 필드를 섞어 보내면 무시하지 않고 거부한다.
    const both = { type: 'equal', member_ids: client.members, shares: [] };
    expect((await post(both)).status).toBe(400);
  });

  it('다른 방의 멤버를 분담자로 넣을 수 없다', async () => {
    const a = await RoomClient.create(h.env);
    const b = await RoomClient.create(h.env);
    const reply = await a.call('POST', '/expenses', {
      body: {
        expense_id: newId('e'),
        payer_id: a.members[0],
        amount_krw: 1000,
        expense_date: TEST_DATE,
        split: { type: 'equal', member_ids: [b.members[0]] },
      },
    });
    expect(reply.body.error.code).toBe('MEMBER_NOT_FOUND');
  });

  it('모르는 종류의 이체와 자기 송금을 400 으로 거부한다', async () => {
    const client = await RoomClient.create(h.env);
    const post = (type: string, to: number): ReturnType<RoomClient['call']> =>
      client.call('POST', '/transfers', {
        revision: 1,
        body: {
          transfer_id: newId('t'),
          from_member_id: client.members[0],
          to_member_id: client.members[to],
          amount_krw: 100,
          transfer_type: type,
        },
      });
    expect((await post('prepayment', 1)).status).toBe(400);
    expect((await post('advance', 0)).body.error.code).toBe('TRANSFER_SELF');
    expect((await post('settlement', 0)).body.error.code).toBe('TRANSFER_SELF');
  });

  it('잘못된 JSON, Content-Type, 너무 큰 본문을 거부한다', async () => {
    const client = await RoomClient.create(h.env);
    const post = (type: string, body: string): ReturnType<typeof send> =>
      send(h.env, 'POST', `/api/rooms/${client.roomId}/expenses`, {
        headers: { 'X-Invite-Key': client.inviteKey, 'X-Op-Id': newId('op'), 'Content-Type': type },
        body,
      });
    expect((await post('application/json', '{')).body.error.code).toBe('INVALID_JSON');
    expect((await post('text/plain', '{}')).status).toBe(415);
    expect((await post('application/json', ' '.repeat(65 * 1024))).status).toBe(413);
  });
});

describe('멤버', () => {
  it('방장을 위임하면 방장은 계속 1명이고 옛 방장은 삭제할 수 있다', async () => {
    const client = await RoomClient.create(h.env);
    const [oldHost, newHost] = client.members as [string, string];
    const blocked = await client.call('DELETE', `/members/${oldHost}`, { key: 'host', version: 1 });
    expect(blocked.body.error.code).toBe('HOST_NOT_REMOVABLE');

    const reply = await client.call('PATCH', '', {
      key: 'host',
      version: 1,
      body: { host_member_id: newHost },
    });
    expect(reply.status).toBe(200);
    const { members } = await client.view();
    expect(members.filter((m: { is_host: boolean }) => m.is_host)).toMatchObject([
      { member_id: newHost },
    ]);
    const removed = await client.call('DELETE', `/members/${oldHost}`, { key: 'host', version: 2 });
    expect(removed.status).toBe(200);
  });

  it('위임하며 새 방장키를 보내면 역할과 키가 함께 바뀌고, 새 키로 재시도하면 성공이다', async () => {
    const client = await RoomClient.create(h.env);
    const [, newHost] = client.members as [string, string];
    const request = {
      key: 'host' as const,
      version: 1,
      opId: newId('op'),
      body: { host_member_id: newHost, new_host_key: newId('host2') },
    };
    expect((await client.call('PATCH', '', request)).status).toBe(200);
    // 옛 총무 키에는 총무 권한이 하나도 남지 않는다.
    for (const [method, path, body] of [
      ['PATCH', '', { title: '새 이름' }],
      ['POST', '/lock', {}],
      ['POST', '/reissue-keys', { new_host_key: newId('host3') }],
      ['DELETE', '', undefined],
    ] as const) {
      const reply = await client.call(method, path, { key: 'host', version: 2, revision: 2, body });
      expect([reply.status, reply.body.error.code]).toEqual([403, 'HOST_KEY_REQUIRED']);
    }
    client.hostKey = request.body.new_host_key;
    const retry = await client.call('PATCH', '', request);
    expect([retry.status, retry.body.replayed]).toEqual([200, true]);
    const { room, members } = await client.view();
    expect(room.version).toBe(2);
    expect(members.filter((m: { is_host: boolean }) => m.is_host)).toMatchObject([
      { member_id: newHost },
    ]);
  });

  it('위임이 거절되면 방장키도 그대로다', async () => {
    const client = await RoomClient.create(h.env);
    const newHost = client.members[1];
    const patch = (version: number, body: unknown) =>
      client.call('PATCH', '', { key: 'host', version, body });
    const fresh = newId('host2');
    const refused = [
      await patch(1, { new_host_key: fresh }),
      await patch(1, { host_member_id: newHost, new_host_key: 'short' }),
      await patch(1, { host_member_id: newHost, new_host_key: client.hostKey }),
      await patch(1, { host_member_id: newHost, new_host_key: client.inviteKey }),
      await patch(1, { host_member_id: newId(), new_host_key: fresh }),
      await patch(9, { host_member_id: newHost, new_host_key: fresh }),
    ];
    expect(refused.map((reply) => reply.status)).toEqual([400, 400, 400, 400, 404, 409]);
    expect((await patch(1, { title: '그대로' })).status).toBe(200);
  });

  it('없는 멤버에게 위임할 수 없다', async () => {
    const client = await RoomClient.create(h.env);
    const reply = await client.call('PATCH', '', {
      key: 'host',
      version: 1,
      body: { host_member_id: newId() },
    });
    expect(reply.status).toBe(404);
  });

  it('순잔액이 남은 멤버는 삭제할 수 없고, 정산이 끝나면 기록을 남긴 채 삭제된다', async () => {
    const client = await RoomClient.create(h.env);
    const [host, member] = client.members as [string, string];
    const expenseId = await client.addExpense(0, 30_000);
    const remove = (): ReturnType<RoomClient['call']> =>
      client.call('DELETE', `/members/${member}`, { key: 'host', version: 1 });
    expect((await remove()).body.error.code).toBe('MEMBER_NOT_SETTLED');
    await client.addTransfer(member, host, 10_000);
    expect((await remove()).status).toBe(200);

    const view = await client.view();
    expect(view.members[1].deleted_at).toBeTypeOf('number');
    expect(view.settlement.balances).toHaveLength(3);
    // 삭제된 멤버는 새 지출에 넣을 수 없지만, 그 사람의 몫이 그대로면 원래 들어 있던 지출은 고칠 수 있다.
    const split = { type: 'equal', member_ids: client.members };
    const added = await client.call('POST', '/expenses', {
      body: {
        expense_id: newId('e'),
        payer_id: host,
        amount_krw: 100,
        expense_date: TEST_DATE,
        split,
      },
    });
    expect(added.body.error.code).toBe('MEMBER_NOT_FOUND');
    const edit = (body: unknown) =>
      client.call('PATCH', `/expenses/${expenseId}`, { version: 1, body });
    const changed = await edit({ amount_krw: 33_000, split });
    expect(changed.body.error.code).toBe('DELETED_MEMBER_BALANCE_NONZERO');
    const shares = client.members.map((id) => ({
      member_id: id,
      amount_krw: id === member ? 10_000 : 11_500,
    }));
    expect((await edit({ amount_krw: 33_000, split: { type: 'exact', shares } })).status).toBe(200);
  });

  const rename = (client: RoomClient, member: number, name: unknown, version = 1) =>
    client.call('PATCH', `/members/${client.members[member]}`, {
      key: 'host',
      version,
      body: { name },
    });
  const names = async (client: RoomClient): Promise<string[]> =>
    (await client.view()).members.map((member: { name: string }) => member.name);

  it('총무는 자기 이름과 다른 참여자의 이름을 바꾸고, 지출은 그대로 이어진다', async () => {
    const client = await RoomClient.create(h.env);
    await client.addExpense(1, 30_000);
    const before = (await client.view()).settlement;
    expect((await rename(client, 0, '지영')).status).toBe(200);
    expect((await rename(client, 1, '민수')).status).toBe(200);
    // 지금 이름을 그대로 저장해도 중복이 아니다.
    expect((await rename(client, 1, '민수', 2)).status).toBe(200);
    expect(await names(client)).toEqual(['지영', '민수', '멤버2']);
    expect((await client.view()).settlement).toEqual(before);
  });

  it('빈 이름, 중복 이름, 낡은 버전, 없는 참여자는 거부한다', async () => {
    const client = await RoomClient.create(h.env);
    for (const blank of ['', '   ']) {
      const reply = await rename(client, 1, blank);
      expect(reply.status).toBe(400);
      expect(reply.body.error.message).toBe('이름을 입력해 주세요.');
    }
    for (const bad of [' 민수', '가'.repeat(21), 7, null]) {
      expect((await rename(client, 1, bad)).status).toBe(400);
    }
    expect((await rename(client, 1, '멤버2')).body.error.code).toBe('MEMBER_NAME_TAKEN');
    expect((await rename(client, 1, '민수', 9)).body.error.code).toBe('VERSION_CONFLICT');
    const missing = await client.call('PATCH', `/members/${newId('none')}`, {
      key: 'host',
      version: 1,
      body: { name: '민수' },
    });
    expect(missing.status).toBe(404);
    expect(await names(client)).toEqual(['멤버0', '멤버1', '멤버2']);
  });

  it('뺀 참여자의 이름은 다시 쓸 수 있다', async () => {
    const client = await RoomClient.create(h.env);
    const gone = `/members/${client.members[2]}`;
    expect((await client.call('DELETE', gone, { key: 'host', version: 1 })).status).toBe(200);
    expect((await rename(client, 1, '멤버2')).status).toBe(200);
  });

  it('확정한 방에서는 이름을 바꿀 수 없고, 계좌는 계속 고칠 수 있다', async () => {
    const client = await RoomClient.create(h.env);
    await client.addExpense(0, 30_000);
    expect((await client.lock()).status).toBe(200);
    expect((await rename(client, 1, '민수')).body.error.code).toBe('ROOM_LOCKED');
    expect((await client.setAccount(1, FAKE_ACCOUNT)).status).toBe(200);
    expect(await names(client)).toEqual(['멤버0', '멤버1', '멤버2']);
  });

  it('초대키만으로는 누구의 이름도 바꿀 수 없다', async () => {
    const client = await RoomClient.create(h.env);
    for (const member of client.members) {
      const reply = await client.call('PATCH', `/members/${member}`, {
        version: 1,
        body: { name: '바꿈' },
      });
      expect(reply.status).toBe(403);
    }
    expect(await names(client)).toEqual(['멤버0', '멤버1', '멤버2']);
  });

  it('같은 이름과 50명 초과를 거부한다', async () => {
    const client = await RoomClient.create(h.env, 50);
    const over = await client.call('POST', '/members', {
      key: 'host',
      body: { member_id: newId('m'), name: '새멤버' },
    });
    expect(over.body.error.code).toBe('MEMBER_LIMIT');
    const small = await RoomClient.create(h.env, 2);
    const duplicated = await small.call('POST', '/members', {
      key: 'host',
      body: { member_id: newId('m'), name: '멤버1' },
    });
    expect(duplicated.body.error.code).toBe('MEMBER_NAME_TAKEN');
  });
});

describe('만료', () => {
  const DAY = 24 * 60 * 60 * 1000;

  it('열린 방은 활동 + 90일, 확정한 방은 잠금 + 30일이다', async () => {
    const client = await RoomClient.create(h.env);
    const open = (await client.view()).room;
    expect(open.expires_at - open.updated_at).toBe(90 * DAY);
    await client.addExpense(0, 30_000);
    await client.lock();
    await client.addTransfer(client.members[1] as string, client.members[0] as string, 10_000);
    const locked = (await client.view()).room;
    expect(locked.expires_at - locked.locked_at).toBe(30 * DAY);
    await client.unlock();
    const reopened = (await client.view()).room;
    expect(reopened.expires_at - reopened.updated_at).toBe(90 * DAY);
  });

  it('만료된 방은 정리 전에도 읽거나 쓸 수 없다', async () => {
    const client = await RoomClient.create(h.env);
    await h.db
      .prepare('UPDATE rooms SET expires_at = 1 WHERE room_id = ?')
      .bind(client.roomId)
      .run();
    expect((await client.call('GET', '')).status).toBe(404);
    const write = await client.call('PATCH', '', { key: 'host', version: 1, body: { title: 'x' } });
    expect(write.status).toBe(404);
  });
});

describe('라우팅', () => {
  it.each([
    ['GET', '/api/admin'],
    ['GET', '/api/admin/stats'],
    ['POST', '/api/admin/login'],
    ['DELETE', '/api/admin/rooms'],
    ['GET', '/api/unknown'],
    ['GET', '/api/'],
    ['GET', '/no-such-page'],
  ])('%s %s 는 JSON 404', async (method, path) => {
    const reply = await send(h.env, method, path, {
      headers: { Authorization: 'Bearer x', 'X-Host-Key': newId() },
    });
    expect(reply.status).toBe(404);
    expect(reply.headers.get('Content-Type')).toContain('application/json');
    expect(reply.body.error.code).toBe('NOT_FOUND');
  });

  it('소스에 관리자 경로나 관리자 시크릿이 없다', () => {
    const sources = import.meta.glob<string>('../**/*.ts', {
      query: '?raw',
      import: 'default',
      eager: true,
    });
    const files = Object.entries(sources).filter(([path]) => !path.includes('.test.'));
    expect(files.length).toBeGreaterThan(10);
    for (const [path, text] of files) expect(text, path).not.toMatch(/admin/i);
  });

  it('지원하지 않는 메서드는 405', async () => {
    const client = await RoomClient.create(h.env);
    const reply = await client.call('PUT', '');
    expect(reply.status).toBe(405);
    expect(reply.headers.get('Allow')).toBe('GET, PATCH, DELETE');
  });

  it('DB 오류의 원문을 응답에 드러내지 않는다', async () => {
    const broken = {
      DB: {
        batch: () => Promise.reject(new Error('D1_ERROR: no such table: rooms: SQLITE_ERROR')),
        prepare: () => ({ bind: () => null }),
      },
    } as unknown as Harness['env'];
    const reply = await send(broken, 'GET', `/api/rooms/${newId()}`);
    expect(reply.status).toBe(500);
    expect(reply.body).toEqual({
      error: { code: 'INTERNAL', message: '서버 오류가 발생했습니다.' },
    });
  });
});

describe('속도 제한', () => {
  it('바인딩이 거부하면 429, 없으면 통과한다', async () => {
    const keys: string[] = [];
    const deny = {
      limit: ({ key }: { key: string }) => {
        keys.push(key);
        return Promise.resolve({ success: false });
      },
    };
    const client = new RoomClient({ ...h.env, CREATE_RATE_LIMITER: deny }, 1);
    expect((await client.createRoom()).status).toBe(429);
    expect(keys).toHaveLength(1);
    expect((await new RoomClient(h.env, 1).createRoom()).status).toBe(201);
  });
});
