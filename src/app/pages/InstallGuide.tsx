import { Smartphone } from 'lucide-react';
import { useState, useSyncExternalStore } from 'react';
import { Sheet } from '../components/Sheet';
import { Button } from '../components/ui';
import { isIos } from '../install';
import { install } from '../services';

const GUIDES = [
  {
    browser: 'Chrome',
    steps: ['오른쪽 위 ⋮ 를 눌러요', '‘설치 및 바로가기 만들기’ 또는 ‘홈 화면에 추가’를 눌러요'],
  },
  {
    browser: '삼성 인터넷',
    steps: [
      '주소창의 ↓ 를 누르거나, 메뉴에서 ‘현재 페이지 추가’를 눌러요',
      '‘웹 앱으로 설치’를 눌러요',
    ],
  },
  {
    browser: '아이폰 Safari',
    safari: true,
    steps: [
      'Safari 하단(또는 ‘⋯’ 메뉴)의 공유 버튼(□↑)을 눌러요',
      '공유 메뉴에서 ‘더 보기(∨)’를 누르거나 위로 올려 ‘홈 화면에 추가’를 눌러요',
      '‘웹 앱으로 열기’가 켜져 있는지 확인하고 오른쪽 위 ‘추가’를 눌러요',
    ],
    note: '추가한 앱에는 Safari의 최근 정산 방이 보이지 않을 수 있어요. 로그인하거나 방 링크로 다시 들어가면 이어져요.',
  },
];

/** 메인 화면 맨 아래의 버튼. 앱으로 열었으면 아무것도 그리지 않는다. */
export function InstallGuide() {
  const state = useSyncExternalStore(install.subscribe, install.getState);
  const [open, setOpen] = useState(false);
  if (state === 'hidden') return null;
  // 아이폰·아이패드에서는 Safari 방법을 맨 위에 둔다.
  const guides = isIos(navigator)
    ? [...GUIDES].sort((a, b) => Number(b.safari ?? false) - Number(a.safari ?? false))
    : GUIDES;
  return (
    <>
      <Button
        variant="plain"
        className="flex items-center justify-center gap-2 text-sm"
        onClick={() => void install.prompt().then((shown) => setOpen(!shown))}
      >
        <Smartphone aria-hidden size={16} className="shrink-0" />홈 화면에 앱처럼 추가하기
      </Button>
      {open && (
        <Sheet title="홈 화면에 앱처럼 추가하기" onClose={() => setOpen(false)}>
          <p className="text-sm text-sub">
            쓰고 있는 브라우저의 방법을 따라 해 주세요. 카카오톡처럼 앱 안에서 열었다면 먼저
            Chrome이나 Safari로 열어 주세요.
          </p>
          {guides.map(({ browser, steps, note }) => (
            <section key={browser} className="rounded-xl bg-page p-3">
              <h3 className="font-bold">{browser}</h3>
              <ol className="mt-1 flex list-decimal flex-col gap-1 pl-5">
                {steps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
              {note && <p className="mt-2 text-sm text-sub">{note}</p>}
            </section>
          ))}
        </Sheet>
      )}
    </>
  );
}
