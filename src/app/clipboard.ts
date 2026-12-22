/** Clipboard API 가 없거나 막힌 인앱 브라우저는 execCommand 로 다시 시도한다. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return legacyCopy(text);
  }
}

function legacyCopy(text: string): boolean {
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.cssText = 'position:fixed;top:0;left:0;opacity:0;font-size:16px';
  document.body.appendChild(area);
  let ok: boolean;
  try {
    area.focus();
    area.select();
    area.setSelectionRange(0, text.length); // iOS
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  area.remove();
  return ok;
}

/** 다른 앱을 여는 직전처럼 사용자 제스처 안에서 바로 끝나야 하는 복사. */
export function copyNow(text: string): void {
  if (!legacyCopy(text)) void navigator.clipboard?.writeText(text).catch(() => undefined);
}
