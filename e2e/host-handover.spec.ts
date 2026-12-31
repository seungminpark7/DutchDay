/** 총무 넘기기: 기존 총무, 새 총무, 다른 참여자가 저마다의 휴대폰(390px)으로 동시에 쓰는 흐름. */
import { expect, test } from '@playwright/test';
import type { Browser, Page } from '@playwright/test';
import { createToken } from '../src/lib/ids';
import {
  addExpense,
  allowClipboard,
  comeBack,
  confirmIn,
  copied,
  createRoom,
  expectCleanLayout,
  expenseRow,
  joinRoom,
  lockRoom,
  manageMember,
  openSettings,
  openTab,
  sheetsSettled,
  storageDump,
  storedRoom,
  VERSION_HEADER,
  watchErrors,
} from './helpers';
import type { Room } from './helpers';

/** 저장소가 분리된 390px 휴대폰. */
async function phone(browser: Browser, browserName: string) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await allowClipboard(context, browserName);
  const page = await context.newPage();
  return { context, page, errors: watchErrors(page) };
}

const card = (page: Page) => page.getByRole('button', { name: '새 총무 링크 복사' });

async function handOver(page: Page, name: string): Promise<void> {
  const settings = await openSettings(page);
  const row = await manageMember(settings, name);
  await row.getByRole('button', { name: '총무 넘기기' }).click();
  await confirmIn(row, '넘기기');
  await expect(settings).toBeHidden();
  await expect(card(page)).toBeVisible();
  await sheetsSettled(page);
}

/** 화면을 거치지 않고 총무만 되는 요청을 보낸 결과. */
async function hostOnly(page: Page, room: Room, hostKey: string): Promise<number[]> {
  const url = `/api/rooms/${room.roomId}`;
  const options = (data: object) => ({
    headers: {
      ...VERSION_HEADER,
      'X-Invite-Key': room.inviteKey,
      'X-Host-Key': hostKey,
      'X-Op-Id': createToken(),
      'X-Base-Version': '1',
      'X-Base-Revision': '1',
    },
    data,
  });
  const replies = [
    await page.request.patch(url, options({ title: '몰래 바꾼 이름' })),
    await page.request.post(`${url}/lock`, options({})),
    await page.request.post(`${url}/reissue-keys`, options({ new_host_key: createToken() })),
    await page.request.delete(url, options({})),
  ];
  return replies.map((reply) => reply.status());
}

test('총무를 넘기고 전달하면 옛 총무는 참여자가 되고, 새 총무가 승인하고 확정한다', async ({
  browser,
  browserName,
}) => {
  const old = await phone(browser, browserName);
  const next = await phone(browser, browserName);
  const guest = await phone(browser, browserName);
  const room = await createRoom(old.page);
  let settings = await openSettings(old.page);
  await settings.getByRole('switch', { name: /참여자 지출 총무 승인/ }).click();
  await settings.getByRole('button', { name: '방 설정 저장' }).click();
  await expect(settings.getByText('저장했어요.')).toBeVisible();
  await settings.getByRole('button', { name: '닫기', exact: true }).click();
  await sheetsSettled(old.page);
  await joinRoom(guest.page, room, '수진');
  await addExpense(guest.page, '30000', '저녁');

  await handOver(old.page, '민수');
  await expectCleanLayout(old.page, '새 총무 링크 전달');
  // 새로고침하거나 홈에 다녀와도 카드가 남는다. 새 키는 최근 방 목록에 들어가지 않는다.
  await old.page.reload();
  await expect(card(old.page)).toBeVisible();
  expect((await storedRoom(old.page, room.roomId))?.hostKey).toBeUndefined();
  await old.page.goto('/');
  const listed = old.page.getByRole('link', { name: /제주 여행/ });
  await expect(listed.getByText('총무', { exact: true })).toBeVisible();
  await listed.click();
  await card(old.page).click();
  await expect(old.page.getByText('복사했어요.')).toBeVisible();
  const link = await copied(old.page);
  const hostKey = new URLSearchParams(link.split('?')[1]).get('host') ?? '';
  expect(hostKey).not.toBe('');
  expect(hostKey).not.toBe(room.hostKey);

  // 새 총무가 자기 휴대폰에서 링크를 연다.
  await next.page.goto(link);
  await expect(next.page.getByRole('tablist')).toBeVisible();
  await expect(card(next.page)).toHaveCount(0);

  await old.page.getByRole('button', { name: '전달했어요' }).click();
  await expect(card(old.page)).toHaveCount(0);
  await expect(old.page.getByRole('tablist')).toBeVisible();
  const dump = await storageDump(old.page);
  expect(dump).not.toContain(hostKey);
  expect(dump).not.toContain(room.hostKey);

  // 옛 총무: 참여자 화면이고, 옛 키로 직접 보내도 막힌다.
  await expect(expenseRow(old.page, '저녁')).toBeVisible();
  await expect(old.page.getByRole('button', { name: /^승인:/ })).toHaveCount(0);
  settings = await openSettings(old.page);
  for (const name of [
    '방 설정 저장',
    '총무 링크 새로 만들기',
    '초대 링크 새로 만들기',
    '방 즉시 삭제',
    '민수 관리',
  ]) {
    await expect(settings.getByRole('button', { name })).toHaveCount(0);
  }
  const row = (name: string) => settings.getByRole('listitem', { name, exact: true });
  await expect(row('지영').getByText('나', { exact: true })).toBeVisible();
  await expect(row('민수').getByText('총무', { exact: true })).toBeVisible();
  await settings.getByRole('button', { name: '닫기', exact: true }).click();
  await sheetsSettled(old.page);
  await openTab(old.page, '정산 현황');
  await expect(old.page.getByRole('button', { name: '정산 확정하기' })).toHaveCount(0);
  expect(await hostOnly(old.page, room, room.hostKey)).toEqual([403, 403, 403, 403]);

  // 새 총무: 승인하고 확정한다.
  await comeBack(next.page);
  await next.page.getByRole('tabpanel').getByRole('button', { name: '승인: 저녁' }).click();
  await lockRoom(next.page);
  await next.page.goto('/');
  await expect(
    next.page.getByRole('link', { name: /제주 여행/ }).getByText('총무', { exact: true }),
  ).toBeVisible();

  await old.page.goto('/');
  await expect(old.page.getByRole('link', { name: /제주 여행/ })).toBeVisible();
  await expect(
    old.page.getByRole('link', { name: /제주 여행/ }).getByText('총무', { exact: true }),
  ).toHaveCount(0);
  for (const { context, errors } of [old, next, guest]) {
    expect(errors).toEqual([]);
    await context.close();
  }
});

test('넘기는 응답을 잃어도 다시 열면 새 총무 링크가 보이고, 전달 전에는 되돌릴 수 있다', async ({
  browser,
  browserName,
}) => {
  const { context, page, errors } = await phone(browser, browserName);
  const room = await createRoom(page);
  // 서버는 처리했지만 응답이 오지 않는다.
  await page.route(`**/api/rooms/${room.roomId}`, async (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    await route.fetch();
    return route.abort();
  });
  const settings = await openSettings(page);
  const row = await manageMember(settings, '민수');
  await row.getByRole('button', { name: '총무 넘기기' }).click();
  await confirmIn(row, '넘기기');
  await expect(settings.getByRole('alert').first()).toBeVisible();
  await page.unroute(`**/api/rooms/${room.roomId}`);
  await page.reload();
  await expect(card(page)).toBeVisible();

  const again = await openSettings(page);
  const mine = await manageMember(again, '지영');
  await mine.getByRole('button', { name: '내가 총무 맡기' }).click();
  await confirmIn(mine, '맡기');
  await expect(mine.getByText('총무', { exact: true })).toBeVisible();
  await again.getByRole('button', { name: '닫기', exact: true }).click();
  await expect(card(page)).toHaveCount(0);
  const stored = await storedRoom(page, room.roomId);
  expect(stored?.hostKey).toBeTruthy();
  expect(stored?.hostKey).not.toBe(room.hostKey);
  expect(errors).toEqual([]);
  await context.close();
});

test('총무 넘기기를 취소하면 다시 총무가 되고, 이미 받은 새 총무 링크는 막힌다', async ({
  browser,
  browserName,
}) => {
  const old = await phone(browser, browserName);
  const room = await createRoom(old.page);
  await handOver(old.page, '민수');
  await card(old.page).click();
  await expect(old.page.getByText('복사했어요.')).toBeVisible();
  const link = await copied(old.page);
  const sent = new URLSearchParams(link.split('?')[1]).get('host') ?? '';

  const cancel = old.page.getByRole('button', { name: '총무 넘기기 취소' });
  await cancel.click();
  const ask = old.page.getByRole('alertdialog');
  await expect(ask).toContainText('이미 복사한 새 총무 링크는 쓸 수 없게 돼요.');
  await expectCleanLayout(old.page, '총무 넘기기 취소 확인');
  await ask.getByRole('button', { name: '취소', exact: true }).click();
  await expect(card(old.page)).toBeVisible();
  await cancel.click();
  await ask.getByRole('button', { name: '내가 다시 총무 하기' }).click();
  await expect(old.page.getByText('총무 넘기기를 취소했어요')).toBeVisible();
  await expect(card(old.page)).toHaveCount(0);

  const stored = await storedRoom(old.page, room.roomId);
  expect(stored?.hostKey).toBeTruthy();
  expect(stored?.hostKey).not.toBe(room.hostKey);
  expect(await storageDump(old.page)).not.toContain(sent);
  expect(await hostOnly(old.page, room, sent)).toEqual([403, 403, 403, 403]);
  const settings = await openSettings(old.page);
  const mine = settings.getByRole('listitem', { name: '지영', exact: true });
  await expect(mine.getByText('총무', { exact: true })).toBeVisible();
  await expect(mine.getByText('나', { exact: true })).toBeVisible();
  expect(old.errors).toEqual([]);
  await old.context.close();
});

test('새 총무가 총무 링크를 바꾼 뒤에 취소하면 알리고 참여자 화면이 된다', async ({
  browser,
  browserName,
}) => {
  const old = await phone(browser, browserName);
  const next = await phone(browser, browserName);
  const room = await createRoom(old.page);
  await handOver(old.page, '민수');
  await card(old.page).click();
  await expect(old.page.getByText('복사했어요.')).toBeVisible();
  await next.page.goto(await copied(old.page));
  await expect(next.page.getByRole('tablist')).toBeVisible();
  const settings = await openSettings(next.page);
  await settings.getByRole('button', { name: '총무 링크 새로 만들기' }).click();
  await confirmIn(settings, '새로 만들기');
  await expect(settings.getByText('새 링크를 만들었어요.', { exact: false })).toBeVisible();

  await old.page.getByRole('button', { name: '총무 넘기기 취소' }).click();
  await old.page.getByRole('button', { name: '내가 다시 총무 하기' }).click();
  await expect(old.page.getByText('취소하지 못했어요.', { exact: false })).toBeVisible();
  await expect(card(old.page)).toHaveCount(0);
  await expect(old.page.getByRole('tablist')).toBeVisible();
  expect((await storedRoom(old.page, room.roomId))?.hostKey).toBeUndefined();
  await old.context.close();
  await next.context.close();
});
