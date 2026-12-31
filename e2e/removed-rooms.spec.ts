/** 새 방 안내 카드가 확인할 때까지 남는지, 지운 방을 되돌리고 보관함에서 복구·영구 삭제하는지. */
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import {
  confirmIn,
  createRoom,
  expectCleanLayout,
  expenseRow,
  openSettings,
  sheetsSettled,
  storageDump,
  storedRoom,
  VERSION_HEADER,
  watchErrors,
} from './helpers';

test.use({ viewport: { width: 390, height: 844 } });

const PASSWORD = 'e2e-password';
let sequence = 0;
const newName = (): string => `e2er${Date.now().toString(36)}${(sequence += 1)}`;

async function join(page: Page, username: string): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: '로그인', exact: true }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('button', { name: '새 계정', exact: true }).click();
  await sheet.getByLabel('아이디').fill(username);
  await sheet.getByLabel('비밀번호', { exact: true }).fill(PASSWORD);
  await sheet.getByLabel('비밀번호 확인', { exact: true }).fill(PASSWORD);
  await sheet.getByRole('button', { name: '새 계정 만들기' }).click();
  await sheet.getByRole('checkbox', { name: '보관했어요' }).check();
  await sheet.getByRole('button', { name: '완료' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole('button', { name: `내 계정 ${username}` })).toBeVisible();
  await sheetsSettled(page);
}

const roomLink = (page: Page, title = '제주 여행'): Locator =>
  page.getByRole('link', { name: title });

async function removeFromHome(page: Page, title = '제주 여행'): Promise<void> {
  await page.getByRole('button', { name: `${title} 목록에서 지우기` }).click();
  await confirmIn(page, '목록에서 지우기');
  await expect(roomLink(page, title)).toHaveCount(0);
}

/** 계정 시트를 열고 그 위에 보관함을 연다. */
async function openTrash(page: Page, account: string): Promise<Locator> {
  await page.getByRole('button', { name: account, exact: true }).click();
  await page.getByRole('button', { name: /^지운 방 보관함/ }).click();
  const trash = page.getByRole('dialog', { name: '지운 방 보관함' });
  await expect(trash).toContainText(
    '목록에서 지운 방은 30일간 보관돼요. 최대 30개이고, 넘치면 총무가 아닌 방부터 영구 삭제돼요. 서버에서 삭제·만료된 방은 복구해도 열리지 않아요.',
  );
  return trash;
}

async function closeSheets(page: Page): Promise<void> {
  for (let open = await page.getByRole('dialog').count(); open > 0; open -= 1) {
    await page
      .getByRole('dialog')
      .last()
      .getByRole('button', { name: '닫기', exact: true })
      .click();
    await expect(page.getByRole('dialog')).toHaveCount(open - 1);
  }
  await sheetsSettled(page);
}

test('로그인: 빠른 정산을 공유 방으로 저장해도 안내가 남고, 확인하면 다시 나오지 않는다', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await join(page, newName());
  await page.getByRole('link', { name: /빠른 정산/ }).click();
  await page.getByRole('button', { name: '바로 시작' }).click();
  await page.getByRole('textbox', { name: '금액', exact: true }).fill('30000');
  await page.getByRole('textbox', { name: '내용' }).fill('저녁');
  await page.getByRole('button', { name: '지출 추가' }).click();
  await expect(page.getByRole('heading', { name: '정산 결과' })).toBeVisible();
  await page.getByRole('button', { name: '공유 방으로 저장' }).click();
  await expect(expenseRow(page, '저녁')).toBeVisible();

  const title = page.getByRole('heading', { name: '방이 만들어졌어요' });
  await expect(title).toBeVisible();
  await expect(page.getByRole('button', { name: '초대 링크 복사' })).toBeVisible();
  await expect(page.getByRole('button', { name: '총무 링크 복사 (백업용)' })).toBeVisible();
  await expectCleanLayout(page, '빠른 정산에서 옮긴 방의 안내');
  // 확인하기 전에는 다시 열어도 그대로다.
  await page.reload();
  await expect(title).toBeVisible();

  await page.getByRole('button', { name: '확인했어요' }).click();
  await expect(title).toHaveCount(0);
  const synced = page.waitForResponse(
    (r) => r.url().endsWith('/api/account') && r.request().method() === 'GET',
  );
  await page.reload();
  await synced;
  await expect(expenseRow(page, '저녁')).toBeVisible();
  await expect(title).toHaveCount(0);
  expect(errors).toEqual([]);
});

for (const signedIn of [false, true]) {
  test(`${signedIn ? '로그인' : '비로그인'}: 지운 방을 되돌리고, 보관함에서 복구·영구 삭제·전체 비우기를 한다`, async ({
    page,
  }) => {
    // 방을 세 개 만들고 시트를 여러 번 연다.
    test.slow();
    const errors = watchErrors(page);
    const username = newName();
    if (signedIn) await join(page, username);
    const account = signedIn ? `내 계정 ${username}` : '로그인';
    const room = await createRoom(page);
    await page.goto('/');

    await removeFromHome(page);
    await expect(
      page.getByText(
        `목록에서 지웠어요. ${signedIn ? '내 계정' : '로그인'} > 지운 방 보관함에서 30일간 복구할 수 있어요.`,
        { exact: true },
      ),
    ).toBeVisible();
    await expectCleanLayout(page, '되돌리기 안내');
    await page.getByRole('button', { name: '되돌리기' }).click();
    await expect(roomLink(page)).toContainText('총무');
    expect(await storedRoom(page, room.roomId)).toMatchObject({
      hostKey: room.hostKey,
      inviteKey: room.inviteKey,
    });

    await removeFromHome(page);
    // 안내가 떠 있는 동안에도 안내가 가리키는 보관함을 바로 열 수 있다.
    await expect(page.getByRole('button', { name: '되돌리기' })).toBeVisible();
    await openTrash(page, account);
    await expect(page.getByRole('button', { name: '되돌리기' })).toHaveCount(0);
    // 다시 열어도(로그인했으면 계정에서 받아도) 보관함에 남아 있다.
    await sheetsSettled(page, 2);
    await page.reload();
    await expect(roomLink(page)).toHaveCount(0);
    let trash = await openTrash(page, account);
    const row = trash.getByRole('listitem', { name: '제주 여행' });
    await expect(row).toContainText('30일 남음');
    await expect(row).toContainText('총무');
    await expectCleanLayout(page, '지운 방 보관함');
    await row.getByRole('button', { name: '제주 여행 복구' }).click();
    await expect(trash).toContainText('보관 중인 방이 없어요.');
    await closeSheets(page);
    await roomLink(page).click();
    const settings = await openSettings(page);
    // 총무만 볼 수 있다.
    await expect(settings.getByRole('button', { name: '방 즉시 삭제' })).toBeVisible();
    await closeSheets(page);

    await page.goto('/');
    await removeFromHome(page);
    trash = await openTrash(page, account);
    await trash.getByRole('button', { name: '제주 여행 영구 삭제' }).click();
    await confirmIn(trash, '영구 삭제하기');
    await expect(trash).toContainText('보관 중인 방이 없어요.');
    await closeSheets(page);

    const others = [await createRoom(page), await createRoom(page)];
    await page.goto('/');
    for (const left of [1, 0]) {
      await page.getByRole('button', { name: '제주 여행 목록에서 지우기' }).first().click();
      await confirmIn(page, '목록에서 지우기');
      await expect(roomLink(page)).toHaveCount(left);
    }
    trash = await openTrash(page, account);
    await expect(trash.getByRole('listitem')).toHaveCount(2);
    await trash.getByRole('button', { name: '전체 비우기' }).click();
    await confirmIn(trash, '모두 영구 삭제');
    await expect(trash).toContainText('보관 중인 방이 없어요.');
    if (signedIn) {
      // 계정에서도 비워졌다.
      await expect
        .poll(async () => {
          const view = (await (
            await page.request.get('/api/account', { headers: VERSION_HEADER })
          ).json()) as {
            settings: { removed_rooms: unknown[] };
          };
          return view.settings.removed_rooms;
        })
        .toEqual([]);
    }
    await page.reload();
    for (const { hostKey } of [room, ...others]) {
      expect(await storageDump(page)).not.toContain(hostKey);
    }
    expect(errors).toEqual([]);
  });
}

test('방 즉시 삭제로 지운 방은 보관함에 남지 않는다. 로그아웃하면 계정의 보관함도 기기에서 사라진다', async ({
  page,
}) => {
  const username = newName();
  await join(page, username);
  const deleted = await createRoom(page);
  const settings = await openSettings(page);
  await settings.getByRole('button', { name: '방 즉시 삭제' }).click();
  await confirmIn(settings, '삭제하기');
  await expect(page.getByText('방을 삭제했어요.')).toBeVisible();
  expect(await storageDump(page)).not.toContain(deleted.hostKey);

  const kept = await createRoom(page);
  await page.goto('/');
  await removeFromHome(page);
  let trash = await openTrash(page, `내 계정 ${username}`);
  await expect(trash.getByRole('listitem')).toHaveCount(1);
  await closeSheets(page);
  await page.getByRole('button', { name: `내 계정 ${username}` }).click();
  await page.getByRole('button', { name: '로그아웃', exact: true }).click();
  await expect(page.getByRole('button', { name: '로그인', exact: true })).toBeVisible();
  expect(await storageDump(page)).not.toContain(kept.hostKey);
  await sheetsSettled(page);
  trash = await openTrash(page, '로그인');
  await expect(trash).toContainText('보관 중인 방이 없어요.');
});

test('전체 삭제: 한 번 확인한 뒤 모두 지우고, 보관함에서 되찾는다', async ({ page }) => {
  await createRoom(page);
  await page.goto('/');
  await expect(roomLink(page)).toHaveCount(1);
  const all = page.getByRole('button', { name: '전체 삭제', exact: true });
  await expect(all).toHaveCount(0);
  await createRoom(page);
  await page.goto('/');
  await all.click();
  const ask = page.getByRole('alertdialog', { name: '확인' });
  await expect(ask).toContainText(
    '최근 정산 방 2개를 이 기기의 목록에서 모두 지울까요? 방은 남고, 지운 방 보관함에서 30일간, 최대 30개까지 복구할 수 있어요.',
  );
  await page.setViewportSize({ width: 360, height: 800 });
  await expectCleanLayout(page, '홈 · 전체 삭제 확인');
  await ask.getByRole('button', { name: '취소' }).click();
  await expect(roomLink(page)).toHaveCount(2);

  await all.click();
  await confirmIn(page, '모두 지우기');
  await expect(page.getByRole('heading', { name: '최근 정산 방' })).toHaveCount(0);
  const trash = await openTrash(page, '로그인');
  await expect(trash.getByRole('listitem')).toHaveCount(2);
  await trash.getByRole('button', { name: '제주 여행 복구' }).first().click();
  await closeSheets(page);
  await expect(roomLink(page)).toHaveCount(1);
  await roomLink(page).click();
  // 총무 권한도 그대로다.
  const settings = await openSettings(page);
  await expect(settings.getByRole('button', { name: '방 즉시 삭제' })).toBeVisible();
});

test('보관함이 넘치면 영구 삭제될 방의 수를 먼저 알리고, 총무가 아닌 방부터 밀어낸다', async ({
  page,
}) => {
  await createRoom(page);
  await createRoom(page);
  // 보관함: 총무 방 27개(가장 오래됨)와 참여한 방 2개.
  await page.evaluate(() => {
    const id = (kind: string, index: number) => `${kind}${index}`.padEnd(22, 'abcdefghijklmnopqr');
    localStorage.setItem(
      'dutchday:removed-rooms:v1',
      JSON.stringify(
        Array.from({ length: 29 }, (_, index) => ({
          roomId: id('room', index),
          title: index < 27 ? `총무 방 ${index}` : `남의 방 ${index}`,
          visitedAt: 1,
          inviteKey: id('invite', index),
          ...(index < 27 && { hostKey: id('host', index) }),
          removedAt: Date.now() - 60_000 + index,
        })),
      ),
    );
  });
  await page.goto('/');
  await page.setViewportSize({ width: 360, height: 800 });
  await page.getByRole('button', { name: '전체 삭제', exact: true }).click();
  await expect(page.getByRole('alertdialog', { name: '확인' })).toContainText(
    '보관함이 30개를 넘어 보관 중이던 방 1개가 바로 영구 삭제돼요. 다시 들어오려면 초대 링크가 필요해요.',
  );
  await expectCleanLayout(page, '홈 · 보관함이 넘치는 전체 삭제 확인');
  await confirmIn(page, '모두 지우기');
  const trash = await openTrash(page, '로그인');
  await expect(trash.getByRole('listitem')).toHaveCount(30);
  await expect(trash.getByRole('listitem', { name: '총무 방 0', exact: true })).toHaveCount(1);
  await expect(trash.getByRole('listitem', { name: '남의 방 27' })).toHaveCount(0);
  await expect(trash.getByRole('listitem', { name: '남의 방 28' })).toHaveCount(1);
});
