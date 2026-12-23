/**
 * 로그인한 계정의 동기화 데이터(docs/BACKEND_0C.md §12). 방 목록, 저장한 계좌, 자주 쓰는 참여자.
 * 로그인과 세션은 account.ts 가 맡는다. 방 이름·방 키·계좌번호·참여자 이름은 vault.ts 로 암호화해 넣는다.
 */
import {
  ALIAS_MAX,
  MAX_GROUP_MEMBERS,
  MAX_GROUPS,
  MAX_PEOPLE,
  MAX_SAVED_ACCOUNTS,
} from '../../lib/preset-limits';
import { NAME_MAX } from '../../lib/text';
import { constantTimeEqual, sha256Hex } from '../crypto';
import { badRequest, HttpError, json } from '../http';
import { MAX_USER_ROOMS } from '../limits';
import {
  asArray,
  asBankAccount,
  asBoolean,
  asFields,
  asInteger,
  asKakaoPayLink,
  assertUnique,
  asText,
  asToken,
} from '../validate';
import { seal, unseal } from '../vault';
import type { DataKey } from '../vault';
import type { Session } from './account';

/** 암호화해 두는 방 하나. 방 ID 와 연 시각은 정렬과 삭제에 쓰므로 따로 둔다. */
interface SyncedRoom {
  readonly title: string;
  readonly invite_key?: string;
  readonly host_key?: string;
  readonly my_member_id?: string;
}

const roomContext = (userId: string, roomId: string): string => `room:${userId}:${roomId}`;
const accountContext = (userId: string): string => `account:${userId}`;
const peopleContext = (userId: string): string => `people:${userId}`;

/** 한 줄이 깨졌어도 나머지는 돌려준다. 읽지 못한 값은 undefined 다. 원인은 로그에 남기지 않는다. */
async function open<T>(key: DataKey, context: string, sealed: string): Promise<T | undefined> {
  try {
    return JSON.parse(await unseal(key, context, sealed)) as T;
  } catch {
    return undefined;
  }
}

interface SealedRow {
  readonly sealed: string;
  readonly saved_at: number;
}

export async function readAll(db: D1Database, session: Session): Promise<Response> {
  const { userId, username, key } = session;
  const [roomRows, accountRows, peopleRows, userRows] = await db.batch<unknown>([
    db
      .prepare(
        `SELECT room_id, sealed, visited_at FROM user_rooms WHERE user_id = ?
         ORDER BY visited_at DESC, room_id`,
      )
      .bind(userId),
    db.prepare('SELECT sealed, saved_at FROM user_saved_accounts WHERE user_id = ?').bind(userId),
    db.prepare('SELECT sealed, saved_at FROM user_people WHERE user_id = ?').bind(userId),
    db
      .prepare('SELECT recovery_code_hash IS NOT NULL AS ready FROM users WHERE user_id = ?')
      .bind(userId),
  ]);
  const rooms = await Promise.all(
    ((roomRows?.results ?? []) as { room_id: string; sealed: string; visited_at: number }[]).map(
      async ({ room_id, sealed, visited_at }) => ({
        room_id,
        visited_at,
        value: await open<SyncedRoom>(key, roomContext(userId, room_id), sealed),
      }),
    ),
  );
  const account = accountRows?.results[0] as SealedRow | undefined;
  const people = peopleRows?.results[0] as SealedRow | undefined;
  const accountValue =
    account && (await open<StoredAccounts>(key, accountContext(userId), account.sealed));
  const peopleValue = people && (await open<People>(key, peopleContext(userId), people.sealed));
  return json({
    username,
    has_recovery_code: (userRows?.results[0] as { ready: number } | undefined)?.ready === 1,
    rooms: rooms.flatMap(({ value, ...room }) => (value ? [{ ...room, ...value }] : [])),
    // 화면은 이 방을 '다른 기기에서 지운 방'으로 보지 않고, 자기 키를 다시 보내 고친다.
    unreadable_room_ids: rooms.flatMap(({ value, room_id }) => (value ? [] : [room_id])),
    saved_accounts: {
      version: account?.saved_at ?? 0,
      accounts: accountValue ? accountList(accountValue) : [],
      unreadable: account !== undefined && accountValue === undefined,
    },
    people: {
      version: people?.saved_at ?? 0,
      ...(peopleValue ?? { names: [], groups: [] }),
      unreadable: people !== undefined && peopleValue === undefined,
    },
  });
}

function parseRoom(value: unknown, now: number) {
  const fields = asFields(value, 'rooms[]', [
    'room_id',
    'title',
    'invite_key',
    'host_key',
    'my_member_id',
    'visited_at',
  ]);
  const { title, invite_key, host_key, my_member_id: mine } = fields;
  return {
    roomId: asToken(fields.room_id, 'room_id'),
    // 시계가 앞선 기기의 방이 늘 맨 위에 오지 않게 한다.
    visitedAt: Math.min(asInteger(fields.visited_at, 'visited_at', 0, 1e15), now),
    title: title === '' ? '' : asText(title, 'title', 60),
    ...(invite_key !== undefined && { inviteKey: asToken(invite_key, 'invite_key') }),
    ...(host_key !== undefined && { hostKey: asToken(host_key, 'host_key') }),
    // 빈 값은 '이름 고르기를 건너뛰었다'는 뜻이다.
    ...(mine !== undefined && { mine: mine === '' ? '' : asToken(mine, 'my_member_id') }),
  };
}

/**
 * 방 목록을 합친다. 지금 방에 맞는 키만 저장하므로, 재발급 전의 옛 키를 든 기기가 새 키를 덮지 못한다.
 * 없는 방이나 맞는 키가 하나도 없는 방은 저장하지 않고 넘어간다(그 기기의 목록에는 남는다).
 */
export async function mergeRooms(
  db: D1Database,
  { userId, key }: Session,
  now: number,
  body: unknown,
) {
  const { rooms: list } = asFields(body, '본문', ['rooms']);
  const incoming = asArray(list, 'rooms', MAX_USER_ROOMS).map((item) => parseRoom(item, now));
  const roomIds = incoming.map((room) => room.roomId);
  assertUnique(roomIds, 'rooms');
  const { results } = await db
    .prepare(
      `SELECT r.room_id, r.invite_key_hash, r.host_key_hash, u.sealed, u.visited_at
       FROM rooms r LEFT JOIN user_rooms u ON u.room_id = r.room_id AND u.user_id = ?
       WHERE r.expires_at > ? AND r.room_id IN (SELECT value FROM json_each(?))`,
    )
    .bind(userId, now, JSON.stringify(roomIds))
    .all<{
      room_id: string;
      invite_key_hash: string;
      host_key_hash: string;
      sealed: string | null;
      visited_at: number | null;
    }>();
  const known = new Map(results.map((row) => [row.room_id, row]));

  const valid = async (hash: string, keys: (string | undefined)[]): Promise<string | undefined> => {
    for (const candidate of keys) {
      if (candidate !== undefined && constantTimeEqual(await sha256Hex(candidate), hash)) {
        return candidate;
      }
    }
    return undefined;
  };

  const writable: string[] = [];
  const writes = await Promise.all(
    incoming.map(async (room) => {
      const row = known.get(room.roomId);
      if (!row) return [];
      const context = roomContext(userId, room.roomId);
      // 읽지 못하는 옛 값은 없는 것으로 보고 이 기기의 값으로 고친다.
      const old =
        row.sealed === null ? null : ((await open<SyncedRoom>(key, context, row.sealed)) ?? null);
      const inviteKey = await valid(row.invite_key_hash, [room.inviteKey, old?.invite_key]);
      const hostKey = await valid(row.host_key_hash, [room.hostKey, old?.host_key]);
      if (inviteKey === undefined && hostKey === undefined) return [];
      writable.push(room.roomId);
      const newer = old === null || room.visitedAt >= (row.visited_at ?? 0);
      const title = newer ? room.title || old?.title : old.title || room.title;
      const mine = newer ? (room.mine ?? old?.my_member_id) : (old.my_member_id ?? room.mine);
      const next: SyncedRoom = {
        title: title ?? '',
        ...(inviteKey !== undefined && { invite_key: inviteKey }),
        ...(hostKey !== undefined && { host_key: hostKey }),
        ...(mine !== undefined && { my_member_id: mine }),
      };
      return [
        db
          .prepare(
            `INSERT INTO user_rooms (user_id, room_id, sealed, visited_at)
             SELECT ?1, room_id, ?3, ?4 FROM rooms WHERE room_id = ?2
             ON CONFLICT (user_id, room_id) DO UPDATE SET
               sealed = excluded.sealed, visited_at = MAX(visited_at, excluded.visited_at)`,
          )
          .bind(
            userId,
            room.roomId,
            await seal(key, context, JSON.stringify(next)),
            room.visitedAt,
          ),
      ];
    }),
  );
  // 화면은 이 목록에 있는 방만 '계정에 저장됨'으로 본다. 상한을 넘어 밀려난 방은 빠진다.
  const stored = await db.batch<{ room_id: string }>([
    ...writes.flat(),
    db
      .prepare(
        `DELETE FROM user_rooms WHERE user_id = ?1 AND room_id IN
           (SELECT room_id FROM user_rooms WHERE user_id = ?1
            ORDER BY visited_at DESC, room_id LIMIT -1 OFFSET ?2)`,
      )
      .bind(userId, MAX_USER_ROOMS),
    db
      .prepare(
        `SELECT room_id FROM user_rooms
         WHERE user_id = ? AND room_id IN (SELECT value FROM json_each(?))`,
      )
      .bind(userId, JSON.stringify(writable)),
  ]);
  const savedRoomIds = (stored.at(-1)?.results ?? []).map((row) => row.room_id);
  return json({ ok: true, saved: savedRoomIds.length, savedRoomIds });
}

export async function removeRoom(db: D1Database, { userId }: Session, roomId: string) {
  await db
    .prepare('DELETE FROM user_rooms WHERE user_id = ? AND room_id = ?')
    .bind(userId, roomId)
    .run();
  return json({ ok: true });
}

/**
 * 목록을 통째로 바꾼다. 다른 기기가 먼저 바꿨으면 409 이고, 화면은 새 목록에 다시 적용한다.
 * 조건과 쓰기가 한 문장이라 동시에 보내도 하나만 성공한다.
 */
async function saveSealed(
  db: D1Database,
  table: 'user_saved_accounts' | 'user_people',
  userId: string,
  { sealed, baseVersion, now }: { sealed: string; baseVersion: number; now: number },
): Promise<Response> {
  const row = await db
    .prepare(
      `INSERT INTO ${table} (user_id, sealed, saved_at)
       SELECT user_id, ?2, ?3 FROM users WHERE user_id = ?1
         AND COALESCE((SELECT saved_at FROM ${table} WHERE user_id = ?1), 0) = ?4
       ON CONFLICT (user_id) DO UPDATE SET sealed = excluded.sealed, saved_at = excluded.saved_at
       RETURNING saved_at`,
    )
    .bind(userId, sealed, Math.max(now, baseVersion + 1), baseVersion)
    .first<{ saved_at: number }>();
  if (!row) throw versionConflict();
  return json({ version: row.saved_at });
}

const versionConflict = (): HttpError =>
  new HttpError(409, 'VERSION_CONFLICT', '다른 기기에서 먼저 바꿨어요. 다시 해 주세요.');
const asVersion = (value: unknown): number => asInteger(value, 'base_version', 0, 1e15);

interface AccountFields {
  readonly bank_name: string;
  readonly account_no: string;
  readonly account_holder: string;
  readonly kakaopay_link: string | null;
}
interface StoredAccount extends AccountFields {
  readonly id: string;
  readonly alias: string;
  readonly is_default: boolean;
}
/** 0004 때는 계좌 하나를 그대로 넣었다. 다음에 저장할 때 목록으로 바뀐다. */
type StoredAccounts = readonly StoredAccount[] | AccountFields;

const isList = (value: StoredAccounts): value is readonly StoredAccount[] => Array.isArray(value);

const accountList = (value: StoredAccounts): readonly StoredAccount[] =>
  isList(value)
    ? value
    : [
        {
          id: 'legacy-saved-account-0001',
          alias: '',
          bank_name: value.bank_name,
          account_no: value.account_no,
          account_holder: value.account_holder,
          kakaopay_link: value.kakaopay_link,
          is_default: true,
        },
      ];

function parseAccount(value: unknown): StoredAccount {
  const fields = asFields(value, 'accounts[]', [
    'id',
    'alias',
    'bank_name',
    'account_no',
    'account_holder',
    'kakaopay_link',
    'is_default',
  ]);
  return {
    id: asToken(fields.id, 'id'),
    alias: fields.alias === '' ? '' : asText(fields.alias, 'alias', ALIAS_MAX),
    bank_name: asText(fields.bank_name, 'bank_name', 20),
    account_no: asBankAccount(fields.account_no),
    account_holder: asText(fields.account_holder, 'account_holder', 30),
    kakaopay_link: fields.kakaopay_link == null ? null : asKakaoPayLink(fields.kakaopay_link),
    is_default: asBoolean(fields.is_default, 'is_default'),
  };
}

export async function saveAccounts(
  db: D1Database,
  { userId, key }: Session,
  now: number,
  body: unknown,
) {
  const fields = asFields(body, '본문', ['base_version', 'accounts']);
  const baseVersion = asVersion(fields.base_version);
  const accounts = asArray(fields.accounts, 'accounts', MAX_SAVED_ACCOUNTS, 0).map(parseAccount);
  assertUnique(
    accounts.map((account) => account.id),
    'accounts',
  );
  if (accounts.length > 0 && accounts.filter((account) => account.is_default).length !== 1) {
    throw badRequest('대표 계좌는 하나여야 합니다.');
  }
  const sealed = await seal(key, accountContext(userId), JSON.stringify(accounts));
  return saveSealed(db, 'user_saved_accounts', userId, { sealed, baseVersion, now });
}

interface People {
  readonly names: readonly string[];
  /** members 는 names 의 자리 번호다. */
  readonly groups: readonly { readonly name: string; readonly members: readonly number[] }[];
}

export async function savePeople(
  db: D1Database,
  { userId, key }: Session,
  now: number,
  body: unknown,
) {
  const fields = asFields(body, '본문', ['base_version', 'names', 'groups']);
  const baseVersion = asVersion(fields.base_version);
  const names = asArray(fields.names, 'names', MAX_PEOPLE, 0).map((name) =>
    asText(name, 'names[]', NAME_MAX),
  );
  assertUnique(names, 'names');
  const groups = asArray(fields.groups, 'groups', MAX_GROUPS, 0).map((value) => {
    const group = asFields(value, 'groups[]', ['name', 'members']);
    const members = asArray(group.members, 'members', MAX_GROUP_MEMBERS).map((index) =>
      asInteger(index, 'members[]', 0, names.length - 1),
    );
    assertUnique(members, 'members');
    return { name: asText(group.name, 'groups[].name', NAME_MAX), members };
  });
  assertUnique(
    groups.map((group) => group.name),
    'groups',
  );
  const people: People = { names, groups };
  const sealed = await seal(key, peopleContext(userId), JSON.stringify(people));
  return saveSealed(db, 'user_people', userId, { sealed, baseVersion, now });
}
