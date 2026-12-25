/** 계정 시트의 '내 설정': 계좌·참여자·새 방 기본 설정을 홈에서 고친다. */
import { expect, test } from '@playwright/test';
import {
  confirmIn,
  createRoom,
  expectCleanLayout,
  expectSwitchesApart,
  FAKE_ACCOUNT,
  openSettings,
  storageDump,
  watchErrors,
} from './helpers';

test('내 설정: 계좌·참여자를 관리하고, 새 방 기본 설정이 새 방과 빠른 정산에 적용된다', async ({
  page,
}) => {
  const errors = watchErrors(page);
  const username = `u${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`.slice(0, 20);
  await page.goto('/');
  await page.getByRole('button', { name: '로그인', exact: true }).click();
  const sign = page.getByRole('dialog', { name: '로그인' });
  await sign.getByRole('button', { name: '새 계정', exact: true }).click();
  await sign.getByLabel('아이디').fill(username);
  await sign.getByLabel('비밀번호', { exact: true }).fill('correct-horse-9');
  await sign.getByLabel('비밀번호 확인', { exact: true }).fill('correct-horse-9');
  await sign.getByRole('button', { name: '새 계정 만들기' }).click();
  const panel = page.getByRole('region', { name: '복구 코드' });
  await panel.getByRole('checkbox', { name: '보관했어요' }).check();
  await panel.getByRole('button', { name: '완료' }).click();

  const mine = page.getByRole('button', { name: `내 계정 ${username}` });
  await mine.click();
  const sheet = page.getByRole('dialog', { name: username });
  const menu = sheet.getByRole('region', { name: '내 설정' });

  await menu.getByRole('button', { name: '내 계좌 · 카카오페이' }).click();
  const accounts = page.getByRole('dialog', { name: '내 계좌 · 카카오페이' });
  await accounts.getByLabel('은행', { exact: true }).selectOption('국민');
  await accounts.getByLabel('계좌번호').fill(FAKE_ACCOUNT);
  await accounts.getByLabel('예금주').fill('김지영');
  await accounts.getByRole('button', { name: '계좌 저장' }).click();
  const saved = accounts.getByRole('list', { name: '저장한 계좌' });
  await expect(saved.getByRole('listitem')).toHaveCount(1);
  await expect(saved).toContainText('대표 계좌');
  await saved.getByRole('button', { name: /수정$/ }).click();
  await accounts.getByLabel('계좌 별칭 (선택)').fill('모임통장');
  await accounts.getByRole('button', { name: '계좌 저장' }).click();
  await expect(saved).toContainText('모임통장');
  expect(await storageDump(page)).not.toContain(FAKE_ACCOUNT);
  await saved.getByRole('button', { name: /삭제$/ }).click();
  await confirmIn(accounts, '지우기');
  await expect(saved).toHaveCount(0);
  await accounts.getByRole('button', { name: '닫기', exact: true }).click();
  await expect(accounts).toBeHidden();

  await menu.getByRole('button', { name: '자주 쓰는 참여자 · 그룹' }).click();
  const people = page.getByRole('dialog', { name: '자주 쓰는 참여자' });
  await people.getByLabel('저장할 이름').fill('민수');
  await people.getByLabel('저장할 이름').press('Enter');
  await expect(people.getByRole('list', { name: '저장한 참여자' })).toContainText('민수');
  await people.getByRole('button', { name: '닫기', exact: true }).click();

  await menu.getByRole('button', { name: '새 방 기본 설정' }).click();
  const defaults = page.getByRole('dialog', { name: '새 방 기본 설정' });
  await expect(defaults).toContainText(
    '방 설정은 앞으로 새로 만드는 방에 적용돼요. 전달 메시지 기본값은 기존 방에도 바로 적용돼요.',
  );
  const messages = defaults.getByRole('region', { name: '전달 메시지 기본값' });
  await expect(messages.getByRole('switch')).toHaveCount(2);
  await expect(messages).toContainText(
    '단체 메시지와 정산표 이미지에 지출 내역을 기본으로 넣어요.',
  );
  // 주소창이 있는 휴대폰처럼 낮은 화면에서는 시트가 넘친다. 그때도 토글의 글자가 겹치지 않아야 한다.
  const full = page.viewportSize();
  if (!full) throw new Error('viewport');
  await page.setViewportSize({ width: full.width, height: 664 });
  await expectSwitchesApart(defaults);
  await page.setViewportSize(full);
  await defaults.getByRole('button', { name: '1000원' }).click();
  await defaults.getByRole('button', { name: '올림', exact: true }).click();
  await defaults.getByRole('switch', { name: /^송금 횟수 줄이기/ }).click();
  await defaults.getByRole('switch', { name: /^참여자 지출 총무 승인/ }).click();
  await defaults.getByRole('button', { name: '닫기', exact: true }).click();
  await expect(defaults).toBeHidden();
  await expectCleanLayout(page, '계정 시트 · 내 설정');
  await sheet.getByRole('button', { name: '닫기', exact: true }).click();

  await createRoom(page);
  const settings = await openSettings(page);
  for (const name of ['1000원', '올림']) {
    await expect(settings.getByRole('button', { name, exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  }
  for (const name of [/^송금 횟수 줄이기/, /^참여자 지출 총무 승인/]) {
    await expect(settings.getByRole('switch', { name })).toBeChecked();
  }

  await page.goto('/#/quick');
  await page.getByRole('button', { name: '바로 시작' }).click();
  await page.getByRole('textbox', { name: '금액' }).fill('10000');
  await page.getByRole('button', { name: '지출 추가' }).click();
  await expect(page.getByRole('button', { name: '100원', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.getByRole('switch', { name: /^송금 횟수 줄이기/ })).toBeChecked();
  expect(errors).toEqual([]);
});

test('내 기본 이름: 저장하면 새 방의 총무와 빠른 정산의 첫 사람에 채운다', async ({ page }) => {
  const errors = watchErrors(page);
  // 진행 중인 계산은 이름을 바꾸지 않는다.
  await page.goto('/#/quick');
  await page.getByRole('button', { name: '바로 시작' }).click();
  await page.goto('/');
  const username = `n${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`.slice(0, 20);
  await page.getByRole('button', { name: '로그인', exact: true }).click();
  const sign = page.getByRole('dialog', { name: '로그인' });
  await sign.getByRole('button', { name: '새 계정', exact: true }).click();
  await sign.getByLabel('아이디').fill(username);
  await sign.getByLabel('비밀번호', { exact: true }).fill('correct-horse-9');
  await sign.getByLabel('비밀번호 확인', { exact: true }).fill('correct-horse-9');
  await sign.getByRole('button', { name: '새 계정 만들기' }).click();
  const panel = page.getByRole('region', { name: '복구 코드' });
  await panel.getByRole('checkbox', { name: '보관했어요' }).check();
  await panel.getByRole('button', { name: '완료' }).click();
  await page.getByRole('button', { name: `내 계정 ${username}` }).click();
  await page.getByRole('button', { name: '새 방 기본 설정' }).click();
  const defaults = page.getByRole('dialog', { name: '새 방 기본 설정' });
  const input = defaults.getByLabel('내 기본 이름');
  await expect(input).toHaveAttribute('placeholder', '비워 두면 "나"로 표시돼요');
  await input.fill('김지영');
  await expectCleanLayout(page, '새 방 기본 설정 · 내 기본 이름');

  await page.reload();
  await page.getByRole('button', { name: /여행·모임 정산 방/ }).click();
  await expect(page.getByRole('button', { name: '김지영 빼기' })).toBeVisible();
  await expectCleanLayout(page, '홈 · 새 방 · 내 기본 이름');
  await page.getByLabel('방 이름').fill('부산 여행');
  await page.getByRole('button', { name: '방 만들기' }).click();
  const settings = await openSettings(page);
  await expect(settings.getByRole('listitem', { name: '김지영' })).toContainText('총무');

  await page.goto('/#/quick');
  const myName = page.getByLabel('내 닉네임 (총무)');
  await expect(myName).toHaveValue('나');
  await page.getByRole('button', { name: '초기화' }).click();
  await confirmIn(page, '모두 지우기');
  await page.getByRole('button', { name: '바로 시작' }).click();
  await expect(myName).toHaveValue('김지영');

  // 이 기기 데이터를 지우면 함께 사라진다.
  await page.goto('/');
  await page.getByRole('button', { name: `내 계정 ${username}` }).click();
  await page.getByRole('button', { name: '로그아웃하고 이 기기 데이터 지우기' }).click();
  await confirmIn(page, '로그아웃하고 지우기');
  await expect(page.getByRole('button', { name: '로그인', exact: true })).toBeVisible();
  await page.getByRole('button', { name: /여행·모임 정산 방/ }).click();
  await expect(page.getByRole('button', { name: /빼기$/ })).toHaveCount(0);
  expect(await storageDump(page)).not.toContain('김지영');
  expect(errors).toEqual([]);
});
