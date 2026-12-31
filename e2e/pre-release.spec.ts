/** 배포 전 보완: 확정 뒤 잔액, 사용 코드, 나눠 보내기, 안내 문구. */
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import {
  addExpense,
  allowClipboard,
  copied,
  copyMessage,
  createRoom,
  expenseRow,
  openTab,
  comeBack,
  confirmIn,
  joinRoom,
  lockRoom,
  newPhone,
} from './helpers';
import type { Room } from './helpers';

async function lock(page: Page): Promise<void> {
  await lockRoom(page);
}

const balance = (page: Page, name: string) =>
  page.getByRole('listitem', { name: `${name} 잔액`, exact: true });

/** 송금 시트를 열어 금액을 묻는 데까지 누른다. 참여자는 보낸 것을, 총무는 받은 것을 적는다. */
async function ask(page: Page, line: string, opener: '송금하기' | '받기 · QR') {
  await page.getByRole('button', { name: `${line} ${opener}` }).click();
  const sheet = page.getByRole('dialog', { name: line });
  const receiving = opener === '받기 · QR';
  await sheet.getByRole('button', { name: receiving ? '받았어요' : '송금했어요' }).click();
  return {
    sheet,
    amount: sheet.getByRole('textbox', { name: receiving ? '받은 금액' : '보낸 금액' }),
    record: sheet.getByRole('button', { name: receiving ? '네, 받았어요' : '네, 보냈어요' }),
  };
}

test('확정 → 나눠 보내기 → 받음 확인 → 총무가 받은 돈 기록 → 새로고침: 전체 잔액·내 몫·개인 메시지가 0원이 된다', async ({
  page,
  browser,
  context,
  browserName,
}) => {
  await allowClipboard(context, browserName);
  const room = await createRoom(page, ['지영', '민수']);
  await addExpense(page, '20000', '저녁');
  await lock(page);
  await openTab(page, '정산 현황');
  await expect(balance(page, '민수')).toContainText('보낼 돈 10,000원');

  // 기본값은 남은 전액이고, 그보다 많이는 적을 수 없다.
  const [phone, guest] = await newPhone(browser);
  await joinRoom(guest, room, '민수');
  await openTab(guest, '정산 현황');
  const { sheet, amount, record } = await ask(guest, '민수 → 지영', '송금하기');
  await expect(amount).toHaveValue('10,000');
  await amount.fill('10001');
  await expect(sheet.getByRole('alert')).toContainText('남은 금액 10,000원까지만');
  await expect(record).toBeDisabled();
  await amount.fill('');
  await expect(record).toBeDisabled();
  await amount.fill('4000');
  await record.click();
  await expect(sheet).toBeHidden();
  await phone.close();
  await comeBack(page);
  const line = page.getByRole('listitem', { name: '민수 → 지영', exact: true });
  await expect(line).toContainText('확인 대기 4,000원 · 남은 금액 6,000원');
  // 확인 전이라 잔액은 그대로지만, 이미 적은 송금이 있다는 것을 함께 보여 준다.
  await expect(balance(page, '민수')).toContainText('보낼 돈 10,000원확인 대기 4,000원');
  await expect(balance(page, '지영')).toContainText('확인 대기 4,000원');
  await page.getByRole('button', { name: '받음 확인' }).click();
  await expect(balance(page, '민수')).toContainText('보낼 돈 6,000원');
  await expect(balance(page, '지영')).toContainText('받을 돈 6,000원');

  // 총무가 직접 적은 받은 돈은 바로 확인 완료다.
  const rest = await ask(page, '민수 → 지영', '받기 · QR');
  await expect(rest.amount).toHaveValue('6,000');
  await rest.record.click();
  await expect(rest.sheet).toBeHidden();
  await expect(page.getByRole('button', { name: '받음 확인' })).toHaveCount(0);
  await expect(page.getByLabel('송금 현황')).toContainText('남은 금액0원');

  await page.reload();
  await openTab(page, '정산 현황');
  for (const name of ['지영', '민수']) {
    await expect(balance(page, name)).toContainText('송금 완료');
  }
  const mine = page.getByRole('heading', { name: '내 몫 · 지영' }).locator('..');
  await expect(line).toContainText('송금 완료 · 총무가 10,000원을 확인했어요');
  await expect(mine).toContainText('송금 완료');
  await expect(mine).toContainText('받은 송금10,000원');
  // 송금 뒤 내용이 바뀌었다는 잘못된 경고가 없다.
  await expect(page.getByText('송금한 뒤 내용이 바뀌었어요', { exact: false })).toHaveCount(0);
  const personal = page.getByRole('button', { name: '민수 개인 메시지 만들기' });
  expect(await copyMessage(page, personal)).toContain('이미 보낸 돈 10,000원');
  expect(await copied(page)).toContain('■ 정산 결과\n- 주고받을 돈이 없어요');

  // 확인한 기록의 취소는 확인 대기로 돌아가는 것이 아니라 무효다.
  const first = page.getByRole('listitem', { name: '민수 → 지영 4,000원' });
  await first.getByRole('button', { name: '기록 취소' }).click();
  await confirmIn(first, '기록 취소하기');
  await expect(first).toContainText('취소됨');
  await expect(balance(page, '민수')).toContainText('보낼 돈 4,000원');
});

/** 로컬 서버에는 GEMINI_API_KEY 가 없다. 방 조회의 표시만 바꾼다. */
async function openOcr(page: Page, room: Room): Promise<void> {
  await page.route(
    (url) => url.pathname === `/api/rooms/${room.roomId}`,
    async (route) => {
      const response = await route.fetch();
      const json = { ocr_enabled: true, ocr_requires_code: true };
      await route.fulfill({
        response,
        json: { ...((await response.json()) as object), ...json },
      });
    },
  );
}

test('영수증 사용 코드: 카메라보다 먼저 서버에 확인하고, 틀리면 시트에 바로 알리고, 맞으면 다시 묻지 않는다', async ({
  page,
}) => {
  const room = await createRoom(page);
  await openOcr(page, room);
  const codes: (string | undefined)[] = [];
  await page.route('**/receipt-ocr', async (route) => {
    const code = route.request().headers()['x-ocr-passcode'];
    codes.push(code);
    await (code === 'right-code'
      ? route.fulfill({
          json: {
            draft: { total: '45000', currency: 'KRW', merchant: '식당', date: null, items: [] },
          },
        })
      : route.fulfill({
          status: 403,
          json: { error: { code: 'OCR_CODE_INVALID', message: '코드가 맞지 않아요.' } },
        }));
  });
  const checked: string[] = [];
  await page.route('**/api/ocr/verify', async (route) => {
    const code = route.request().headers()['x-ocr-passcode'] ?? '';
    checked.push(`${route.request().method()} ${code}`);
    await (code === 'right-code'
      ? route.fulfill({ json: { ok: true } })
      : route.fulfill({ json: { ok: false } }));
  });
  const photo = { name: 'r.png', mimeType: 'image/png', buffer: await page.screenshot() };
  const stored = () => page.evaluate(() => localStorage.getItem('dutchday:ocr-code:v1'));
  await page.reload();
  await page.getByRole('button', { name: '지출 추가' }).click();
  const sheet = page.getByRole('dialog', { name: '지출 추가' });
  const ask = page.getByRole('dialog', { name: '영수증 자동 인식 (시범 기능)' });
  const input = ask.getByPlaceholder('사용 코드 입력');
  let choosers = 0;
  page.on('filechooser', () => (choosers += 1));

  await sheet.getByRole('button', { name: '영수증 촬영' }).click();
  await expect(ask).toContainText(
    '아직 일부 사용자에게만 열려 있어요. 안내받은 사용 코드를 한 번만 입력하면 이 기기에서 바로 쓸 수 있어요.',
  );
  await expect(input).toBeFocused();
  expect(choosers).toBe(0);
  // Esc 는 겹친 시트 중 위의 것만 닫는다.
  await input.press('Escape');
  await expect(ask).toBeHidden();
  await expect(sheet).toBeVisible();

  await sheet.getByRole('button', { name: '영수증 촬영' }).click();
  await input.fill('wrong-code');
  await ask.getByRole('button', { name: '확인' }).click();
  await expect(ask.getByRole('alert')).toHaveText('코드가 맞지 않아요. 다시 확인해 주세요.');
  // 한 글자만 고칠 수 있게 적은 값은 남는다.
  await expect(input).toHaveValue('wrong-code');
  expect(await stored()).toBeNull();
  // 틀린 코드로는 카메라도, 인식 요청도 없다.
  expect(choosers).toBe(0);
  expect(codes).toEqual([]);

  await input.fill(' right-code ');
  let chooser = page.waitForEvent('filechooser');
  await input.press('Enter');
  await (await chooser).setFiles(photo);
  await expect(sheet.getByRole('textbox', { name: '금액', exact: true })).toHaveValue('45,000');
  expect(await stored()).toBe('"right-code"');
  expect(codes).toEqual(['right-code']);
  expect(checked).toEqual(['POST wrong-code', 'POST right-code']);

  // 새로고침해도 이 기기에서는 다시 묻지 않는다.
  await page.reload();
  chooser = page.waitForEvent('filechooser');
  await sheet.getByRole('button', { name: '영수증 촬영' }).click();
  await chooser;
  await expect(ask).toBeHidden();

  // 사진 선택은 카메라를 부르지 않는 입력을 쓴다.
  chooser = page.waitForEvent('filechooser');
  await sheet.getByRole('button', { name: '사진 선택' }).click();
  const picker = (await chooser).element();
  expect(await picker.getAttribute('capture')).toBeNull();
  expect(await picker.getAttribute('accept')).toBe('image/*');

  // 저장한 코드를 서버가 나중에 거부하면 지우고 다시 묻는다.
  await page.evaluate(() => localStorage.setItem('dutchday:ocr-code:v1', '"old-code"'));
  await (await chooser).setFiles(photo);
  await expect(ask.getByRole('alert')).toHaveText('코드가 맞지 않아요. 다시 확인해 주세요.');
  expect(await stored()).toBeNull();
});

test('회비: 안내는 스스로 닫히고, 총무 본인의 회비는 회비 입금으로 적힌다', async ({ page }) => {
  await createRoom(page, ['지영', '민수']);
  await openTab(page, '정산 현황');
  await page.getByRole('button', { name: '회비 · 미리 보낸 돈 적기' }).click();
  const sheet = page.getByRole('dialog', { name: '회비 · 미리 보낸 돈' });
  await sheet.getByRole('textbox', { name: '한 사람이 낸 금액' }).fill('50000');
  await sheet.getByRole('button', { name: '기록하기' }).click();
  const toast = page.getByRole('status').filter({ hasText: '기록했어요.' });
  await expect(toast.getByRole('button', { name: '안내 닫기' })).toBeVisible();
  await expect(toast).toBeHidden({ timeout: 6000 });
  await expect(page.getByRole('listitem', { name: '지영 · 회비 입금 50,000원' })).toBeVisible();
  await expect(page.getByRole('listitem', { name: '민수 → 지영 50,000원' })).toBeVisible();
  await expect(page.getByText('지영 → 지영')).toHaveCount(0);
});

test("금액의 '-' 와 100엔 환율 오입력을 그 자리에서 알려 준다", async ({ page }) => {
  await createRoom(page);
  await page.getByRole('button', { name: '지출 추가' }).click();
  const sheet = page.getByRole('dialog', { name: '지출 추가' });
  const amount = sheet.getByRole('textbox', { name: '금액', exact: true });
  const refund = sheet.getByRole('switch', { name: /^환불·취소된 돈/ });
  const minusHint = sheet.getByText('환불은 아래 ‘환불·취소된 돈’ 스위치를 켜 주세요.');
  await expect(refund).toHaveCount(0);
  await amount.pressSequentially('-');
  await expect(minusHint).toBeVisible();
  // 안내가 가리키는 스위치가 펼쳐져 있다.
  await expect(refund).toBeVisible();
  await amount.pressSequentially('1000');
  await expect(amount).toHaveValue('1,000');
  await expect(minusHint).toBeHidden();

  await sheet.getByLabel('통화', { exact: true }).selectOption('JPY');
  const rate = sheet.getByLabel('환율 (100 JPY에 몇 원)');
  const rateHint = sheet.getByText('100엔 기준 환율이에요. 예: 925');
  await rate.fill('9.25');
  await expect(rateHint).toBeVisible();
  await rate.fill('925');
  await expect(rateHint).toBeHidden();
  await sheet.getByLabel('현지 금액 (JPY)').pressSequentially('-');
  await expect(minusHint).toBeVisible();
});

test('지출 추가 버튼은 어느 스크롤 위치에서도 줄의 금액만 가리지 않는다', async ({ page }) => {
  await createRoom(page);
  for (let i = 1; i <= 9; i += 1) await addExpense(page, '12345', `항목${i}`);
  /** 내용은 보이는데 금액은 다른 것에 덮인 줄. */
  const covered = (): Promise<string[]> =>
    page.evaluate(() =>
      [...document.querySelectorAll('[role=tabpanel] li button')]
        .filter((row) => {
          const { left, right, top, height } = row.getBoundingClientRect();
          const seen = (x: number): boolean =>
            row.contains(document.elementFromPoint(x, top + height / 2));
          return seen(left + 10) !== seen(right - 10);
        })
        .map((row) => row.textContent ?? ''),
    );
  const bottom = await page.evaluate(
    () => document.documentElement.scrollHeight - window.innerHeight,
  );
  expect(bottom).toBeGreaterThan(0);
  for (let y = 0; y < bottom; y += 20) {
    await page.evaluate((top) => window.scrollTo(0, top), y);
    expect(await covered(), `스크롤 ${y}`).toEqual([]);
  }
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const last = await expenseRow(page, '항목9').boundingBox();
  const button = await page.getByRole('button', { name: '지출 추가' }).boundingBox();
  expect((last?.y ?? 0) + (last?.height ?? 0)).toBeLessThan(button?.y ?? 0);
});
