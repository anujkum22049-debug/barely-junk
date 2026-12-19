export interface CompressedImageResult {
  mimeType: 'image/webp' | 'image/jpeg';
  dataBase64: string;
  originalBytes: number;
  compressedBytes: number;
  width: number;
  height: number;
}

const MAX_SOURCE_FILE_BYTES = 20 * 1024 * 1024; // 20 MB guard before decoding
const DEFAULT_MAX_DIMENSION = 900;
const TARGET_MAX_COMPRESSED_BYTES = 140 * 1024; // ~140 KB keeps storage light
const HARD_MAX_COMPRESSED_BYTES = 380 * 1024; // well under backend 450 KB limit

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Unable to read image file.'));
      }
    };
    reader.onerror = () => reject(new Error('Unable to read selected image file.'));
    reader.readAsDataURL(file);
  });
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Selected file could not be decoded as a valid image.'));
    img.src = src;
  });
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: 'image/webp' | 'image/jpeg',
  quality: number
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') {
        reject(new Error('Failed to encode compressed image.'));
        return;
      }
      const commaIdx = reader.result.indexOf(',');
      resolve(commaIdx >= 0 ? reader.result.slice(commaIdx + 1) : reader.result);
    };
    reader.onerror = () => reject(new Error('Failed to read compressed image buffer.'));
    reader.readAsDataURL(blob);
  });
}

function formatReadableBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.round(kb)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

export { formatReadableBytes };

export async function compressCanvasForUpload(
  sourceCanvas: HTMLCanvasElement,
  originalBytes: number,
  options?: {
    maxDimension?: number;
    targetBytes?: number;
  }
): Promise<CompressedImageResult> {
  const srcWidth = sourceCanvas.width;
  const srcHeight = sourceCanvas.height;
  if (!srcWidth || !srcHeight) {
    throw new Error('Could not determine canvas dimensions.');
  }

  const maxDimLimit = options?.maxDimension ?? DEFAULT_MAX_DIMENSION;
  const targetBytes = options?.targetBytes ?? TARGET_MAX_COMPRESSED_BYTES;
  const scale = Math.min(1, maxDimLimit / Math.max(srcWidth, srcHeight));

  let bestBlob: Blob | null = null;
  let bestMime: 'image/webp' | 'image/jpeg' = 'image/webp';
  let bestWidth = Math.max(1, Math.round(srcWidth * scale));
  let bestHeight = Math.max(1, Math.round(srcHeight * scale));

  const workCanvas = document.createElement('canvas');
  const ctx = workCanvas.getContext('2d');
  if (!ctx) {
    throw new Error('Browser image compression context is unavailable.');
  }

  const dimensionFactors = [1, 0.85, 0.72, 0.6];
  const qualities = [0.88, 0.8, 0.72, 0.64, 0.54, 0.44];

  for (const dimFactor of dimensionFactors) {
    const currentScale = scale * dimFactor;
    const width = Math.max(1, Math.round(srcWidth * currentScale));
    const height = Math.max(1, Math.round(srcHeight * currentScale));

    workCanvas.width = width;
    workCanvas.height = height;
    ctx.clearRect(0, 0, width, height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(sourceCanvas, 0, 0, width, height);

    for (const quality of qualities) {
      let blob = await canvasToBlob(workCanvas, 'image/webp', quality);
      let mime: 'image/webp' | 'image/jpeg' = 'image/webp';

      // Safari / older browsers may fall back to PNG if WebP is unsupported; composite on white for JPEG only
      if (!blob || blob.type !== 'image/webp') {
        const jpegCanvas = document.createElement('canvas');
        jpegCanvas.width = width;
        jpegCanvas.height = height;
        const jpegCtx = jpegCanvas.getContext('2d');
        if (jpegCtx) {
          jpegCtx.fillStyle = '#FFFFFF';
          jpegCtx.fillRect(0, 0, width, height);
          jpegCtx.imageSmoothingEnabled = true;
          jpegCtx.imageSmoothingQuality = 'high';
          jpegCtx.drawImage(sourceCanvas, 0, 0, width, height);
          blob = await canvasToBlob(jpegCanvas, 'image/jpeg', quality);
        } else {
          blob = await canvasToBlob(workCanvas, 'image/jpeg', quality);
        }
        mime = 'image/jpeg';
      }

      if (!blob) continue;

      if (!bestBlob || blob.size < bestBlob.size) {
        bestBlob = blob;
        bestMime = mime;
        bestWidth = width;
        bestHeight = height;
      }

      if (blob.size <= targetBytes) {
        const dataBase64 = await blobToBase64(blob);
        return {
          mimeType: mime,
          dataBase64,
          originalBytes,
          compressedBytes: blob.size,
          width,
          height,
        };
      }
    }
  }

  if (!bestBlob || bestBlob.size > HARD_MAX_COMPRESSED_BYTES) {
    throw new Error(
      'Compressed image is still too large. Please try zooming out or choosing a smaller image.'
    );
  }

  const dataBase64 = await blobToBase64(bestBlob);
  return {
    mimeType: bestMime,
    dataBase64,
    originalBytes,
    compressedBytes: bestBlob.size,
    width: bestWidth,
    height: bestHeight,
  };
}

export { readFileAsDataUrl };

export async function loadImageSourceForEditor(src: string): Promise<HTMLImageElement> {
  if (src.startsWith('data:') || src.startsWith('blob:')) {
    return loadHtmlImage(src);
  }

  // Same-origin or CORS-enabled URL: try loading with anonymous crossOrigin so canvas export works cleanly
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () =>
      reject(
        new Error(
          'This existing image cannot be re-edited directly due to browser security rules. Please upload the image file to adjust it.'
        )
      );
    img.src = src;
  });
}

export async function compressImageFileForUpload(
  file: File,
  options?: {
    maxDimension?: number;
    targetBytes?: number;
  }
): Promise<CompressedImageResult> {
  if (!file) {
    throw new Error('No image file selected.');
  }
  if (file.size === 0) {
    throw new Error('Selected image file is empty.');
  }
  if (file.size > MAX_SOURCE_FILE_BYTES) {
    throw new Error('Image file is larger than 20 MB. Please choose a smaller image.');
  }

  const dataUrl = await readFileAsDataUrl(file);
  const img = await loadHtmlImage(dataUrl);
  const srcWidth = img.naturalWidth || img.width;
  const srcHeight = img.naturalHeight || img.height;
  if (!srcWidth || !srcHeight) {
    throw new Error('Could not determine image dimensions.');
  }

  const canvas = document.createElement('canvas');
  canvas.width = srcWidth;
  canvas.height = srcHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Browser image compression context is unavailable.');
  }
  ctx.drawImage(img, 0, 0, srcWidth, srcHeight);

  return compressCanvasForUpload(canvas, file.size, options);
}
