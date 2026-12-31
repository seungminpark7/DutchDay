/**
 * 로그인한 계정의 동기화 데이터(docs/BACKEND_0C.md §12). 방 목록, 지운 방 보관함, 저장한 계좌, 자주 쓰는
 * 참여자, 새 방 기본 설정과 내 Gemini API 키. 로그인과 세션은 account.ts 가 맡는다. 방 이름·방 키·계좌번호·참여자 이름과
 * 설정은 vault.ts 로 암호화해 넣는다.
 */
import type { SyncedDefaults, SyncedRemovedRoom } from '../../lib/api-types';
import { BANK_NAME_MAX } from '../../lib/banks';
import { isGeminiKey } from '../../lib/gemini-key';
import {
  ALIAS_MAX,
  MAX_GROUP_MEMBERS,
  MAX_GROUPS,
  MAX_PEOPLE,
  MAX_SAVED_ACCOUNTS,
} from '../../lib/preset-limits';
import { keepRemoved, MAX_REMOVED_ROOMS } from '../../lib/removed-rooms';
import { NAME_MAX } from '../../lib/text';
import { constantTimeEqual, sha256Hex } from '../crypto';
import { badRequest, HttpError, json } from '../http';
import { MAX_REMOVED_DROPS, MAX_USER_ROOMS } from '../limits';
import {
  asArray,
  asBankAccount,
  asBoolean,
  asFields,
  asInteger,
  asKakaoPayLink,
  asOneOf,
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

export async function readAll(db: D1Database, session: Session, now: number): Promise<Response> {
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
  const profile = people && (await open<Profile>(key, peopleContext(userId), people.sealed));
  const unreadable = people !== undefined && profile === undefined;
  const settings = readSettings(profile?.settings);
  const removed = keepRooms(settings.removed_rooms, now);
  // 보관 기간이 지난 방의 키를 암호문에도 남기지 않는다. 지우지 못하면 다음에 읽을 때 다시 한다.
  if (removed.length < settings.removed_rooms.length) {
    await changeSettings(db, session, now, () => ({})).catch(() => {});
  }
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
      names: profile?.names ?? [],
      groups: profile?.groups ?? [],
      unreadable,
    },
    // 설정이 생기기 전에 저장한 값에는 settings 가 없다.
    settings: { ...settings, removed_rooms: removed, unreadable },
  });
}

/** 저장한 적이 없거나 나중에 생긴 항목은 처음 값으로 채운다. */
function readSettings(stored: Settings | undefined): Settings {
  const settings = { ...NO_SETTINGS, ...stored };
  const defaults = settings.room_defaults;
  return {
    ...settings,
    room_defaults: defaults && {
      ...defaults,
      include_pay_info: defaults.include_pay_info === true,
      include_items: defaults.include_items !== false,
    },
  };
}

const ROOM_FIELDS = ['room_id', 'title', 'invite_key', 'host_key', 'my_member_id', 'visited_at'];

function parseRoom(value: unknown, now: number) {
  const fields = asFields(value, 'rooms[]', ROOM_FIELDS);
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
 * 없는 방이나 맞는 키가 하나도 없는 방은 저장하지 않고 넘어간다(그 기기의 목록에는 남는다). 계정에 있던
 * 키까지 모두 막혔으면 그 줄을 지운다. 남겨 두면 넘긴 총무의 옛 키가 다음 동기화 때 기기로 되돌아온다.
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
      if (inviteKey === undefined && hostKey === undefined) {
        if (row.sealed === null) return [];
        return [
          db
            .prepare('DELETE FROM user_rooms WHERE user_id = ? AND room_id = ?')
            .bind(userId, room.roomId),
        ];
      }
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
 * 계좌 목록을 통째로 바꾼다. 다른 기기가 먼저 바꿨으면 409 이고, 화면은 새 목록에 다시 적용한다.
 * 조건과 쓰기가 한 문장이라 동시에 보내도 하나만 성공한다.
 */
async function saveSealedAccounts(
  db: D1Database,
  userId: string,
  { sealed, baseVersion, now }: { sealed: string; baseVersion: number; now: number },
): Promise<Response> {
  const row = await db
    .prepare(
      `INSERT INTO user_saved_accounts (user_id, sealed, saved_at)
       SELECT user_id, ?2, ?3 FROM users WHERE user_id = ?1
         AND COALESCE((SELECT saved_at FROM user_saved_accounts WHERE user_id = ?1), 0) = ?4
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
    bank_name: asText(fields.bank_name, 'bank_name', BANK_NAME_MAX),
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
  return saveSealedAccounts(db, userId, { sealed, baseVersion, now });
}

interface People {
  readonly names: readonly string[];
  /** members 는 names 의 자리 번호다. */
  readonly groups: readonly { readonly name: string; readonly members: readonly number[] }[];
}

/** 한 번도 저장하지 않은 항목은 null 이다. version 은 저장할 때마다 커지며 늦게 온 답을 가리는 데만 쓴다. */
interface Settings {
  readonly version: number;
  readonly room_defaults: SyncedDefaults | null;
  /** '같은 금액 묶어 보기'. 설정 화면이 따로 보낸다. */
  readonly group_amounts: boolean | null;
  readonly gemini_api_key: string | null;
  /** 지운 방 보관함. 방 키가 들어 있다. */
  readonly removed_rooms: readonly SyncedRemovedRoom[];
}
const NO_SETTINGS: Settings = {
  version: 0,
  room_defaults: null,
  group_amounts: null,
  gemini_api_key: null,
  removed_rooms: [],
};

/** user_people 한 줄에 함께 암호화하는 값. settings 는 나중에 더해 예전 값에는 없다. */
interface Profile extends People {
  readonly settings?: Settings;
}

const PROFILE_TRIES = 5;

/**
 * 참여자와 설정은 한 줄을 나눠 쓰므로, 읽은 암호문이 그대로일 때만 바꿔 쓴다(암호문은 쓸 때마다 다르다).
 * 그사이 바뀌었으면 다시 읽어 적용한다. 옛 화면이 참여자만 보내도 설정이 남는다.
 */
async function changeProfile(
  db: D1Database,
  { userId, key }: Session,
  change: (old: Profile, savedAt: number) => { profile: Profile; savedAt: number },
): Promise<Profile & { savedAt: number }> {
  const context = peopleContext(userId);
  for (let tries = 0; tries < PROFILE_TRIES; tries += 1) {
    const row = await db
      .prepare('SELECT sealed, saved_at FROM user_people WHERE user_id = ?')
      .bind(userId)
      .first<SealedRow>();
    // 읽지 못하는 옛 값은 없는 것으로 보고 새 값으로 고친다.
    const old = row ? await open<Profile>(key, context, row.sealed) : undefined;
    const { profile, savedAt } = change(old ?? { names: [], groups: [] }, row?.saved_at ?? 0);
    const saved = await db
      .prepare(
        `INSERT INTO user_people (user_id, sealed, saved_at)
         SELECT user_id, ?2, ?3 FROM users WHERE user_id = ?1
           AND (SELECT sealed FROM user_people WHERE user_id = ?1) IS ?4
         ON CONFLICT (user_id) DO UPDATE SET sealed = excluded.sealed, saved_at = excluded.saved_at
         RETURNING saved_at`,
      )
      .bind(userId, await seal(key, context, JSON.stringify(profile)), savedAt, row?.sealed ?? null)
      .first();
    if (saved) return { ...profile, savedAt };
  }
  throw versionConflict();
}

export async function savePeople(db: D1Database, session: Session, now: number, body: unknown) {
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
  const { savedAt } = await changeProfile(db, session, (old, version) => {
    if (version !== baseVersion) throw versionConflict();
    return { profile: { ...old, names, groups }, savedAt: Math.max(now, baseVersion + 1) };
  });
  return json({ version: savedAt });
}

function parseDefaults(value: unknown): SyncedDefaults {
  const fields = asFields(value, 'room_defaults', [
    'rounding_unit',
    'rounding_mode',
    'merge_transfers',
    'require_approval',
    'my_name',
    'include_pay_info',
    'include_items',
  ]);
  return {
    rounding_unit: asOneOf(fields.rounding_unit, 'rounding_unit', [1, 10, 100, 1000]),
    rounding_mode: asOneOf(fields.rounding_mode, 'rounding_mode', ['nearest', 'floor', 'ceil']),
    merge_transfers: asBoolean(fields.merge_transfers, 'merge_transfers'),
    require_approval: asBoolean(fields.require_approval, 'require_approval'),
    my_name: fields.my_name === '' ? '' : asText(fields.my_name, 'my_name', NAME_MAX),
    include_pay_info:
      fields.include_pay_info === undefined
        ? false
        : asBoolean(fields.include_pay_info, 'include_pay_info'),
    include_items:
      fields.include_items === undefined ? true : asBoolean(fields.include_items, 'include_items'),
  };
}

/** 오류에 값을 넣지 않는다. */
function asGeminiKey(value: unknown): string | null {
  if (value === null || isGeminiKey(value)) return value;
  throw badRequest('gemini_api_key 형식이 맞지 않습니다.');
}

const keepRooms = (rooms: readonly SyncedRemovedRoom[], now: number): SyncedRemovedRoom[] =>
  keepRemoved(
    rooms,
    ({ removed_at, host_key }) => ({ removedAt: removed_at, isHost: host_key !== undefined }),
    now,
  );

function parseRemoved(value: unknown, now: number) {
  const { put, drop } = asFields(value, 'removed_rooms', ['put', 'drop']);
  const rooms = asArray(put, 'put', MAX_REMOVED_ROOMS, 0).map((item): SyncedRemovedRoom => {
    const { removed_at, ...fields } = asFields(item, 'put[]', [...ROOM_FIELDS, 'removed_at']);
    const { roomId, visitedAt, title, inviteKey, hostKey, mine } = parseRoom(fields, now);
    return {
      room_id: roomId,
      title,
      ...(inviteKey !== undefined && { invite_key: inviteKey }),
      ...(hostKey !== undefined && { host_key: hostKey }),
      ...(mine !== undefined && { my_member_id: mine }),
      visited_at: visitedAt,
      // 시계가 앞선 기기에서 지운 방이 더 오래 남지 않게 한다.
      removed_at: Math.min(asInteger(removed_at, 'removed_at', 0, 1e15), now),
    };
  });
  const dropped = asArray(drop, 'drop', MAX_REMOVED_DROPS, 0).map((id) => asToken(id, 'drop[]'));
  assertUnique([...rooms.map((room) => room.room_id), ...dropped], 'removed_rooms');
  return { rooms, dropped };
}

/** 넣고 뺄 것만 적용한다. 이미 있는 방은 늦게 지운 것의 값을 쓰고 빠진 키는 먼저 것에서 채운다. */
function changeRemoved(
  old: readonly SyncedRemovedRoom[],
  { rooms, dropped }: ReturnType<typeof parseRemoved>,
): SyncedRemovedRoom[] {
  const next = new Map(old.map((room) => [room.room_id, room]));
  for (const id of dropped) next.delete(id);
  for (const room of rooms) {
    const before = next.get(room.room_id);
    const newer = !before || room.removed_at >= before.removed_at;
    next.set(room.room_id, newer ? { ...before, ...room } : { ...room, ...before });
  }
  return [...next.values()];
}

/** saved_at 은 참여자 목록의 버전이므로 건드리지 않는다. 쓸 때마다 기간이 지난 지운 방을 버린다. */
async function changeSettings(
  db: D1Database,
  session: Session,
  now: number,
  change: (before: Settings) => Partial<Settings>,
): Promise<number> {
  const { settings } = await changeProfile(db, session, (old, savedAt) => {
    const before = { ...NO_SETTINGS, ...old.settings };
    const next = { ...before, ...change(before), version: Math.max(now, before.version + 1) };
    const removed_rooms = keepRooms(next.removed_rooms, now);
    return { profile: { ...old, settings: { ...next, removed_rooms } }, savedAt };
  });
  return settings?.version ?? 0;
}

/** 보낸 항목만 바꾼다. 항목마다 값 하나라 나중에 저장한 것이 이긴다. 지운 방은 방마다 합친다. */
export async function saveSettings(db: D1Database, session: Session, now: number, body: unknown) {
  const fields = asFields(body, '본문', [
    'room_defaults',
    'group_amounts',
    'gemini_api_key',
    'removed_rooms',
  ]);
  const patch = {
    ...(fields.room_defaults !== undefined && {
      room_defaults: parseDefaults(fields.room_defaults),
    }),
    ...(fields.group_amounts !== undefined && {
      group_amounts: asBoolean(fields.group_amounts, 'group_amounts'),
    }),
    ...(fields.gemini_api_key !== undefined && {
      gemini_api_key: asGeminiKey(fields.gemini_api_key),
    }),
  };
  const removed =
    fields.removed_rooms === undefined ? null : parseRemoved(fields.removed_rooms, now);
  if (Object.keys(patch).length === 0 && !removed) throw badRequest('바꿀 설정이 없습니다.');
  const version = await changeSettings(db, session, now, (before) => ({
    ...patch,
    ...(removed && { removed_rooms: changeRemoved(before.removed_rooms, removed) }),
  }));
  return json({ version });
}
