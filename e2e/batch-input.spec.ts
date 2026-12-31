/**
 * 여러 건 자동 입력: 갤러리의 영수증 여러 장, 한 번에 말한 여러 차수, 한 번에 확인해 등록하는 시트.
 * 인식 API 와 Gemini Live 의 WebSocket 은 모킹하며 외부로 나가지 않는다.
 */
import { expect, test } from '@playwright/test';
import type { Locator, Page, Route } from '@playwright/test';
import {
  confirmIn,
  createRoom,
  expectCleanLayout,
  expenseRow,
  openQuick,
  quickStatus,
  roomStatus,
  storageDump,
  watchErrors,
  openGuide,
} from './helpers';
import { fakeLive, fakeMicrophone, fakeToken, micStopped, speak } from './voice-fakes';

test.use({ viewport: { width: 390, height: 844 } });

const SHEET = '지출 여러 건 확인';
/** 인식 API 가 차례로 돌려줄 답. */
type Receipt = {
  merchant: string;
  total: string | null;
  currency?: string;
  time?: string;
  paid_at?: string;
  uncertain?: boolean;
};
/** 사진 한 장의 답: 영수증 하나, 영수증 여럿, 또는 오류. */
type Answer = Receipt | { receipts: Receipt[] } | [number, string, string];

/** 밖으로 나가려는 HTTP 요청을 막고 모은다. */
async function blockOutside(page: Page): Promise<string[]> {
  const outside: string[] = [];
  await page.route(
    (url) => /googleapis\.com$/.test(url.hostname),
    (route) => {
      outside.push(route.request().url());
      return route.abort();
    },
  );
  return outside;
}

/** 몇 번 불렀는지 돌려준다. hold 번째 답은 보내지 않고 붙잡아 둔다. */
async function fakeScan(page: Page, path: string, answers: readonly Answer[], hold?: number) {
  const seen = { calls: 0 };
  await page.route(path, async (route: Route) => {
    const answer = answers[seen.calls];
    seen.calls += 1;
    if (seen.calls === hold) return;
    if (!answer) return route.abort();
    if (Array.isArray(answer)) {
      const [status, code, message] = answer;
      return route.fulfill({ status, json: { error: { code, message } } });
    }
    const drafts = ('receipts' in answer ? answer.receipts : [answer]).map((receipt) => ({
      currency: 'KRW',
      date: null,
      time: null,
      uncertain: false,
      items: [],
      ...receipt,
    }));
    return route.fulfill({ json: { draft: drafts[0], drafts } });
  });
  return seen;
}

async function pickPhotos(page: Page, scope: Page | Locator, count: number): Promise<void> {
  const buffer = await page.screenshot();
  const chooser = page.waitForEvent('filechooser');
  await scope.getByRole('button', { name: '사진 선택' }).click();
  const opened = await chooser;
  expect(opened.isMultiple()).toBe(true);
  await opened.setFiles(
    Array.from({ length: count }, (_, i) => ({
      name: `r${i}.png`,
      mimeType: 'image/png',
      buffer,
    })),
  );
}

const card = (sheet: Locator, at: number): Locator =>
  sheet.getByRole('listitem', { name: `지출 ${at}`, exact: true });

/** 1행은 금액, 2행은 넓은 내용과 96px 차수다. Tab(iOS 키패드의 ∨)도 이 순서로 옮긴다. */
async function expectEntryRows(amount: Locator, title: Locator, round: Locator): Promise<void> {
  const [first, left, right] = await Promise.all(
    [amount, title, round].map(async (input) => (await input.boundingBox())!),
  );
  expect(first!.y + first!.height).toBeLessThanOrEqual(left!.y);
  expect(Math.abs(left!.y - right!.y)).toBeLessThanOrEqual(1);
  expect(left!.x + left!.width).toBeLessThanOrEqual(right!.x);
  expect(Math.round(right!.width)).toBe(96);
  expect(left!.width).toBeGreaterThan(right!.width);
  await amount.focus();
  await amount.press('Tab');
  await expect(title).toBeFocused();
  await title.press('Tab');
  await expect(round).toBeFocused();
}

async function openAdd(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: '지출 추가' }).click();
  return page.getByRole('dialog', { name: '지출 추가' });
}

test('방: 영수증 여러 장을 차례로 읽어 고치고, 고른 것만 한 번에 등록한다', async ({ page }) => {
  const errors = watchErrors(page);
  const outside = await blockOutside(page);
  await roomStatus(page);
  const seen = await fakeScan(page, '**/receipt-ocr', [
    { merchant: '흑돼지 식당', total: '45000' },
    [422, 'OCR_NO_RECEIPT', '영수증을 읽지 못했어요.'],
    { merchant: '카페', total: null },
    { merchant: '라멘집', total: '3000', currency: 'JPY' },
    { merchant: '편의점', total: '7000' },
  ]);
  await createRoom(page);
  await page.reload();
  const add = await openAdd(page);
  await pickPhotos(page, add, 6);

  const sheet = page.getByRole('dialog', { name: SHEET });
  await expect(sheet.getByText('지출 4건을 읽었어요. 금액을 꼭 확인해 주세요.')).toBeVisible();
  await expect(add).toBeHidden();
  expect(seen.calls).toBe(5);
  await expect(sheet.getByText('사진은 한 번에 5장까지예요. 앞의 5장만 읽었어요.')).toBeVisible();
  await expect(sheet.getByText('2번째 사진: 영수증을 읽지 못했어요.')).toBeVisible();
  await expect(card(sheet, 2).getByText('금액 누락')).toBeVisible();
  await expect(card(sheet, 3).getByText('외화 환산 확인 필요')).toBeVisible();
  // 금액이나 환율을 적어야 하는 카드는 펼쳐져 있다.
  await expectCleanLayout(page, '방 · 여러 건 확인');

  await sheet.getByRole('button', { name: '4건 한 번에 등록' }).click();
  await expect(card(sheet, 2).getByRole('alert')).toHaveText('금액을 입력해 주세요.');
  await expect(card(sheet, 3).getByRole('alert')).toHaveText('환율을 확인해 주세요.');

  // 처음 걸린 건의 고칠 칸으로 데려간다.
  const amount = card(sheet, 2).getByRole('textbox', { name: '금액', exact: true });
  const title = card(sheet, 2).getByRole('textbox', { name: '내용' });
  const round = card(sheet, 2).getByRole('textbox', { name: '차수' });
  await expect(amount).toBeFocused();
  await expect(amount).toBeInViewport({ ratio: 1 });
  await expectEntryRows(amount, title, round);
  await amount.fill('12000');
  await title.fill('디저트 카페');
  // Enter 로 금액 → 내용 → 차수로 옮기고, 차수에서는 등록하지 않고 초점만 시트로 돌린다.
  await amount.press('Enter');
  await expect(title).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(round).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(sheet).toBeFocused();
  await card(sheet, 2)
    .getByRole('group', { name: '결제한 사람' })
    .getByRole('button', { name: '민수', exact: true })
    .click();
  await card(sheet, 2)
    .getByRole('group', { name: '함께한 사람' })
    .getByRole('button', { name: '수진', exact: true })
    .click();
  await expect(card(sheet, 2)).toContainText('민수 결제 · 2명 (수진 빼고)');
  // 외화 카드도 현지 금액이 먼저다.
  await expectEntryRows(
    card(sheet, 3).getByRole('textbox', { name: '현지 금액 (JPY)' }),
    card(sheet, 3).getByRole('textbox', { name: '내용' }),
    card(sheet, 3).getByRole('textbox', { name: '차수' }),
  );
  await card(sheet, 3).getByRole('textbox', { name: /^환율/ }).fill('900');
  await expect(card(sheet, 3).getByText('27,000원').first()).toBeVisible();
  await sheet.getByRole('checkbox', { name: '편의점 등록' }).uncheck();
  await expect(sheet.getByRole('status', { name: '선택한 지출' })).toHaveText(
    '선택한 3건 합계 84,000원',
  );
  await expectCleanLayout(page, '방 · 여러 건 고치기');
  // 읽은 초안은 저장하지 않는다.
  expect(await storageDump(page)).not.toContain('라멘집');

  await sheet.getByRole('button', { name: '3건 한 번에 등록' }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByText('지출 3건을 등록했어요.')).toBeVisible();
  await expect(expenseRow(page, '흑돼지 식당')).toContainText('45,000원');
  await expect(expenseRow(page, '디저트 카페')).toContainText('민수 결제 · 2명');
  await expect(expenseRow(page, '라멘집')).toContainText('27,000원');
  await expect(expenseRow(page, '편의점')).toHaveCount(0);
  expect(errors).toEqual([]);
  expect(outside).toEqual([]);
});

test('방: 사진 한 장은 시트 없이 폼에 바로 채운다', async ({ page }) => {
  await roomStatus(page);
  await fakeScan(page, '**/receipt-ocr', [{ merchant: '흑돼지 식당', total: '45000' }]);
  await createRoom(page);
  await page.reload();
  const add = await openAdd(page);
  await pickPhotos(page, add, 1);
  await expect(add.getByRole('textbox', { name: '금액', exact: true })).toHaveValue('45,000');
  await expect(page.getByRole('dialog', { name: SHEET })).toHaveCount(0);
});

test('방: 사진 한 장의 영수증 셋을 나눠, 원본과 견줘 고치고 한 번에 등록한다', async ({ page }) => {
  const errors = watchErrors(page);
  const outside = await blockOutside(page);
  await roomStatus(page);
  await fakeScan(page, '**/receipt-ocr', [
    {
      receipts: [
        { merchant: '흑돼지 식당', total: '120000', time: '18:32' },
        { merchant: '카페', total: '24000', uncertain: true },
        { merchant: '택시', total: '9000' },
      ],
    },
  ]);
  // WebKit 은 Blob 요청 본문을 Playwright 에 알려 주지 않으므로 보낸 사진은 화면 안에서 잰다.
  await page.addInitScript(() => {
    const send = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      if (init?.body instanceof Blob) {
        const { width, height } = await createImageBitmap(init.body);
        document.documentElement.dataset.upload = JSON.stringify([width, height, init.body.size]);
      }
      return send(input, init);
    };
  });
  await createRoom(page);
  await page.reload();
  const add = await openAdd(page);
  await openGuide(add);
  await expect(add.getByText(/겹치지 않게 2~3장을 나란히 찍어도 돼요/)).toBeVisible();
  await expectCleanLayout(page, '방 · 영수증 안내');

  // 휴대전화 사진 크기의, 글자가 빽빽한 영수증 셋.
  const photo = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 4000;
    canvas.height = 3000;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#8a6f52';
    context.fillRect(0, 0, 4000, 3000);
    for (let at = 0; at < 3; at += 1) {
      const left = 150 + at * 1280;
      context.fillStyle = '#fdfdf8';
      context.fillRect(left, 100, 1150, 2800);
      context.fillStyle = '#222';
      context.font = '52px monospace';
      for (let line = 0; line < 44; line += 1) {
        context.fillText(
          `${line * 7919} 품목 ${(line * 104729) % 99999}원`,
          left + 40,
          190 + line * 62,
        );
      }
    }
    return canvas.toDataURL('image/jpeg', 0.92).split(',')[1]!;
  });
  const chooser = page.waitForEvent('filechooser');
  await add.getByRole('button', { name: '사진 선택' }).click();
  await (
    await chooser
  ).setFiles({ name: 'three.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(photo, 'base64') });

  const sheet = page.getByRole('dialog', { name: SHEET });
  await expect(
    sheet.getByText('사진 1장에서 지출 3건을 읽었어요. 금액을 꼭 확인해 주세요.'),
  ).toBeVisible();
  await expect(add).toBeHidden();
  const [width = 0, , bytes = 0] = JSON.parse(
    (await page.locator('html').getAttribute('data-upload')) ?? '[]',
  ) as number[];
  expect(width).toBeGreaterThanOrEqual(1600);
  expect(width).toBeLessThanOrEqual(2048);
  expect(bytes).toBeLessThanOrEqual(500 * 1024);

  await expect(card(sheet, 1)).toContainText('1번째 사진 · 지출 1/3 · 18:32');
  await expect(sheet.getByText('금액 확인 필요')).toHaveCount(1);
  await expect(card(sheet, 2).getByText('금액 확인 필요')).toBeVisible();
  await expectCleanLayout(page, '방 · 나눈 영수증');

  await card(sheet, 2).getByRole('button', { name: '카페 원본 사진 크게 보기' }).click();
  const viewer = page.getByRole('dialog', { name: '원본 사진' });
  const image = viewer.getByRole('img', { name: '카페 영수증 사진' });
  // CSP 가 막지 않고 실제로 그려진다.
  await expect
    .poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth))
    .toBe(width);
  const before = (await image.boundingBox())?.width ?? 0;
  await viewer.getByRole('button', { name: '사진 확대' }).click();
  await expect
    .poll(async () => ((await image.boundingBox())?.width ?? 0) / before)
    .toBeGreaterThan(1.9);
  // 키운 사진은 사진 칸 안에서만 움직인다.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await viewer.getByRole('textbox', { name: '금액' }).fill('21000');
  await viewer.getByRole('button', { name: '확인했어요' }).click();
  await expect(viewer).toBeHidden();
  await expect(sheet.getByText('금액 확인 필요')).toHaveCount(0);

  await sheet.getByRole('button', { name: '3건 한 번에 등록' }).click();
  await expect(sheet).toBeHidden();
  await expect(expenseRow(page, '흑돼지 식당')).toContainText('120,000원');
  await expect(expenseRow(page, '카페')).toContainText('21,000원');
  await expect(expenseRow(page, '택시')).toContainText('9,000원');
  expect(await storageDump(page)).not.toContain('blob:');
  expect(errors).toEqual([]);
  expect(outside).toEqual([]);
});

test('방: 결제내역 캡처 한 장의 5건에서 개인 결제 2건을 빼고 3건을 등록한다', async ({ page }) => {
  const errors = watchErrors(page);
  await roomStatus(page);
  await fakeScan(page, '**/receipt-ocr', [
    {
      receipts: [
        { merchant: '흑돼지 식당', total: '120000' },
        { merchant: '개인 구독', total: '9900' },
        { merchant: '카페', total: '24000' },
        { merchant: '약국', total: '5000' },
        { merchant: '택시', total: '9000' },
      ],
    },
  ]);
  await createRoom(page);
  await page.reload();
  const add = await openAdd(page);
  await openGuide(add);
  await expect(add.getByText(/카드·은행 결제내역 캡처/)).toBeVisible();
  await pickPhotos(page, add, 1);

  const sheet = page.getByRole('dialog', { name: SHEET });
  await expect(sheet.getByText(/^사진 1장에서 지출 5건을 읽었어요/)).toBeVisible();
  await sheet.getByRole('checkbox', { name: '개인 구독 등록' }).uncheck();
  await sheet.getByRole('checkbox', { name: '약국 등록' }).uncheck();
  await expect(sheet.getByRole('status', { name: '선택한 지출' })).toHaveText(
    '선택한 3건 합계 153,000원',
  );
  await expectCleanLayout(page, '방 · 결제내역 캡처');
  await sheet.getByRole('button', { name: '3건 한 번에 등록' }).click();
  await expect(sheet).toBeHidden();
  for (const title of ['흑돼지 식당', '카페', '택시']) {
    await expect(expenseRow(page, title)).toHaveCount(1);
  }
  for (const title of ['개인 구독', '약국']) await expect(expenseRow(page, title)).toHaveCount(0);
  expect(errors).toEqual([]);
});

/** 카드 앱처럼 최신이 위인 목록. */
const NIGHT: Answer = {
  receipts: [
    { merchant: '노래방', total: '30000', paid_at: '2026-12-20 23:10' },
    { merchant: '회', total: '80000', paid_at: '2026-12-20 21:20' },
    { merchant: '개인 약국', total: '5000', paid_at: '2026-12-20 20:00' },
    { merchant: '삼겹살', total: '60000', paid_at: '2026-12-20 19:05' },
  ],
};

for (const place of ['방', '빠른 정산'] as const) {
  test(`${place}: 역순 결제내역을 시간순으로 놓고 1차·2차·3차를 붙여 등록한다`, async ({
    page,
  }) => {
    const errors = watchErrors(page);
    let scope: Page | Locator = page;
    if (place === '방') {
      await roomStatus(page);
      await fakeScan(page, '**/receipt-ocr', [NIGHT]);
      await createRoom(page);
      await page.reload();
      scope = await openAdd(page);
    } else {
      await quickStatus(page, false);
      await fakeScan(page, '**/api/ocr/scan', [NIGHT]);
      await openQuick(page);
    }
    await pickPhotos(page, scope, 1);

    const sheet = page.getByRole('dialog', { name: SHEET });
    await expect(sheet.getByRole('checkbox', { name: '제목 앞에 1차·2차 붙이기' })).toBeChecked();
    for (const [at, title] of ['삼겹살', '개인 약국', '회', '노래방'].entries()) {
      await expect(card(sheet, at + 1)).toContainText(title);
      await expect(card(sheet, at + 1).getByText(`${at + 1}차`, { exact: true })).toBeVisible();
    }
    await sheet.getByRole('checkbox', { name: '개인 약국 등록' }).uncheck();
    await expect(card(sheet, 2).getByText(/^\d차$/)).toHaveCount(0);
    await expect(card(sheet, 3).getByText('2차', { exact: true })).toBeVisible();
    await expect(card(sheet, 4).getByText('3차', { exact: true })).toBeVisible();
    await expectCleanLayout(page, `${place} · 차수 붙이기`);
    await sheet.getByRole('button', { name: '3건 한 번에 등록' }).click();
    await expect(sheet).toBeHidden();
    for (const title of ['1차 삼겹살', '2차 회', '3차 노래방']) {
      if (place === '방') await expect(expenseRow(page, title)).toHaveCount(1);
      else await expect(page.getByText(title, { exact: true }).first()).toBeVisible();
    }
    await expect(page.getByText('개인 약국')).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test('빠른 정산: 사진 두 장에서 두 건씩 읽어 네 건을 한 번에 넣는다', async ({ page }) => {
  const errors = watchErrors(page);
  await quickStatus(page, false);
  await fakeScan(page, '**/api/ocr/scan', [
    {
      receipts: [
        { merchant: '고깃집', total: '45000' },
        { merchant: '카페', total: '9000' },
      ],
    },
    {
      receipts: [
        { merchant: '노래방', total: '30000' },
        { merchant: '편의점', total: '7000' },
      ],
    },
  ]);
  await openQuick(page);
  await expectCleanLayout(page, '빠른 정산 · 영수증 안내');
  await pickPhotos(page, page, 2);
  const sheet = page.getByRole('dialog', { name: SHEET });
  await expect(sheet.getByText(/^사진 2장에서 지출 4건을 읽었어요/)).toBeVisible();
  await expect(card(sheet, 3)).toContainText('노래방');
  await expect(card(sheet, 3)).toContainText('2번째 사진 · 지출 1/2');
  await expectCleanLayout(page, '빠른 정산 · 나눈 영수증');
  await sheet.getByRole('button', { name: '4건 한 번에 등록' }).click();
  await expect(page.getByRole('heading', { name: '지출 4건' })).toBeVisible();
  await expect(page.getByText('4차 편의점', { exact: true }).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test('방: 여러 차수를 말해 등록하다 끊기면, 남은 건만 다시 등록한다', async ({ page }) => {
  const errors = watchErrors(page);
  const outside = await blockOutside(page);
  await fakeMicrophone(page);
  const live = await fakeLive(page);
  await fakeToken(page, null);
  await roomStatus(page);
  await createRoom(page);
  await page.reload();
  const add = await openAdd(page);
  live.answer = {
    expenses: [
      { title: '고기집', roundLabel: '1차', amountKrw: 120_000, payerName: '민수' },
      {
        title: '카페',
        roundLabel: '2차',
        amountKrw: 24_000,
        payerName: '철수',
        excludedNames: ['민수'],
      },
      { title: '노래방', roundLabel: '3차', amountKrw: 30_000, payerName: '수진' },
    ],
  };
  await add.getByRole('button', { name: '말로 적기' }).click();
  const panel = add.getByRole('group', { name: '말로 적기' });
  await expect(panel.getByRole('timer')).toHaveText(/^0:0\d \/ 1:00$/);
  await expect(panel.getByText(/여러 건을 이어서 말해도 돼요/)).toBeVisible();
  await expectCleanLayout(page, '방 · 녹음 중');
  await page.waitForTimeout(300);
  await panel.getByRole('button', { name: '끝내기' }).click();

  const sheet = page.getByRole('dialog', { name: SHEET });
  await expect(sheet.getByText(/^말한 내용에서 지출 3건을 찾았어요/)).toBeVisible();
  expect(await micStopped(page)).toBeGreaterThan(0);
  await expect(card(sheet, 1)).toContainText('민수 결제 · 3명');
  await expect(card(sheet, 2).getByText('미등록 이름')).toBeVisible();
  await expect(card(sheet, 2)).toContainText('지영 결제 · 2명 (민수 빼고)');
  await expectCleanLayout(page, '방 · 말한 여러 건');

  // 두 번째 건에서 끊긴다.
  const ops: string[] = [];
  let broken = true;
  await page.route('**/expenses', (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    ops.push(route.request().headers()['x-op-id'] ?? '');
    return broken && ops.length > 1 ? route.abort() : route.continue();
  });
  await sheet.getByRole('button', { name: '3건 한 번에 등록' }).click();
  await expect(sheet.getByText(/^3건 중 1건은 등록했어요\. 남은 2건은/)).toBeVisible();
  await expect(sheet.getByRole('checkbox', { name: /등록$/ })).toHaveCount(2);
  await expect(sheet.getByRole('checkbox', { name: '1차 · 고기집 등록' })).toHaveCount(0);
  await expectCleanLayout(page, '방 · 일부만 등록');

  broken = false;
  await sheet.getByRole('button', { name: '2건 한 번에 등록' }).click();
  await expect(sheet).toBeHidden();
  for (const title of ['고기집', '카페', '노래방']) {
    await expect(expenseRow(page, title)).toHaveCount(1);
  }
  // 끊긴 건은 같은 op_id 로 다시 보냈다.
  expect(new Set(ops).size).toBe(3);
  expect(errors).toEqual([]);
  expect(outside).toEqual([]);
});

test('빠른 정산: 한도를 넘으면 멈추고, 읽은 영수증만 한 번에 넣는다', async ({ page }) => {
  const errors = watchErrors(page);
  const outside = await blockOutside(page);
  await quickStatus(page, false);
  const seen = await fakeScan(page, '**/api/ocr/scan', [
    { merchant: '고깃집', total: '45000' },
    { merchant: '호텔 바', total: '30', currency: 'USD' },
    [429, 'RATE_LIMITED', '영수증 인식을 너무 자주 했어요.'],
  ]);
  await openQuick(page);
  // 적던 한 건은 여러 건을 넣은 뒤에도 남는다.
  await page.getByRole('textbox', { name: '내용' }).fill('적던 것');
  await pickPhotos(page, page, 4);

  const sheet = page.getByRole('dialog', { name: SHEET });
  await expect(
    sheet.getByText('영수증 인식을 너무 자주 했어요. (2장을 읽지 못했어요)'),
  ).toBeVisible();
  expect(seen.calls).toBe(3);
  await expect(card(sheet, 2).getByText('외화 환산 확인 필요')).toBeVisible();
  await card(sheet, 2).getByRole('textbox', { name: '금액' }).fill('42000');
  await expectCleanLayout(page, '빠른 정산 · 여러 건 확인');
  await sheet.getByRole('button', { name: '2건 한 번에 등록' }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole('heading', { name: '지출 2건' })).toBeVisible();
  await expect(page.getByText('1차 고깃집', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('2차 호텔 바', { exact: true }).first()).toBeVisible();
  await expect(page.getByRole('textbox', { name: '내용' })).toHaveValue('적던 것');
  await expectCleanLayout(page, '빠른 정산 · 등록한 뒤');
  expect(errors).toEqual([]);
  expect(outside).toEqual([]);
});

test('빠른 정산: 읽는 중에 취소하면 읽은 것만 남고, 닫을 때 앱 안에서 묻는다', async ({ page }) => {
  await quickStatus(page, false);
  const seen = await fakeScan(
    page,
    '**/api/ocr/scan',
    [
      { merchant: '고깃집', total: '45000' },
      { merchant: '카페', total: '9000' },
    ],
    2,
  );
  await openQuick(page);
  await pickPhotos(page, page, 3);
  await expect(page.getByText('2/3장 인식 중…')).toBeVisible();
  await expect(page.getByRole('button', { name: '지출 추가' })).toBeDisabled();
  await expectCleanLayout(page, '빠른 정산 · 읽는 중');
  await page.getByRole('button', { name: '인식 취소' }).click();

  const sheet = page.getByRole('dialog', { name: SHEET });
  await expect(sheet.getByText('취소해서 2장은 읽지 않았어요.')).toBeVisible();
  await expect(sheet.getByRole('checkbox')).toHaveCount(1);
  expect(seen.calls).toBe(2);
  await sheet.getByRole('button', { name: '닫기', exact: true }).click();
  await expectCleanLayout(page, '여러 건 확인 · 닫기 물음');
  await confirmIn(sheet, '계속 확인하기');
  await expect(sheet).toBeVisible();
  await sheet.getByRole('button', { name: '닫기', exact: true }).click();
  await confirmIn(sheet, '닫기');
  await expect(sheet).toBeHidden();
  await expect(page.getByRole('heading', { name: /^지출 \d+건$/ })).toHaveCount(0);
});

test('빠른 정산: 여러 건을 말해 하나를 빼고 넣는다. 한 건만 말하면 폼에 채운다', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await fakeMicrophone(page);
  const live = await fakeLive(page);
  await fakeToken(page, null);
  await quickStatus(page, false);
  await page.goto('/#/quick');
  await page.getByRole('button', { name: '바로 시작' }).click();
  live.answer = {
    expenses: [
      { title: '고기집', roundLabel: '1차', amountKrw: 120_000, payerName: '친구 1' },
      { title: '카페', roundLabel: '2차', amountKrw: 24_000, excludedNames: ['친구 2'] },
      { title: '택시', amountKrw: 9000 },
    ],
  };
  await speak(page, page);
  const sheet = page.getByRole('dialog', { name: SHEET });
  await expect(card(sheet, 1)).toContainText('친구 1 결제');
  await expect(card(sheet, 2)).toContainText('(친구 2 빼고)');
  await sheet.getByRole('checkbox', { name: '택시 등록' }).uncheck();
  await card(sheet, 2).getByRole('button', { name: '2차 · 카페 수정' }).click();
  const cafe = card(sheet, 2);
  await expectEntryRows(
    cafe.getByRole('textbox', { name: '금액' }),
    cafe.getByRole('textbox', { name: '내용' }),
    cafe.getByRole('textbox', { name: '차수' }),
  );
  await cafe.getByRole('textbox', { name: '차수' }).fill('후식');
  await expectCleanLayout(page, '빠른 정산 · 말한 여러 건');
  await sheet.getByRole('button', { name: '2건 한 번에 등록' }).click();
  await expect(page.getByRole('heading', { name: '지출 2건' })).toBeVisible();
  await expect(page.getByText('1차 · 고기집')).toBeVisible();
  await expect(page.getByText('후식 · 카페')).toBeVisible();

  live.answer = { expenses: [{ title: '아이스크림', amountKrw: 5000 }] };
  await speak(page, page);
  await expect(page.getByRole('textbox', { name: '금액' })).toHaveValue('5,000');
  await expect(sheet).toHaveCount(0);
  expect(errors).toEqual([]);
});
