/** 브라우저에서 만든 파일을 내려받는다. 서버를 거치지 않는다. */
export function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // 바로 지우면 일부 브라우저가 내려받기 전에 주소를 잃는다.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
