/**
 * Enter(모바일 키보드의 '다음')로 다음 칸에 가고, 마지막 칸에서는 키보드만 닫는다. 제출하지 않는다.
 * 순서는 화면에 적힌 순서이며 tabIndex 는 쓰지 않는다.
 */
import type { KeyboardEvent } from 'react';
import type { FieldName } from '../lib/form-field';
import { isSubmitEnter } from '../lib/ime';

/** 글자를 적지 않는 input. */
const NOT_TEXT = new Set(['button', 'checkbox', 'file', 'hidden', 'radio', 'reset', 'submit']);

/** 자신이나 조상이 display:none 이면 초점을 받지 못한다. */
function displayed(input: HTMLElement): boolean {
  for (let element: HTMLElement | null = input; element; element = element.parentElement) {
    if (getComputedStyle(element).display === 'none') return false;
  }
  return true;
}

/** 지금 적을 수 있는 칸인지. 막힌 칸, 숨긴 칸, 닫힌 details 안의 칸은 아니다. */
function usable(input: HTMLInputElement): boolean {
  return (
    !NOT_TEXT.has(input.type) &&
    !input.readOnly &&
    !input.matches(':disabled') &&
    input.closest('[hidden], [inert], details:not([open])') === null &&
    displayed(input)
  );
}

/** 적던 칸에서 초점을 뗀다. 버튼에 있는 초점은 키보드를 띄우지 않으므로 그대로 둔다. */
export function closeKeyboard(): void {
  const active = document.activeElement;
  if (!(active instanceof HTMLInputElement)) return;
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

/** group 안에서 from 다음에 적을 수 있는 칸. from 이 group 밖에 있으면 첫 칸으로 가지 않고 null 이다. */
const nextField = (group: HTMLElement, from: HTMLInputElement): HTMLInputElement | null => {
  const inputs = [...group.querySelectorAll('input')];
  const at = inputs.indexOf(from);
  return at === -1 ? null : (inputs.slice(at + 1).find(usable) ?? null);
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

/** 칸들을 감싼 요소의 onKeyDown 에 건다. 그 안의 다음 칸으로 옮긴다. 체크박스에서 누른 것은 두고 본다. */
export function focusNextOnEnter(event: KeyboardEvent<HTMLElement>): void {
  const from = event.target;
  if (!(from instanceof HTMLInputElement) || NOT_TEXT.has(from.type)) return;
  if (!isSubmitEnter(event.nativeEvent)) return;
  event.preventDefault();
  focusField(nextField(event.currentTarget, from));
}
