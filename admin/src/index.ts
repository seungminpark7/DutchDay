/** DutchDay 관리자 화면. 메인 앱과 분리된 읽기 전용 Worker 이며 서버에서 HTML 을 만든다. */
import { authenticate } from './auth';
import type { Env } from './env';
import type { SafeHtml } from './html';
import { accountsView, errorPage, layout, overviewView, parseTab, roomsView } from './pages';
import type { Location } from './pages';
import { loadAccounts, loadOverview, loadRooms } from './queries';

const MAX_QUERY_LENGTH = 100;

function respond(
  request: Request,
  status: number,
  page: (nonce: string) => SafeHtml,
  headers: Record<string, string> = {},
): Response {
  const nonce = crypto.randomUUID();
  return new Response(request.method === 'HEAD' ? null : page(nonce).text, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': `default-src 'none'; style-src 'nonce-${nonce}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
      ...headers,
    },
  });
}

function parseLocation({ searchParams }: URL): Location {
  const page = searchParams.get('page') ?? '';
  return {
    tab: parseTab(searchParams.get('tab')),
    query: (searchParams.get('q') ?? '').normalize('NFC').trim().slice(0, MAX_QUERY_LENGTH),
    page: /^\d{1,6}$/.test(page) ? Number(page) : 1,
  };
}

async function loadView(db: D1Database, location: Location, now: number): Promise<SafeHtml> {
  const { tab, query, page } = location;
  if (tab === 'accounts') return accountsView(await loadAccounts(db, now, query, page), query);
  if (tab === 'rooms') return roomsView(await loadRooms(db, query, page), query, now);
  return overviewView(await loadOverview(db, now));
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return respond(request, 405, (nonce) => errorPage('허용하지 않는 요청입니다.', nonce), {
        Allow: 'GET, HEAD',
      });
    }
    const now = Date.now();
    const email = await authenticate(request, env, ctx.access, now);
    if (email === null) {
      return respond(request, 403, (nonce) => errorPage('접근 권한이 없습니다.', nonce));
    }
    const url = new URL(request.url);
    if (url.pathname !== '/') {
      return respond(request, 404, (nonce) => errorPage('없는 화면입니다.', nonce));
    }
    try {
      const location = parseLocation(url);
      const view = await loadView(env.DB, location, now);
      return respond(request, 200, (nonce) => layout({ email, location, view, now, nonce }));
    } catch {
      // 오류 원문에는 검색어나 SQL 이 섞일 수 있어 코드만 남긴다.
      console.error('admin_error QUERY_FAILED');
      return respond(request, 500, (nonce) => errorPage('정보를 불러오지 못했습니다.', nonce));
    }
  },
} satisfies ExportedHandler<Env>;
