/** 방과 빠른 정산의 '지출 항목 넣기'를 글과 표(이미지)가 따르는지, 삭제한 참여자와 방 복사 인원의 안내. */
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { createToken } from '../src/lib/ids';
import {
  addExpense,
  confirmIn,
  createRoom,
  expectCleanLayout,
  openQuick,
  openSettings,
  openTab,
  sheetsSettled,
  VERSION_HEADER,
  watchErrors,
} from './helpers';
import type { Room } from './helpers';

test.use({ viewport: { width: 390, height: 844 } });

const setDefault = (page: Page, includeItems: boolean) =>
  page.addInitScript((value) => {
    localStorage.setItem('dutchday:room-defaults:v1', JSON.stringify({ includeItems: value }));
  }, includeItems);

/** 표를 열어 시트에 토글이 없는지 보고, 미리보기 높이를 재고 닫는다. */
async function cardHeight(page: Page): Promise<number> {
  await page.getByRole('button', { name: '표(이미지) 공유' }).click();
  const sheet = page.getByRole('dialog', { name: '정산표 이미지' });
  const preview = sheet.getByRole('img', { name: '정산표 이미지 미리보기' });
  await expect(preview).toBeVisible();
  await expect(sheet.getByRole('switch')).toHaveCount(0);
  const height = await preview.evaluate(async (image: HTMLImageElement) => {
    await image.decode();
    return image.naturalHeight;
  });
  await sheet.getByRole('button', { name: '닫기', exact: true }).click();
  await expect(sheet).toBeHidden();
  return height;
}

/** 단톡방 메시지 시트에도 토글이 없다. 보낼 글을 돌려주고 닫는다. */
async function message(page: Page): Promise<string> {
  await page.getByRole('button', { name: '단톡방 메시지 만들기' }).click();
  const sheet = page.getByRole('dialog', { name: '단톡방 메시지' });
  const box = sheet.getByRole('textbox', { name: '보낼 메시지' });
  await expect(box).toBeVisible();
  await expect(sheet.getByRole('switch')).toHaveCount(0);
  const text = await box.inputValue();
  await sheet.getByRole('button', { name: '닫기', exact: true }).click();
  await expect(sheet).toBeHidden();
  await sheetsSettled(page);
  return text;
}

/** 바깥 토글을 바꾸기 전과 뒤의 글과 표를 견준다. */
async function expectFollows(page: Page, start: boolean): Promise<void> {
  const outer = page.getByRole('switch', { name: /^지출 항목 넣기/ });
  await expect(outer).toContainText('단톡방 글과 표(이미지)에 지출 목록을 함께 적어요.');
  await expect(outer).toBeChecked({ checked: start });
  const firstText = await message(page);
  const firstHeight = await cardHeight(page);
  await outer.click();
  const secondText = await message(page);
  const secondHeight = await cardHeight(page);
  expect([firstText.includes('■ 지출 내역'), secondText.includes('■ 지출 내역')]).toEqual([
    start,
    !start,
  ]);
  const [withItems, without] = start ? [firstHeight, secondHeight] : [secondHeight, firstHeight];
  expect(withItems).toBeGreaterThan(without);
}

for (const start of [true, false]) {
  const name = start ? '켬' : '끔';

  test(`방: 기본값 ${name}으로 열고, 바깥 토글을 바꾸면 글과 표가 따른다`, async ({ page }) => {
    const errors = watchErrors(page);
    await setDefault(page, start);
    await createRoom(page);
    await addExpense(page, '30000', '저녁');
    await openTab(page, '정산 현황');
    await expectCleanLayout(page, '정산 현황 · 전달 메시지');
    await expectFollows(page, start);
    expect(errors).toEqual([]);
  });

  test(`빠른 정산: 기본값 ${name}으로 열고, 바깥 토글을 바꾸면 글과 표가 따른다`, async ({
    page,
  }) => {
    const errors = watchErrors(page);
    await setDefault(page, start);
    await openQuick(page);
    await page.getByLabel('사람 추가').fill('민수');
    await page.getByLabel('사람 추가').press('Enter');
    await page.getByRole('textbox', { name: '금액' }).fill('20000');
    await page.getByRole('button', { name: '지출 추가' }).click();
    await expectCleanLayout(page, '빠른 정산 · 정산 결과');
    await expectFollows(page, start);
    expect(errors).toEqual([]);
  });
}

interface View {
  readonly room: { readonly revision: number };
  readonly members: readonly { member_id: string; version: number }[];
}

/** 화면을 거치지 않고 총무로 요청한다. */
function hostApi(page: Page, room: Room) {
  const base = `/api/rooms/${room.roomId}`;
  const headers = { ...VERSION_HEADER, 'X-Host-Key': room.hostKey };
  return {
    view: async () => (await (await page.request.get(base, { headers })).json()) as View,
    send: async (method: string, path: string, version: number, data?: unknown) => {
      const reply = await page.request.fetch(`${base}${path}`, {
        method,
        headers: {
          ...headers,
          'X-Op-Id': createToken(),
          'X-Base-Version': String(version),
          'X-Base-Revision': String(version),
        },
        data,
      });
      expect(reply.ok(), await reply.text()).toBe(true);
    },
  };
}

test('삭제한 참여자의 잔액이 되살아나는 송금 취소는 이유를 알리고 그대로 둔다', async ({
  page,
}) => {
  const room = await createRoom(page);
  await addExpense(page, '30000', '저녁');
  const host = hostApi(page, room);
  const { room: now, members } = await host.view();
  const [first, second] = members;
  if (!first || !second) throw new Error('members');
  await host.send('POST', '/transfers', now.revision, {
    transfer_id: createToken(),
    from_member_id: second.member_id,
    to_member_id: first.member_id,
    amount_krw: 10_000,
    transfer_type: 'settlement',
    status: 'confirmed',
  });
  await host.send('DELETE', `/members/${second.member_id}`, second.version);
  await page.reload();
  await openTab(page, '정산 현황');
  const record = page.getByRole('listitem', { name: /10,000원$/ });
  await record.getByRole('button', { name: '기록 취소' }).click();
  await confirmIn(record, '기록 취소하기');
  await expect(page.getByRole('alert')).toContainText(
    '이미 삭제된 참여자의 잔액이 생겨 바꿀 수 없어요.',
  );
  await expect(record).toContainText('확인 완료');
});

test('방 복사: 지출에 남은 삭제된 참여자까지 50명을 넘으면 미리 알린다', async ({ page }) => {
  const room = await createRoom(page);
  await addExpense(page, '30000', '저녁');
  // 서버에 50명을 만들지 않고 응답에만 참여자를 더한다.
  await page.route(`**/api/rooms/${room.roomId}`, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const view = (await response.json()) as { members: Record<string, unknown>[] };
    const [host, past, other] = view.members;
    const extra = Array.from({ length: 48 }, (_, index) => ({
      ...other,
      member_id: createToken(),
      name: `사람${index}`,
    }));
    const members = [host, { ...past, deleted_at: 1 }, other, ...extra];
    return route.fulfill({ response, json: { ...view, members } });
  });
  await page.reload();
  const settings = await openSettings(page);
  const copy = settings.getByRole('button', { name: '새 방으로 복사' });
  const include = settings.getByRole('switch', { name: /지출 내역도 함께 복사/ });
  await include.click();
  await expect(settings.getByRole('alert')).toContainText(
    '50명을 넘어 지출과 함께 복사할 수 없어요.',
  );
  await expect(copy).toBeDisabled();
  await expectCleanLayout(page, '방 설정 · 복사 인원 안내');
  await include.click();
  await expect(settings.getByRole('alert')).toHaveCount(0);
  await expect(copy).toBeEnabled();
});
