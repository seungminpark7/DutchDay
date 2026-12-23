/** QR 코드를 SVG 경로로 만든다. 계좌와 금액이 든 글은 화면 밖으로 보내지 않는다. */
import qrcode from 'qrcode-generator';

/** 코드 둘레의 빈 칸(모듈 수). 규격의 최소값이다. */
export const QUIET_ZONE = 4;

export interface QrPath {
  /** 빈 칸을 포함한 한 변의 모듈 수. */
  readonly size: number;
  readonly path: string;
}

/** text 는 ASCII 여야 한다(토스 주소는 퍼센트 인코딩돼 있다). */
export function qrPath(text: string): QrPath {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const count = qr.getModuleCount();
  let path = '';
  for (let row = 0; row < count; row += 1) {
    for (let column = 0; column < count; column += 1) {
      if (!qr.isDark(row, column)) continue;
      let width = 1;
      while (column + width < count && qr.isDark(row, column + width)) width += 1;
      path += `M${column + QUIET_ZONE} ${row + QUIET_ZONE}h${width}v1h-${width}z`;
      column += width - 1;
    }
  }
  return { size: count + QUIET_ZONE * 2, path };
}
