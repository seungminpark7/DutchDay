/** 새 복구 코드의 마지막 묶음 확인과, 확인하지 않고 나간 계정의 안내. */
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import {
  allowClipboard,
  confirmRecoveryCode,
  copied,
  expectCleanLayout,
  RECOVERY_TAIL,
  sheetsSettled,
  signSheet,
  storageDump,
  watchErrors,
} from './helpers';

const PASSWORD = 'correct-horse-9';
const NOTICE = '복구 코드를 저장했는지 확인하지 않았어요. 새 코드를 받아 저장해 주세요.';
let sequence = 0;
const newName = (): string => `rc${Date.now().toString(36)}${(sequence += 1)}`;

const codePanel = (page: Page): Locator => page.getByRole('region', { name: '복구 코드' });
const codeText = (page: Page): Locator =>
  codePanel(page).getByText(/^[0-9A-Z]{5}(-[0-9A-Z]{5,6}){4}$/);
const done = (page: Page): Locator => codePanel(page).getByRole('button', { name: '완료' });

/** 새 계정을 만들어 복구 코드가 보이는 데까지 간다. 코드를 돌려준다. */
async function signUp(page: Page, username: string): Promise<string> {
  await page.goto('/');
  await page.getByRole('button', { name: '로그인', exact: true }).click();
  const sign = signSheet(page);
  await sign.getByRole('button', { name: '새 계정', exact: true }).click();
  await sign.getByLabel('아이디').fill(username);
  await sign.getByLabel('비밀번호', { exact: true }).fill(PASSWORD);
  await sign.getByLabel('비밀번호 확인', { exact: true }).fill(PASSWORD);
  await sign.getByRole('button', { name: '새 계정 만들기' }).click();
  return (await codeText(page).textContent()) ?? '';
}

async function openAccount(page: Page, username: string): Promise<Locator> {
  await page.getByRole('button', { name: `내 계정 ${username}` }).click();
  const sheet = page.getByRole('dialog', { name: username });
  await expect(sheet.getByRole('region', { name: '내 설정' })).toBeVisible();
  return sheet;
}

async function renew(sheet: Locator): Promise<void> {
  await sheet.getByRole('button', { name: '복구 코드 다시 만들기' }).click();
  await sheet.getByLabel('비밀번호 다시 입력', { exact: true }).fill(PASSWORD);
  await sheet.getByRole('button', { name: '새로 만들기' }).click();
}

/** 저장소에 코드도, 코드의 어느 묶음도 없다. */
async function expectNotStored(page: Page, code: string): Promise<void> {
  const dump = await storageDump(page);
  for (const part of [code.replaceAll('-', ''), ...code.split('-')]) {
    expect(dump).not.toContain(part);
  }
}

test('끝자리가 맞을 때만 완료할 수 있고, 소문자·빈칸·줄표를 섞어도 Enter 로 끝난다', async ({
  page,
  context,
  browserName,
}) => {
  await allowClipboard(context, browserName);
  const errors = watchErrors(page);
  const username = newName();
  const code = await signUp(page, username);
  const panel = codePanel(page);
  await expect(panel.getByRole('checkbox')).toHaveCount(0);
  await panel.getByRole('button', { name: '복구 코드 복사' }).click();
  await expect(panel.getByText('복사했어요.')).toBeVisible();
  expect(await copied(page)).toBe(code);

  const input = panel.getByLabel(RECOVERY_TAIL);
  const tail = code.split('-').at(-1) ?? '';
  expect(tail).toHaveLength(6);
  await expect(done(page)).toBeDisabled();
  await input.fill(tail.slice(0, 5));
  await expect(done(page)).toBeDisabled();
  await expect(panel.getByRole('alert')).toHaveCount(0);
  await input.fill(`${tail.slice(0, 5)}${tail.endsWith('0') ? '1' : '0'}`);
  await expect(panel.getByRole('alert')).toContainText('마지막 6글자와 달라요');
  await expect(done(page)).toBeDisabled();
  await input.press('Enter');
  await expect(panel).toBeVisible();

  const loose = tail.toLowerCase();
  await input.fill(` -${loose.slice(0, 3)} ${loose.slice(3)} `);
  await expect(panel.getByRole('alert')).toHaveCount(0);
  await expect(done(page)).toBeEnabled();
  await input.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await sheetsSettled(page);

  await page.reload();
  const sheet = await openAccount(page, username);
  await expect(sheet.getByText(NOTICE)).toHaveCount(0);
  await expectNotStored(page, code);
  expect(errors).toEqual([]);
});

test('확인하지 않고 닫거나 새로고침하면 빨간 안내가 남고, 새 코드를 확인하면 사라진다', async ({
  page,
}) => {
  const errors = watchErrors(page);
  const username = newName();
  const code = await signUp(page, username);
  const sign = signSheet(page);

  // 처음 닫기는 막고, 그래도 나갈 수 있는 버튼을 준다.
  await sign.getByRole('button', { name: '닫기', exact: true }).click();
  await expect(codePanel(page).getByRole('alert')).toContainText('아직 확인하지 않았어요');
  await expectCleanLayout(page, '복구 코드 · 확인 전');
  await page.getByRole('button', { name: '확인하지 않고 닫기' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await sheetsSettled(page);
  await expectNotStored(page, code);

  let sheet = await openAccount(page, username);
  const notice = sheet.getByText(NOTICE);
  await expect(notice).toBeVisible();
  // 빨간 오류 글자색(text-send)이고 내 설정보다 위에 있다.
  expect(
    await notice.evaluate((element) => {
      const sample = document.createElement('p');
      sample.className = 'text-send';
      element.after(sample);
      const same = getComputedStyle(sample).color === getComputedStyle(element).color;
      sample.remove();
      return same;
    }),
  ).toBe(true);
  // 시트가 올라오는 중이라 두 좌표를 한 번에 잰다.
  expect(
    await notice.evaluate((element) => {
      const menu = element.closest('[role=dialog]')?.querySelector('[aria-label="내 설정"]');
      return (
        !!menu && element.getBoundingClientRect().bottom <= menu.getBoundingClientRect().top + 0.5
      );
    }),
  ).toBe(true);

  // 새 코드를 받기만 하고 새로고침해도 안내는 그대로다.
  await renew(sheet);
  const second = (await codeText(page).textContent()) ?? '';
  expect(second).not.toBe(code);
  await sheetsSettled(page, 1);
  await page.reload();
  await expectNotStored(page, second);
  sheet = await openAccount(page, username);
  await expect(sheet.getByText(NOTICE)).toBeVisible();

  await renew(sheet);
  // 지난 코드의 끝자리로는 확인되지 않는다.
  await codePanel(page)
    .getByLabel(RECOVERY_TAIL)
    .fill(second.split('-').at(-1) ?? '');
  await expect(done(page)).toBeDisabled();
  const last = await confirmRecoveryCode(sheet);
  await expect(sheet.getByRole('region', { name: '내 설정' })).toBeVisible();
  await expect(sheet.getByText(NOTICE)).toHaveCount(0);
  await expectNotStored(page, last);
  await sheetsSettled(page, 1);
  await page.reload();
  sheet = await openAccount(page, username);
  await expect(sheet.getByText(NOTICE)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('가입 직후 새로고침해도 알리고, 로그아웃하고 다른 계정으로 들어가면 보이지 않는다', async ({
  page,
}) => {
  const first = newName();
  const code = await signUp(page, first);
  await sheetsSettled(page, 1);
  await page.reload();
  let sheet = await openAccount(page, first);
  await expect(sheet.getByText(NOTICE)).toBeVisible();
  await expectNotStored(page, code);

  await sheet.getByRole('button', { name: '로그아웃', exact: true }).click();
  await expect(page.getByRole('button', { name: '로그인', exact: true })).toBeVisible();
  await sheetsSettled(page);
  expect(await storageDump(page)).not.toContain('recovery-unconfirmed');
  expect(await storageDump(page)).not.toContain(first);
  await page.getByRole('button', { name: '로그인', exact: true }).click();
  await expect(signSheet(page)).toBeVisible();
  await expect(page.getByText(NOTICE)).toHaveCount(0);

  const second = newName();
  await signUp(page, second);
  await confirmRecoveryCode(page);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await sheetsSettled(page);
  sheet = await openAccount(page, second);
  await expect(sheet.getByText(NOTICE)).toHaveCount(0);
});

test('코드는 묶음 안에서 끊기지 않고, 360~390px 휴대폰에서는 한 줄에 들어간다', async ({
  page,
  isMobile,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signUp(page, newName());
  for (const width of [390, 375, 360, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const lines = await codeText(page).evaluate((element) =>
      [...element.querySelectorAll('span')].map((group) => ({
        rows: new Set([...group.getClientRects()].map(({ top }) => Math.round(top))).size,
        top: Math.round(group.getBoundingClientRect().top),
      })),
    );
    expect(lines).toHaveLength(5);
    expect(
      lines.every(({ rows }) => rows === 1),
      `${width}px: 묶음 안의 줄바꿈`,
    ).toBe(true);
    // 데스크톱은 스크롤바가 자리를 차지해 더 좁다. 묶음 단위로만 줄이 바뀐다.
    if (isMobile && width >= 360)
      expect(new Set(lines.map(({ top }) => top)).size, `${width}px`).toBe(1);
    await expectCleanLayout(page, `복구 코드 ${width}px`);
  }
});
