/**
 * 사용자 매뉴얼. 찾기는 받아 둔 자료 안에서만 한다.
 * 주소: /#/manual, /#/manual?q=<검색어>, /#/manual#<항목 id>, /#/manual#part-<파트 id>
 */
import { Download, Search, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { Location } from 'react-router-dom';
import { MANUAL_PARTS, MANUAL_PPTX, MANUAL_SECTIONS } from '../../data/manual';
import type {
  ManualCompare,
  ManualImage,
  ManualPartId,
  ManualSection,
  ManualStep,
} from '../../data/manual';
import { isBlankQuery, searchManual } from '../../lib/manual-search';
import { HomeLink } from '../components/HomeLink';
import { BUTTON_STYLES, INPUT_CLASS } from '../components/ui';
import { isIosApp } from '../install';

/** 옮겨 간 항목을 강조해 두는 시간. */
const FLASH_MS = 2000;

const partLabel = (section: ManualSection): string =>
  MANUAL_PARTS.find(({ id }) => id === section.part)?.label ?? '';

const queryOf = (location: Location): string => new URLSearchParams(location.search).get('q') ?? '';

const targetOf = (location: Location): ManualSection | undefined =>
  MANUAL_SECTIONS.find(({ id }) => `#${id}` === location.hash);

const partAnchor = (id: ManualPartId): string => `part-${id}`;

/** 주소가 가리키는 요소. 항목이거나 파트의 제목이다. */
const anchorOf = (location: Location): string | undefined =>
  targetOf(location)?.id ??
  MANUAL_PARTS.map(({ id }) => partAnchor(id)).find((anchor) => `#${anchor}` === location.hash);

/** 붙어 있는 머리글(제목, 찾기, 빠른 이동)에 가리지 않는 자리. */
const SCROLL_MARGIN = 'scroll-mt-[calc(env(safe-area-inset-top)+12rem)]';

/** ‘버튼 이름’ 뒤의 조사가 다음 줄로 떨어지지 않게 붙인다(U+2060). */
const glue = (text: string): string => text.replace(/’(?=[가-힣])/g, '’\u2060');

/**
 * PPTX 를 받는 방법. 홈 화면에 추가한 iOS 앱은 download 링크를 앱 화면 자리에서 미리보기로 열고 뒤로 가기도
 * 없다. 그래서 download 없이 새 창으로 열어, 닫으면 이 화면으로 돌아오게 한다. 다른 곳은 파일로 받는다.
 */
const pptxLink = () =>
  isIosApp(navigator)
    ? { target: '_blank', rel: 'noopener noreferrer' }
    : { download: MANUAL_PPTX.fileName };

function Steps({ steps, ordered }: { steps: readonly ManualStep[]; ordered: boolean }) {
  const List = ordered ? 'ol' : 'ul';
  return (
    <List className="flex flex-col gap-3">
      {steps.map(({ title, text }, index) => (
        <li key={title} className="flex gap-3">
          {ordered && (
            <span
              aria-hidden
              className="flex size-6 shrink-0 items-center justify-center rounded-full bg-accent text-sm font-bold text-white"
            >
              {index + 1}
            </span>
          )}
          <div className="min-w-0">
            <p className="font-semibold">{title}</p>
            <p className="text-sm text-sub">{glue(text)}</p>
          </div>
        </li>
      ))}
    </List>
  );
}

function Compare({ compare: { title, items } }: { compare: ManualCompare }) {
  return (
    <div className="flex flex-col gap-2">
      <h4 className="font-bold">{glue(title)}</h4>
      <dl className="grid grid-cols-2 gap-2">
        {items.map((item, index) => (
          <div key={item.title} className="rounded-xl bg-page p-3">
            <dt className={`font-semibold ${index === 0 ? 'text-accent' : 'text-receive'}`}>
              {item.title}
            </dt>
            <dd className="mt-1 text-sm">{glue(item.text)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/**
 * 테두리 없는 화면 그림을 감싸는 휴대폰 틀. 모든 그림이 이 틀 하나를 쓴다.
 * 틀의 높이는 그림이 정하고 모서리는 틀이 자르므로 빈틈이 생기지 않는다.
 * PPTX 의 테두리(scripts/manual_images.py)와 비율이 같다.
 */
function Phone({ image }: { image: ManualImage }) {
  return (
    <div className="mx-auto w-full max-w-64 overflow-hidden rounded-3xl border-8 border-ink bg-ink">
      {/* 크기를 적어 두어 늦게 받아도 아래 항목이 밀리지 않는다. */}
      <img {...image} loading="lazy" decoding="async" className="block h-auto w-full" />
    </div>
  );
}

function SectionCard({ section, flash }: { section: ManualSection; flash: boolean }) {
  const { id, title, summary, steps, ordered = false, compare, note, image } = section;
  return (
    <section
      id={id}
      tabIndex={-1}
      aria-labelledby={`${id}-title`}
      data-flash={flash || undefined}
      className={`flex ${SCROLL_MARGIN} flex-col gap-4 rounded-2xl bg-card p-4 ring-2 outline-none transition-shadow duration-500 ${
        flash ? 'ring-accent' : 'ring-transparent'
      }`}
    >
      <div>
        <h3 id={`${id}-title`} className="text-lg font-bold">
          {title}
        </h3>
        <p className="mt-1 text-sm text-sub">{glue(summary)}</p>
      </div>
      {steps.length > 0 && <Steps steps={steps} ordered={ordered} />}
      {compare && <Compare compare={compare} />}
      {note !== undefined && <p className="rounded-xl bg-page p-3 text-sm">{glue(note)}</p>}
      {image && <Phone image={image} />}
    </section>
  );
}

function Results({ query, onPick }: { query: string; onPick: (section: ManualSection) => void }) {
  const hits = searchManual(MANUAL_SECTIONS, query);
  return (
    <section aria-label="검색 결과" className="flex flex-col gap-2">
      <p role="status" className="text-sm font-semibold text-sub">
        {hits.length > 0
          ? `${hits.length}개 항목을 찾았어요.`
          : '찾는 내용이 없어요. 다른 말로 찾아 보세요.'}
      </p>
      {hits.length > 0 && (
        <ul className="flex flex-col gap-2">
          {hits.map(({ section, excerpt }) => (
            <li key={section.id}>
              <button
                type="button"
                className="flex w-full flex-col gap-1 rounded-2xl bg-card p-4 text-left"
                onClick={() => onPick(section)}
              >
                <span className="text-sm font-semibold text-accent">{partLabel(section)}</span>
                <span className="font-bold">{section.title}</span>
                <span className="text-sm text-sub">{glue(excerpt)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function ManualPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(() => queryOf(location));
  /** 결과 목록을 보는 중. 항목으로 옮겨 가면 검색어는 남기고 본문을 보인다. */
  const [searching, setSearching] = useState(() => anchorOf(location) === undefined);
  // 결과를 누르거나 주소를 바꾸면 그 주소대로 다시 맞춘다.
  const [seen, setSeen] = useState(location);
  if (seen !== location) {
    setSeen(location);
    setQuery(queryOf(location));
    setSearching(anchorOf(location) === undefined);
  }
  /** 강조를 끝낸 주소. 같은 항목을 다시 골라도 새 주소라 다시 강조한다. */
  const [settled, setSettled] = useState<Location | null>(null);
  const target = targetOf(location);
  const showResults = searching && !isBlankQuery(query);

  // 홈에서 내려 둔 스크롤이 남지 않게 위에서 시작한다.
  useEffect(() => {
    // scrollTo 가 Promise 를 돌려주는 브라우저가 있다. 돌려주면 React 가 정리 함수로 부르므로 감싼다.
    window.scrollTo(0, 0);
  }, []);

  useEffect(() => {
    const id = anchorOf(location);
    const section = id === undefined ? null : document.getElementById(id);
    if (!section) return;
    const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    section.focus({ preventScroll: true });
    section.scrollIntoView?.({ behavior: calm ? 'auto' : 'smooth', block: 'start' });
    const timer = window.setTimeout(() => setSettled(location), FLASH_MS);
    return () => window.clearTimeout(timer);
  }, [location]);

  const pick = (section: ManualSection): void => {
    // 히스토리를 쌓지 않아 뒤로가기 한 번이면 매뉴얼을 나간다.
    void navigate(
      { search: `?${new URLSearchParams({ q: query.trim() }).toString()}`, hash: `#${section.id}` },
      { replace: true },
    );
  };

  /** 파트의 맨 위로 간다. 찾던 말은 지우고 본문을 보인다. */
  const jump = (id: ManualPartId): void => {
    void navigate({ search: '', hash: `#${partAnchor(id)}` }, { replace: true });
  };

  return (
    <main className="flex flex-col gap-3">
      <header className="sticky top-0 z-10 -mx-4 -mt-[env(safe-area-inset-top)] bg-page px-4 pt-[env(safe-area-inset-top)] pb-2">
        <div className="flex items-center gap-1 py-2">
          <HomeLink />
          <h1 className="text-xl font-bold">사용자 매뉴얼</h1>
        </div>
        <form
          role="search"
          className="relative"
          onSubmit={(event) => {
            event.preventDefault();
            // 키보드를 내려 결과가 보이게 한다.
            input.current?.blur();
          }}
        >
          <Search
            aria-hidden
            size={20}
            className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sub"
          />
          <input
            ref={input}
            type="text"
            inputMode="search"
            enterKeyHint="search"
            aria-label="매뉴얼 검색"
            placeholder="예: 영수증, 총무 링크, 환율"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            maxLength={50}
            className={`${INPUT_CLASS} px-11! text-ink`}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setSearching(true);
              window.scrollTo(0, 0);
            }}
            onFocus={() => setSearching(true)}
          />
          {query !== '' && (
            <button
              type="button"
              aria-label="검색어 지우기"
              className="absolute top-0 right-0 flex size-11 items-center justify-center text-sub"
              onClick={() => {
                setQuery('');
                input.current?.focus();
              }}
            >
              <X aria-hidden size={20} />
            </button>
          )}
        </form>
        <nav
          aria-label="파트 바로가기"
          className="-mx-4 mt-1 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {/* 390px 안팎에서는 한 줄에 다 들어가고, 더 좁으면 옆으로 넘긴다. 안쪽 여백이 있어야 첫 칩과 끝 칩이 화면에 붙지 않는다. */}
          <ul className="flex w-max gap-1 px-4">
            {MANUAL_PARTS.map(({ id, chip }) => (
              <li key={id}>
                <button
                  type="button"
                  className="flex min-h-11 min-w-11 items-center justify-center"
                  onClick={() => jump(id)}
                >
                  {/* 칩은 작게 그리고, 누르는 자리는 위아래 여백까지 44px 이다. */}
                  <span className="rounded-full border border-line bg-card p-1.5 text-[13px] leading-5 font-semibold whitespace-nowrap text-accent">
                    {chip}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </nav>
      </header>
      {showResults ? (
        <Results query={query} onPick={pick} />
      ) : (
        <>
          <a
            href={MANUAL_PPTX.href}
            {...pptxLink()}
            className={`flex items-center justify-center gap-2 rounded-xl px-4 ${BUTTON_STYLES.secondary}`}
          >
            <Download aria-hidden size={18} />
            PPTX 원본 내려받기 ({MANUAL_PPTX.size})
          </a>
          {MANUAL_PARTS.map((part) => (
            <section key={part.id} aria-label={part.label} className="flex flex-col gap-3 pt-3">
              <h2
                id={partAnchor(part.id)}
                tabIndex={-1}
                className={`${SCROLL_MARGIN} text-lg font-bold text-accent outline-none`}
              >
                {part.label}
              </h2>
              {MANUAL_SECTIONS.filter((section) => section.part === part.id).map((section) => (
                <SectionCard
                  key={section.id}
                  section={section}
                  flash={section === target && settled !== location}
                />
              ))}
            </section>
          ))}
        </>
      )}
    </main>
  );
}
