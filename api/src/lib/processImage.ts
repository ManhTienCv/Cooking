import { createHash } from 'node:crypto';
import { env } from '../env.js';
import { httpError } from './httpError.js';

/** Max raw binary size when uploading to cloud storage (5 MB) */
const MAX_CLOUD_IMAGE_BYTES = 5 * 1024 * 1024;
/** Max raw binary size when storing inline Data URI in PostgreSQL (600 KB) */
const MAX_INLINE_IMAGE_BYTES = 600 * 1024;
/** Max length for external/relative URLs */
const MAX_URL_LENGTH = 2048;

const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
]);

const DATA_URI_PATTERN = /^data:(image\/(?:jpeg|jpg|png|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i;

function normalizeMime(mime: string): string {
  const lower = mime.toLowerCase();
  return lower === 'image/jpg' ? 'image/jpeg' : lower;
}

function matchesMagicBytes(mime: string, buf: Buffer): boolean {
  if (buf.length < 12) return false;
  switch (mime) {
    case 'image/jpeg':
      return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    case 'image/png':
      return (
        buf[0] === 0x89 &&
        buf[1] === 0x50 &&
        buf[2] === 0x4e &&
        buf[3] === 0x47 &&
        buf[4] === 0x0d &&
        buf[5] === 0x0a &&
        buf[6] === 0x1a &&
        buf[7] === 0x0a
      );
    case 'image/gif':
      return (
        buf[0] === 0x47 &&
        buf[1] === 0x49 &&
        buf[2] === 0x46 &&
        buf[3] === 0x38 &&
        (buf[4] === 0x37 || buf[4] === 0x39) &&
        buf[5] === 0x61
      );
    case 'image/webp':
      return (
        buf.toString('ascii', 0, 4) === 'RIFF' &&
        buf.toString('ascii', 8, 12) === 'WEBP'
      );
    default:
      return false;
  }
}

function isSafeExternalOrAssetUrl(raw: string): boolean {
  if (raw.length > MAX_URL_LENGTH) return false;
  if (raw.startsWith('/') && !raw.startsWith('//')) {
    if (raw.includes('..')) return false;
    return /^\/[A-Za-z0-9/_\-.%]+$/.test(raw);
  }
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function isCloudinaryConfigured(): boolean {
  const { cloudName, apiKey, apiSecret, uploadPreset } = env.cloudinary;
  return Boolean(cloudName && (uploadPreset || (apiKey && apiSecret)));
}

async function uploadToCloudinary(dataUri: string, subFolder?: string): Promise<string> {
  const { cloudName, apiKey, apiSecret, uploadPreset, folder } = env.cloudinary;
  const targetFolder = subFolder ? `${folder}/${subFolder}` : folder;
  const formData = new FormData();
  formData.append('file', dataUri);
  formData.append('folder', targetFolder);

  if (apiKey && apiSecret) {
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const paramsToSign = `folder=${targetFolder}&timestamp=${timestamp}${apiSecret}`;
    const signature = createHash('sha1').update(paramsToSign).digest('hex');
    formData.append('api_key', apiKey);
    formData.append('timestamp', timestamp);
    formData.append('signature', signature);
  } else if (uploadPreset) {
    formData.append('upload_preset', uploadPreset);
  }

  const endpoint = `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/image/upload`;
  const res = await fetch(endpoint, {
    method: 'POST',
    body: formData,
    signal: AbortSignal.timeout(15_000),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    console.error(`[upload] Cloudinary upload failed (${res.status}):`, errText.slice(0, 300));
    throw httpError(502, 'Không thể tải ảnh lên dịch vụ lưu trữ. Vui lòng thử lại sau.');
  }

  const json = (await res.json()) as { secure_url?: string };
  if (!json.secure_url) {
    throw httpError(502, 'Dịch vụ lưu trữ không trả về đường dẫn ảnh hợp lệ.');
  }
  return json.secure_url;
}

/**
 * Validates and persists an image input without touching ephemeral local disk storage.
 * - Accepts safe external `https://`/`http://` URLs or static `/assets/...` paths.
 * - For base64 Data URIs: strictly validates MIME type (JPEG/PNG/WebP/GIF), binary magic bytes,
 *   and byte-size ceiling. Uploads to Cloudinary when configured; otherwise stores a canonical
 *   size-capped Data URI directly in the database so images never vanish on Render restarts.
 */
export async function processImageBase64(
  input: string | null | undefined,
  options?: { folder?: string }
): Promise<string | null> {
  if (input == null) return null;
  const trimmed = String(input).trim();
  if (!trimmed) return null;

  if (!trimmed.startsWith('data:')) {
    if (!isSafeExternalOrAssetUrl(trimmed)) {
      throw httpError(
        400,
        'Đường dẫn ảnh không hợp lệ. Chỉ chấp nhận URL http(s)://, đường dẫn nội bộ hợp lệ hoặc ảnh JPEG/PNG/WebP/GIF.'
      );
    }
    return trimmed;
  }

  const match = DATA_URI_PATTERN.exec(trimmed);
  if (!match) {
    throw httpError(
      400,
      'Định dạng ảnh không được hỗ trợ. Chỉ chấp nhận ảnh JPEG, PNG, WebP hoặc GIF.'
    );
  }

  const mime = normalizeMime(match[1]);
  if (!ALLOWED_MIME_TYPES.has(mime)) {
    throw httpError(400, 'Định dạng MIME ảnh không được hỗ trợ.');
  }

  const cleanBase64 = match[2].replace(/\s+/g, '');
  const useCloud = isCloudinaryConfigured();
  const maxBytes = useCloud ? MAX_CLOUD_IMAGE_BYTES : MAX_INLINE_IMAGE_BYTES;

  // Quick pre-check before allocating full Buffer (base64 is ~4/3 of raw bytes)
  const approxBytes = Math.ceil((cleanBase64.length * 3) / 4);
  if (approxBytes > maxBytes + 4096) {
    const limitLabel = useCloud ? '5MB' : '600KB';
    throw httpError(
      413,
      `Dung lượng ảnh vượt quá giới hạn tối đa ${limitLabel}. Vui lòng chọn ảnh nhỏ hơn hoặc nén ảnh trước khi tải lên.`
    );
  }

  const buffer = Buffer.from(cleanBase64, 'base64');
  if (buffer.length === 0 || buffer.length > maxBytes) {
    const limitLabel = useCloud ? '5MB' : '600KB';
    throw httpError(
      413,
      `Dung lượng ảnh vượt quá giới hạn tối đa ${limitLabel}. Vui lòng chọn ảnh nhỏ hơn hoặc nén ảnh trước khi tải lên.`
    );
  }

  if (!matchesMagicBytes(mime, buffer)) {
    throw httpError(
      400,
      'Tệp ảnh không khớp định dạng thực tế (magic bytes không hợp lệ). Vui lòng chọn ảnh JPEG, PNG, WebP hoặc GIF hợp lệ.'
    );
  }

  const canonicalDataUri = `data:${mime};base64,${buffer.toString('base64')}`;

  if (useCloud) {
    return uploadToCloudinary(canonicalDataUri, options?.folder);
  }

  return canonicalDataUri;
}

export async function processImageList(
  inputs: unknown,
  options?: { folder?: string; maxItems?: number }
): Promise<string[]> {
  if (!Array.isArray(inputs)) return [];
  const maxItems = options?.maxItems ?? 10;
  const results: string[] = [];
  for (const raw of inputs.slice(0, maxItems)) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const processed = await processImageBase64(trimmed, { folder: options?.folder });
    if (processed) results.push(processed);
  }
  return results;
}
