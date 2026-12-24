import { SafeHtml } from './html';

/** 외부 글꼴과 파일을 쓰지 않는다. 390px 한 단이 기본이고 넓은 화면에서만 단을 나눈다. */
export const STYLES = new SafeHtml(`
:root { color-scheme: light; --ink: #191f28; --sub: #4e5968; --line: #d1d6db; --accent: #1b64da; }
* { box-sizing: border-box; }
body {
  margin: 0 auto; max-width: 1080px; padding: 16px; background: #f4f6f8; color: var(--ink);
  font: 15px/1.5 -apple-system, BlinkMacSystemFont, system-ui, 'Apple SD Gothic Neo', 'Noto Sans KR',
    'Malgun Gothic', sans-serif;
  font-variant-numeric: tabular-nums; word-break: keep-all; overflow-wrap: anywhere;
}
h1, h2, h3, p, dl, dd, ul { margin: 0; padding: 0; }
ul { list-style: none; }
h1 { font-size: 18px; }
h2 { font-size: 16px; display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
h3 { font-size: 14px; }
a { color: var(--accent); }
code { font: 13px ui-monospace, SFMono-Regular, Menlo, monospace; }
.row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.refresh { margin-left: auto; padding: 10px 0; }
.sub, dt { color: var(--sub); font-size: 13px; }
.badge { border-radius: 6px; padding: 2px 6px; font-size: 12px; font-weight: 600; line-height: 1.4; }
.production, .warning { background: #c01c2c; color: #fff; }
.active { background: #dcf3ec; color: #00604b; }
.locked, .host { background: #e3edfd; color: #174fae; }
.expired { background: #e5e8eb; color: #4e5968; }
header nav { display: flex; margin: 12px 0; border-bottom: 1px solid var(--line); }
header nav a {
  flex: 1; padding: 11px 4px; text-align: center; color: var(--sub); text-decoration: none;
  border-bottom: 3px solid transparent;
}
header nav a[aria-current] { color: var(--ink); font-weight: 700; border-color: var(--accent); }
main, .list { display: grid; gap: 12px; }
main > *, .list > * { min-width: 0; }
.card { display: grid; gap: 10px; align-content: start; background: #fff; border-radius: 12px; padding: 16px; }
.error { margin-top: 20vh; text-align: center; }
.notice { background: #fff6dc; border-radius: 12px; padding: 10px 12px; font-size: 13px; }
.stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 12px; }
.stat dd { font-size: 22px; font-weight: 700; }
.line { display: flex; justify-content: space-between; gap: 12px; padding: 5px 0; }
.line dt { flex: none; max-width: 60%; }
.line dd { min-width: 0; text-align: right; }
.id summary { cursor: pointer; }
.members { display: flex; flex-wrap: wrap; gap: 6px; }
.members li { border: 1px solid var(--line); border-radius: 8px; padding: 3px 8px; font-size: 14px; }
.preview { display: grid; gap: 6px; border-top: 1px solid var(--line); padding-top: 10px; }
.search { display: flex; gap: 8px; }
.search input[type='search'] {
  flex: 1; min-width: 0; height: 44px; padding: 0 12px; border: 1px solid var(--line);
  border-radius: 10px; background: #fff; font: inherit; font-size: 16px;
}
.search button {
  height: 44px; padding: 0 16px; border: 0; border-radius: 10px; background: var(--accent);
  color: #fff; font: inherit; font-weight: 600; cursor: pointer;
}
.pager { display: flex; justify-content: space-between; align-items: center; min-height: 44px; }
.pager > * { min-width: 48px; text-align: center; padding: 10px 0; }
@media (min-width: 800px) { .list { grid-template-columns: 1fr 1fr; } }
`);
