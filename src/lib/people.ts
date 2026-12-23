/**
 * 자주 쓰는 참여자(최대 100명)와 그룹(최대 30개). 이름만 두며 다른 사람의 계정과 이어지지 않는다.
 * 방 만들기와 빠른 정산에서 한 번에 넣는 데만 쓴다.
 */
import type { ApiClient } from './api';
import type { AccountView, SyncedPeople } from './api-types';
import { MAX_GROUP_MEMBERS, MAX_GROUPS, MAX_PEOPLE } from './preset-limits';
import { createPresetStore, PresetError } from './preset-store';
import type { PresetStore, RemotePresets } from './preset-store';
import { isRecord, STORAGE_KEYS } from './storage';
import type { JsonStorage } from './storage';
import { NAME_MAX, textProblem, textProblemMessage } from './text';

export interface PeopleGroup {
  readonly name: string;
  /** names 안에 있는 이름. */
  readonly members: readonly string[];
}

export interface People {
  readonly names: readonly string[];
  readonly groups: readonly PeopleGroup[];
}

export type PeopleStore = PresetStore<People>;

export const NO_PEOPLE: People = { names: [], groups: [] };

const isName = (value: unknown): value is string =>
  typeof value === 'string' && value === value.trim() && textProblem(value, NAME_MAX) === null;
const unique = <T>(list: readonly T[]): T[] => [...new Set(list)];

export function parsePeople(value: unknown): People {
  if (!isRecord(value)) return NO_PEOPLE;
  const names = unique(Array.isArray(value.names) ? value.names.filter(isName) : []).slice(
    0,
    MAX_PEOPLE,
  );
  const groups = new Map<string, PeopleGroup>();
  for (const group of Array.isArray(value.groups) ? (value.groups as unknown[]) : []) {
    if (!isRecord(group) || !isName(group.name) || !Array.isArray(group.members)) continue;
    const members = unique(group.members.filter((name) => names.includes(name as string)));
    if (members.length === 0 || groups.has(group.name)) continue;
    groups.set(group.name, {
      name: group.name,
      members: (members as string[]).slice(0, MAX_GROUP_MEMBERS),
    });
  }
  return { names, groups: [...groups.values()].slice(0, MAX_GROUPS) };
}

function checkedName(value: string, label: string): string {
  const problem = textProblem(value, NAME_MAX);
  if (problem === 'EMPTY') throw new PresetError(`${label}을 입력해 주세요.`);
  if (problem) throw new PresetError(textProblemMessage(problem, NAME_MAX));
  return value.trim();
}

function withNames(people: People, names: readonly string[]): People {
  const next = unique([...people.names, ...names.map((name) => checkedName(name, '이름'))]);
  if (next.length > MAX_PEOPLE) {
    throw new PresetError(`자주 쓰는 참여자는 ${MAX_PEOPLE}명까지 저장할 수 있어요.`);
  }
  return { ...people, names: next };
}

/** 쉼표로 이어 쓴 이름은 나눠 담는다. 이미 있는 이름은 그대로 둔다. */
export function savePeopleNames(people: People, input: string): People {
  const names = input.split(/[,，、]/).filter((name) => name.trim() !== '');
  if (names.length === 0) throw new PresetError('이름을 입력해 주세요.');
  return withNames(people, names);
}

/** 그룹에서도 빠진다. 아무도 남지 않은 그룹은 함께 지운다. */
export const removePerson = ({ names, groups }: People, name: string): People => ({
  names: names.filter((item) => item !== name),
  groups: groups
    .map((group) => ({ ...group, members: group.members.filter((item) => item !== name) }))
    .filter((group) => group.members.length > 0),
});

/** 같은 이름의 그룹이 있으면 바꿔 쓴다. 처음 보는 이름은 자주 쓰는 참여자에도 넣는다. */
export function saveGroup(people: People, name: string, members: readonly string[]): People {
  const groupName = checkedName(name, '그룹 이름');
  if (members.length === 0) throw new PresetError('그룹에 넣을 참여자를 골라 주세요.');
  if (members.length > MAX_GROUP_MEMBERS) {
    throw new PresetError(`그룹 하나에는 ${MAX_GROUP_MEMBERS}명까지 넣을 수 있어요.`);
  }
  const { names } = withNames(people, members);
  const group = { name: groupName, members: unique(members) };
  const exists = people.groups.some((item) => item.name === groupName);
  if (!exists && people.groups.length >= MAX_GROUPS) {
    throw new PresetError(`그룹은 ${MAX_GROUPS}개까지 저장할 수 있어요.`);
  }
  return {
    names,
    groups: exists
      ? people.groups.map((item) => (item.name === groupName ? group : item))
      : [...people.groups, group],
  };
}

export const removeGroup = (people: People, name: string): People => ({
  ...people,
  groups: people.groups.filter((group) => group.name !== name),
});

/** 같은 이름의 그룹은 참여자를 합친다. 상한을 넘은 이름과 그룹은 left 로 돌려준다. */
export function mergePeople(base: People, extra: People): { value: People; left: People } {
  const names = unique([...base.names, ...extra.names]).slice(0, MAX_PEOPLE);
  const groups = [...base.groups];
  const leftGroups: PeopleGroup[] = [];
  for (const group of extra.groups) {
    const at = groups.findIndex((item) => item.name === group.name);
    const members = unique([...(groups[at]?.members ?? []), ...group.members]);
    const fits =
      members.length <= MAX_GROUP_MEMBERS &&
      members.every((name) => names.includes(name)) &&
      (at >= 0 || groups.length < MAX_GROUPS);
    if (!fits) leftGroups.push(group);
    else if (at >= 0) groups[at] = { name: group.name, members };
    else groups.push({ name: group.name, members });
  }
  const leftNames = extra.names.filter(
    (name) => !names.includes(name) || leftGroups.some((group) => group.members.includes(name)),
  );
  return { value: { names, groups }, left: { names: leftNames, groups: leftGroups } };
}

export interface AddedPeople {
  readonly names: readonly string[];
  readonly added: number;
  /** 이미 있거나 방의 상한을 넘어 넣지 않은 사람. */
  readonly skipped: number;
}

/** 고른 사람을 한 번에 넣는다. 이미 있는 이름은 건너뛰고 max 명에서 멈춘다. */
export function addPeople(
  current: readonly string[],
  picked: readonly string[],
  max: number,
): AddedPeople {
  const fresh = unique(picked).filter((name) => !current.includes(name));
  const added = fresh.slice(0, Math.max(0, max - current.length));
  return {
    names: [...current, ...added],
    added: added.length,
    skipped: unique(picked).length - added.length,
  };
}

/** 이름을 여러 번 싣지 않게 그룹은 자리 번호로 보낸다. */
const toSynced = ({ names, groups }: People): SyncedPeople => ({
  names,
  groups: groups.map((group) => ({
    name: group.name,
    members: group.members.map((name) => names.indexOf(name)),
  })),
});

export const remotePeople = ({
  people: { version, unreadable, names, groups },
}: AccountView): RemotePresets<People> => ({
  version,
  unreadable,
  value: {
    names,
    groups: groups.map((group) => ({
      name: group.name,
      members: group.members.flatMap((index) => names[index] ?? []),
    })),
  },
});

export const createPeople = (
  storage: JsonStorage,
  api: ApiClient,
  signedIn: () => boolean,
): PeopleStore =>
  createPresetStore<People>({
    storage,
    key: STORAGE_KEYS.people,
    empty: NO_PEOPLE,
    isEmpty: ({ names, groups }) => names.length === 0 && groups.length === 0,
    parse: parsePeople,
    signedIn,
    load: async () => remotePeople(await api.getAccount()),
    put: (version, people) => api.putPeople(version, toSynced(people)),
  });
