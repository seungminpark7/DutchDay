/** Phase 3: 전달 메시지, 엑셀 내려받기, 영수증 OCR(인식 응답은 모킹). */
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import readXlsxFile from 'read-excel-file/node';
import {
  addExpense,
  createRoom,
  expenseRow,
  FAKE_ACCOUNT,
  openTab,
  storageDump,
  VERSION_HEADER,
} from './helpers';
import type { Room } from './helpers';

const LINK = 'https://qr.kakaopay.com/TestLink0000';

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });
test.beforeEach(({ page }) => {
  page.on('dialog', (dialog) => void dialog.accept());
});

/** 총무(첫 멤버)의 계좌와 카카오페이 링크를 API 로 등록한다. */
async function registerHostAccount(page: Page, room: Room): Promise<void> {
  const headers = { ...VERSION_HEADER, 'X-Host-Key': room.hostKey };
  const view = (await (
    await page.request.get(`/api/rooms/${room.roomId}`, { headers })
  ).json()) as {
    members: { member_id: string; version: number }[];
  };
  const [host] = view.members;
  if (!host) throw new Error('host');
  const reply = await page.request.patch(`/api/rooms/${room.roomId}/members/${host.member_id}`, {
    headers: { ...headers, 'X-Op-Id': room.inviteKey, 'X-Base-Version': String(host.version) },
    data: {
      bank: { bank_name: '국민', account_no: FAKE_ACCOUNT, account_holder: '김지영' },
      kakaopay_link: LINK,
    },
  });
  expect(reply.status()).toBe(200);
}

const copied = (page: Page): Promise<string> => page.evaluate(() => navigator.clipboard.readText());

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
  const group = page.getByRole('button', { name: '단톡방 전체 메시지 복사' });
  const personal = page.getByRole('button', { name: '민수 개인 메시지 복사' });

  await group.click();
  await expect.poll(() => copied(page)).toContain('- 민수 → 지영: 10,000원');
  expect(await copied(page)).toContain('- 저녁 30,000원 (지영 결제, 3명)');
  for (const secret of [FAKE_ACCOUNT, LINK, 'key='])
    expect(await copied(page)).not.toContain(secret);
  await personal.click();
  await expect.poll(() => copied(page)).toContain('민수 님 정산 내역');
  expect(await copied(page)).toContain('→ 내 몫 10,000원 (지영 결제)');
  expect(await copied(page)).not.toContain(FAKE_ACCOUNT);
  expect(sheetRequests).toHaveLength(0);

  const accounts = page.getByRole('switch', { name: /^계좌번호 · 카카오페이 링크 넣기/ });
  await expect(accounts).toHaveAttribute('aria-checked', 'false');
  await accounts.click();
  await expect(group).toBeEnabled();
  expect(sheetRequests).toHaveLength(1);
  await group.click();
  await expect.poll(() => copied(page)).toContain(`국민 ${FAKE_ACCOUNT} (예금주 김지영)`);
  expect(await copied(page)).toContain(LINK);
  await personal.click();
  await expect.poll(() => copied(page)).toContain('민수 님 정산 내역');
  expect(await copied(page)).toContain(`국민 ${FAKE_ACCOUNT}`);
  // 복사한 글에만 있고 화면과 저장소에는 없다.
  await expect(page.locator('body')).not.toContainText(FAKE_ACCOUNT);
  const stored = await storageDump(page);
  for (const secret of [FAKE_ACCOUNT, 'qr.kakaopay.com', '김지영']) {
    expect(stored).not.toContain(secret);
  }

  await accounts.click();
  await group.click();
  await expect.poll(() => copied(page)).not.toContain(FAKE_ACCOUNT);
});

test('클립보드가 막히면 직접 복사할 수 있게 내용을 보여 준다', async ({ page }) => {
  await setUp(page);
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    document.execCommand = () => false;
  });
  await page.getByRole('button', { name: '민수 개인 메시지 복사' }).click();
  await expect(page.getByLabel('민수 개인 메시지 복사 직접 복사')).toHaveValue(/민수 님 정산 내역/);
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
    '멤버별 분담',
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
  await addSheet.getByRole('button', { name: '닫기' }).click();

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
  const uploads: { type: string; size: number }[] = [];
  const writes: string[] = [];
  await page.route('**/receipt-ocr', async (route) => {
    const request = route.request();
    uploads.push({
      type: request.headers()['content-type'] ?? '',
      size: request.postDataBuffer()?.length ?? 0,
    });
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
  const photo = await page.screenshot();
  await page.reload();
  await page.getByRole('button', { name: '지출 추가' }).click();

  await expect(addSheet).toContainText(
    '사진은 인식을 위해 Google AI로 전송되며 저장되지 않습니다.',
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
  expect(uploads[0]?.type).toMatch(/^image\/(webp|jpeg)$/);
  expect(uploads[0]?.size).toBeGreaterThan(0);
  expect(uploads[0]?.size).toBeLessThanOrEqual(500 * 1024);
  // 인식만으로는 저장하지 않는다.
  expect(writes.filter((path) => path.endsWith('/expenses'))).toHaveLength(0);

  await addSheet.getByRole('textbox', { name: '금액', exact: true }).fill('46000');
  await addSheet.getByRole('button', { name: '추가하기' }).click();
  await expect(addSheet).toBeHidden();
  await expect(expenseRow(page, '흑돼지 식당')).toContainText('46,000원');
});
