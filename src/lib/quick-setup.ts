/** 빠른 정산 첫 진입: 인원만 고르면 '친구 1, 2…' 로 바로 시작한다. */
import { addPeople } from './people';
import { addMember, DEFAULT_MY_NAME, MAX_MEMBERS, renameMember } from './quick';
import type { QuickDraft, Result } from './quick';

export const MIN_HEADCOUNT = 2;
export const DEFAULT_HEADCOUNT = 4;

export const clampHeadcount = (count: number): number =>
  Math.min(MAX_MEMBERS, Math.max(MIN_HEADCOUNT, count));

/** 직접 적은 인원에서 첫 숫자만 남긴다. 붙여넣은 '29명', 전각 숫자도 읽는다. 숫자가 없으면 빈 값. */
export const headcountDigits = (text: string): string =>
  (/\d+/.exec(text.normalize('NFKC'))?.[0] ?? '').replace(/^0+(?=\d)/, '').slice(0, 3);

/**
 * 이어서 할 것이 없는 새 계산인지. 저장한 것이 없는 첫 진입과 '초기화' 뒤가 그렇다.
 * myName 은 새 계산에 넣는 내 기본 이름이다.
 */
export const isPristine = (
  { members, expenses, pending, title, form }: QuickDraft,
  myName: string = DEFAULT_MY_NAME,
): boolean =>
  members.length === 1 &&
  (members[0]?.name === myName || members[0]?.name === DEFAULT_MY_NAME) &&
  expenses.length === 0 &&
  pending === null &&
  title === '' &&
  form.amount === '' &&
  form.title === '';

/** 나를 뺀 사람 수만큼의 빈 이름 칸. 이미 적은 이름은 남긴다. */
export const friendSlots = (names: readonly string[], headcount: number): string[] =>
  Array.from({ length: clampHeadcount(headcount) - 1 }, (_, index) => names[index] ?? '');

/** 자주 쓰는 참여자를 빈 칸부터 채우고, 모자라면 칸을 늘린다. */
export function fillSlots(myName: string, slots: readonly string[], picked: readonly string[]) {
  const current = [myName, ...slots].map((name) => name.trim()).filter(Boolean);
  const result = addPeople(current, picked, MAX_MEMBERS);
  const fresh = result.names.slice(current.length);
  const next = slots.map((name) => (name.trim() === '' ? (fresh.shift() ?? '') : name));
  return { slots: [...next, ...fresh].slice(0, MAX_MEMBERS - 1), result };
}

/** 빈 칸은 겹치지 않는 '친구 n' 으로 채운다. 이름이 잘못되면 그 까닭을 돌려준다. */
export function startDraft(
  draft: QuickDraft,
  myName: string,
  slots: readonly string[],
): Result<QuickDraft> {
  const [me] = draft.members;
  if (!me) return { ok: false, message: '초기화를 눌러 다시 시작해 주세요.' };
  const renamed = renameMember(draft, me.id, myName.trim() === '' ? me.name : myName);
  if (!renamed.ok) return renamed;
  const typed = new Set([myName, ...slots].map((name) => name.trim()).filter(Boolean));
  let next = renamed.value;
  let number = 0;
  for (const slot of slots) {
    let name = slot.trim();
    number += 1;
    if (name === '') {
      while (typed.has(`친구 ${number}`)) number += 1;
      name = `친구 ${number}`;
    }
    const added = addMember(next, name);
    if (!added.ok) return added;
    next = added.value;
  }
  return { ok: true, value: next };
}
