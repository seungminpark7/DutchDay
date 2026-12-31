/**
 * 한글 조합 중의 Enter 는 글자 확정이므로 등록으로 보지 않는다. 누르고 있어 반복되는 Enter 도 뺀다.
 * 다음 칸으로 옮긴 뒤의 반복이 그 칸에서 저장을 누르지 않게 한다.
 */
export function isSubmitEnter(event: {
  readonly key: string;
  readonly keyCode?: number;
  readonly isComposing?: boolean;
  readonly repeat?: boolean;
}): boolean {
  // keyCode 229: Safari 는 compositionend 뒤에 keydown 이 와서 isComposing 이 false 일 수 있다.
  return (
    event.key === 'Enter' &&
    event.isComposing !== true &&
    event.keyCode !== 229 &&
    event.repeat !== true
  );
}
