/** 모든 브라우저 프로젝트가 함께 확인하는 화면 품질: 오류 0, 가로 넘침 0, 터치 영역 44px. */
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import {
  addExpense,
  createRoom,
  expectCleanLayout,
  joinRoom,
  newPhone,
  openQuick,
  openTab,
  registerHostAccount,
  manageMember,
} from './helpers';

const LONG_NAME = '아주긴닉네임을가진친구';

function watchErrors(page: Page, errors: string[]): void {
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));
}

test('홈과 빠른 정산', async ({ page }) => {
  const errors: string[] = [];
  watchErrors(page, errors);

  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'DutchDay' })).toBeVisible();
  await expectCleanLayout(page, '홈');
  await page.getByRole('button', { name: /여행·모임 정산 방/ }).click();
  await page.getByLabel('참여자 닉네임').fill(`지영, ${LONG_NAME}`);
  await page.getByRole('button', { name: '추가', exact: true }).click();
  await expectCleanLayout(page, '홈 · 방 만들기');

  await page.getByRole('link', { name: /빠른 정산/ }).click();
  await expect(page.getByRole('heading', { name: '빠른 정산' })).toBeVisible();
  await expectCleanLayout(page, '빠른 정산 · 인원');
  await page.getByRole('button', { name: '이름 넣고 시작' }).click();
  await expectCleanLayout(page, '빠른 정산 · 이름');
  await page.getByRole('button', { name: '뒤로' }).click();
  await openQuick(page);
  for (const name of ['민수', LONG_NAME]) {
    await page.getByLabel('사람 추가').fill(name);
    await page.getByLabel('사람 추가').press('Enter');
  }
  await page.getByRole('textbox', { name: '금액' }).fill('999999999');
  await page.getByRole('textbox', { name: '내용' }).fill('흑돼지 오겹살과 전복뚝배기 그리고 소주');
  await page.getByRole('button', { name: '지출 추가' }).click();
  await page.getByText('산출 근거 보기').click();
  await expect(page.getByRole('heading', { name: '정산 결과' })).toBeVisible();
  await expectCleanLayout(page, '빠른 정산');
  await page.getByRole('button', { name: '직접 지정' }).click();
  await expectCleanLayout(page, '빠른 정산 · 직접 지정');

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
  await sheet.getByLabel('통화', { exact: true }).selectOption('JPY');
  await sheet.getByRole('button', { name: '인분', exact: true }).click();
  await sheet.getByText('혼자 먹은 것 빼기').click();
  await expectCleanLayout(page, '지출 시트 · 더 보기');
  // 저장 버튼은 아래에 붙어 있지 않고, 긴 내용의 끝(메모) 다음까지 스크롤하면 나온다.
  const add = sheet.getByRole('button', { name: '추가하기' });
  await sheet.getByRole('textbox', { name: '내용' }).scrollIntoViewIfNeeded();
  await expect(add).not.toBeInViewport();
  await sheet.getByLabel('메모').scrollIntoViewIfNeeded();
  await expect(sheet.getByLabel('메모')).toBeInViewport();
  await add.scrollIntoViewIfNeeded();
  await expect(add).toBeInViewport({ ratio: 1 });
  await sheet.getByRole('button', { name: '닫기', exact: true }).click();

  await openTab(page, '정산 현황');
  await page.getByText('항목별 산출 근거').click();
  await expect(page.getByRole('heading', { name: '이렇게 보내세요' })).toBeVisible();
  await expectCleanLayout(page, '정산 현황');

  await page.getByRole('button', { name: '민수 → 지영 받기 · QR' }).click();
  const pay = page.getByRole('dialog', { name: '민수 → 지영' });
  await expect(pay.getByRole('button', { name: '계좌번호 복사' })).toBeVisible();
  await expectCleanLayout(page, '송금 시트');
  await pay.getByRole('button', { name: '받았어요' }).click();
  await expectCleanLayout(page, '송금 시트 · 확인 질문');
  await pay.getByRole('button', { name: '닫기', exact: true }).click();

  await page.getByRole('button', { name: '설정' }).click();
  const settings = page.getByRole('dialog', { name: '설정' });
  const me = await manageMember(settings, '지영');
  await expectCleanLayout(page, '설정 · 참여자 펼침');
  await me.getByRole('button', { name: /계좌 · 카카오페이/ }).click();
  await expectCleanLayout(page, '설정 · 계좌');
  await me.getByRole('button', { name: '기본 분담 비율' }).click();
  await expectCleanLayout(page, '설정 · 분담 비율');

  const [context, guest] = await newPhone(browser);
  watchErrors(guest, errors);
  await joinRoom(guest, room, '민수');
  await expectCleanLayout(guest, '참여자 화면');
  await context.close();

  expect(errors).toEqual([]);
});
