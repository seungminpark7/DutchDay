// @vitest-environment jsdom
/** 이 기기 데이터 지우기: 아직 전달하지 않은 새 총무 링크는 이 기기에만 있으므로 함께 지워진다고 알린다. */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { AccountSnapshot } from '../../lib/account-sync';
import { ApiError } from '../../lib/api';
import { createToken } from '../../lib/ids';
import { AccountSheet } from '../pages/AccountSheet';
import { account, handovers, storage } from '../services';

const WARNING = '아직 전달하지 않은 새 총무 링크도 함께 지워져요.';

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  // 닫힌 시트가 걸어 둔 history 정리를 window 가 있는 동안 끝낸다.
  await new Promise((done) => setTimeout(done, 0));
  storage.clear();
});

const ask = (): string => {
  const state: AccountSnapshot = { ...account.getSnapshot(), username: 'jiyoung' };
  render(<AccountSheet account={state} onClose={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: '로그아웃하고 이 기기 데이터 지우기' }));
  return screen.getByRole('alertdialog').textContent ?? '';
};

it('전달하지 않은 링크가 없으면 알리지 않는다', () => {
  expect(ask()).not.toContain(WARNING);
});

it.each([
  ['넘긴 링크', { hostKey: createToken() }],
  [
    '결과를 모르는 링크',
    {
      next: {
        opId: createToken(),
        version: 1,
        memberId: createToken(),
        hostKey: createToken(),
      },
    },
  ],
])('%s가 남아 있으면 지우기 전에 알리고, 취소하면 그대로 둔다', (_label, handover) => {
  const roomId = createToken();
  handovers.put(roomId, handover);
  expect(ask()).toContain(WARNING);
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '취소' }));
  expect(handovers.get(roomId)).toEqual(handover);
});

it('연결하지 못해 이 기기만 지울 때도 알린다', async () => {
  handovers.put(createToken(), { hostKey: createToken() });
  vi.spyOn(account, 'signOut').mockRejectedValue(new ApiError(0, 'NETWORK', '연결 실패'));
  ask();
  fireEvent.click(screen.getByRole('button', { name: '로그아웃하고 지우기' }));
  await waitFor(() =>
    expect(screen.getByRole('alertdialog').textContent).toContain('연결하지 못했어요.'),
  );
  expect(screen.getByRole('alertdialog').textContent).toContain(WARNING);
});
