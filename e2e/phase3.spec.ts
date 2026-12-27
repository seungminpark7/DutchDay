/** Phase 3: 전달 메시지, 엑셀 내려받기, 영수증 OCR(인식 응답은 모킹). */
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import readXlsxFile from 'read-excel-file/node';
import {
  addExpense,
  allowClipboard,
  copied,
  copyMessage,
  createRoom,
  expenseRow,
  FAKE_ACCOUNT,
  openTab,
  PAY_LINK as LINK,
  registerHostAccount,
  storageDump,
  openGuide,
} from './helpers';
import type { Room } from './helpers';

test.beforeEach(async ({ context, browserName }) => {
  await allowClipboard(context, browserName);
});

async function setUp(page: Page): Promise<Room> {
  const room = await createRoom(page);
  await addExpense(page, '30000', '저녁');
  await registerHostAccount(page, room);
  await page.reload();
  await openTab(page, '정산 현황');
  return room;
}

test('단톡방 전체 메시지와 개인 메시지: 계좌는 켰을 때만 들어가고 저장되지 않는다', async ({
  page,
}) => {
  await setUp(page);
  const sheetRequests: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/transfer-sheet')) sheetRequests.push(request.url());
  });
  const group = page.getByRole('button', { name: '단톡방 메시지 만들기' });
  const personal = page.getByRole('button', { name: '민수 개인 메시지 만들기' });

  expect(await copyMessage(page, group)).toContain('- 민수 → 지영: 10,000원');
  expect(await copied(page)).toContain('- 저녁 30,000원 (지영 결제, 3명)');
  for (const secret of [FAKE_ACCOUNT, LINK, 'key='])
    expect(await copied(page)).not.toContain(secret);
  expect(await copyMessage(page, personal)).toContain('민수 님 정산 내역');
  expect(await copied(page)).toContain('- 저녁 10,000원\n  (전체 30,000원 · 3명 · 지영 결제)');
  expect(await copied(page)).not.toContain(FAKE_ACCOUNT);
  expect(sheetRequests).toHaveLength(0);

  const accounts = page.getByRole('switch', { name: /^계좌번호 · 카카오페이 링크 넣기/ });
  await expect(accounts).toHaveAttribute('aria-checked', 'false');
  await accounts.click();
  expect(await copyMessage(page, group)).toContain(`국민 ${FAKE_ACCOUNT} (예금주 김지영)`);
  expect(sheetRequests).toHaveLength(1);
  expect(await copied(page)).toContain(LINK);
  expect(await copyMessage(page, personal)).toContain('민수 님 정산 내역');
  expect(await copied(page)).toContain(`국민 ${FAKE_ACCOUNT}`);
  // 복사한 글에만 있고 화면과 저장소에는 없다.
  await expect(page.locator('body')).not.toContainText(FAKE_ACCOUNT);
  const stored = await storageDump(page);
  for (const secret of [FAKE_ACCOUNT, 'qr.kakaopay.com', '김지영']) {
    expect(stored).not.toContain(secret);
  }

  await accounts.click();
  expect(await copyMessage(page, group)).not.toContain(FAKE_ACCOUNT);
});

test('클립보드가 막히면 시트의 글을 직접 복사하라고 알린다', async ({ page }) => {
  await setUp(page);
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    document.execCommand = () => false;
  });
  await page.getByRole('button', { name: '민수 개인 메시지 만들기' }).click();
  const sheet = page.getByRole('dialog', { name: '민수에게 보낼 메시지' });
  await sheet.getByRole('button', { name: '복사', exact: true }).click();
  await expect(sheet).toContainText('복사하지 못했어요. 위 글을 길게 눌러 복사하세요.');
  await expect(sheet.getByRole('textbox', { name: '보낼 메시지' })).toHaveValue(
    /민수 님 정산 내역/,
  );
});

test('엑셀 내려받기: 파일 이름, 3개 시트, 계좌는 고른 때에만', async ({ page }) => {
  await setUp(page);
  const download = async () => {
    const waiting = page.waitForEvent('download');
    await page.getByRole('button', { name: '엑셀(.xlsx) 내려받기' }).click();
    const file = await waiting;
    const sheets = await readXlsxFile(await readFile(await file.path()));
    return { name: file.suggestedFilename(), sheets, text: JSON.stringify(sheets) };
  };

  const plain = await download();
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date());
  expect(plain.name).toBe(`DutchDay_제주_여행_${today.replaceAll('-', '')}.xlsx`);
  expect(plain.sheets.map((sheet) => sheet.sheet)).toEqual([
    '정산 요약',
    '지출 상세',
    '참여자별 분담',
  ]);
  expect(plain.text).toContain('저녁');
  for (const secret of [FAKE_ACCOUNT, LINK, '김지영']) expect(plain.text).not.toContain(secret);

  await page.getByRole('switch', { name: /파일에 계좌번호/ }).click();
  const full = await download();
  expect(full.text).toContain(FAKE_ACCOUNT);
  expect(full.text).toContain(LINK);
  expect(await storageDump(page)).not.toContain(FAKE_ACCOUNT);
});

test('영수증: 키가 없는 서버에서는 버튼이 없고, 인식 결과는 고친 뒤 저장한다', async ({ page }) => {
  const room = await createRoom(page);
  const addSheet = page.getByRole('dialog', { name: '지출 추가' });
  const scanButton = addSheet.getByRole('button', { name: '영수증 촬영' });
  await page.getByRole('button', { name: '지출 추가' }).click();
  await expect(addSheet.getByRole('textbox', { name: '내용' })).toBeVisible();
  await expect(scanButton).toHaveCount(0);
  await addSheet.getByRole('button', { name: '닫기', exact: true }).click();

  // 로컬 서버에는 GEMINI_API_KEY 가 없다. 방 조회의 표시와 인식 응답만 모킹한다.
  await page.route(
    (url) => url.pathname === `/api/rooms/${room.roomId}`,
    async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        json: { ...((await response.json()) as object), ocr_enabled: true },
      });
    },
  );
  const uploads: string[] = [];
  const writes: string[] = [];
  await page.route('**/receipt-ocr', async (route) => {
    const request = route.request();
    uploads.push(request.headers()['content-type'] ?? '');
    await route.fulfill({
      json: {
        draft: {
          total: '45000',
          currency: 'KRW',
          merchant: '흑돼지 식당',
          date: null,
          items: [{ name: '흑돼지', price: '36000' }],
        },
      },
    });
  });
  page.on('request', (request) => {
    if (request.method() === 'POST') writes.push(new URL(request.url()).pathname);
  });
  // WebKit 은 Blob 요청 본문을 Playwright 에 알려 주지 않으므로 보낸 크기는 화면 안에서 잰다.
  await page.addInitScript(() => {
    const send = window.fetch.bind(window);
    window.fetch = (input, init) => {
      if (init?.body instanceof Blob) {
        document.documentElement.dataset.uploadBytes = String(init.body.size);
      }
      return send(input, init);
    };
  });
  const photo = await page.screenshot();
  await page.reload();
  await page.getByRole('button', { name: '지출 추가' }).click();

  await openGuide(addSheet);
  await expect(addSheet.getByText(/Google AI로 전송되며/)).toBeVisible();
  await expect(addSheet).toContainText(
    '사진·음성은 인식을 위해 Google AI로 전송되며, DutchDay에는 저장되지 않아요.',
  );
  const chooser = page.waitForEvent('filechooser');
  await scanButton.click();
  const input = addSheet.getByLabel('영수증 사진');
  await expect(input).toHaveAttribute('capture', 'environment');
  await expect(input).toHaveAttribute('accept', 'image/*');
  await (await chooser).setFiles({ name: 'receipt.png', mimeType: 'image/png', buffer: photo });

  await expect(addSheet).toContainText('자동 인식 결과입니다. 금액을 꼭 확인해 주세요');
  await expect(addSheet.getByRole('textbox', { name: '금액', exact: true })).toHaveValue('45,000');
  await expect(addSheet.getByRole('textbox', { name: '내용' })).toHaveValue('흑돼지 식당');
  await expect(addSheet.getByRole('textbox', { name: '메모' })).toHaveValue('흑돼지 36,000');
  // 화면에서 다시 압축해 보낸다.
  expect(uploads).toHaveLength(1);
  expect(uploads[0]).toMatch(/^image\/(webp|jpeg)$/);
  const bytes = Number(await page.locator('html').getAttribute('data-upload-bytes'));
  expect(bytes).toBeGreaterThan(0);
  expect(bytes).toBeLessThanOrEqual(500 * 1024);
  // 인식만으로는 저장하지 않는다.
  expect(writes.filter((path) => path.endsWith('/expenses'))).toHaveLength(0);

  await addSheet.getByRole('textbox', { name: '금액', exact: true }).fill('46000');
  await addSheet.getByRole('button', { name: '추가하기' }).click();
  await expect(addSheet).toBeHidden();
  await expect(expenseRow(page, '흑돼지 식당')).toContainText('46,000원');
});

test('새 방 기본 설정에서 켜 두면 전달 메시지가 계좌를 넣은 채로 열린다', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('dutchday:room-defaults:v1', JSON.stringify({ includePayInfo: true }));
  });
  await setUp(page);
  const accounts = page.getByRole('switch', { name: /^계좌번호 · 카카오페이 링크 넣기/ });
  await expect(accounts).toHaveAttribute('aria-checked', 'true');
  const group = page.getByRole('button', { name: '단톡방 메시지 만들기' });
  expect(await copyMessage(page, group)).toContain(`국민 ${FAKE_ACCOUNT} (예금주 김지영)`);
  expect(await copied(page)).toContain(LINK);
});

for (const includeItems of [true, false]) {
  test(`지출 항목 넣기 기본값 ${includeItems ? '켬' : '끔'}: 전달 메시지의 처음 상태와 글에 반영한다`, async ({
    page,
  }) => {
    await page.addInitScript((value) => {
      localStorage.setItem('dutchday:room-defaults:v1', JSON.stringify({ includeItems: value }));
    }, includeItems);
    await setUp(page);
    await expect(page.getByRole('switch', { name: /^지출 항목 넣기/ })).toHaveAttribute(
      'aria-checked',
      String(includeItems),
    );
    const group = page.getByRole('button', { name: '단톡방 메시지 만들기' });
    expect(await copyMessage(page, group)).toContain('제주 여행');
    expect((await copied(page)).includes('지출 내역')).toBe(includeItems);
  });
}
