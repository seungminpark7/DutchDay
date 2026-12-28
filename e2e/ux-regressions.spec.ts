/** Phase 4 화면 검수에서 찾아 고친 것들. 다시 생기지 않는지 본다. */
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import {
  addExpense,
  createRoom,
  expenseRow,
  inviteLink,
  newPhone,
  openQuick,
  openSettings,
  openTab,
  confirmIn,
  lockRoom,
} from './helpers';

/** 두 줄에 걸쳐 그려진 금액. */
const brokenAmounts = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const broken: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (const match of (node.textContent ?? '').matchAll(/\d{1,3}(,\d{3})+원/g)) {
        const range = document.createRange();
        range.setStart(node, match.index);
        range.setEnd(node, match.index + match[0].length);
        const tops = new Set([...range.getClientRects()].map((rect) => Math.round(rect.top)));
        if (tops.size > 1) broken.push(match[0]);
      }
    }
    return broken;
  });

/** 흔한 휴대폰 폭을 차례로 본다. 끊기는 곳은 폭에 따라 달라진다. */
async function expectWholeAmounts(page: Page): Promise<void> {
  for (const width of [320, 340, 360, 375, 390]) {
    await page.setViewportSize({ width, height: 720 });
    expect(await brokenAmounts(page), `폭 ${width}`).toEqual([]);
  }
}

test('좁은 화면에서도 금액은 숫자 중간에서 줄이 바뀌지 않는다', async ({ page }) => {
  await createRoom(page);
  await addExpense(page, '750150000', '아주 긴 이름의 저녁 모임 대관료와 음식값');
  await addExpense(page, '262950', '택시');
  await expectWholeAmounts(page);
  await openTab(page, '정산 현황');
  await page.getByText('항목별 산출 근거').click();
  const send = page.getByRole('button', { name: '민수 → 지영 받기 · QR' });
  await expect(send).toBeVisible();
  await expectWholeAmounts(page);
  await send.click();
  const sheet = page.getByRole('dialog', { name: '민수 → 지영' });
  await sheet.getByRole('button', { name: '송금했어요' }).click();
  await expectWholeAmounts(page);
});

test('빠른 정산에서 수정을 누르면 입력 칸이 화면에 들어온다', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 600 });
  await openQuick(page);
  await page.getByLabel('내 닉네임 (총무)').fill('지영');
  await page.getByLabel('사람 추가').fill('민수');
  await page.getByLabel('사람 추가').press('Enter');
  for (const title of ['저녁', '택시', '커피']) {
    await page.getByRole('textbox', { name: '내용' }).fill(title);
    await page.getByRole('textbox', { name: '금액' }).fill('10000');
    await page.getByRole('button', { name: '지출 추가' }).click();
  }
  const edit = page.getByRole('button', { name: /수정/ }).last();
  await edit.scrollIntoViewIfNeeded();
  await edit.click();
  await expect(page.getByRole('textbox', { name: '금액' })).toBeInViewport();
});

test('키 없는 화면이 열린 탭에서 초대 링크를 열면 방이 열린다', async ({ page, browser }) => {
  const room = await createRoom(page);
  const [context, guest] = await newPhone(browser);
  await guest.goto(`/#/room/${room.roomId}`);
  await expect(guest.getByRole('heading', { name: '초대 링크가 필요해요' })).toBeVisible();
  // 같은 문서에서 hash 만 바뀐다.
  await guest.goto(inviteLink(room));
  await expect(guest.getByRole('button', { name: '민수', exact: true })).toBeVisible();
  await context.close();
});

test('설정에서 한 일은 설정 시트 안에서 결과를 알려 준다', async ({ page }) => {
  await createRoom(page);
  const settings = await openSettings(page);
  await settings.getByLabel('방 이름', { exact: true }).fill('제주 2박 3일');
  await settings.getByRole('button', { name: '방 설정 저장' }).click();
  await expect(settings.getByText('저장했어요.')).toBeVisible();

  await settings.getByRole('button', { name: '초대 링크 새로 만들기' }).click();
  await confirmIn(settings, '새로 만들기');
  const done = settings.getByText('초대 링크를 다시 복사해 보내 주세요', { exact: false });
  await expect(done).toBeInViewport();
  await settings.getByRole('button', { name: '총무 링크 새로 만들기' }).click();
  await confirmIn(settings, '새로 만들기');
  await expect(
    settings.getByText('다른 사람에게는 보내지 마세요', { exact: false }),
  ).toBeInViewport();
});

test('방을 늦게 다시 읽어도 링크를 이어서 새로 만들면 내가 한 일이 충돌로 보이지 않는다', async ({
  page,
}) => {
  await createRoom(page);
  const settings = await openSettings(page);
  await page.route('**/api/rooms/*', async (route) => {
    if (route.request().method() === 'GET') await new Promise((done) => setTimeout(done, 700));
    await route.continue();
  });
  const statuses: number[] = [];
  page.on('response', (response) => {
    if (response.url().endsWith('/reissue-keys')) statuses.push(response.status());
  });
  for (const link of ['초대 링크', '총무 링크', '초대 링크']) {
    await settings.getByRole('button', { name: `${link} 새로 만들기` }).click();
    await confirmIn(settings, '새로 만들기');
    await expect(settings.getByText('새 링크를 만들었어요.', { exact: false })).toBeVisible();
  }
  await expect(settings.getByRole('button', { name: '총무 링크 새로 만들기' })).toBeEnabled();
  expect(statuses).toEqual([200, 200, 200]);
});

test('화면을 내린 채 한 일의 안내는 화면 위에 남는다', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 500 });
  await createRoom(page);
  await addExpense(page, '30000', '저녁');
  await openTab(page, '정산 현황');
  const send = page.getByRole('button', { name: '민수 → 지영 받기 · QR' });
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await send.click();
  const sheet = page.getByRole('dialog', { name: '민수 → 지영' });
  await sheet.getByRole('button', { name: '송금했어요' }).click();
  await sheet.getByRole('button', { name: '네, 보냈어요' }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole('status').filter({ hasText: '기록' })).toBeInViewport();
});

test('확정한 방의 지출 줄은 흐려지지 않는다', async ({ page }) => {
  await createRoom(page);
  await addExpense(page, '30000', '저녁');
  await lockRoom(page);
  await page.reload();
  await expect(expenseRow(page, '저녁')).toBeDisabled();
  await expect(expenseRow(page, '저녁')).toHaveCSS('opacity', '1');
});

test('방 이름 없이 만들기를 누르면 무엇을 할지 알려 준다', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /여행·모임 정산 방/ }).click();
  await page.getByRole('button', { name: '방 만들기' }).click();
  await expect(page.getByRole('alert')).toContainText('방 이름을 입력해 주세요.');
});
