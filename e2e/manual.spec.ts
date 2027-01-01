/** 사용자 매뉴얼: 계정 시트에서 들어가 찾고, 항목으로 옮겨 가고, 원본을 내려받는다. */
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createRoom, expectCleanLayout, openSettings, watchErrors, signSheet } from './helpers';

/** 콘솔 오류, CSP 위반, 4xx·5xx 를 모두 모은다. */
function watchAll(page: Page): string[] {
  const errors = watchErrors(page);
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('response', (response) => {
    if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`);
  });
  return errors;
}

const HELP = '사용자 매뉴얼 · 도움말';
const heading = (page: Page) => page.getByRole('heading', { level: 1, name: '사용자 매뉴얼' });
const search = (page: Page) => page.getByRole('textbox', { name: '매뉴얼 검색' });

/** 항목의 윗변이 붙어 있는 머리글 바로 아래까지 올라왔다. */
const expectScrolledTo = (page: Page, id: string) =>
  expect
    .poll(() =>
      page.evaluate((target) => {
        const top = document.getElementById(target)?.getBoundingClientRect().top;
        const bottom = document.querySelector('main > header')?.getBoundingClientRect().bottom;
        if (top === undefined || bottom === undefined) return false;
        const end = window.scrollY + window.innerHeight >= document.body.scrollHeight - 2;
        return top >= bottom - 1 && (top - bottom < 40 || end);
      }, id),
    )
    .toBe(true);

test('로그인하지 않아도 계정 시트에서 들어가 찾고, 뒤로가기로 홈에 돌아온다', async ({ page }) => {
  const errors = watchAll(page);
  const files: string[] = [];
  page.on('request', (request) => files.push(new URL(request.url()).pathname));
  await page.goto('/');
  await expect(page.getByText(HELP)).toHaveCount(0);
  // 매뉴얼의 코드와 그림은 열기 전에 받지 않는다.
  expect(files.filter((path) => /manual/i.test(path))).toEqual([]);

  await page.getByRole('button', { name: '로그인', exact: true }).click();
  const sheet = signSheet(page);
  await expectCleanLayout(page, '로그인 시트');
  await sheet.getByRole('button', { name: HELP }).click();
  await expect(heading(page)).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(new URL(page.url()).hash).toBe('#/manual');
  await expect(page.getByRole('heading', { level: 2 })).toHaveCount(5);
  await expectCleanLayout(page, '매뉴얼');
  // 아래쪽 그림과 PPTX 는 아직 받지 않았다.
  expect(files.some((path) => path.includes('room-settings.webp'))).toBe(false);
  expect(files.some((path) => path.endsWith('.pptx'))).toBe(false);

  await search(page).fill('총무링크');
  const results = page.getByRole('region', { name: '검색 결과' });
  await expect(results.getByRole('status')).toContainText('개 항목을 찾았어요.');
  await expectCleanLayout(page, '매뉴얼 검색 결과');
  await results.getByRole('button', { name: /방 만들고 친구 초대하기/ }).click();
  await expect(results).toHaveCount(0);
  const target = page.locator('#create-room');
  await expect(target).toHaveAttribute('data-flash', 'true');
  await expect(target).toBeFocused();
  await expectScrolledTo(page, 'create-room');
  expect(new URL(page.url()).hash).toMatch(/^#\/manual\?q=.+#create-room$/);
  await expect(target).not.toHaveAttribute('data-flash');
  await expect(target.getByRole('img')).toHaveJSProperty('complete', true);

  await search(page).fill('우주선');
  await expect(page.getByText('찾는 내용이 없어요.')).toBeVisible();
  await page.getByRole('button', { name: '검색어 지우기' }).click();
  await expect(target).toBeVisible();

  // 항목을 골라도 히스토리는 쌓이지 않는다.
  await page.goBack();
  await expect(page.getByRole('button', { name: /여행·모임 정산 방/ })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.goForward();
  await expect(heading(page)).toBeVisible();
  await page.getByRole('link', { name: '홈으로' }).click();
  await expect(page.getByRole('button', { name: '로그인', exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test('로그인한 계정 시트에서는 내 설정 아래 지운 방 보관함 다음에 있다', async ({ page }) => {
  const errors = watchAll(page);
  const username = `m${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`.slice(0, 20);
  await page.goto('/');
  await page.getByRole('button', { name: '로그인', exact: true }).click();
  const sign = signSheet(page);
  await sign.getByRole('button', { name: '새 계정', exact: true }).click();
  await sign.getByLabel('아이디').fill(username);
  await sign.getByLabel('비밀번호', { exact: true }).fill('correct-horse-9');
  await sign.getByLabel('비밀번호 확인', { exact: true }).fill('correct-horse-9');
  await sign.getByRole('button', { name: '새 계정 만들기' }).click();
  const panel = page.getByRole('region', { name: '복구 코드' });
  await expect(panel).toBeVisible();
  // 복구 코드를 보관하기 전에는 다른 화면으로 나가는 버튼을 두지 않는다.
  await expect(page.getByRole('button', { name: HELP })).toHaveCount(0);
  await panel.getByRole('checkbox', { name: '보관했어요' }).check();
  await panel.getByRole('button', { name: '완료' }).click();

  await page.getByRole('button', { name: `내 계정 ${username}` }).click();
  const sheet = page.getByRole('dialog', { name: username });
  const help = sheet.getByRole('button', { name: HELP });
  const last = sheet.getByRole('button', { name: '영수증 · 음성 입력 설정' });
  const removed = sheet.getByRole('button', { name: /^지운 방 보관함/ });
  await expect(removed).toBeVisible();
  // 시트가 올라오는 동안 재면 버튼마다 다른 순간의 자리가 나온다.
  await sheet.evaluate((element) =>
    Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished)),
  );
  const rows = [
    await last.boundingBox(),
    await removed.boundingBox(),
    await help.boundingBox(),
  ].map((box) => {
    if (!box) throw new Error('버튼 자리');
    return box;
  });
  for (const [index, below] of rows.entries()) {
    const above = rows[index - 1];
    if (!above) continue;
    // Firefox 는 자리에 따라 소수점 아래가 조금 다르다.
    expect(below.width).toBeCloseTo(above.width, 1);
    expect(below.height).toBeCloseTo(above.height, 1);
    const gap = below.y - (above.y + above.height);
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThan(40);
  }
  await expectCleanLayout(page, '내 계정');
  await help.click();
  await expect(heading(page)).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('button', { name: `내 계정 ${username}` })).toBeVisible();
  expect(errors).toEqual([]);
});

test('주소의 검색어와 항목으로 바로 들어온다', async ({ page }) => {
  const errors = watchAll(page);
  await page.goto(`/#/manual?q=${encodeURIComponent('n빵')}`);
  await expect(search(page)).toHaveValue('n빵');
  await expect(
    page.getByRole('region', { name: '검색 결과' }).getByRole('button').first(),
  ).toBeVisible();

  await page.goto('/#/manual#data-retention');
  await expect(page.locator('#data-retention')).toHaveAttribute('data-flash', 'true');
  await expectScrolledTo(page, 'data-retention');
  await page.reload();
  await expectScrolledTo(page, 'data-retention');

  // 바로 들어왔어도 '홈으로'는 홈이다.
  await page.getByRole('link', { name: '홈으로' }).click();
  await expect(page.getByRole('button', { name: '로그인', exact: true })).toBeVisible();
  await page.goto('/#/manual#no-such-section');
  await expect(heading(page)).toBeVisible();
  expect(errors).toEqual([]);
});

test('지운 방 보관함을 찾아가고, API 키는 Google API 로 적는다', async ({ page }) => {
  const errors = watchAll(page);
  await page.goto('/#/manual');
  await expect(page.locator('#account')).toContainText('내 Google API 키를 등록해');
  await expect(page.locator('#add-expense')).toContainText('내 Google API 키를 등록하면');
  await expect(page.locator('main')).not.toContainText(/gemini/i);

  const results = page.getByRole('region', { name: '검색 결과' });
  for (const word of ['휴지통', '복구']) {
    await search(page).fill(word);
    await expectCleanLayout(page, `매뉴얼 검색: ${word}`);
    await results.getByRole('button', { name: /기본 설정\s*지운 방 보관함/ }).click();
    await expect(page.locator('#removed-rooms')).toBeFocused();
    await expectScrolledTo(page, 'removed-rooms');
  }
  await search(page).fill('Gemini');
  await expect(results.getByRole('button', { name: /지출 추가: 직접·사진·음성/ })).toContainText(
    'Google API',
  );

  await page.goto('/#/manual#account');
  const picture = page.locator('#account').getByRole('img', { name: /지운 방 보관함/ });
  await picture.scrollIntoViewIfNeeded();
  await expect
    .poll(() => picture.evaluate((element: HTMLImageElement) => element.naturalWidth))
    .toBe(780);
  expect(errors).toEqual([]);
});

test('홈 화면에 추가한 iOS 앱에서는 PPTX 를 새 창으로 열어 앱 화면이 남는다', async ({
  browser,
}) => {
  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15',
  });
  await context.addInitScript(() =>
    Object.defineProperty(navigator, 'standalone', { configurable: true, value: true }),
  );
  const page = await context.newPage();
  await page.goto('/#/manual');
  const link = page.getByRole('link', { name: /PPTX 원본 내려받기/ });
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(link).not.toHaveAttribute('download');
  const opened = context.waitForEvent('page');
  await link.click();
  await opened;
  await expect(page.getByRole('heading', { name: '사용자 매뉴얼' })).toBeVisible();
  expect(page.url()).toContain('#/manual');
  await context.close();
});

test('PPTX 원본은 누를 때 내려받고, 그림 26장이 모두 열린다', async ({ page }) => {
  const errors = watchAll(page);
  await page.goto('/#/manual');
  const href = await page.getByRole('link', { name: /PPTX 원본 내려받기/ }).getAttribute('href');
  expect((await page.request.get(href ?? '')).status()).toBe(200);
  const waiting = page.waitForEvent('download');
  await page.getByRole('link', { name: /PPTX 원본 내려받기/ }).click();
  const download = await waiting;
  expect(download.suggestedFilename().normalize('NFC')).toBe('DutchDay_사용자_매뉴얼_v3.pptx');
  const original = readFileSync('public/manual/DutchDay_사용자_매뉴얼_v3.pptx');
  expect(readFileSync(await download.path()).equals(original)).toBe(true);

  const images = page.locator('main img');
  await expect(images).toHaveCount(26);
  for (const image of await images.all()) {
    await expect(image).toHaveAttribute('loading', 'lazy');
    await image.scrollIntoViewIfNeeded();
    await expect
      .poll(() =>
        image.evaluate((element: HTMLImageElement) => [
          element.naturalWidth,
          element.naturalHeight,
        ]),
      )
      .toEqual([780, 1688]);
  }
  expect(errors).toEqual([]);
});

test('그림 26장은 같은 휴대폰 틀에 상하좌우 빈틈 없이 들어간다', async ({ page }) => {
  await page.goto('/#/manual');
  const images = page.locator('main img');
  await expect(images).toHaveCount(26);
  for (const width of [280, 320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    const frames = await images.evaluateAll((elements) =>
      elements.map((image) => {
        const frame = image.parentElement!;
        const style = getComputedStyle(frame);
        const outer = frame.getBoundingClientRect();
        const card = frame.parentElement!.getBoundingClientRect();
        const inner = image.getBoundingClientRect();
        // 테두리 안쪽 네 변과 그림 네 변의 차이.
        const gaps = [
          inner.left - outer.left - parseFloat(style.borderLeftWidth),
          inner.top - outer.top - parseFloat(style.borderTopWidth),
          outer.right - inner.right - parseFloat(style.borderRightWidth),
          outer.bottom - inner.bottom - parseFloat(style.borderBottomWidth),
        ];
        return {
          gap: Math.max(...gaps.map(Math.abs)),
          offCenter: Math.abs(outer.left + outer.right - card.left - card.right) / 2,
          ratio: inner.width / inner.height,
          width: outer.width,
          height: outer.height,
          look: [
            style.borderTopWidth,
            style.borderTopLeftRadius,
            style.borderBottomRightRadius,
            style.overflowX,
            style.overflowY,
            style.backgroundColor === style.borderTopColor,
          ].join(' '),
        };
      }),
    );
    for (const { gap, offCenter, ratio } of frames) {
      expect(gap).toBeLessThan(0.1);
      expect(offCenter).toBeLessThan(0.1);
      expect(Math.abs(ratio - 390 / 844)).toBeLessThan(0.001);
    }
    // 같은 크기도 세로 위치에 따라 끝자리가 다르게 나온다(Firefox). 0.5px 까지는 같은 크기로 본다.
    for (const side of ['width', 'height'] as const) {
      const sizes = frames.map((frame) => frame[side]);
      const [min, max] = [Math.min(...sizes), Math.max(...sizes)];
      expect(
        max - min,
        `화면 ${width}px 틀 26개의 ${side}: 최소 ${min}px, 최대 ${max}px`,
      ).toBeLessThanOrEqual(0.5);
    }
    expect([...new Set(frames.map(({ look }) => look))]).toEqual([
      '8px 24px 24px hidden hidden true',
    ]);
    await expectCleanLayout(page, `매뉴얼 그림 ${width}px`);
  }
});

test('파트 바로가기 칩은 찾는 중에도 그 파트로 옮겨 가고, 히스토리를 쌓지 않는다', async ({
  page,
}) => {
  const errors = watchAll(page);
  await page.goto('/');
  await page.goto('/#/manual');
  const chips = page.getByRole('navigation', { name: '파트 바로가기' }).getByRole('button');
  await expect(chips).toHaveText(['시작하기', '내 계정', '빠른 정산', '정산 방', '공유·설정']);
  const parts = ['start', 'account', 'quick', 'room', 'share'];
  for (const [index, id] of [...parts.entries()].reverse()) {
    await chips.nth(index).click();
    await expect(page.locator(`#part-${id}`)).toBeFocused();
    await expectScrolledTo(page, `part-${id}`);
  }
  // 같은 칩을 다시 눌러도, 결과를 보는 중에 눌러도 옮겨 간다.
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await chips.nth(0).click();
  await expectScrolledTo(page, 'part-start');
  await search(page).fill('영수증');
  const results = page.getByRole('region', { name: '검색 결과' });
  await expect(results).toBeVisible();
  await chips.nth(3).click();
  await expect(results).toHaveCount(0);
  await expect(search(page)).toHaveValue('');
  await expectScrolledTo(page, 'part-room');
  await page.reload();
  await expectScrolledTo(page, 'part-room');
  for (const width of [280, 360, 768, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await expectCleanLayout(page, `매뉴얼 바로가기 ${width}px`);
  }
  await page.goBack();
  await expect(page.getByRole('button', { name: /여행·모임 정산 방/ })).toBeVisible();
  expect(errors).toEqual([]);
});

test('파트 바로가기 칩: 390px 에서는 한 줄에 다 보이고, 더 좁으면 스크롤바 없이 옆으로 넘긴다', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/#/manual');
  const nav = page.getByRole('navigation', { name: '파트 바로가기' });
  await expect(nav.getByRole('button')).toHaveCount(5);
  const measure = () =>
    nav.evaluate((element) => {
      const chips = [...element.querySelectorAll('button')];
      const pill = (button: Element) => button.firstElementChild!.getBoundingClientRect();
      return {
        width: element.clientWidth,
        overflow: element.scrollWidth - element.clientWidth,
        // 스크롤바가 자리를 차지하면 0 보다 크다.
        bar: (element as HTMLElement).offsetHeight - element.clientHeight,
        right: pill(chips.at(-1)!).right,
        tops: new Set(chips.map((chip) => Math.round(pill(chip).top))).size,
        height: Math.min(...chips.map((chip) => chip.getBoundingClientRect().height)),
        gap:
          element.closest('header')!.getBoundingClientRect().bottom -
          Math.max(...chips.map((chip) => pill(chip).bottom)),
      };
    });
  const wide = await measure();
  expect(wide.overflow).toBeLessThanOrEqual(0);
  expect(wide.right).toBeLessThanOrEqual(390 - 8);
  expect(wide.gap).toBeGreaterThanOrEqual(8);
  expect(wide.height).toBeGreaterThanOrEqual(43.5);

  await page.setViewportSize({ width: 300, height: 844 });
  const narrow = await measure();
  expect(narrow.overflow).toBeGreaterThan(0);
  expect([wide.bar, narrow.bar, wide.tops, narrow.tops]).toEqual([0, 0, 1, 1]);
  await nav.getByRole('button', { name: '공유·설정' }).click();
  await expect(page.locator('#part-share')).toBeFocused();
  expect(await nav.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
});

test('방 설정과 홈 화면에는 매뉴얼 버튼을 두지 않는다', async ({ page }) => {
  await createRoom(page);
  const settings = await openSettings(page);
  await expect(settings.getByRole('heading').first()).toBeVisible();
  await expect(page.getByText(/매뉴얼/)).toHaveCount(0);
});
