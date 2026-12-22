/** 영수증 사진 압축에 쓰는 Canvas 어댑터. 규칙은 src/lib/receipt-image.ts 에 있다. */
import type { ImageTools } from '../lib/receipt-image';

export const canvasImageTools: ImageTools<ImageBitmap> = {
  open: (file) => createImageBitmap(file, { imageOrientation: 'from-image' }),
  encode(image, { width, height }, mime, quality) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) return Promise.resolve(null);
    // 투명한 배경은 JPEG 에서 검게 변하므로 흰색을 먼저 칠한다.
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, width, height);
    return new Promise((resolve) => {
      canvas.toBlob(
        (blob) => {
          // iOS 는 Canvas 메모리를 늦게 돌려주므로 바로 비운다.
          canvas.width = 0;
          canvas.height = 0;
          resolve(blob);
        },
        mime,
        quality,
      );
    });
  },
  close: (image) => image.close(),
};
