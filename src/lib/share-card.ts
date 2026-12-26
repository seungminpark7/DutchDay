/**
 * 정산표 이미지 한 장의 배치. 그리는 일은 src/app/share-image.ts 가 하고, 여기서는 글자를 어디에 놓을지만
 * 정한다. 글자 폭을 재는 함수를 받으므로 캔버스 없이도 시험할 수 있다.
 */
import { formatWon } from './format';
import { groupTitle, memberRows, shareRange } from './member-rows';
import type { CardMember } from './member-rows';
import { everyoneLabel, groupLabel } from './transfer-rows';
import type { TransferRow } from './transfer-rows';

export interface ShareCardData {
  readonly title: string;
  readonly dateLabel: string;
  readonly totalKrw: number;
  readonly members: readonly CardMember[];
  /** '참여자별 분담'에서 같은 금액을 묶을지. */
  readonly groupMembers: boolean;
  readonly transfers: readonly TransferRow[];
  /** 계좌를 넣기로 했을 때만 있다. */
  readonly accounts: readonly { readonly name: string; readonly lines: readonly string[] }[];
  /** 지출 내역을 넣기로 했을 때만 있다. */
  readonly items: readonly {
    readonly label: string;
    readonly detail: string;
    readonly amountKrw: number;
  }[];
  readonly notes: readonly string[];
}

export type Tone = 'ink' | 'sub' | 'accent' | 'send' | 'receive' | 'line' | 'page' | 'card';

export interface Font {
  readonly size: number;
  readonly weight: 400 | 600 | 800;
}

export type CardOp =
  | {
      readonly kind: 'text';
      readonly text: string;
      readonly x: number;
      /** 글자 줄의 위쪽. */
      readonly y: number;
      readonly font: Font;
      readonly tone: Tone;
      readonly align: 'left' | 'right' | 'center';
    }
  | {
      readonly kind: 'rect';
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly radius: number;
      readonly tone: Tone;
    };

export interface CardLayout {
  readonly width: number;
  readonly height: number;
  readonly ops: readonly CardOp[];
}

export type Measure = (text: string, font: Font) => number;

export const CARD_WIDTH = 390;
/** 지출이 더 많으면 나머지는 건수와 합계로 줄인다. 캔버스에는 크기 상한이 있다. */
export const MAX_CARD_ITEMS = 100;

const PAD = 24;
const INNER = CARD_WIDTH - PAD * 2;

const TITLE: Font = { size: 22, weight: 800 };
const TOTAL: Font = { size: 30, weight: 800 };
const HEADING: Font = { size: 15, weight: 800 };
const BODY: Font = { size: 15, weight: 400 };
const STRONG: Font = { size: 15, weight: 600 };
const SMALL: Font = { size: 12, weight: 400 };
const BRAND: Font = { size: 13, weight: 800 };

/** 폭을 넘으면 말줄임표를 붙인다. */
export function fitText(text: string, width: number, font: Font, measure: Measure): string {
  if (measure(text, font) <= width) return text;
  const letters = [...text];
  while (letters.length > 0 && measure(`${letters.join('')}…`, font) > width) letters.pop();
  return `${letters.join('')}…`;
}

/** 낱말 단위로 줄을 나눈다. 한 낱말이 폭보다 길면(링크 등) 글자 단위로 끊는다. */
export function wrapText(text: string, width: number, font: Font, measure: Measure): string[] {
  const lines: string[] = [];
  let line = '';
  const push = (word: string, gap: string): void => {
    const next = line === '' ? word : `${line}${gap}${word}`;
    if (measure(next, font) <= width) {
      line = next;
      return;
    }
    if (line !== '') lines.push(line);
    line = '';
    if (measure(word, font) <= width) {
      line = word;
      return;
    }
    for (const letter of word) {
      if (line !== '' && measure(line + letter, font) > width) {
        lines.push(line);
        line = '';
      }
      line += letter;
    }
  };
  for (const word of text.split(' ')) push(word, ' ');
  if (line !== '') lines.push(line);
  return lines;
}

/** 이름 안의 띄어쓰기에서는 줄을 나누지 않는다. '친구 12' 가 두 줄로 갈라지지 않게 한다. */
const nameList = (names: readonly string[]): string =>
  names.map((name) => name.replaceAll(' ', '\u00a0')).join(', ');

export function layoutShareCard(data: ShareCardData, measure: Measure): CardLayout {
  const ops: CardOp[] = [];
  let y = PAD;

  const text = (
    value: string,
    x: number,
    font: Font,
    tone: Tone = 'ink',
    align: 'left' | 'right' | 'center' = 'left',
  ): void => {
    ops.push({ kind: 'text', text: value, x, y, font, tone, align });
  };
  const paragraph = (value: string, font: Font, tone: Tone, indent = 0): void => {
    for (const line of wrapText(value, INNER - indent, font, measure)) {
      text(line, PAD + indent, font, tone);
      y += Math.round(font.size * 1.5);
    }
  };
  /** 왼쪽 글자는 남는 폭에 맞춰 줄이고, 오른쪽 금액은 자르지 않는다. */
  const row = (left: string, right: string, font: Font, tone: Tone = 'ink'): void => {
    const room = INNER - measure(right, STRONG) - 12;
    text(fitText(left, room, font, measure), PAD, font);
    text(right, CARD_WIDTH - PAD, STRONG, tone, 'right');
    y += 24;
  };
  const section = (title: string): void => {
    y += 10;
    ops.push({
      kind: 'rect',
      x: PAD,
      y,
      width: INNER,
      height: 1,
      radius: 0,
      tone: 'line',
    });
    y += 14;
    text(title, PAD, HEADING, 'accent');
    y += 28;
  };

  const titleLines = wrapText(data.title, INNER, TITLE, measure);
  titleLines.slice(0, 2).forEach((line, index) => {
    text(
      index === 1 && titleLines.length > 2 ? fitText(`${line}…`, INNER, TITLE, measure) : line,
      PAD,
      TITLE,
    );
    y += 32;
  });
  paragraph(`${data.dateLabel} · ${data.members.length}명`, SMALL, 'sub');
  y += 10;
  text('총 지출', PAD, SMALL, 'sub');
  y += 18;
  text(formatWon(data.totalKrw), PAD, TOTAL);
  y += 42;

  section('보낼 사람 → 받을 사람');
  if (data.transfers.length === 0) paragraph('주고받을 돈이 없어요', BODY, 'sub');
  for (const line of data.transfers) {
    if (line.kind === 'group') {
      paragraph(groupLabel(line.toName, line.amount, line.names.length), STRONG, 'ink');
      paragraph(nameList(line.names), BODY, 'sub');
      y += 6;
      continue;
    }
    if (line.kind === 'everyone') {
      const [who, each] = [everyoneLabel(line.toName, line.count), `각 ${line.amount}`];
      // 이름이 길어 한 줄에 못 들어가면 줄이지 않고 두 줄로 적는다.
      if (measure(who, BODY) + measure(each, STRONG) + 12 <= INNER) row(who, each, BODY);
      else {
        paragraph(who, BODY, 'ink');
        paragraph(each, STRONG, 'ink');
      }
      continue;
    }
    const room = INNER - measure(line.amount, STRONG) - 12;
    // 두 이름이 모두 보이도록 반씩 나눠 줄인다.
    const half = (room - measure(' → ', BODY)) / 2;
    const fit = (name: string): string => fitText(name, half, BODY, measure);
    const whole = `${line.fromName} → ${line.toName}`;
    row(
      measure(whole, BODY) <= room ? whole : `${fit(line.fromName)} → ${fit(line.toName)}`,
      line.amount,
      BODY,
    );
  }

  section('참여자별 분담');
  for (const entry of memberRows(data.members, data.groupMembers)) {
    const { netKrw, settled } = entry.kind === 'member' ? entry.member : entry;
    const each = entry.kind === 'group' ? '각 ' : '';
    const net =
      netKrw === 0
        ? settled
          ? '송금 완료'
          : '주고받을 돈 없음'
        : `${netKrw > 0 ? '받을 돈' : '보낼 돈'} ${each}${formatWon(Math.abs(netKrw))}`;
    const tone = netKrw === 0 ? (settled ? 'receive' : 'sub') : netKrw > 0 ? 'receive' : 'send';
    const room = INNER - measure(net, STRONG) - 12;
    if (entry.kind === 'member') {
      text(fitText(entry.member.name, room, STRONG, measure), PAD, STRONG);
      text(net, CARD_WIDTH - PAD, STRONG, tone, 'right');
      y += 20;
      text(`분담 ${formatWon(entry.member.shareKrw)}`, PAD, SMALL, 'sub');
      y += 22;
      continue;
    }
    // 빠진 사람의 이름은 줄이지 않는다. 한 줄에 못 들어가면 금액을 다음 줄에 적는다.
    const title = groupTitle(entry.names.length, entry.except);
    if (measure(title, STRONG) <= room) text(title, PAD, STRONG);
    else paragraph(title, STRONG, 'ink');
    text(net, CARD_WIDTH - PAD, STRONG, tone, 'right');
    y += 20;
    paragraph(shareRange(entry.minShareKrw, entry.maxShareKrw), SMALL, 'sub');
    if (entry.except === null) paragraph(nameList(entry.names), BODY, 'sub');
    y += 8;
  }

  if (data.accounts.length > 0) {
    section('입금 계좌');
    for (const account of data.accounts) {
      paragraph(account.name, STRONG, 'ink');
      for (const line of account.lines) paragraph(line, BODY, 'ink');
      y += 4;
    }
  }

  if (data.items.length > 0) {
    section('지출 내역');
    for (const item of data.items.slice(0, MAX_CARD_ITEMS)) {
      row(item.label, formatWon(item.amountKrw), BODY);
      text(fitText(item.detail, INNER, SMALL, measure), PAD, SMALL, 'sub');
      y += 22;
    }
    const rest = data.items.slice(MAX_CARD_ITEMS);
    if (rest.length > 0) {
      const sum = rest.reduce((total, item) => total + item.amountKrw, 0);
      paragraph(`외 ${rest.length}건 ${formatWon(sum)}`, BODY, 'sub');
    }
  }

  if (data.notes.length > 0) {
    y += 8;
    for (const note of data.notes) paragraph(note, SMALL, 'sub');
  }

  y += 16;
  text('DutchDay', CARD_WIDTH / 2, BRAND, 'sub', 'center');
  y += 20 + PAD / 2;
  return { width: CARD_WIDTH, height: y, ops };
}

/** 내려받을 파일 이름. 파일 이름에 못 쓰는 글자를 뺀다. */
export function cardFileName(title: string): string {
  const safe = title
    .replace(/[\\/:*?"<>|\p{Cc}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
  return `DutchDay_${safe || '정산표'}.png`;
}
