/** 한글 조합 중의 Enter 는 글자 확정이므로 등록으로 보지 않는다. */
export function isSubmitEnter(event: {
  readonly key: string;
  readonly keyCode?: number;
  readonly isComposing?: boolean;
}): boolean {
  // keyCode 229: Safari 는 compositionend 뒤에 keydown 이 와서 isComposing 이 false 일 수 있다.
  return event.key === 'Enter' && event.isComposing !== true && event.keyCode !== 229;
}
