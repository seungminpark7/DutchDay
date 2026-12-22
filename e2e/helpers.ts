import { expect } from '@playwright/test';
import type { Browser, BrowserContext, Page } from '@playwright/test';

import { CLIENT_VERSION } from '../src/lib/api';

/** 화면을 거치지 않는 요청에 붙인다. 없으면 426 이다. */
export const VERSION_HEADER = { 'X-Client-Version': String(CLIENT_VERSION) };

/** 숫자를 모두 0 으로 쓴 가짜 계좌(AGENTS.md §3). */
export const FAKE_ACCOUNT = '000-0000-0000-00';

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

/** 홈의 2필드(방 이름, 닉네임) 폼으로 방을 만든다. 첫 닉네임이 총무다. */
export async function createRoom(page: Page, names = ['지영', '민수', '수진']): Promise<Room> {
  await page.goto('/');
  await page.getByRole('button', { name: /여러 날 함께 기록/ }).click();
  await page.getByLabel('방 이름').fill('제주 여행');
  for (const name of names) {
    await page.getByLabel('참여자 닉네임').fill(name);
    await page.getByLabel('참여자 닉네임').press('Enter');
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
  page.on('dialog', (dialog) => void dialog.accept());
  return [context, page];
}

/** 초대 링크로 들어와 이름을 고른다. */
export async function joinRoom(page: Page, room: Room, name: string): Promise<void> {
  await page.goto(inviteLink(room));
  await page.getByRole('dialog', { name: '내 이름을 골라 주세요' }).getByText(name).click();
  await expect(page.getByRole('tablist')).toBeVisible();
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

export async function openSettings(page: Page) {
  await page.getByRole('button', { name: '설정' }).click();
  return page.getByRole('dialog', { name: '설정' });
}

/** 다른 앱에 다녀온 것처럼 화면 복귀 이벤트를 낸다. */
export const comeBack = (page: Page): Promise<void> =>
  page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
