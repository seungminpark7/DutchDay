/**
 * 사용자 매뉴얼의 그림 18장을 로컬 서버의 실제 화면에서 찍는다. 휴대폰 테두리는 넣지 않는다.
 * 테두리는 웹에서는 CSS(ManualPage.tsx)가, PPTX 에서는 scripts/manual_images.py 가 그린다.
 * 번호를 붙일 자리도 함께 재서 PPTX 의 번호가 화면과 어긋나지 않게 한다.
 */
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import {
  confirmIn,
  inviteLink,
  newPhone,
  openSettings,
  openTab,
  sheetsSettled,
  signSheet,
  storedRoom,
} from '../helpers';

const OUT = '.wrangler/manual';
const ROOM = '제주 여행 매뉴얼 예시';
/** 숫자를 모두 0 으로 쓴 가짜 계좌(AGENTS.md §3). */
const ACCOUNT_NO = '0000-00-0000000';
/** 언제 찍어도 저녁 모임의 날짜와 시각이 보이게 한다. */
const NOW = '2026-12-28T20:10:00+09:00';

type Box = readonly [x: number, y: number, width: number, height: number];
const boxes: Record<string, Box[]> = {};

/** 여러 요소를 한 번호로 묶으면 모두 감싼다. 화면 밖으로 나간 부분은 뺀다. */
async function around(page: Page, targets: readonly (Locator | Box)[]): Promise<Box> {
  const size = page.viewportSize()!;
  const found = await Promise.all(
    targets.map(async (target) => {
      if ('length' in target) {
        const [x, y, width, height] = target;
        return { x, y, width, height };
      }
      const box = await target.boundingBox();
      if (!box) throw new Error(`자리 없음: ${target.toString()}`);
      return box;
    }),
  );
  const left = Math.max(0, Math.min(...found.map(({ x }) => x)));
  const top = Math.max(0, Math.min(...found.map(({ y }) => y)));
  const right = Math.min(size.width, Math.max(...found.map(({ x, width }) => x + width)));
  const bottom = Math.min(size.height, Math.max(...found.map(({ y, height }) => y + height)));
  expect(bottom - top, '번호 자리가 화면 안에 있다').toBeGreaterThan(20);
  return [left, top, right - left, bottom - top].map((value) => Math.round(value)) as never;
}

/** 안내가 사라지고 움직임이 끝날 때까지 기다린다. */
async function settled(page: Page): Promise<void> {
  await expect(page.getByRole('button', { name: '안내 닫기' })).toHaveCount(0, { timeout: 15_000 });
  // 화면을 막 바꿨으면 움직임이 다음 프레임에 시작한다.
  await expect
    .poll(() =>
      page.evaluate(async () => {
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        return document.getAnimations().filter(({ playState }) => playState === 'running').length;
      }),
    )
    .toBe(0);
}

async function shoot(
  page: Page,
  name: string,
  targets: readonly (Locator | Box | readonly Locator[])[],
): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await settled(page);
  boxes[name] = [];
  for (const target of targets) {
    const many = Array.isArray(target) && typeof target[0] !== 'number';
    boxes[name].push(await around(page, (many ? target : [target]) as (Locator | Box)[]));
  }
  await page.screenshot({ path: `${OUT}/${name}.png`, caret: 'hide' });
}

/** 스크롤되는 칸(시트나 화면)에서 이 요소가 위에서 top px 자리에 오게 한다. */
const scrollTo = (target: Locator, top: number): Promise<void> =>
  target.evaluate((element, offset) => {
    let box: Element | null = element.parentElement;
    while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
    const move = element.getBoundingClientRect().top - offset;
    if (box) box.scrollTop += move;
    else window.scrollBy(0, move);
  }, top);

/** 글칸에서 '■ 제목'부터 다음 빈 줄 앞까지의 자리. 두 줄로 접힌 줄도 세도록 같은 모양의 칸에서 잰다. */
const paragraph = (text: Locator, title: string): Promise<Box> =>
  text.evaluate((area: HTMLTextAreaElement, heading) => {
    const lines = area.value.split('\n');
    const first = lines.indexOf(`■ ${heading}`);
    const last = lines.indexOf('', first);
    if (first < 0 || last < 0) throw new Error(`글에 없음: ${heading}`);
    const { font, letterSpacing, paddingTop, paddingLeft, paddingRight, wordBreak, overflowWrap } =
      getComputedStyle(area);
    const [top, left, right] = [paddingTop, paddingLeft, paddingRight].map(parseFloat) as [
      number,
      number,
      number,
    ];
    const width = area.clientWidth - left - right;
    const mirror = document.createElement('div');
    Object.assign(mirror.style, { font, letterSpacing, wordBreak, overflowWrap });
    Object.assign(mirror.style, {
      position: 'absolute',
      whiteSpace: 'pre-wrap',
      width: `${width}px`,
    });
    document.body.append(mirror);
    // 맨 끝의 빈 줄은 높이에 들지 않으므로 폭이 없는 글자를 붙여 잰다.
    const heightOf = (count: number): number => {
      mirror.textContent = `${lines.slice(0, count).join('\n')}\u200b`;
      return mirror.getBoundingClientRect().height;
    };
    const [start, end] = [heightOf(first), heightOf(last)];
    mirror.remove();
    const box = area.getBoundingClientRect();
    return [
      box.x + area.clientLeft + left,
      box.y + area.clientTop + top + start - area.scrollTop,
      width,
      end - start,
    ] as const;
  }, title);

const close = async (sheet: Locator): Promise<void> => {
  await sheet.getByRole('button', { name: '닫기', exact: true }).click();
  await expect(sheet).toBeHidden();
};

test('매뉴얼 그림', async ({ page, context, browser }) => {
  await context.grantPermissions(['notifications']);
  test.setTimeout(180_000);
  mkdirSync(OUT, { recursive: true });
  await page.clock.setFixedTime(NOW);
  // 휴대폰처럼 공유를 지원하게 한다. 데스크톱 Chromium 에는 없어 '공유' 버튼이 숨는다.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: () => Promise.resolve(),
    });
  });
  // 알림과 영수증·음성 입력을 켠 서버처럼 답한다. 외부 서비스는 부르지 않는다.
  await page.route(/\/api\/rooms\/[\w-]+$/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const push = { enabled: true, public_key: `B${'A'.repeat(86)}` };
    return route.fulfill({
      response,
      json: {
        ...((await response.json()) as object),
        ocr_enabled: true,
        voice_enabled: true,
        push,
      },
    });
  });
  const button = (name: string | RegExp, scope: Page | Locator = page) =>
    scope.getByRole('button', { name, exact: typeof name === 'string' });
  const group = (name: string, scope: Page | Locator = page) => scope.getByRole('group', { name });

  await page.goto('/');
  await shoot(page, 'home', [
    page.getByRole('link', { name: /^빠른 정산/ }),
    button(/여행·모임 정산 방/),
    [page.getByRole('textbox', { name: '초대 링크' }), button('들어가기')],
    button('로그인'),
    button('홈 화면에 앱처럼 추가하기'),
  ]);

  await button('로그인').click();
  const sign = signSheet(page);
  await button('새 계정', sign).click();
  // 쓸 수 없는 글자를 적으면 바로 알리는 모습을 보인다.
  await sign.getByLabel('아이디').fill('ji_young');
  await shoot(page, 'sign-up', [
    [sign.getByRole('heading', { name: '새 계정' }), group('로그인 방법', sign)],
    [sign.getByLabel('아이디'), sign.getByRole('status').filter({ hasText: '밑줄(_)' })],
    [sign.getByLabel('비밀번호', { exact: true }), sign.getByText(/^8자 이상으로 정해 주세요/)],
    button('새 계정 만들기', sign),
  ]);
  await sign.getByLabel('아이디').fill('jiyoung');
  await sign.getByLabel('비밀번호', { exact: true }).fill('correct-horse-9');
  await sign.getByLabel('비밀번호 확인', { exact: true }).fill('correct-horse-9');
  await button('새 계정 만들기', sign).click();
  const code = page.getByRole('region', { name: '복구 코드' });
  await code.getByRole('checkbox', { name: '보관했어요' }).check();
  await button('완료', code).click();
  await sheetsSettled(page);

  // 보관함에 보일 방 두 개.
  for (const title of ['제주 여행', '회사 워크숍']) {
    await page.goto('/');
    await button(/여행·모임 정산 방/).click();
    await page.getByLabel('방 이름').fill(title);
    await page.getByLabel('참여자 닉네임').fill('지영, 민수');
    await page.getByLabel('참여자 닉네임').press('Enter');
    await button('방 만들기').click();
    await expect(page.getByRole('tablist')).toBeVisible();
    await page.getByRole('link', { name: '홈으로' }).click();
    await button(`${title} 목록에서 지우기`).click();
    await confirmIn(page, '목록에서 지우기');
    await expect(button(`${title} 목록에서 지우기`)).toHaveCount(0);
    await sheetsSettled(page);
  }
  await page.goto('/');
  await page.reload();

  await button('내 계정 jiyoung').click();
  const menu = page.getByRole('dialog', { name: 'jiyoung' });
  await button('내 계좌 · 카카오페이', menu).click();
  const accounts = page.getByRole('dialog', { name: '내 계좌 · 카카오페이' });
  await accounts.getByLabel('은행', { exact: true }).selectOption('카카오뱅크');
  await accounts.getByLabel('계좌번호').fill(ACCOUNT_NO);
  await accounts.getByLabel('예금주').fill('김지영');
  await button('계좌 저장', accounts).click();
  await expect(accounts.getByRole('list', { name: '저장한 계좌' })).toContainText('대표 계좌');
  await close(accounts);
  await expect(menu.getByText(/동기화 완료/)).toBeVisible();
  await scrollTo(menu.getByRole('heading', { name: '내 설정' }), 76);
  await shoot(page, 'account', [
    button('내 계좌 · 카카오페이', menu),
    button('자주 쓰는 참여자 · 그룹', menu),
    button('새 방 기본 설정', menu),
    button('영수증 · 음성 입력 설정', menu),
    [button(/^지운 방 보관함/, menu), button('사용자 매뉴얼 · 도움말', menu)],
    button('복구 코드 다시 만들기', menu),
  ]);

  await button(/^지운 방 보관함/, menu).click();
  const removed = page.getByRole('dialog', { name: '지운 방 보관함' });
  await expect(button(/복구$/, removed)).toHaveCount(2);
  await shoot(page, 'removed-rooms', [
    removed.getByText(/30일간 보관돼요/),
    button(/복구$/, removed).first(),
    button(/영구 삭제$/, removed).nth(1),
    button('전체 비우기', removed),
  ]);
  await close(removed);

  await button('새 방 기본 설정', menu).click();
  const defaults = page.getByRole('dialog', { name: '새 방 기본 설정' });
  await defaults.getByLabel('내 기본 이름').fill('지영');
  await defaults.getByText('100원', { exact: true }).click();
  await scrollTo(defaults.getByLabel('내 기본 이름'), 104);
  await shoot(page, 'room-defaults', [
    defaults.getByLabel('내 기본 이름'),
    [
      defaults.getByText('금액 맞춤 단위', { exact: true }),
      defaults.getByText('올림', { exact: true }),
      defaults.getByText('1000원', { exact: true }),
    ],
    defaults.getByRole('switch', { name: /송금 횟수 줄이기/ }),
    defaults.getByRole('switch', { name: /참여자 지출 총무 승인/ }),
    [
      defaults.getByRole('heading', { name: '전달 메시지 기본값' }),
      defaults.getByRole('switch', { name: /^지출 항목 넣기/ }),
      defaults.getByText('같은 금액 묶어 보기', { exact: true }),
    ],
  ]);
  await close(defaults);
  await close(menu);
  await sheetsSettled(page);

  // 빠른 정산: 인원 고르기 → 지출 입력 → 결과 공유.
  await page.getByRole('link', { name: /^빠른 정산/ }).click();
  await shoot(page, 'quick-start', [
    [button('인원 줄이기'), button('인원 늘리기')],
    button('바로 시작'),
    button('이름 넣고 시작'),
  ]);
  await button('바로 시작').click();
  for (const name of ['친구 1', '친구 2', '친구 3']) await button(`${name} 빼기`).click();
  for (const name of ['민수', '수진', '현우']) {
    await page.getByRole('textbox', { name: '사람 추가' }).fill(name);
    await button('추가').click();
  }
  const spend = async (title: string, amount: string): Promise<void> => {
    await page.getByRole('textbox', { name: '내용' }).fill(title);
    await page.getByRole('textbox', { name: '금액' }).fill(amount);
    await button('지출 추가').click();
    await expect(button(new RegExp(`${title} 수정$`))).toBeVisible();
  };
  await spend('저녁 식사', '90000');
  await scrollTo(page.getByRole('textbox', { name: '차수' }), 40);
  await shoot(page, 'quick-expense', [
    ['차수', '내용', '금액'].map((name) => page.getByRole('textbox', { name })),
    button('분할 결제'),
    ['지영', '민수', '수진', '현우'].map((name) => button(name, group('함께한 사람'))),
    [button('균등'), button('직접 지정')],
    page.getByRole('heading', { name: '계산 방식' }),
  ]);
  await spend('카페', '15000');
  await scrollTo(button('QR 보여주기'), 40);
  await shoot(page, 'quick-share', [
    button('QR 보여주기'),
    button('단톡방 메시지 만들기'),
    button('표(이미지) 공유'),
    page.getByRole('checkbox', { name: /^내 대표 계좌 함께 넣기/ }).locator('..'),
    button('공유 방으로 저장'),
  ]);

  // 방 만들기.
  await page.goto('/');
  await button(/여행·모임 정산 방/).click();
  await page.getByLabel('방 이름').fill(ROOM);
  await page.getByLabel('참여자 닉네임').fill('민수, 수진, 현우');
  await page.getByLabel('참여자 닉네임').press('Enter');
  await shoot(page, 'create-room', [
    [page.getByLabel('참여자 닉네임'), button('추가')],
    group('자주 쓰는 참여자'),
    page.getByRole('checkbox', { name: /^내 대표 계좌 함께 넣기/ }).locator('..'),
    button('방 만들기'),
  ]);
  await page.getByRole('checkbox', { name: /^내 대표 계좌 함께 넣기/ }).uncheck();
  await button('방 만들기').click();
  await expect(page.getByRole('tablist')).toBeVisible();

  await expect(page.getByRole('heading', { name: '방이 만들어졌어요' })).toBeVisible();
  await shoot(page, 'invite', [
    button('초대 링크 복사'),
    button('초대 링크 공유'),
    button('총무 링크 복사 (백업용)'),
    button('확인했어요'),
  ]);
  await button('확인했어요').click();
  await button('지출 추가').click();
  const expense = page.getByRole('dialog', { name: '지출 추가' });
  await expense.getByRole('textbox', { name: '금액' }).fill('120000');
  await expense.getByRole('textbox', { name: '내용' }).fill('흑돼지 저녁');
  await shoot(page, 'add-expense', [
    [button('영수증 촬영', expense), button('사진 선택', expense)],
    button('말로 적기', expense),
    button('분할 결제', expense),
    ['지영', '민수', '수진', '현우'].map((name) => button(name, group('함께한 사람', expense))),
    button('외화 · 인분 · 환불 · 날짜 더 보기', expense),
  ]);
  await button('추가하기', expense).click();
  await expect(expense).toBeHidden();
  await sheetsSettled(page);
  await button('지출 추가').click();
  await expense.getByRole('textbox', { name: '금액' }).fill('30000');
  await expense.getByRole('textbox', { name: '내용' }).fill('공항 택시');
  await button('민수', group('결제한 사람', expense)).click();
  await button('추가하기', expense).click();
  await expect(expense).toBeHidden();
  await sheetsSettled(page);

  await openTab(page, '정산 현황');
  await shoot(page, 'settlement', [
    [group('내 정산 요약'), page.getByText('내 분담', { exact: true })],
    page.getByText('항목별 산출 근거', { exact: true }),
    page.getByRole('heading', { name: '이렇게 보내세요' }),
    page.getByRole('tab', { name: '정산 현황' }),
  ]);
  // 총무가 받을 때. 계좌가 없으면 이 시트에서 바로 등록한다.
  await button('민수 → 지영 받기 · QR').click();
  const receive = page.getByRole('dialog', { name: '민수 → 지영' });
  await shoot(page, 'receive', [
    [receive.getByRole('heading', { name: '민수 → 지영' }), receive.getByText('7,500원')],
    button('금액 복사', receive),
    button('내 계좌 등록하기', receive),
    button('받았어요', receive),
  ]);
  await button('내 계좌 등록하기', receive).click();
  const register = page.getByRole('dialog', { name: '내 계좌 등록' });
  await register.getByLabel('은행', { exact: true }).selectOption('카카오뱅크');
  await register.getByLabel('계좌번호').fill(ACCOUNT_NO);
  await register.getByLabel('예금주').fill('김지영');
  await button('계좌 저장', register).click();
  await expect(register).toBeHidden();
  await expect(receive).toContainText(ACCOUNT_NO);
  await close(receive);
  await sheetsSettled(page);

  // 참여자가 보낼 때. 다른 휴대폰에서 초대 링크로 들어온다.
  const roomId = /room\/([\w-]+)/.exec(page.url())?.[1] ?? '';
  const inviteKey = (await storedRoom(page, roomId))?.inviteKey ?? '';
  const [guestContext, guest] = await newPhone(browser);
  await guest.clock.setFixedTime(NOW);
  // 등록일은 서버 시계라 찍는 날마다 달라진다. 등록한 지 오래된 계좌의 평소 화면을 보인다.
  await guest.route('**/transfer-sheet', async (route) => {
    const response = await route.fetch();
    const sheet = (await response.json()) as { accounts: { account_updated_at: number }[] };
    const accounts = sheet.accounts.map((account) => ({ ...account, account_updated_at: 0 }));
    return route.fulfill({ response, json: { ...sheet, accounts } });
  });
  await guest.goto(inviteLink({ roomId, inviteKey, hostKey: '' }));
  await guest
    .getByRole('dialog', { name: '내 이름을 골라 주세요' })
    .getByText('민수', { exact: true })
    .click();
  await openTab(guest, '정산 현황');
  await button('민수 → 지영 송금하기', guest).click();
  const transfer = guest.getByRole('dialog', { name: '민수 → 지영' });
  await expect(transfer.getByRole('link', { name: '토스로 송금' })).toBeVisible();
  await shoot(guest, 'transfer', [
    [transfer.getByRole('heading', { name: '민수 → 지영' }), transfer.getByText('7,500원')],
    [transfer.getByRole('link', { name: '토스로 송금' }), button('금액 복사', transfer)],
    button('송금했어요', transfer),
  ]);
  await guestContext.close();
  await button('회비 · 미리 보낸 돈 적기').click();
  const record = page.getByRole('dialog', { name: '회비 · 미리 보낸 돈' });
  await shoot(page, 'prepaid', [
    button('모아둔 회비', record),
    button('미리 보낸 돈', record),
    record.getByRole('textbox', { name: '한 사람이 낸 금액' }),
    ['지영', '민수', '수진', '현우'].map((name) => button(name, record)),
    button('기록하기', record),
  ]);
  await close(record);
  await sheetsSettled(page);
  await page.getByRole('switch', { name: /^계좌번호 · 카카오페이 링크 넣기/ }).click();
  await button('단톡방 메시지 만들기').click();
  const message = page.getByRole('dialog', { name: '단톡방 메시지' });
  const text = message.getByRole('textbox', { name: '보낼 메시지' });
  await settled(page);
  await shoot(page, 'share-result', [
    await paragraph(text, '보낼 돈'),
    await paragraph(text, '입금 안내'),
    await paragraph(text, '지출 내역'),
    button('복사', message),
  ]);
  await close(message);
  await sheetsSettled(page);
  const settings = await openSettings(page);
  // 1원 단위에서는 맞춤 방식을 고를 수 없는 모습을 보인다. 저장하지는 않는다.
  await group('금액 맞춤 단위', settings).getByRole('button', { name: '1원', exact: true }).click();
  await expect(group('금액 맞춤 방식', settings).getByRole('button').first()).toBeDisabled();
  // 누르면서 내려간 화면을 맨 위로 되돌린다.
  await scrollTo(button('내 이름 바꾸기', settings), 844);
  await shoot(page, 'room-settings', [
    [group('금액 맞춤 단위', settings), group('금액 맞춤 방식', settings)],
    settings.getByRole('switch', { name: /^참여자 지출 총무 승인/ }),
    settings.getByRole('switch', { name: /^이 기기로 알림 받기/ }),
  ]);
  await scrollTo(settings.getByRole('heading', { name: '링크', exact: true }), 104);
  await shoot(page, 'room-links', [
    [button('초대 링크 복사', settings), button('초대 링크 공유', settings)],
    button('총무 링크 복사 (백업용)', settings),
    button('초대 링크 새로 만들기', settings),
    button('총무 링크 새로 만들기', settings),
  ]);
  await close(settings);

  writeFileSync(`${OUT}/targets.json`, `${JSON.stringify(boxes, null, 2)}\n`);
});
