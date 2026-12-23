/** 모든 브라우저 프로젝트가 함께 확인하는 화면 품질: 오류 0, 가로 넘침 0, 터치 영역 44px. */
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import {
  addExpense,
  createRoom,
  joinRoom,
  newPhone,
  openTab,
  registerHostAccount,
} from './helpers';

/** 이보다 좁으면 손가락으로 누르는 화면으로 본다. */
const MOBILE_MAX_WIDTH = 700;
const LONG_NAME = '아주긴닉네임을가진친구';

function watchErrors(page: Page, errors: string[]): void {
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));
}

/** 지금 화면(시트가 열려 있으면 시트)의 가로 넘침과 작은 터치 영역. */
async function expectCleanLayout(page: Page, screen: string): Promise<void> {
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

test('홈과 빠른 N빵', async ({ page }) => {
  const errors: string[] = [];
  watchErrors(page, errors);
  page.on('dialog', (dialog) => void dialog.accept());

  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'DutchDay' })).toBeVisible();
  await expectCleanLayout(page, '홈');
  await page.getByRole('button', { name: /여행·모임 정산 방/ }).click();
  await page.getByLabel('참여자 닉네임').fill(`지영, ${LONG_NAME}`);
  await page.getByRole('button', { name: '추가', exact: true }).click();
  await expectCleanLayout(page, '홈 · 방 만들기');

  await page.getByRole('link', { name: /빠른 N빵/ }).click();
  await expect(page.getByRole('heading', { name: '빠른 N빵' })).toBeVisible();
  for (const name of ['민수', LONG_NAME]) {
    await page.getByLabel('사람 추가').fill(name);
    await page.getByLabel('사람 추가').press('Enter');
  }
  await page.getByRole('textbox', { name: '금액' }).fill('999999999');
  await page.getByRole('textbox', { name: '내용' }).fill('흑돼지 오겹살과 전복뚝배기 그리고 소주');
  await page.getByRole('button', { name: '지출 추가' }).click();
  await page.getByText('산출 근거 보기').click();
  await expect(page.getByRole('heading', { name: '정산 결과' })).toBeVisible();
  await expectCleanLayout(page, '빠른 N빵');
  await page.getByRole('button', { name: '직접 지정' }).click();
  await expectCleanLayout(page, '빠른 N빵 · 직접 지정');

  expect(errors).toEqual([]);
});

test('방의 두 탭과 지출·송금·설정 시트', async ({ page, browser }) => {
  const errors: string[] = [];
  watchErrors(page, errors);
  const room = await createRoom(page, ['지영', '민수', LONG_NAME]);
  await expectCleanLayout(page, '방 · 총무 링크 안내');
  await page.getByRole('button', { name: '보관했어요' }).click();
  await addExpense(page, '999999999', '흑돼지 오겹살과 전복뚝배기 그리고 소주');
  await registerHostAccount(page, room);
  await page.reload();
  await expectCleanLayout(page, '지출 내역');

  await page.getByRole('button', { name: '지출 추가' }).click();
  const sheet = page.getByRole('dialog', { name: '지출 추가' });
  await expect(sheet.getByRole('textbox', { name: '금액' })).toBeVisible();
  await expectCleanLayout(page, '지출 시트 · 기본');
  await sheet.getByRole('button', { name: /더 보기/ }).click();
  await sheet.getByLabel('쓴 돈의 종류').selectOption('JPY');
  await sheet.getByRole('button', { name: '인분', exact: true }).click();
  await sheet.getByText('혼자 먹은 것 빼기').click();
  await expectCleanLayout(page, '지출 시트 · 더 보기');
  // 긴 내용의 끝(메모)까지 스크롤할 수 있고, 저장 버튼은 화면에 남는다.
  await sheet.getByLabel('메모').scrollIntoViewIfNeeded();
  await expect(sheet.getByLabel('메모')).toBeInViewport();
  await expect(sheet.getByRole('button', { name: '추가하기' })).toBeInViewport();
  await sheet.getByRole('button', { name: '닫기' }).click();

  await openTab(page, '정산 현황');
  await page.getByText('항목별 산출 근거').click();
  await expect(page.getByRole('heading', { name: '이렇게 보내세요' })).toBeVisible();
  await expectCleanLayout(page, '정산 현황');

  await page.getByRole('button', { name: '민수 → 지영 송금하기' }).click();
  const pay = page.getByRole('dialog', { name: '민수 → 지영' });
  await expect(pay.getByRole('link', { name: '토스로 송금' })).toBeVisible();
  await expectCleanLayout(page, '송금 시트');
  await pay.getByRole('button', { name: '송금했어요' }).click();
  await expectCleanLayout(page, '송금 시트 · 확인 질문');
  await pay.getByRole('button', { name: '닫기' }).click();

  await page.getByRole('button', { name: '설정' }).click();
  const settings = page.getByRole('dialog', { name: '설정' });
  await settings
    .getByRole('listitem', { name: '지영' })
    .getByRole('button', { name: /계좌/ })
    .click();
  await expectCleanLayout(page, '설정 · 계좌');
  await settings
    .getByRole('listitem', { name: '지영' })
    .getByRole('button', { name: '카카오페이 · 인분' })
    .click();
  await expectCleanLayout(page, '설정 · 카카오페이');

  const [context, guest] = await newPhone(browser);
  watchErrors(guest, errors);
  await joinRoom(guest, room, '민수');
  await expectCleanLayout(guest, '참여자 화면');
  await context.close();

  expect(errors).toEqual([]);
});
