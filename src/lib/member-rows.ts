/** 정산표 이미지의 '참여자별 분담'. 정산 상태와 주고받을 금액이 같은 여럿을 한 줄로 묶는다. */
import { formatWon } from './format';
import { DEFAULT_NAME, GROUP_MIN } from './transfer-rows';

export interface CardMember {
  readonly name: string;
  readonly shareKrw: number;
  /** 양수면 받을 돈. */
  readonly netKrw: number;
  /** 확정한 뒤 주고받을 송금이 모두 확인됐다. 순잔액이 0 일 때만 쓴다. */
  readonly settled?: boolean;
}

export type MemberRow =
  | { readonly kind: 'member'; readonly member: CardMember }
  | {
      readonly kind: 'group';
      /** 0 이하. 받을 돈은 묶지 않는다. */
      readonly netKrw: number;
      readonly settled: boolean;
      readonly minShareKrw: number;
      readonly maxShareKrw: number;
      /** 묶은 사람 전부. */
      readonly names: readonly string[];
      /** 이름을 나열하지 않고 '○○ 제외 N명'으로 적을 때 빠진 사람. 이름을 모두 적어야 하면 null. */
      readonly except: readonly string[] | null;
    };

/** 빠진 사람이 이보다 많으면 '제외'로 적지 않는다. */
const EXCEPT_MAX = GROUP_MIN - 1;

const keyOf = ({ netKrw, settled }: CardMember): string | null => {
  if (netKrw > 0) return null;
  if (netKrw < 0) return `send:${netKrw}`;
  return settled ? 'settled' : 'none';
};

/** 기본 이름('친구 n')뿐이고, 빠진 사람이 한 명이거나 받을 돈이 있는 몇 명일 때만 줄여 적는다. */
function exceptOf(
  members: readonly CardMember[],
  group: readonly CardMember[],
): readonly string[] | null {
  if (!group.every((member) => DEFAULT_NAME.test(member.name))) return null;
  const inside = new Set(group);
  const out = members.filter((member) => !inside.has(member));
  const short =
    out.length <= 1 || (out.length <= EXCEPT_MAX && out.every((member) => member.netKrw > 0));
  return short ? out.map((member) => member.name) : null;
}

/** 묶음은 그 첫 사람의 자리에 놓는다. 4명이 안 되면 한 사람이 한 줄이다. */
export function memberRows(members: readonly CardMember[], grouped: boolean): MemberRow[] {
  const groups = new Map<string, CardMember[]>();
  for (const member of grouped ? members : []) {
    const key = keyOf(member);
    if (key !== null) groups.set(key, [...(groups.get(key) ?? []), member]);
  }
  return members.flatMap((member): MemberRow[] => {
    const group = groups.get(keyOf(member) ?? '');
    if (!group || group.length < GROUP_MIN) return [{ kind: 'member', member }];
    if (group[0] !== member) return [];
    const shares = group.map((item) => item.shareKrw);
    return [
      {
        kind: 'group',
        netKrw: member.netKrw,
        settled: member.settled === true,
        minShareKrw: Math.min(...shares),
        maxShareKrw: Math.max(...shares),
        names: group.map((item) => item.name),
        except: exceptOf(members, group),
      },
    ];
  });
}

/** '같은 금액 묶어 보기'를 보일지. */
export const canGroupMembers = (members: readonly CardMember[]): boolean =>
  memberRows(members, true).some((row) => row.kind === 'group');

export const groupTitle = (count: number, except: readonly string[] | null): string => {
  if (except === null) return `${count}명`;
  return except.length === 0 ? `전원 ${count}명` : `${except.join(', ')} 제외 ${count}명`;
};

/** '분담 각 19,760원', 1원이라도 다르면 '분담 각 34,482~34,483원'. */
export const shareRange = (min: number, max: number): string =>
  `분담 각 ${min === max ? '' : `${formatWon(min).replace(/원$/, '')}~`}${formatWon(max)}`;
