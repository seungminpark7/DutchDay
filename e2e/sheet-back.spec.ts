/** 시트가 열려 있을 때의 뒤로가기. */
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { createRoom, openSettings } from './helpers';

const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
const close = (page: Page, name: string) =>
  dialog(page, name).getByRole('button', { name: '닫기', exact: true }).click();
/** 엔트리를 되돌리는 일은 화면이 닫힌 뒤에 끝난다. */
const sheetDepth = (page: Page) =>
  expect.poll(() =>
    page.evaluate(
      () => (window.history.state as { dutchdaySheet?: number } | null)?.dutchdaySheet ?? 0,
    ),
  );

test('방의 설정 시트는 뒤로가기로 닫히고 방에 남는다', async ({ page }) => {
  await createRoom(page);
  const url = page.url();

  await openSettings(page);
  await sheetDepth(page).toBe(1);
  expect(page.url()).toBe(url);
  await page.goBack();
  await expect(dialog(page, '설정')).toBeHidden();
  await expect(page.getByRole('tablist')).toBeVisible();
  expect(page.url()).toBe(url);

  // 화면에서 닫았으면 다음 뒤로가기는 이전 화면이다.
  await openSettings(page);
  await sheetDepth(page).toBe(1);
  await close(page, '설정');
  await expect(dialog(page, '설정')).toBeHidden();
  await sheetDepth(page).toBe(0);
  expect(page.url()).toBe(url);
  await page.goBack();
  await expect(page.getByRole('button', { name: /여행·모임 정산 방/ })).toBeVisible();
});

test('복구 코드가 막 나타난 순간의 뒤로가기에도 코드가 남는다', async ({ page }) => {
  await page.goto('/#/quick');
  await page.goto('/');
  await page.getByRole('button', { name: '로그인', exact: true }).click();
  const account = page.getByRole('dialog').first();
  await account.getByRole('button', { name: '새 계정', exact: true }).click();
  await account.getByLabel('아이디').fill(`now${Date.now().toString(36)}`);
  await account.getByLabel('비밀번호', { exact: true }).fill('e2e-password');
  await account.getByLabel('비밀번호 확인', { exact: true }).fill('e2e-password');
  // 화면에 그려지자마자, React 의 뒷일이 끝나기 전에 뒤로 간다.
  await page.evaluate(() => {
    new MutationObserver((_, observer) => {
      if (!document.querySelector('[aria-label="복구 코드"]')) return;
      observer.disconnect();
      window.history.back();
      (window as { wentBack?: boolean }).wentBack = true;
    }).observe(document.body, { childList: true, subtree: true });
  });
  await account.getByRole('button', { name: '새 계정 만들기' }).click();
  await page.waitForFunction(() => (window as { wentBack?: boolean }).wentBack === true);
  await expect(account.getByText("먼저 복구 코드를 보관하고 '보관했어요'를")).toBeVisible();
  await expect(account.getByRole('region', { name: '복구 코드' })).toBeVisible();
  await sheetDepth(page).toBe(1);
});

test('겹친 시트는 뒤로가기 한 번에 맨 위 하나만 닫힌다', async ({ page }) => {
  await page.goto('/#/quick');
  await page.goto('/');
  await page.getByRole('button', { name: '로그인', exact: true }).click();
  const account = page.getByRole('dialog').first();
  await account.getByRole('button', { name: '새 계정', exact: true }).click();
  const username = `back${Date.now().toString(36)}`;
  await account.getByLabel('아이디').fill(username);
  await account.getByLabel('비밀번호', { exact: true }).fill('e2e-password');
  await account.getByLabel('비밀번호 확인', { exact: true }).fill('e2e-password');
  await account.getByRole('button', { name: '새 계정 만들기' }).click();
  const code = account.getByRole('region', { name: '복구 코드' });
  await expect(code).toBeVisible();

  // 복구 코드를 보관하기 전에는 뒤로가기로도 닫히지 않는다.
  await page.goBack();
  await expect(code).toBeVisible();
  await sheetDepth(page).toBe(1);
  await code.getByRole('checkbox', { name: '보관했어요' }).check();
  await code.getByRole('button', { name: '완료' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await sheetDepth(page).toBe(0);

  const open = async () => {
    await page.getByRole('button', { name: `내 계정 ${username}` }).click();
    await dialog(page, username).getByRole('button', { name: '새 방 기본 설정' }).click();
    await sheetDepth(page).toBe(2);
  };

  await open();
  await page.goBack();
  await expect(dialog(page, '새 방 기본 설정')).toBeHidden();
  await expect(dialog(page, username)).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(new URL(page.url()).hash).not.toBe('#/quick');

  await open();
  await close(page, '새 방 기본 설정');
  await sheetDepth(page).toBe(1);
  await expect(dialog(page, username)).toBeVisible();
  await close(page, username);
  await sheetDepth(page).toBe(0);
  await page.goBack();
  await expect(page).toHaveURL(/#\/quick$/);
});
