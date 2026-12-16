const ALLOWED_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif']);
const MAX_INPUT_BYTES = 10 * 1024 * 1024; // 10 MB raw file ceiling before client-side compression

export interface CompressImageOptions {
  maxWidth?: number;
  maxHeight?: number;
  /** Target max decoded binary size in bytes (default 450 KB, safely under backend 600 KB inline cap) */
  maxBytes?: number;
  initialQuality?: number;
}

function estimateBase64Bytes(dataUri: string): number {
  const commaIdx = dataUri.indexOf(',');
  if (commaIdx === -1) return dataUri.length;
  const b64Len = dataUri.length - commaIdx - 1;
  return Math.ceil((b64Len * 3) / 4);
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Không thể đọc tệp hình ảnh.'));
    };
    reader.onerror = () => reject(new Error('Không thể đọc tệp hình ảnh.'));
    reader.readAsDataURL(file);
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Tệp hình ảnh bị hỏng hoặc không được hỗ trợ.'));
    img.src = src;
  });
}

/**
 * Validates and compresses a user-selected image File into a lightweight base64 Data URI
 * (WebP/JPEG) so uploads succeed reliably whether cloud storage is configured or inline DB
 * storage is used.
 */
export async function compressImageFile(
  file: File,
  options: CompressImageOptions = {}
): Promise<string> {
  if (!ALLOWED_TYPES.has(file.type.toLowerCase())) {
    throw new Error('Chỉ hỗ trợ ảnh định dạng JPEG, PNG, WebP hoặc GIF.');
  }
  if (file.size > MAX_INPUT_BYTES) {
    throw new Error('Dung lượng ảnh gốc không được vượt quá 10MB.');
  }

  const maxWidth = options.maxWidth ?? 1200;
  const maxHeight = options.maxHeight ?? 1200;
  const maxBytes = options.maxBytes ?? 450 * 1024;
  const initialQuality = options.initialQuality ?? 0.82;

  const rawDataUrl = await readAsDataUrl(file);

  // Preserve small animated GIFs or already-tiny raster files when possible
  if (file.type === 'image/gif') {
    if (file.size <= maxBytes) return rawDataUrl;
    throw new Error('Ảnh GIF vượt quá dung lượng cho phép (tối đa 450KB). Vui lòng chọn ảnh nhẹ hơn hoặc JPEG/PNG/WebP.');
  }

  const img = await loadImage(rawDataUrl);
  let targetW = img.naturalWidth || img.width;
  let targetH = img.naturalHeight || img.height;

  if (targetW > maxWidth || targetH > maxHeight) {
    const ratio = Math.min(maxWidth / targetW, maxHeight / targetH);
    targetW = Math.max(1, Math.round(targetW * ratio));
    targetH = Math.max(1, Math.round(targetH * ratio));
  }

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    if (estimateBase64Bytes(rawDataUrl) <= maxBytes) return rawDataUrl;
    throw new Error('Trình duyệt không hỗ trợ nén ảnh.');
  }
  ctx.drawImage(img, 0, 0, targetW, targetH);

  // Try WebP first (best compression), fall back to JPEG if browser encodes PNG instead of WebP
  const preferredMime = canvas.toDataURL('image/webp', 0.8).startsWith('data:image/webp')
    ? 'image/webp'
    : 'image/jpeg';

  const qualitySteps = [initialQuality, 0.72, 0.6, 0.48, 0.36];
  let bestResult = canvas.toDataURL(preferredMime, initialQuality);

  for (const q of qualitySteps) {
    const candidate = canvas.toDataURL(preferredMime, q);
    bestResult = candidate;
    if (estimateBase64Bytes(candidate) <= maxBytes) {
      return candidate;
    }
  }

  // If still above target, downscale dimensions by 35% and retry once
  const smallerCanvas = document.createElement('canvas');
  smallerCanvas.width = Math.max(1, Math.round(targetW * 0.65));
  smallerCanvas.height = Math.max(1, Math.round(targetH * 0.65));
  const smallCtx = smallerCanvas.getContext('2d');
  if (smallCtx) {
    smallCtx.drawImage(img, 0, 0, smallerCanvas.width, smallerCanvas.height);
    bestResult = smallerCanvas.toDataURL(preferredMime, 0.65);
    if (estimateBase64Bytes(bestResult) <= maxBytes) {
      return bestResult;
    }
  }

  if (estimateBase64Bytes(bestResult) > 580 * 1024) {
    throw new Error('Ảnh vẫn quá lớn sau khi nén. Vui lòng chọn ảnh có độ phân giải nhỏ hơn.');
  }
  return bestResult;
}
