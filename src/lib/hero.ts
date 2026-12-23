/** 정산 결과 맨 위에 크게 보일 '내 차례'와, 송금 목록의 내 것·친구끼리 구분. */

export interface HeroLine {
  readonly fromId: string;
  readonly toId: string;
  /** 아직 보낸다고 적지 않은 금액. 0 이면 확인만 남았다. */
  readonly remainingKrw: number;
}

export interface Hero {
  readonly tone: 'receive' | 'send' | 'none';
  readonly label: string;
  /** 크게 보일 금액. 없으면 label 만 크게 보인다. */
  readonly amountKrw: number | null;
  readonly summary: string | null;
}

/**
 * @param lines 아직 끝나지 않은 송금 줄
 * @param net 내 순잔액. 양수면 받을 돈
 * @param settled 내 송금이 모두 확인됐다
 */
export function heroOf(
  lines: readonly HeroLine[],
  meId: string,
  net: number,
  settled = false,
): Hero {
  const incoming = lines.filter((line) => line.toId === meId && line.fromId !== meId);
  const outgoing = lines.filter((line) => line.fromId === meId && line.toId !== meId);
  const both = incoming.length > 0 && outgoing.length > 0;
  const summary = ((): string | null => {
    const mine = [...incoming, ...outgoing];
    if (mine.length === 0) return null;
    if (mine.every((line) => line.remainingKrw === 0)) return '총무의 확인을 기다리고 있어요';
    if (both) return `${incoming.length}명에게 받고 ${outgoing.length}명에게 보내면 끝나요`;
    return incoming.length > 0
      ? `${incoming.length}명에게 받으면 끝나요`
      : `${outgoing.length}명에게 보내면 끝나요`;
  })();
  if (net > 0) return { tone: 'receive', label: '내가 받을 돈', amountKrw: net, summary };
  if (net < 0) return { tone: 'send', label: '내가 보낼 돈', amountKrw: -net, summary };
  // 총무에게 모으는 방식의 총무는 받아서 그대로 보내기만 할 때가 있다.
  if (both) return { tone: 'none', label: '받아서 그대로 보내면 돼요', amountKrw: null, summary };
  return {
    tone: 'none',
    label: settled ? '송금 완료' : '주고받을 돈이 없어요',
    amountKrw: null,
    summary: null,
  };
}

export interface LineGroup<T> {
  /** 내 이름을 모르면 나누지 않고 null. */
  readonly title: '받을 돈' | '보낼 돈' | '친구끼리' | null;
  readonly lines: readonly T[];
}

export function groupByMe<T>(
  lines: readonly T[],
  meId: string,
  ends: (line: T) => { readonly fromId: string; readonly toId: string },
): LineGroup<T>[] {
  if (meId === '') return lines.length === 0 ? [] : [{ title: null, lines }];
  const groups: LineGroup<T>[] = [
    { title: '받을 돈', lines: lines.filter((line) => ends(line).toId === meId) },
    { title: '보낼 돈', lines: lines.filter((line) => ends(line).fromId === meId) },
    {
      title: '친구끼리',
      lines: lines.filter((line) => ends(line).toId !== meId && ends(line).fromId !== meId),
    },
  ];
  return groups.filter((group) => group.lines.length > 0);
}
