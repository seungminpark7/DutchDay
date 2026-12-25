/** 내용이 화면보다 짧으면 세로로 스크롤되지 않고, 길 때만 스크롤된다. */
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

import { watchErrors } from './helpers';

const measure = (page: Page) =>
  page.evaluate(() => ({
    scroll: document.documentElement.scrollHeight,
    screen: window.innerHeight,
    content: document.getElementById('root')?.getBoundingClientRect().height ?? 0,
  }));

test('짧은 홈 화면에는 빈 여백 스크롤이 없다', async ({ page }) => {
  const errors = watchErrors(page);
  const { width } = page.viewportSize() ?? { width: 390 };
  await page.setViewportSize({ width, height: 844 });
  await page.goto('/');
  await expect(page.getByRole('link', { name: /빠른 정산/ })).toBeVisible();

  const short = await measure(page);
  expect(short.scroll).toBeLessThanOrEqual(short.screen);
  // 컨테이너를 화면 높이까지 늘리지 않는다. 늘리면 주소창이 있는 휴대폰에서 빈 곳이 스크롤된다.
  expect(short.content).toBeLessThan(short.screen);

  // 내용이 화면보다 길면 끝까지 스크롤된다.
  await page.setViewportSize({ width, height: 320 });
  const long = await measure(page);
  expect(long.scroll).toBeGreaterThan(long.screen);

  expect(errors).toEqual([]);
});
