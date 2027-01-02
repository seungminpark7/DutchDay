import { expect } from '@playwright/test';
import type { Browser, BrowserContext, Locator, Page } from '@playwright/test';
import jsQR from 'jsqr';

import { CLIENT_VERSION } from '../src/lib/api';
import { createToken } from '../src/lib/ids';

/** 화면을 거치지 않는 요청에 붙인다. 없으면 426 이다. */
export const VERSION_HEADER = { 'X-Client-Version': String(CLIENT_VERSION) };

/** 숫자를 모두 0 으로 쓴 가짜 계좌(AGENTS.md §3). */
export const FAKE_ACCOUNT = '000-0000-0000-00';
/** 복구 코드의 마지막 묶음을 적는 칸. */
export const RECOVERY_TAIL = '저장한 코드의 마지막 6글자';
export const PAY_LINK = 'https://qr.kakaopay.com/TestLink0000';

/**
 * 복사한 글을 테스트에서 읽을 수 있게 한다. Chromium 은 실제 클립보드에 권한을 준다.
 * WebKit·Firefox 는 clipboard-read/write 권한을 받지 않으므로 페이지 안의 가짜 클립보드로 바꾼다.
 * 그래서 두 엔진의 실제 클립보드 동작은 이 테스트가 확인하지 않는다(실기기 항목).
 * 페이지를 열기 전에 불러야 한다.
 */
export async function allowClipboard(context: BrowserContext, browserName: string): Promise<void> {
  if (browserName === 'chromium') {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    return;
  }
  await context.addInitScript(() => {
    // WebKit 은 supertoss:// 같은 주소를 누르면 같은 문서에 이 스크립트를 다시 돌려 글이 지워진다.
    const marked = window as Window & { clipboardMocked?: boolean };
    if (marked.clipboardMocked) return;
    marked.clipboardMocked = true;
    let text = '';
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: (next: string) => {
          text = next;
          return Promise.resolve();
        },
        readText: () => Promise.resolve(text),
      },
    });
    // 다른 앱을 열기 직전의 복사(copyNow)는 execCommand 를 먼저 쓴다.
    document.execCommand = (command: string) => {
      const area = document.activeElement;
      if (command !== 'copy' || !(area instanceof HTMLTextAreaElement)) return false;
      text = area.value;
      return true;
    };
  });
}

export const FAKE_PUSH_ENDPOINT = 'https://push.example.com/send/e2e-device';

/**
 * 엔진마다 푸시 지원이 달라(그리고 시험에서는 푸시 서비스에 붙을 수 없어) 같은 가짜로 바꾼다.
 * 구독은 실제 브라우저처럼 새로고침해도 남는다.
 */
export const fakeBrowserPush = (page: Page, answer: NotificationPermission) =>
  page.addInitScript(
    ({ answer, endpoint }) => {
      const KEY = 'e2e-push';
      const read = () => JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, string>;
      const write = (patch: Record<string, string>) =>
        localStorage.setItem(KEY, JSON.stringify({ ...read(), ...patch }));
      const subscription = () => ({
        endpoint,
        options: { applicationServerKey: null },
        getKey: (name: string) => new ArrayBuffer(name === 'auth' ? 16 : 65),
        unsubscribe: () => {
          write({ subscribed: '' });
          return Promise.resolve(true);
        },
      });
      const registration = {
        pushManager: {
          getSubscription: () => Promise.resolve(read().subscribed ? subscription() : null),
          subscribe: () => {
            write({ subscribed: '1' });
            return Promise.resolve(subscription());
          },
        },
      };
      const define = (target: object, name: string, value: unknown) =>
        Object.defineProperty(target, name, { configurable: true, value });
      define(window, 'PushManager', class {});
      define(
        window,
        'Notification',
        class {
          static get permission() {
            return read().permission ?? 'default';
          }
          static requestPermission() {
            write({ permission: answer });
            return Promise.resolve(answer);
          }
        },
      );
      define(navigator.serviceWorker, 'getRegistration', () => Promise.resolve(registration));
      define(navigator.serviceWorker, 'ready', Promise.resolve(registration));
    },
    { answer, endpoint: FAKE_PUSH_ENDPOINT },
  );

export const copied = (page: Page): Promise<string> =>
  page.evaluate(() => navigator.clipboard.readText());

/** 메시지 만들기 버튼으로 시트를 열어 그대로 복사하고 닫는다. 복사한 글을 돌려준다. */
export async function copyMessage(page: Page, opener: Locator): Promise<string> {
  await opener.click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('button', { name: '복사', exact: true }).click();
  await expect(sheet.getByText('복사했어요.')).toBeVisible();
  const text = await copied(page);
  await sheet.getByRole('button', { name: '닫기', exact: true }).click();
  await expect(sheet).toBeHidden();
  await sheetsSettled(page);
  return text;
}

/** 로그인하지 않은 사람의 계정 시트. 제목은 고른 탭('로그인' / '새 계정')을 따라 바뀐다. */
export const signSheet = (page: Page): Locator =>
  page.getByRole('dialog', { name: /^(로그인|새 계정)$/ });

/** 막 받은 복구 코드의 마지막 묶음을 적어 확인하고 코드를 돌려준다. */
export async function confirmRecoveryCode(scope: Page | Locator): Promise<string> {
  const panel = scope.getByRole('region', { name: '복구 코드' });
  const code = (await panel.getByText(/^[0-9A-Z]{5}(-[0-9A-Z]{5,6}){4}$/).textContent()) ?? '';
  await panel.getByLabel(RECOVERY_TAIL).fill(code.split('-').at(-1) ?? '');
  await panel.getByRole('button', { name: '완료' }).click();
  return code;
}

export interface Room {
  readonly roomId: string;
  readonly inviteKey: string;
  readonly hostKey: string;
}

export const inviteLink = ({ roomId, inviteKey }: Room): string =>
  `/#/room/${roomId}?key=${inviteKey}`;

export const storageDump = (page: Page): Promise<string> =>
  page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));

export const storedRoom = (page: Page, roomId: string) =>
  page.evaluate((id) => {
    const list = JSON.parse(localStorage.getItem('dutchday:rooms:v1') ?? '[]') as {
      roomId: string;
      inviteKey?: string;
      hostKey?: string;
    }[];
    return list.find((room) => room.roomId === id);
  }, roomId);

/**
 * 시트를 닫으면 history 를 한 칸 되돌린다. 끝나기 전에 다음 주소를 열면 그 이동이 끊기므로(ERR_ABORTED)
 * 다른 주소를 열기 전에 기다린다. 시트를 연 채로 새로고침할 때는 열린 시트 수를 준다. 시트의 엔트리를 쌓는
 * 순간에 새로고침이 겹치면 Chromium 이 지금 위치를 한 칸 앞으로 알아 이전 화면까지 되돌아간다.
 */
export const sheetsSettled = (page: Page, open = 0): Promise<void> =>
  expect
    .poll(() =>
      page.evaluate(() => (history.state as { dutchdaySheet?: number } | null)?.dutchdaySheet ?? 0),
    )
    .toBe(open);

/**
 * 홈의 2필드(방 이름, 닉네임) 폼으로 방을 만든다. 첫 닉네임이 총무다.
 * withoutAccount 는 저장해 둔 대표 계좌를 넣는 체크를 끈다.
 */
export async function createRoom(
  page: Page,
  names = ['지영', '민수', '수진'],
  { withoutAccount = false } = {},
): Promise<Room> {
  // 시트를 막 닫았으면 history 를 되돌리는 중이라 이동이 끊길 수 있다(ERR_ABORTED). 그때는 다시 연다.
  await expect(async () => {
    await page.goto('/');
  }).toPass();
  await page.getByRole('button', { name: /여행·모임 정산 방/ }).click();
  await page.getByLabel('방 이름').fill('제주 여행');
  for (const name of names) {
    await page.getByLabel('참여자 닉네임').fill(name);
    await page.getByLabel('참여자 닉네임').press('Enter');
  }
  if (withoutAccount) {
    await page.getByRole('checkbox', { name: /^내 대표 계좌 함께 넣기/ }).uncheck();
  }
  await page.getByRole('button', { name: '방 만들기' }).click();
  await expect(page.getByRole('tablist')).toBeVisible();
  const roomId = /room\/([A-Za-z0-9_-]+)/.exec(page.url())?.[1] ?? '';
  const stored = await storedRoom(page, roomId);
  expect(stored?.hostKey).toBeTruthy();
  return { roomId, inviteKey: stored?.inviteKey ?? '', hostKey: stored?.hostKey ?? '' };
}

/** 다른 사람의 휴대폰: 저장소가 분리된 새 컨텍스트. */
export async function newPhone(browser: Browser): Promise<[BrowserContext, Page]> {
  const context = await browser.newContext();
  const page = await context.newPage();
  return [context, page];
}

/** 초대 링크로 들어와 이름을 고른다. */
export async function joinRoom(page: Page, room: Room, name: string): Promise<void> {
  await page.goto(inviteLink(room));
  await page.getByRole('dialog', { name: '내 이름을 골라 주세요' }).getByText(name).click();
  await expect(page.getByRole('tablist')).toBeVisible();
  await sheetsSettled(page);
}

export async function addExpense(page: Page, amount: string, title: string): Promise<void> {
  await page.getByRole('button', { name: '지출 추가' }).click();
  const sheet = page.getByRole('dialog', { name: '지출 추가' });
  await sheet.getByRole('textbox', { name: '금액' }).fill(amount);
  await sheet.getByRole('textbox', { name: '내용' }).fill(title);
  await sheet.getByRole('button', { name: '추가하기' }).click();
  await expect(sheet).toBeHidden();
}

export const expenseRow = (page: Page, title: string) =>
  page.getByRole('tabpanel').getByRole('button', { name: new RegExp(title) });

export const openTab = (page: Page, name: '지출 내역' | '정산 현황') =>
  page.getByRole('tab', { name }).click();

/** 첫 멤버(총무)의 계좌와 카카오페이 링크를 화면을 거치지 않고 등록한다. */
export async function registerHostAccount(
  page: Page,
  room: Room,
  { withBank = true } = {},
): Promise<void> {
  const headers = { ...VERSION_HEADER, 'X-Host-Key': room.hostKey };
  const view = (await (
    await page.request.get(`/api/rooms/${room.roomId}`, { headers })
  ).json()) as { members: { member_id: string; version: number }[] };
  const [host] = view.members;
  if (!host) throw new Error('host');
  const reply = await page.request.patch(`/api/rooms/${room.roomId}/members/${host.member_id}`, {
    headers: { ...headers, 'X-Op-Id': createToken(), 'X-Base-Version': String(host.version) },
    data: {
      ...(withBank && {
        bank: { bank_name: '국민', account_no: FAKE_ACCOUNT, account_holder: '김지영' },
      }),
      kakaopay_link: PAY_LINK,
    },
  });
  expect(reply.status()).toBe(200);
}

/**
 * 앱 안의 확인 물음에 답한다. 브라우저 확인 창(window.confirm)은 쓰지 않으며, 처리기를 두지 않아
 * 다시 생기면 Playwright 가 취소로 닫아 테스트가 실패한다.
 */
export const confirmIn = (scope: Page | Locator, label: string): Promise<void> =>
  scope
    .getByRole('alertdialog', { name: '확인' })
    .getByRole('button', { name: label, exact: true })
    .click();

/** 정산 현황 맨 아래에서 확정하고, 보고 있던 탭으로 돌아온다. */
export async function lockRoom(page: Page): Promise<void> {
  const before = await page.getByRole('tab', { selected: true }).textContent();
  await openTab(page, '정산 현황');
  const panel = page.getByRole('tabpanel');
  await panel.getByRole('button', { name: '정산 확정하기' }).click();
  await confirmIn(panel, '확정하기');
  await expect(panel.getByRole('button', { name: '확정 풀기' })).toBeVisible();
  if (before?.includes('지출 내역')) await openTab(page, '지출 내역');
}

/** CSP 가 막은 것과 잡히지 않은 오류를 모은다. */
export function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.text().includes('Content Security Policy')) errors.push(message.text());
  });
  return errors;
}

export async function openSettings(page: Page) {
  await page.getByRole('button', { name: '설정', exact: true }).click();
  return page.getByRole('dialog', { name: '설정' });
}

/** 방 설정에서 참여자의 '관리'를 눌러 펼치고 그 행을 돌려준다. */
export async function manageMember(settings: Locator, name: string): Promise<Locator> {
  const row = settings.getByRole('listitem', { name, exact: true });
  await row.getByRole('button', { name: `${name} 관리`, exact: true }).click();
  return row;
}

/** 다른 앱에 다녀온 것처럼 화면 복귀 이벤트를 낸다. */
export const comeBack = (page: Page): Promise<void> =>
  page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });

/** 빠른 정산의 첫 화면(인원 고르기)을 지나 나 혼자 있는 입력 화면을 연다. */
export async function openQuick(page: Page): Promise<void> {
  if (!page.url().endsWith('/#/quick')) await page.goto('/#/quick');
  const less = page.getByRole('button', { name: '인원 줄이기' });
  await less.click();
  await less.click();
  await page.getByRole('button', { name: '바로 시작' }).click();
  await page.getByRole('button', { name: '친구 1 빼기' }).click();
}

/** 이보다 좁으면 손가락으로 누르는 화면으로 본다. */
const MOBILE_MAX_WIDTH = 700;

/** 지금 화면(시트가 열려 있으면 시트)의 가로 넘침과 작은 터치 영역. */
export async function expectCleanLayout(page: Page, screen: string): Promise<void> {
  const found = await page.evaluate((mobileMaxWidth) => {
    const root = document.querySelector('[role=dialog]') ?? document.body;
    const overflow: string[] = [];
    const small: string[] = [];
    const width = document.documentElement.clientWidth;
    for (const element of [
      document.documentElement,
      ...root.querySelectorAll('.overflow-y-auto'),
    ]) {
      if (element.scrollWidth > element.clientWidth) {
        overflow.push(`${element.tagName} ${element.scrollWidth}>${element.clientWidth}`);
      }
    }
    for (const element of root.querySelectorAll('*')) {
      // 옆으로 넘기는 줄의 안쪽은 화면 밖에 있어도 된다. 그 줄 자체는 넘치면 안 된다.
      if (element.parentElement?.closest('.overflow-x-auto')) continue;
      const box = element.getBoundingClientRect();
      if (box.width > 0 && (box.right > width + 1 || box.left < -1)) {
        overflow.push(`${element.tagName} "${element.textContent?.trim().slice(0, 30) ?? ''}"`);
      }
    }
    const controls =
      'button, a[href], input:not([type=hidden]), select, textarea, summary, [role=tab], [role=switch]';
    for (const element of window.innerWidth < mobileMaxWidth
      ? root.querySelectorAll<HTMLInputElement>(controls)
      : []) {
      // 체크박스는 감싼 label 전체가 눌린다.
      const target = element.type === 'checkbox' ? (element.closest('label') ?? element) : element;
      const box = target.getBoundingClientRect();
      if (box.width === 0 && box.height === 0) continue;
      // 소수점 배율에서 43.99 로 재는 엔진이 있다.
      if (box.width < 43.5 || box.height < 43.5) {
        const name = element.getAttribute('aria-label') ?? element.textContent?.trim() ?? '';
        small.push(`${element.tagName} "${name.slice(0, 30)}" ${box.width}x${box.height}`);
      }
    }
    return { overflow: overflow.slice(0, 10), small };
  }, MOBILE_MAX_WIDTH);
  expect.soft(found.overflow, `${screen}: 가로 넘침`).toEqual([]);
  expect.soft(found.small, `${screen}: 44px 미만 터치 영역`).toEqual([]);
}

/** 영수증·말로 적기 버튼 아래의 접힌 안내를 펼친다. */
export const openGuide = (scope: Page | Locator): Promise<void> =>
  scope.getByRole('button', { name: /결제내역 캡처.*안내$/ }).click();

/** 영수증 인식과 말로 적기를 켠 서버처럼 답하게 한다. */
export const quickStatus = (page: Page, requiresCode: boolean) =>
  page.route('**/api/ocr/status', (route) =>
    route.fulfill({
      json: { ocr_enabled: true, voice_enabled: true, ocr_requires_code: requiresCode },
    }),
  );
export const roomStatus = (page: Page) =>
  page.route(/\/api\/rooms\/[\w-]+$/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const json = { ...((await response.json()) as object), ocr_enabled: true, voice_enabled: true };
    return route.fulfill({ response, json });
  });

/**
 * 시트의 토글마다 글자가 자기 버튼 안에 있고 다음 토글과 8px 넘게 떨어져 있는지 실제 좌표로 잰다.
 * 시트가 넘칠 때 flex 항목이 눌리면 글자만 버튼 밖으로 나와 다음 제목에 겹친다.
 */
export async function expectSwitchesApart(dialog: Locator): Promise<void> {
  // 시트가 올라오는 중에 재면 WebKit 은 요소마다 다른 시점의 좌표를 줄 때가 있다.
  await dialog.evaluate((element) =>
    Promise.allSettled(
      element.getAnimations({ subtree: true }).map((animation) => animation.finished),
    ),
  );
  const problems = await dialog.getByRole('switch').evaluateAll((switches) => {
    const boxes = switches.map((node) => {
      const own = node.getBoundingClientRect();
      const text = node.querySelector('span')?.getBoundingClientRect() ?? own;
      return { name: node.textContent?.slice(0, 20) ?? '', own, text };
    });
    return boxes.flatMap(({ name, own, text }, index) => {
      const next = boxes[index + 1];
      return [
        ...(text.top < own.top - 0.5 || text.bottom > own.bottom + 0.5 ? [`넘침 ${name}`] : []),
        ...(next && next.text.top - text.bottom < 8 ? [`겹침 ${name} / ${next.name}`] : []),
      ];
    });
  });
  expect(problems).toEqual([]);
}

/** 화면의 QR 을 그림으로 옮겨 실제 판독기로 읽는다. */
export async function scanQr(code: Locator): Promise<string | undefined> {
  // 강제 다크모드가 색을 바꾸지 못하게 SVG 가 아닌 PNG 여야 한다.
  await expect(code).toHaveAttribute('src', /^data:image\/png;base64,/);
  const image = await code.evaluate(async (element) => {
    const picture = element as HTMLImageElement;
    await picture.decode();
    const size = picture.naturalWidth;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('canvas');
    context.drawImage(picture, 0, 0);
    return { size, data: Array.from(context.getImageData(0, 0, size, size).data) };
  });
  return jsQR(new Uint8ClampedArray(image.data), image.size, image.size)?.data;
}
