/**
 * Enter(모바일 키보드의 '다음')로 다음 칸에 가고, 마지막 칸에서는 키보드만 닫는다. 제출하지 않는다.
 * 순서는 화면에 적힌 순서이며 tabIndex 는 쓰지 않는다.
 */
import type { KeyboardEvent } from 'react';
import { isSubmitEnter } from '../lib/ime';

/** 글자를 적지 않는 input. */
const NOT_TEXT = new Set(['button', 'checkbox', 'file', 'hidden', 'radio', 'reset', 'submit']);

/** 지금 적을 수 있는 칸인지. 막힌 칸과 닫힌 details 안의 칸은 아니다. */
function usable(input: HTMLInputElement): boolean {
  return (
    !NOT_TEXT.has(input.type) &&
    !input.readOnly &&
    !input.matches(':disabled') &&
    input.closest('details:not([open])') === null
  );
}

function closeKeyboard(): void {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return;
  const sheet = active.closest<HTMLElement>('[role=dialog]');
  active.blur();
  // 초점이 시트 밖으로 나가면 Esc 로 닫을 수 없다.
  sheet?.focus({ preventScroll: true });
}

/** 정해 둔 칸으로 옮긴다. 옮길 수 없으면 키보드를 닫는다. */
export function focusField(target: HTMLInputElement | null): void {
  if (target && usable(target)) target.focus();
  else closeKeyboard();
}

/** 칸들을 감싼 요소의 onKeyDown 에 건다. 그 안의 다음 칸으로 옮긴다. */
export function focusNextOnEnter(event: KeyboardEvent<HTMLElement>): void {
  const from = event.target;
  if (!(from instanceof HTMLInputElement) || !isSubmitEnter(event.nativeEvent)) return;
  event.preventDefault();
  const inputs = [...event.currentTarget.querySelectorAll('input')];
  focusField(inputs.slice(inputs.indexOf(from) + 1).find(usable) ?? null);
}
