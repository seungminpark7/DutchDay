/** Phase 2: 회비, 선차감·인분·환불, 외화, 카카오페이, 엑셀·CSV 가져오기, 권한. */
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';
import {
  addExpense,
  createRoom,
  expectCleanLayout,
  expenseRow,
  joinRoom,
  newPhone,
  openSettings,
  openTab,
  storageDump,
  VERSION_HEADER,
  manageMember,
} from './helpers';

const LINK = 'https://qr.kakaopay.com/TestLink0000';

/** 지출 추가 시트를 열고 금액·내용을 적은 뒤 '더 보기'를 편다. */
async function openMore(page: Page, amount: string, title: string): Promise<Locator> {
  await page.getByRole('button', { name: '지출 추가' }).click();
  const sheet = page.getByRole('dialog', { name: '지출 추가' });
  await sheet.getByRole('textbox', { name: '금액' }).fill(amount);
  await sheet.getByRole('textbox', { name: '내용' }).fill(title);
  // 기본 화면에는 새 기능이 보이지 않는다.
  for (const label of [/환율/, /혼자 먹은/, /환불/, /회비/]) {
    await expect(sheet.getByLabel(label)).toHaveCount(0);
  }
  await sheet.getByRole('button', { name: /더 보기/ }).click();
  return sheet;
}

async function save(sheet: Locator, name = '추가하기'): Promise<void> {
  await sheet.getByRole('button', { name }).click();
  await expect(sheet).toBeHidden();
}

const plan = (page: Page, name: string): Locator =>
  page.getByRole('listitem', { name, exact: true });

test('회비를 걷어 회비에서 내고, 미리 보낸 돈은 총무가 확인하면 정산에서 빠진다', async ({
  page,
  browser,
}) => {
  const room = await createRoom(page);
  // 모은 회비가 없으면 결제한 사람에 '회비' 칩이 없다.
  await page.getByRole('button', { name: '지출 추가' }).click();
  const empty = page.getByRole('dialog', { name: '지출 추가' });
  await expect(empty.getByRole('group', { name: '결제한 사람' })).toBeVisible();
  await expect(empty.getByRole('button', { name: '회비', exact: true })).toHaveCount(0);
  await empty.getByRole('button', { name: '닫기', exact: true }).click();
  await expect(empty).toBeHidden();

  await openTab(page, '정산 현황');
  await page.getByRole('button', { name: '회비 · 미리 보낸 돈 적기' }).click();
  const record = page.getByRole('dialog', { name: '회비 · 미리 보낸 돈' });
  await record.getByRole('textbox', { name: '한 사람이 낸 금액' }).fill('50000');
  await expect(record).toContainText('회비를 낸 사람 3명 · 모두 150,000원');
  await record.getByRole('button', { name: '기록하기' }).click();
  await expect(record).toBeHidden();
  await expect(page.getByLabel('회비 현황')).toContainText('남은 회비150,000원');

  await openTab(page, '지출 내역');
  await page.getByRole('button', { name: '지출 추가' }).click();
  const sheet = page.getByRole('dialog', { name: '지출 추가' });
  await sheet.getByRole('textbox', { name: '금액' }).fill('90000');
  await sheet.getByRole('textbox', { name: '내용' }).fill('숙소');
  // '더 보기'를 열지 않고 칩 한 번으로 고른다. 총무 칩을 누르면 다시 총무의 개인 결제다.
  const payer = sheet.getByRole('group', { name: '결제한 사람' });
  const pool = payer.getByRole('button', { name: '회비', exact: true });
  const host = payer.getByRole('button', { name: '지영', exact: true });
  await pool.click();
  await expect(pool).toHaveAttribute('aria-pressed', 'true');
  await expect(host).toHaveAttribute('aria-pressed', 'false');
  await expect(payer).toContainText('결제자는 총무(지영)');
  await host.click();
  await expect(host).toHaveAttribute('aria-pressed', 'true');
  await expect(pool).toHaveAttribute('aria-pressed', 'false');
  await pool.click();
  await save(sheet);
  await expect(expenseRow(page, '숙소')).toContainText('회비에서');
  await openTab(page, '정산 현황');
  await expect(page.getByLabel('회비 현황')).toContainText(
    '모은 회비150,000원쓴 회비90,000원남은 회비60,000원',
  );
  await expect(plan(page, '지영 → 민수')).toContainText('20,000원');

  const [context, guest] = await newPhone(browser);
  await joinRoom(guest, room, '민수');
  await openTab(guest, '정산 현황');
  await guest.getByRole('button', { name: '회비 · 미리 보낸 돈 적기' }).click();
  const advance = guest.getByRole('dialog', { name: '회비 · 미리 보낸 돈' });
  await advance.getByRole('button', { name: '미리 보낸 돈' }).click();
  await advance.getByRole('textbox', { name: '금액' }).fill('5000');
  await advance.getByRole('button', { name: '기록하기' }).click();
  await expect(advance).toBeHidden();
  const mine = guest.getByRole('listitem', { name: '민수 → 지영 5,000원' });
  await expect(mine).toContainText('미리 보낸 돈');
  await expect(mine).toContainText('확인 대기');
  // 참여자는 확인할 수 없고, 확인되기 전에는 직접 취소할 수 있다.
  await expect(mine.getByRole('button', { name: '받음 확인' })).toHaveCount(0);
  await expect(mine.getByRole('button', { name: '취소' })).toBeVisible();

  await page.reload();
  await openTab(page, '정산 현황');
  await page
    .getByRole('listitem', { name: '민수 → 지영 5,000원' })
    .getByRole('button', { name: '받음 확인' })
    .click();
  await expect(plan(page, '지영 → 민수')).toContainText('25,000원');
  await guest.reload();
  await openTab(guest, '정산 현황');
  await expect(mine).toContainText('확인 완료');
  await expect(mine.getByRole('button')).toHaveCount(0);
  await context.close();
});

test('혼자 먹은 것 빼기 → 인분 → 환불', async ({ page }) => {
  await createRoom(page);
  let sheet = await openMore(page, '40000', '고깃집');
  await sheet.getByText('혼자 먹은 것 빼기').click();
  await sheet.getByRole('textbox', { name: '민수 혼자 먹은 금액' }).fill('10000');
  await expect(sheet).toContainText('지영 10,000원 · 민수 20,000원 · 수진 10,000원');
  await save(sheet);
  await expect(expenseRow(page, '고깃집')).toContainText('혼자 먹은 것');
  await openTab(page, '정산 현황');
  await expect(plan(page, '민수 → 지영')).toContainText('20,000원');
  await expect(plan(page, '수진 → 지영')).toContainText('10,000원');

  await openTab(page, '지출 내역');
  sheet = await openMore(page, '35000', '뷔페');
  await sheet.getByRole('button', { name: '인분', exact: true }).click();
  await sheet.getByLabel('민수 인분').selectOption('2인분');
  await sheet.getByLabel('수진 인분').selectOption('0.5인분');
  await expect(sheet).toContainText('지영 10,000원 · 민수 20,000원 · 수진 5,000원');
  await save(sheet);

  sheet = await openMore(page, '9000', '보증금');
  await sheet.getByRole('switch', { name: /환불·취소된 돈/ }).click();
  await expect(sheet.getByRole('group', { name: '환불받은 사람' })).toBeVisible();
  await save(sheet);
  await expect(expenseRow(page, '보증금')).toContainText('지영 환불받음');
  await expect(expenseRow(page, '보증금')).toContainText('-9,000원');
  await openTab(page, '정산 현황');
  await expect(plan(page, '민수 → 지영')).toContainText('37,000원');
  await expect(plan(page, '수진 → 지영')).toContainText('12,000원');
});

test('0.5인분: 기본 인분으로 정하고, 지출에 적고, 다시 열고, 환불로 상쇄한다', async ({ page }) => {
  await createRoom(page);
  const settings = await openSettings(page);
  const member = await manageMember(settings, '수진');
  await member.getByRole('button', { name: '기본 분담 비율' }).click();
  await member.getByLabel('새 지출의 기본 인분').selectOption({ label: '0.5인분' });
  await member.getByRole('button', { name: '저장', exact: true }).click();
  await expect(member).toContainText('기본 0.5인분');
  await expect(member.getByRole('textbox', { name: '새 이름' })).toHaveCount(1);
  await expectCleanLayout(page, '설정 · 0.5인분');
  await settings.getByRole('button', { name: '닫기', exact: true }).click();
  await expect(settings).toBeHidden();

  // 1 : 1 : 0.5 → 4,001.2 / 4,001.2 / 2,000.6 이므로 남은 1원은 수진이 낸다(동률이 아니라 ID 와 무관).
  let sheet = await openMore(page, '10003', '간식');
  await expect(sheet.getByLabel('수진 인분')).toHaveValue('5');
  await expect(sheet).toContainText('지영 4,001원 · 민수 4,001원 · 수진 2,001원');
  await expectCleanLayout(page, '지출 추가 · 0.5인분');
  await save(sheet);
  await expect(expenseRow(page, '간식')).toContainText('인분');

  await expenseRow(page, '간식').click();
  const edit = page.getByRole('dialog', { name: '지출 수정' });
  await edit.getByRole('button', { name: /더 보기/ }).click();
  await expect(edit.getByLabel('수진 인분')).toHaveValue('5');
  await edit.getByRole('button', { name: '닫기', exact: true }).click();
  await expect(edit).toBeHidden();

  sheet = await openMore(page, '10003', '간식 환불');
  await sheet.getByRole('switch', { name: /환불·취소된 돈/ }).click();
  await save(sheet);
  await openTab(page, '정산 현황');
  await expect(page.getByRole('listitem', { name: /→/ })).toHaveCount(0);
});

test('외화로 적고, 나중에 카드 청구액으로 고친다', async ({ page }) => {
  await createRoom(page);
  let sheet = await openMore(page, '10000', '라멘');
  await sheet.getByLabel('통화', { exact: true }).selectOption('JPY');
  // 먼저 적은 원화 숫자는 현지 금액이 되지 않고, 환율부터 적는다.
  await expect(sheet.getByLabel('현지 금액 (JPY)')).toHaveValue('');
  await expect(sheet.getByLabel('환율 (100 JPY에 몇 원)')).toBeFocused();
  await expect(sheet.getByLabel('환율 (100 JPY에 몇 원)')).toBeInViewport();
  await page.keyboard.type('912.34');
  await sheet.getByLabel('현지 금액 (JPY)').fill('10000');
  await expect(sheet).toContainText('환산 금액 91,234원');
  await save(sheet);
  await expect(expenseRow(page, '라멘')).toContainText('10,000 JPY');
  await expect(expenseRow(page, '라멘')).toContainText('91,234원');

  // 다음 지출에는 마지막 환율을 채워 준다.
  sheet = await openMore(page, '500', '물');
  await sheet.getByLabel('통화', { exact: true }).selectOption('JPY');
  await expect(sheet.getByLabel('환율 (100 JPY에 몇 원)')).toHaveValue('912.34');
  await sheet.getByRole('button', { name: '닫기', exact: true }).click();

  await expenseRow(page, '라멘').click();
  const edit = page.getByRole('dialog', { name: '지출 수정' });
  await edit.getByLabel(/실제 카드 청구액/).fill('93000');
  await expect(edit).toContainText('카드 청구액 93,000원');
  await save(edit, '저장하기');
  await expect(expenseRow(page, '라멘')).toContainText('청구액 반영');
  await openTab(page, '정산 현황');
  await expect(plan(page, '민수 → 지영')).toContainText('31,000원');
});

test('카카오페이: 허용한 주소만 등록하고, 링크가 있는 사람에게만 버튼이 보인다', async ({
  page,
  browser,
}) => {
  const room = await createRoom(page);
  await addExpense(page, '30000', '저녁');
  const [context, guest] = await newPhone(browser);
  await joinRoom(guest, room, '민수');
  await openTab(guest, '정산 현황');
  const pay = guest.getByRole('dialog', { name: '민수 → 지영' });
  await guest.getByRole('button', { name: '민수 → 지영 송금하기' }).click();
  await expect(pay.getByRole('button', { name: '송금했어요' })).toBeVisible();
  await expect(pay.getByRole('link', { name: '카카오페이로 송금' })).toHaveCount(0);
  await pay.getByRole('button', { name: '닫기', exact: true }).click();

  const settings = await openSettings(page);
  const me = await manageMember(settings, '지영');
  await me.getByRole('button', { name: '계좌 · 카카오페이 등록' }).click();
  await me.getByLabel('카카오페이 송금 링크').fill('https://qr.kakaopay.com.evil.test/abcd');
  await me.getByRole('button', { name: '계좌 저장' }).click();
  await expect(me.getByRole('alert')).toContainText('https://qr.kakaopay.com/');
  await me.getByLabel('카카오페이 송금 링크').fill(LINK);
  await me.getByRole('button', { name: '계좌 저장' }).click();
  await expect(me).toContainText('· 카카오페이');

  // 화면을 우회해도 서버가 주소와 권한을 검사한다.
  const [host] = (
    (await (
      await page.request.get(`/api/rooms/${room.roomId}`, {
        headers: { ...VERSION_HEADER, 'X-Invite-Key': room.inviteKey },
      })
    ).json()) as { members: { member_id: string; version: number }[] }
  ).members;
  if (!host) throw new Error('host');
  const patch = async (keyHeader: Record<string, string>, link: string): Promise<number> =>
    (
      await page.request.patch(`/api/rooms/${room.roomId}/members/${host.member_id}`, {
        headers: {
          ...VERSION_HEADER,
          ...keyHeader,
          'X-Op-Id': room.hostKey,
          'X-Base-Version': String(host.version),
        },
        data: { kakaopay_link: link },
      })
    ).status();
  expect(await patch({ 'X-Host-Key': room.hostKey }, 'https://evil.test/abcd')).toBe(400);
  expect(await patch({ 'X-Invite-Key': room.inviteKey }, LINK)).toBe(403);

  await guest.getByRole('button', { name: '민수 → 지영 송금하기' }).click();
  const button = pay.getByRole('link', { name: '카카오페이로 송금' });
  await expect(button).toHaveAttribute('href', LINK);
  await expect(button).toHaveAttribute('rel', /noopener/);
  await expect(pay.getByRole('alert')).toContainText('등록·변경된 카카오페이예요');
  expect(await storageDump(guest)).not.toContain('qr.kakaopay.com');
  await context.close();
});

/** 최소 구성의 xlsx. */
function xlsx(rows: readonly (readonly (string | number)[])[]): Buffer {
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const cells = rows
    .map(
      (row, y) =>
        `<row r="${y + 1}">${row
          .map((value, x) => {
            const at = `${String.fromCharCode(65 + x)}${y + 1}`;
            return typeof value === 'number'
              ? `<c r="${at}"><v>${value}</v></c>`
              : `<c r="${at}" t="inlineStr"><is><t>${value}</t></is></c>`;
          })
          .join('')}</row>`,
    )
    .join('');
  const files = {
    'xl/workbook.xml': `<workbook xmlns="${main}" xmlns:r="${office}"><sheets><sheet name="a" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${office}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="${main}"><sheetData>${cells}</sheetData></worksheet>`,
  };
  return Buffer.from(
    zipSync(Object.fromEntries(Object.entries(files).map(([name, text]) => [name, strToU8(text)]))),
  );
}

test('CSV·엑셀: 미리보기에서 고른 줄만 넣고, 수식을 무력화하고, 다시 열면 중복을 끈다', async ({
  page,
}) => {
  await createRoom(page);
  const sent: string[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET') sent.push(new URL(request.url()).pathname);
  });
  const open = async (): Promise<Locator> => {
    const settings = await openSettings(page);
    await settings.getByRole('button', { name: '엑셀 · CSV 파일로 넣기' }).click();
    return page.getByRole('dialog', { name: '지출 한꺼번에 넣기' });
  };
  const csv = {
    name: '내역.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      [
        '날짜,내용,금액,결제자',
        '2026-12-20,저녁,"30,000",민수',
        '2026-12-20,"=HYPERLINK(""https://evil.test"")",6000,모름',
        '2026-12-21,취소,-3000,',
        '2026-12-21,합계,,',
        '2026-12-21,빼기,900,',
      ].join('\n'),
    ),
  };

  let sheet = await open();
  await sheet.getByLabel('파일 고르기').setInputFiles(csv);
  await expect(sheet.getByLabel('금액', { exact: true })).toHaveValue('2');
  await expect(sheet).toContainText('5줄 중 4건');
  await expect(sheet).toContainText('금액을 읽을 수 없어요');
  await sheet.getByLabel("파일의 '모름'은(는) 누구인가요?").selectOption('수진');
  await sheet.getByRole('checkbox', { name: /빼기/ }).uncheck();
  await sheet.getByRole('button', { name: '3건 넣기' }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByText('지출 3건을 넣었어요.')).toBeVisible();
  await expect(expenseRow(page, '저녁')).toContainText('민수 결제');
  const formula = expenseRow(page, 'HYPERLINK');
  await expect(formula).toContainText('\'=HYPERLINK("https://evil.test")');
  await expect(formula).toContainText('수진 결제');
  await expect(expenseRow(page, '취소')).toContainText('-3,000원');
  // 파일은 보내지 않고, 고른 지출만 한 건씩 보낸다.
  expect(sent).toHaveLength(3);
  expect(sent.every((path) => path.endsWith('/expenses'))).toBe(true);

  sheet = await open();
  await sheet.getByLabel('파일 고르기').setInputFiles(csv);
  await expect(sheet).toContainText('이미 있는 지출 3건은 꺼 두었어요.');
  await expect(sheet.getByRole('button', { name: '1건 넣기' })).toBeVisible();

  await sheet.getByLabel('파일 고르기').setInputFiles({
    name: 'card.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: xlsx([
      ['카드 이용내역'],
      ['이용일', '가맹점명', '이용금액'],
      ['2026.12.22', '편의점', 4500],
    ]),
  });
  await expect(sheet).toContainText('1줄 중 1건');
  await sheet.getByRole('button', { name: '1건 넣기' }).click();
  await expect(sheet).toBeHidden();
  await expect(expenseRow(page, '편의점')).toContainText('4,500원');
  expect(await storageDump(page)).not.toContain('편의점');
});

test('참여자: 멤버 추가는 화면에 없고 서버도 막으며, 버전 헤더가 없으면 426', async ({
  page,
  browser,
}) => {
  const room = await createRoom(page);
  const [context, guest] = await newPhone(browser);
  await joinRoom(guest, room, '민수');
  const settings = await openSettings(guest);
  await expect(settings.getByLabel('참여자 추가')).toHaveCount(0);
  await expect(
    settings.getByRole('button', { name: /^계좌 · 카카오페이|^기본 분담 비율$/ }),
  ).toHaveCount(0);
  // 고칠 수 있는 항목이 없으면 '관리'도 없다.
  await expect(settings.getByRole('button', { name: / (관리|닫기)$/ })).toHaveCount(0);

  const add = async (headers: Record<string, string>): Promise<number> =>
    (
      await guest.request.post(`/api/rooms/${room.roomId}/members`, {
        headers: { 'X-Invite-Key': room.inviteKey, 'X-Op-Id': room.hostKey, ...headers },
        data: { member_id: room.roomId, name: '몰래' },
      })
    ).status();
  expect(await add(VERSION_HEADER)).toBe(403);
  expect(await add({})).toBe(426);
  expect(await add({ 'X-Client-Version': '1' })).toBe(426);
  await context.close();
});
