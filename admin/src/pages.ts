import { html } from './html';
import type { SafeHtml } from './html';
import type { Account, Member, Overview, Page, Room, TableCounts } from './queries';
import { STYLES } from './styles';

const TABS = [
  ['overview', '운영 현황'],
  ['accounts', '계정 목록'],
  ['rooms', '방 및 참여자'],
] as const;

export type Tab = (typeof TABS)[number][0];

export interface Location {
  readonly tab: Tab;
  readonly query: string;
  readonly page: number;
}

/** 만료 정리는 매일 한 번이다. 이보다 오래 기다린 방이 있으면 Cron 이상으로 본다. */
const WAITING_LIMIT_HOURS = 48;
const KST_OFFSET_MS = 9 * 3_600_000;

export const parseTab = (value: string | null): Tab =>
  TABS.find(([tab]) => tab === value)?.[0] ?? 'overview';

/** `2026-12-24 13:05`. Worker 의 시간대는 UTC 라서 직접 더한다. */
export function kst(ms: number | null): string {
  if (ms === null) return '없음';
  return new Date(ms + KST_OFFSET_MS).toISOString().slice(0, 16).replace('T', ' ');
}

const count = (value: number): string => value.toLocaleString('en-US');

function href({ tab, query, page }: Location): string {
  const params = new URLSearchParams({ tab });
  if (query) params.set('q', query);
  if (page > 1) params.set('page', String(page));
  return `/?${params.toString()}`;
}

function documentOf(title: string, body: SafeHtml, nonce: string): SafeHtml {
  return html`<!doctype html>
    <html lang="ko">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>${title}</title>
        <style nonce="${nonce}">
          ${STYLES}
        </style>
      </head>
      <body>
        ${body}
      </body>
    </html>`;
}

export const errorPage = (message: string, nonce: string): SafeHtml =>
  documentOf('DutchDay 관리자', html`<main class="card error"><p>${message}</p></main>`, nonce);

export function layout({
  email,
  location,
  view,
  now,
  nonce,
}: {
  email: string;
  location: Location;
  view: SafeHtml;
  now: number;
  nonce: string;
}): SafeHtml {
  const tabs = TABS.map(
    ([tab, label]) =>
      html`<a
        href="${href({ tab, query: '', page: 1 })}"
        ${tab === location.tab ? html`aria-current="page"` : null}
        >${label}</a
      >`,
  );
  return documentOf(
    'DutchDay 관리자',
    html`<header>
        <div class="row">
          <h1>DutchDay 관리자</h1>
          <span class="badge production">PRODUCTION</span>
          <a class="refresh" href="${href(location)}">새로고침</a>
        </div>
        <p class="sub">${email} · ${kst(now)} KST 기준</p>
        <nav aria-label="화면">${tabs}</nav>
      </header>
      <main>${view}</main>`,
    nonce,
  );
}

// ─── 운영 현황 ───────────────────────────────────────────────

const TABLE_LABELS: Record<keyof TableCounts, string> = {
  users: '계정',
  user_sessions: '로그인 세션',
  user_rooms: '계정에 연결된 방',
  members: '참여자',
  expenses: '지출',
  transfers: '송금',
  ocr_calls: '방 없는 인식 호출',
  audit_logs: '변경 이력',
  write_ops: '쓰기 기록',
};

const stat = (label: string, value: number): SafeHtml =>
  html`<div class="stat">
    <dt>${label}</dt>
    <dd>${count(value)}</dd>
  </div>`;

const line = (label: string | SafeHtml, value: string | SafeHtml): SafeHtml =>
  html`<div class="line">
    <dt>${label}</dt>
    <dd>${value}</dd>
  </div>`;

export function overviewView({ rooms, tables, purge, oldestWaitingHours }: Overview): SafeHtml {
  const late = oldestWaitingHours !== null && oldestWaitingHours > WAITING_LIMIT_HOURS;
  const waiting = oldestWaitingHours === null ? '없음' : `${oldestWaitingHours.toFixed(1)}시간`;
  const tableLines = (Object.keys(TABLE_LABELS) as (keyof TableCounts)[]).map((table) =>
    line(html`${TABLE_LABELS[table]} <code>${table}</code>`, count(tables[table])),
  );
  return html`<section class="card">
      <h2>방</h2>
      <dl class="stats">
        ${stat('전체', rooms.total)} ${stat('활성', rooms.active)}
        ${stat('확정 잠금', rooms.locked)} ${stat('7일 내 만료 예정', rooms.expiring)}
        ${stat('만료 대기', rooms.expired)} ${stat('24시간 생성', rooms.created)}
        ${stat('24시간 수정', rooms.touched)}
      </dl>
    </section>
    <section class="card">
      <h2>
        만료 정리 Cron
        ${late ? html`<span class="badge warning">경고: 48시간 넘게 정리 안 됨</span>` : null}
        ${purge?.last_error_code ? html`<span class="badge warning">마지막 실행 오류</span>` : null}
      </h2>
      <dl>
        ${line('마지막 시작 (KST)', kst(purge?.last_started_at ?? null))}
        ${line('마지막 성공 (KST)', kst(purge?.last_success_at ?? null))}
        ${line('지운 방', count(purge?.last_deleted_rooms ?? 0))}
        ${line('지운 행', count(purge?.last_deleted_rows ?? 0))}
        ${line('마지막 오류 코드', purge?.last_error_code ?? '없음')}
        ${line('가장 오래 기다린 방', waiting)}
      </dl>
    </section>
    <section class="card">
      <h2>테이블 행 수</h2>
      <dl>${tableLines}</dl>
    </section>`;
}

// ─── 목록 공통 ───────────────────────────────────────────────

function searchForm(tab: Tab, query: string, label: string): SafeHtml {
  return html`<form class="search" method="get" action="/" role="search">
    <input type="hidden" name="tab" value="${tab}" />
    <input
      type="search"
      name="q"
      value="${query}"
      maxlength="100"
      placeholder="${label}"
      aria-label="${label}"
    />
    <button type="submit">검색</button>
  </form>`;
}

function listView<T>(
  tab: Tab,
  query: string,
  { items, total, page, pages }: Page<T>,
  card: (item: T) => SafeHtml,
): SafeHtml {
  const to = (target: number, label: string): SafeHtml =>
    target < 1 || target > pages
      ? html`<span></span>`
      : html`<a href="${href({ tab, query, page: target })}">${label}</a>`;
  return html`<p class="sub">${query ? `'${query}' 검색 결과 ` : '전체 '}${count(total)}건</p>
    ${
      items.length > 0
        ? html`<ul class="list">
            ${items.map(card)}
          </ul>`
        : html`<p class="card">표시할 항목이 없습니다.</p>`
    }
    <nav class="pager" aria-label="쪽 이동">
      ${to(page - 1, '이전')}<span>${page} / ${pages}</span>${to(page + 1, '다음')}
    </nav>`;
}

const roomId = (id: string): SafeHtml =>
  html`<details class="id">
    <summary><code>${id.slice(0, 8)}</code></summary>
    <code>${id}</code>
  </details>`;

const memberList = (members: readonly Member[]): SafeHtml =>
  html`<ul class="members">
    ${members.map(
      ({ name, is_host: isHost }) =>
        html`<li>${name}${isHost === 1 ? html` <span class="badge host">총무</span>` : null}</li>`,
    )}
  </ul>`;

// ─── 계정 목록 ───────────────────────────────────────────────

function accountCard(account: Account): SafeHtml {
  return html`<li class="card">
    <h2>${account.username}</h2>
    <dl>
      ${line('가입 (KST)', kst(account.created_at))} ${line('연결된 방', count(account.room_count))}
      ${line('활성 세션', count(account.session_count))}
    </dl>
    ${account.rooms.map(
      (room) =>
        html`<div class="preview">
          <h3>${room.title}</h3>
          ${memberList(room.members)}
        </div>`,
    )}
  </li>`;
}

export function accountsView(page: Page<Account>, query: string): SafeHtml {
  return html`<p class="notice">
      계정에 저장한 기본 이름은 암호화되어 조회할 수 없습니다. 최근 방의 참여자 닉네임으로
      확인하세요.
    </p>
    ${searchForm('accounts', query, '아이디 검색')}
    ${listView('accounts', query, page, accountCard)}`;
}

// ─── 방 및 참여자 ─────────────────────────────────────────────

function roomState(room: Room, now: number): SafeHtml {
  if (room.expires_at <= now) return html`<span class="badge expired">만료</span>`;
  if (room.is_locked === 1) return html`<span class="badge locked">확정</span>`;
  return html`<span class="badge active">활성</span>`;
}

export function roomsView(page: Page<Room>, query: string, now: number): SafeHtml {
  return html`${searchForm('rooms', query, '방 제목, 닉네임, 방 ID 검색')}
  ${listView(
    'rooms',
    query,
    page,
    (room) =>
      html`<li class="card">
        <h2>${room.title} ${roomState(room, now)}</h2>
        ${memberList(room.members)}
        <dl>
          ${line('방 ID', roomId(room.room_id))} ${line('종류', room.mode)}
          ${line('지출', `${count(room.expense_count)}건`)}
          ${line('생성 (KST)', kst(room.created_at))} ${line('수정 (KST)', kst(room.updated_at))}
        </dl>
      </li>`,
  )}`;
}
