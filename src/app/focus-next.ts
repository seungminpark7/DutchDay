/**
 * Enter(모바일 키보드의 '다음')로 다음 칸에 가고, 마지막 칸에서는 키보드만 닫는다. 제출하지 않는다.
 * 순서는 화면에 적힌 순서이며 tabIndex 는 쓰지 않는다.
 */
import type { KeyboardEvent } from 'react';
import type { FieldName } from '../lib/form-field';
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

/** group 안에서 from 다음에 적을 수 있는 칸. */
const nextField = (group: HTMLElement, from: HTMLInputElement): HTMLInputElement | undefined => {
  const inputs = [...group.querySelectorAll('input')];
  return inputs.slice(inputs.indexOf(from) + 1).find(usable);
};

/** 여러 사람의 금액처럼 이어진 칸에서 다음 칸으로 옮긴다. 마지막 칸이면 onLast 를 부른다. */
export function focusNextOr(
  group: HTMLElement | null,
  from: HTMLInputElement,
  onLast: () => void,
): void {
  const next = group && nextField(group, from);
  if (next) next.focus();
  else onLast();
}

/** 검증에 걸린 칸. 접어 둔 곳에 있어 아직 그리지 않았으면 없다. */
export const problemField = (
  root: HTMLElement | null | undefined,
  at: FieldName,
): HTMLInputElement | undefined =>
  [...(root?.querySelectorAll<HTMLInputElement>('input[data-field]') ?? [])].find(
    (input) => input.dataset.field === at,
  );

/** 검증에 걸린 칸으로 초점을 옮기고 화면 가운데로 데려온다. */
export function focusProblem(root: HTMLElement | null | undefined, at: FieldName): void {
  const target = problemField(root, at);
  if (!target) return;
  // 닫힌 details 안의 칸은 초점을 받지 못한다.
  target.closest('details')?.setAttribute('open', '');
  target.focus({ preventScroll: true });
  target.scrollIntoView?.({ block: 'center' });
}

/** 칸들을 감싼 요소의 onKeyDown 에 건다. 그 안의 다음 칸으로 옮긴다. */
export function focusNextOnEnter(event: KeyboardEvent<HTMLElement>): void {
  const from = event.target;
  if (!(from instanceof HTMLInputElement) || !isSubmitEnter(event.nativeEvent)) return;
  event.preventDefault();
  focusField(nextField(event.currentTarget, from) ?? null);
}
