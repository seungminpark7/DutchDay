/** 정산표 이미지와 단톡방 글의 '보낼 돈'. 참여자 순서로 늘어놓고, 같은 사람에게 같은 금액을 보내는 여럿을 묶는다. */
import { formatWon } from './format';

export interface TransferEntry {
  readonly fromId: string;
  readonly toId: string;
  readonly fromName: string;
  readonly toName: string;
  /** 화면에 적는 금액. 확인 대기가 있으면 그 말도 들어 있다. */
  readonly amount: string;
  /** 묶어도 되는 금액. 확인 대기가 섞인 줄은 누구의 것인지 보여야 하므로 null 이다. */
  readonly groupKrw: number | null;
}

export type TransferRow =
  | {
      readonly kind: 'line';
      readonly fromName: string;
      readonly toName: string;
      readonly amount: string;
    }
  /** names 는 보낼 사람 전부다. '외 N명'으로 줄이지 않는다. */
  | {
      readonly kind: 'group';
      readonly toName: string;
      readonly amount: string;
      readonly names: readonly string[];
    }
  /** 받는 사람을 뺀 모두가 기본 이름('친구 n')이고 금액이 같다. */
  | {
      readonly kind: 'everyone';
      readonly toName: string;
      readonly amount: string;
      readonly count: number;
    };

/** 이 수부터 묶는다. 그보다 적으면 한 사람이 한 줄이다. */
export const GROUP_MIN = 4;

/** 빠른 정산이 빈 칸에 넣는 이름. */
export const DEFAULT_NAME = /^친구 \d+$/;

/** 엔진의 송금은 ID 순이라 뒤죽박죽이다. 보낼 사람, 받을 사람의 등록 순서로 늘어놓는다. */
export function orderTransfers<T>(
  lines: readonly T[],
  memberIds: readonly string[],
  idsOf: (line: T) => { readonly fromId: string; readonly toId: string },
): T[] {
  const places = new Map(memberIds.map((id, index) => [id, index]));
  const place = (id: string): number => places.get(id) ?? memberIds.length;
  return [...lines].sort((a, b) => {
    const [left, right] = [idsOf(a), idsOf(b)];
    return place(left.fromId) - place(right.fromId) || place(left.toId) - place(right.toId);
  });
}

const keyOf = ({ toId, groupKrw }: TransferEntry): string | null =>
  groupKrw === null ? null : `${toId}:${groupKrw}`;

/** 받는 사람과 금액이 같은 줄을 모은다. 4명이 안 되는 묶음은 뺀다. */
function groupsOf(entries: readonly TransferEntry[]): Map<string, TransferEntry[]> {
  const groups = new Map<string, TransferEntry[]>();
  for (const entry of entries) {
    const key = keyOf(entry);
    if (key !== null) groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  return new Map([...groups].filter(([, group]) => group.length >= GROUP_MIN));
}

/** '같은 금액 묶어 보기'를 보일지. */
export const canGroup = (entries: readonly TransferEntry[]): boolean => groupsOf(entries).size > 0;

/** 묶음은 그 첫 사람의 자리에 놓는다. memberIds 는 지금 함께하는 사람 모두다. */
export function transferRows(
  entries: readonly TransferEntry[],
  { memberIds, grouped }: { memberIds: readonly string[]; grouped: boolean },
): TransferRow[] {
  const groups = grouped ? groupsOf(entries) : new Map<string, TransferEntry[]>();
  return entries.flatMap((entry): TransferRow[] => {
    const { toId, fromName, toName, amount } = entry;
    const group = groups.get(keyOf(entry) ?? '');
    if (!group) return [{ kind: 'line', fromName, toName, amount }];
    if (group[0] !== entry) return [];
    const senders = new Set(group.map((item) => item.fromId));
    const others = memberIds.filter((id) => id !== toId);
    const everyone = others.length === senders.size && others.every((id) => senders.has(id));
    return everyone && group.every((item) => DEFAULT_NAME.test(item.fromName))
      ? [{ kind: 'everyone', toName, amount, count: group.length }]
      : [{ kind: 'group', toName, amount, names: group.map((item) => item.fromName) }];
  });
}

export const everyoneLabel = (toName: string, count: number): string =>
  `${toName} 제외 ${count}명 → ${toName}`;

export const groupLabel = (toName: string, amount: string, count: number): string =>
  `${toName}에게 각 ${amount} (${count}명)`;

/** 단톡방 글의 '■ 보낼 돈' 아래 줄. */
export const transferLines = (rows: readonly TransferRow[]): string[] =>
  rows.length === 0
    ? ['- 보낼 돈이 없어요']
    : rows.flatMap((row) => {
        if (row.kind === 'line') return [`- ${row.fromName} → ${row.toName}: ${row.amount}`];
        if (row.kind === 'everyone') {
          return [`- ${everyoneLabel(row.toName, row.count)}  각 ${row.amount}`];
        }
        return [
          `- ${groupLabel(row.toName, row.amount, row.names.length)}`,
          `  ${row.names.join(', ')}`,
        ];
      });

/** 빠른 정산의 송금. 확인 대기가 없다. */
export const plainEntry = (
  line: Pick<TransferEntry, 'fromId' | 'toId' | 'fromName' | 'toName'> & { amountKrw: number },
): TransferEntry => ({
  fromId: line.fromId,
  toId: line.toId,
  fromName: line.fromName,
  toName: line.toName,
  amount: formatWon(line.amountKrw),
  groupKrw: line.amountKrw,
});
