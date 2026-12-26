/** 말로 적기의 가짜 마이크, Gemini Live WebSocket, 토큰 API. 외부로 나가지 않는다. */
import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';

/** 엔진마다 다른 가짜 마이크 대신, 0.1초마다 소리를 내는 AudioContext 로 바꾼다. */
export async function fakeMicrophone(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const mic = { stopped: 0 };
    Object.assign(window, { mic });
    const node = { connect: () => {} };
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: () =>
          Promise.resolve({
            getTracks: () => [{ stop: () => (mic.stopped += 1), addEventListener: () => {} }],
          }),
      },
    });
    class FakeAudioContext {
      state = 'running';
      sampleRate = 48_000;
      destination = node;
      timer = 0;
      createMediaStreamSource = () => node;
      createScriptProcessor = () => {
        const processor: { onaudioprocess: (event: object) => void } = {
          ...node,
          onaudioprocess: () => {},
        };
        this.timer = window.setInterval(
          () =>
            processor.onaudioprocess({
              inputBuffer: { getChannelData: () => new Float32Array(4800).fill(0.2) },
            }),
          100,
        );
        return processor;
      };
      close = () => {
        window.clearInterval(this.timer);
        this.state = 'closed';
        return Promise.resolve();
      };
    }
    Object.defineProperty(window, 'AudioContext', { configurable: true, value: FakeAudioContext });
  });
}
export const micStopped = (page: Page): Promise<number> =>
  page.evaluate(() => (window as unknown as { mic: { stopped: number } }).mic.stopped);

interface Live {
  /** 다음 녹음에서 돌려줄 함수 인자. null 이면 함수를 부르지 않는다. */
  answer: object | null;
  /** 화면이 보낸 메시지의 종류. */
  readonly sent: string[];
  readonly urls: string[];
}

export async function fakeLive(page: Page): Promise<Live> {
  const live: Live = { answer: null, sent: [], urls: [] };
  await page.routeWebSocket(/generativelanguage\.googleapis\.com/, (socket) => {
    live.urls.push(socket.url());
    socket.onMessage((data) => {
      const message = JSON.parse(String(data)) as Record<string, object>;
      const kind = message.setup ? 'setup' : (Object.keys(message.realtimeInput ?? {})[0] ?? '');
      live.sent.push(kind);
      if (kind === 'setup') socket.send(JSON.stringify({ setupComplete: {} }));
      if (kind !== 'activityEnd') return;
      socket.send(
        JSON.stringify(
          live.answer
            ? { toolCall: { functionCalls: [{ name: 'fill_expense', args: live.answer }] } }
            : { serverContent: { turnComplete: true } },
        ),
      );
    });
  });
  return live;
}

/** 토큰 발급을 모킹하고 화면이 보낸 코드와 이름을 모은다. */
export async function fakeToken(page: Page, rightCode: string | null) {
  const asked: { code: string | undefined; members: string[] }[] = [];
  await page.route('**/api/voice/token', async (route) => {
    const request = route.request();
    const code = request.headers()['x-ocr-passcode'];
    asked.push({ code, members: (request.postDataJSON() as { members: string[] }).members });
    if (rightCode !== null && code !== rightCode) {
      const message = '코드가 맞지 않아요. 다시 확인해 주세요.';
      return route.fulfill({ status: 403, json: { error: { code: 'OCR_CODE_INVALID', message } } });
    }
    return route.fulfill({
      json: { token: 'auth_tokens/e2e', model: 'models/gemini-4-live', expiresAt: '' },
    });
  });
  return asked;
}

export const speak = async (scope: Page | Locator, page: Page): Promise<void> => {
  await scope.getByRole('button', { name: '말로 적기' }).click();
  const panel = scope.getByRole('group', { name: '말로 적기' });
  await expect(panel.getByText('듣고 있어요')).toBeVisible();
  // 소리가 한 번은 들어오게 한다.
  await page.waitForTimeout(300);
  await panel.getByRole('button', { name: '끝내기' }).click();
  await expect(panel).toBeHidden();
};
