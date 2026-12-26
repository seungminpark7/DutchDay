/**
 * 말로 적기(정산 방, 빠른 정산). 로컬 서버에는 GEMINI_API_KEY 가 없어 상태·코드·토큰 응답과
 * Gemini Live 의 WebSocket 을 모킹한다. 외부로 나가지 않는다.
 */
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import {
  createRoom,
  expectCleanLayout,
  expenseRow,
  lockRoom,
  openQuick,
  quickStatus,
  roomStatus,
  VERSION_HEADER,
  watchErrors,
  openGuide,
} from './helpers';
import { fakeLive, fakeMicrophone, fakeToken, micStopped, speak } from './voice-fakes';

test.use({ viewport: { width: 390, height: 844 } });

const VOICE_NOTICE = '말한 내용으로 채웠어요. 금액과 사람을 확인해 주세요.';
const PRIVACY = '사진·음성은 인식을 위해 Google AI로 전송되며, DutchDay에는 저장되지 않아요.';

const pressed = (scope: Page | Locator, group: string, name: string): Locator =>
  scope
    .getByRole('group', { name: group })
    .getByRole('button', { name, exact: true, pressed: true });

test('켜지 않은 서버에는 말로 적기 버튼이 없고 토큰 API 는 503', async ({ page }) => {
  const status = page.waitForResponse('**/api/ocr/status');
  await openQuick(page);
  expect(await (await status).json()).toMatchObject({ voice_enabled: false });
  await expect(page.getByRole('button', { name: '지출 추가' })).toBeVisible();
  await expect(page.getByRole('button', { name: '말로 적기' })).toHaveCount(0);
  const reply = await page.request.post('/api/voice/token', {
    headers: VERSION_HEADER,
    data: { members: ['지영'] },
  });
  expect(reply.status()).toBe(503);
  expect(await reply.json()).toMatchObject({ error: { code: 'OCR_DISABLED' } });
});

test('정산 방: 말한 내용으로 분할 결제와 빠진 사람을 채우고, 확인한 뒤 저장한다', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await fakeMicrophone(page);
  const live = await fakeLive(page);
  const asked = await fakeToken(page, null);
  await roomStatus(page);
  await createRoom(page);
  await page.reload();
  await page.getByRole('button', { name: '지출 추가' }).click();
  const sheet = page.getByRole('dialog', { name: '지출 추가' });
  await openGuide(sheet);
  await expect(sheet.getByText(PRIVACY)).toBeVisible();
  await expectCleanLayout(page, '지출 추가 · 말로 적기');

  await sheet.getByRole('button', { name: '말로 적기' }).click();
  const panel = sheet.getByRole('group', { name: '말로 적기' });
  await expect(panel.getByRole('timer')).toHaveText(/^0:0\d \/ 1:00$/);
  await expect(
    panel.getByText('예: 1차 삼겹살 8만 4천 원, 내가 냈고 민수 빼고 균등'),
  ).toBeVisible();
  for (const name of ['영수증 촬영', '사진 선택', '말로 적기']) {
    await expect(sheet.getByRole('button', { name })).toBeDisabled();
  }
  await expectCleanLayout(page, '지출 추가 · 녹음 중');
  // 취소하면 마이크를 끄고 아무것도 채우지 않는다.
  await panel.getByRole('button', { name: '취소' }).click();
  await expect(sheet.getByRole('button', { name: '말로 적기' })).toBeVisible();
  expect(await micStopped(page)).toBeGreaterThan(0);
  await expect(sheet.getByText(VOICE_NOTICE)).toHaveCount(0);

  live.sent.length = 0;
  live.answer = {
    title: '삼겹살',
    roundLabel: '1차',
    payers: [
      { name: '지영', amountKrw: 70_000 },
      { name: '민수', amountKrw: 50_000 },
    ],
    excludedNames: ['수진', '철수'],
    splitType: 'equal',
    memo: '카드 결제',
  };
  await speak(sheet, page);
  expect(live.sent.slice(0, 3)).toEqual(['setup', 'activityStart', 'audio']);
  expect(live.sent.at(-1)).toBe('activityEnd');
  expect(live.urls.at(-1)).toContain('BidiGenerateContentConstrained?access_token=');
  expect(asked.at(-1)?.members).toEqual(['지영', '민수', '수진']);

  await expect(sheet.getByText(VOICE_NOTICE)).toBeVisible();
  await expect(sheet.getByText('참여자에 없는 이름이 있어요: 철수')).toBeVisible();
  await expect(sheet.getByRole('textbox', { name: '금액', exact: true })).toHaveValue('120,000');
  await expect(sheet.getByRole('textbox', { name: '내용' })).toHaveValue('삼겹살');
  await expect(sheet.getByRole('textbox', { name: '지영 결제 금액' })).toHaveValue('70,000');
  await expect(sheet.getByRole('textbox', { name: '민수 결제 금액' })).toHaveValue('50,000');
  await expect(sheet.getByText(/^함께한 사람 2명/)).toBeVisible();
  await expect(pressed(sheet, '함께한 사람', '수진')).toHaveCount(0);
  await expectCleanLayout(page, '지출 추가 · 말한 내용');
  // 저절로 저장하지 않는다.
  await expect(expenseRow(page, '삼겹살')).toHaveCount(0);
  await sheet.getByRole('button', { name: '추가하기' }).click();
  await expect(sheet).toBeHidden();
  await expect(expenseRow(page, '삼겹살')).toBeVisible();
  expect(errors).toEqual([]);

  // 확정한 방에서는 보이지 않는다.
  await lockRoom(page);
  await page.reload();
  await expect(page.getByRole('tablist')).toBeVisible();
  await expect(page.getByRole('button', { name: '말로 적기' })).toHaveCount(0);
});

test('빠른 정산: 사용 코드를 확인한 뒤 말한 내용으로 채운다. 거부된 코드는 다시 묻는다', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await fakeMicrophone(page);
  const live = await fakeLive(page);
  const asked = await fakeToken(page, 'right-code');
  await quickStatus(page, true);
  await page.route('**/api/ocr/verify', (route) =>
    route.fulfill({
      json: { ok: route.request().headers()['x-ocr-passcode'] !== 'wrong' },
    }),
  );
  await openQuick(page);
  await openGuide(page);
  await expect(page.getByText(PRIVACY)).toBeVisible();
  await expectCleanLayout(page, '빠른 정산 · 말로 적기');

  await page.getByRole('button', { name: '말로 적기' }).click();
  const ask = page.getByRole('dialog', { name: '말로 적기 (시범 기능)' });
  const code = ask.getByPlaceholder('사용 코드 입력');
  await expectCleanLayout(page, '말로 적기 사용 코드');
  await code.fill('wrong');
  await code.press('Enter');
  await expect(ask.getByRole('alert')).toHaveText('코드가 맞지 않아요. 다시 확인해 주세요.');
  expect(asked).toHaveLength(0);

  // 확인한 뒤 서버의 코드가 바뀌었다: 토큰 API 가 403 이면 마이크를 끄고 다시 묻는다.
  await code.fill('old-code');
  await code.press('Enter');
  await expect(ask.getByRole('alert')).toHaveText('코드가 맞지 않아요. 다시 확인해 주세요.');
  expect(asked.at(-1)?.code).toBe('old-code');
  expect(await micStopped(page)).toBeGreaterThan(0);
  expect(live.urls).toHaveLength(0);

  live.answer = { title: '택시', roundLabel: '2차', amountKrw: '1만 2천 원', payerName: '나' };
  await code.fill('right-code');
  await code.press('Enter');
  const panel = page.getByRole('group', { name: '말로 적기' });
  await expect(panel.getByText('듣고 있어요')).toBeVisible();
  await page.waitForTimeout(300);
  await panel.getByRole('button', { name: '끝내기' }).click();

  const amount = page.getByRole('textbox', { name: '금액' });
  await expect(page.getByText(VOICE_NOTICE)).toBeVisible();
  await expect(amount).toHaveValue('12,000');
  await expect(page.getByRole('textbox', { name: '내용' })).toHaveValue('택시');
  await expect(page.getByRole('textbox', { name: '차수' })).toHaveValue('2차');
  await expect(pressed(page, '결제한 사람', '나')).toBeVisible();
  await page.getByRole('button', { name: '지출 추가' }).click();
  await expect(page.getByText(VOICE_NOTICE)).toHaveCount(0);

  // 코드는 다시 묻지 않는다. 지출 이야기가 아니면 채우지 않고 알린다.
  live.answer = {};
  await speak(page, page);
  await expect(page.getByRole('alert')).toContainText('지출 내용을 알아듣지 못했어요.');
  await expect(amount).toHaveValue('');
  expect(errors).toEqual([]);
});

test('빠른 정산: 분할 결제와 빠진 사람을 채운다', async ({ page }) => {
  await fakeMicrophone(page);
  const live = await fakeLive(page);
  await fakeToken(page, null);
  await quickStatus(page, false);
  // 나, 친구 1, 친구 2
  await page.goto('/#/quick');
  await page.getByRole('button', { name: '바로 시작' }).click();
  live.answer = {
    amountKrw: 90_000,
    title: '노래방',
    payers: [
      { name: '나', amountKrw: 60_000 },
      { name: '친구 1', amountKrw: 30_000 },
    ],
    excludedNames: ['친구2'],
  };
  await speak(page, page);
  await expect(page.getByText(VOICE_NOTICE)).toBeVisible();
  await expect(page.getByRole('textbox', { name: '나 결제 금액' })).toHaveValue('60,000');
  await expect(page.getByRole('textbox', { name: '친구 1 결제 금액' })).toHaveValue('30,000');
  await expect(pressed(page, '함께한 사람', '친구 1')).toBeVisible();
  await expect(pressed(page, '함께한 사람', '친구 2')).toHaveCount(0);
  await expectCleanLayout(page, '빠른 정산 · 말한 내용');
});

test('마이크를 막았거나 지원하지 않으면 이유를 알리고 토큰을 쓰지 않는다', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: () => Promise.reject(new DOMException('', 'NotAllowedError')) },
    });
  });
  const asked = await fakeToken(page, null);
  await quickStatus(page, false);
  await openQuick(page);
  await page.getByRole('button', { name: '말로 적기' }).click();
  await expect(page.getByRole('alert')).toContainText('마이크 사용이 막혀 있어요.');
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined }),
  );
  await page.getByRole('button', { name: '말로 적기' }).click();
  await expect(page.getByRole('alert')).toContainText('이 브라우저에서는 마이크를 쓸 수 없어요.');
  expect(asked).toHaveLength(0);
});

test('실제 AudioWorklet 이 CSP 아래에서 소리를 16kHz PCM 으로 보낸다', async ({
  page,
  browserName,
}) => {
  // 소리 장치가 없는 CI 에서 다른 엔진의 AudioContext 는 멈춰 있을 수 있다.
  test.skip(browserName !== 'chromium', 'Chromium 에서만 확인한다');
  const errors = watchErrors(page);
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => {
      const context = new AudioContext();
      const tone = context.createOscillator();
      const output = context.createMediaStreamDestination();
      tone.connect(output);
      tone.start();
      return Promise.resolve(output.stream);
    };
    // 폴백으로 넘어가면 바로 드러나게 한다.
    AudioContext.prototype.createScriptProcessor = () => {
      throw new Error('fallback');
    };
  });
  const chunks: Buffer[] = [];
  await page.routeWebSocket(/generativelanguage\.googleapis\.com/, (socket) => {
    socket.onMessage((data) => {
      const message = JSON.parse(String(data)) as {
        setup?: object;
        realtimeInput?: { audio?: { data: string; mimeType: string }; activityEnd?: object };
      };
      if (message.setup) socket.send(JSON.stringify({ setupComplete: {} }));
      const audio = message.realtimeInput?.audio;
      if (audio) {
        expect(audio.mimeType).toBe('audio/pcm;rate=16000');
        chunks.push(Buffer.from(audio.data, 'base64'));
      }
      if (message.realtimeInput?.activityEnd) {
        const args = { title: '택시', amountKrw: 9000 };
        socket.send(
          JSON.stringify({ toolCall: { functionCalls: [{ name: 'fill_expense', args }] } }),
        );
      }
    });
  });
  await fakeToken(page, null);
  await quickStatus(page, false);
  await openQuick(page);
  await page.getByRole('button', { name: '말로 적기' }).click();
  await expect.poll(() => chunks.length).toBeGreaterThan(8);
  await page.getByRole('button', { name: '끝내기' }).click();
  await expect(page.getByRole('textbox', { name: '금액' })).toHaveValue('9,000');

  // 440Hz 의 0 교차 수로 속도와 바이트 순서가 맞는지 본다.
  const pcm = Buffer.concat(chunks);
  const samples = Array.from({ length: pcm.length / 2 }, (_, i) => pcm.readInt16LE(i * 2));
  const crossings = samples.filter((value, i) => i > 0 && value >= 0 && (samples[i - 1] ?? 0) < 0);
  expect(crossings.length / (samples.length / 16_000)).toBeGreaterThan(400);
  expect(crossings.length / (samples.length / 16_000)).toBeLessThan(480);
  expect(errors).toEqual([]);
});
