import { isKakaoInApp, kakaoExternalUrl } from '../../../lib/links';
import { CopyButton } from '../../components/CopyButton';

/** 카카오톡 인앱 브라우저에서만 보인다. 총무 키가 있으면 링크에 함께 담아 넘긴다. */
export function KakaoBanner({ roomLink, hasHostKey }: { roomLink: string; hasHostKey: boolean }) {
  if (!isKakaoInApp(navigator.userAgent)) return null;
  return (
    <section
      aria-label="외부 브라우저 안내"
      className="flex flex-col gap-2 rounded-2xl border border-line bg-card p-4"
    >
      <p className="font-bold">앱 안의 브라우저에서는 저장이 풀릴 수 있어요</p>
      <a
        href={kakaoExternalUrl(roomLink)}
        className="flex min-h-11 items-center justify-center rounded-xl border border-line font-semibold text-accent"
      >
        다른 브라우저로 열기
      </a>
      <p className="text-sm text-sub">
        안 열리면 화면의 ⋯ 또는 공유 버튼에서 &lsquo;다른 브라우저로 열기&rsquo;(iPhone은
        &lsquo;Safari로 열기&rsquo;)를 눌러 주세요.
      </p>
      {hasHostKey && (
        <>
          <p className="text-sm font-semibold text-send">
            이 버튼은 총무 권한까지 가지고 열어요. ⋯ 메뉴로 열면 총무 권한이 빠지니, 아래에서 총무
            전용 링크 (나만 보관)를 복사해 브라우저에 붙여넣어 주세요. 다른 사람에게는 보내지
            마세요.
          </p>
          <CopyButton label="총무 링크 복사 (외부 브라우저용)" text={roomLink} />
        </>
      )}
    </section>
  );
}
