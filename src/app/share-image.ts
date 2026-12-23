/** 정산표 배치를 캔버스에 2배 해상도로 그려 PNG 로 만든다. 서버에 보내지 않는다. */
import { layoutShareCard } from '../lib/share-card';
import type { CardLayout, Font, ShareCardData, Tone } from '../lib/share-card';

const SCALE = 2;
const FAMILY =
  "'Pretendard Variable', Pretendard, -apple-system, BlinkMacSystemFont, system-ui, 'Apple SD Gothic Neo', 'Noto Sans KR', 'Malgun Gothic', sans-serif";

/** styles.css 의 색과 같다. */
const COLORS: Record<Tone, string> = {
  ink: '#191f28',
  sub: '#4e5968',
  accent: '#1b64da',
  send: '#d22030',
  receive: '#00795f',
  line: '#d1d6db',
  page: '#f4f6f8',
  card: '#ffffff',
};

const fontOf = ({ size, weight }: Font): string => `${weight} ${size}px ${FAMILY}`;

function paint(context: CanvasRenderingContext2D, { width, height, ops }: CardLayout): void {
  context.scale(SCALE, SCALE);
  context.fillStyle = COLORS.card;
  context.fillRect(0, 0, width, height);
  context.textBaseline = 'top';
  for (const op of ops) {
    context.fillStyle = COLORS[op.tone];
    if (op.kind === 'rect') {
      context.fillRect(op.x, op.y, op.width, op.height);
      continue;
    }
    context.font = fontOf(op.font);
    context.textAlign = op.align;
    context.fillText(op.text, op.x, op.y);
  }
}

export async function renderShareImage(data: ShareCardData): Promise<Blob> {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) throw new Error('no canvas');
  const layout = layoutShareCard(data, (text, font) => {
    context.font = fontOf(font);
    return context.measureText(text).width;
  });
  // 크기를 바꾸면 캔버스의 상태가 지워지므로 그리기 전에 정한다.
  canvas.width = layout.width * SCALE;
  canvas.height = layout.height * SCALE;
  paint(context, layout);
  return encodePng(canvas);
}

/**
 * toBlob 은 브라우저가 한가해질 때까지 인코딩을 미뤄 바쁜 화면에서는 몇 초씩 걸린다. 한 장이므로 바로
 * 만든다. data: 주소는 CSP 때문에 fetch 할 수 없어 직접 푼다.
 */
export function encodePng(canvas: Pick<HTMLCanvasElement, 'toDataURL'>): Blob {
  const url = canvas.toDataURL('image/png');
  // 캔버스가 너무 크면 빈 주소('data:,')를 돌려준다.
  if (!url.startsWith('data:image/png;base64,')) throw new Error('no image');
  const bytes = Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), (char) =>
    char.charCodeAt(0),
  );
  return new Blob([bytes], { type: 'image/png' });
}

/** OS 공유 시트로 파일을 보낼 수 있는지. */
export function canShareFile(file: File): boolean {
  return (
    typeof navigator.share === 'function' &&
    typeof navigator.canShare === 'function' &&
    navigator.canShare({ files: [file] })
  );
}
