/**
 * Gọi API backend.
 * - Local dev: VITE_API_URL trống → dùng Vite proxy (/api → localhost:3001)
 * - Production (Vercel): VITE_API_URL = URL backend thật (https://cooking-api-uyfj.onrender.com)
 */

export const API_BASE = (import.meta.env.VITE_API_URL ?? '').replace(/\/+$/, '');
const base = API_BASE;

/** Timeout mặc định 50s — đủ chịu Render cold-start (~23s) nhưng không treo vô hạn */
export const DEFAULT_API_TIMEOUT_MS = 50_000;

const ADMIN_TOKEN_KEY = 'admin_token';

export const API_STATUS_EVENT = 'cook:api-server-status';

export type ApiServerStatusDetail = {
  state: 'online' | 'waking' | 'cold_start' | 'offline';
  message?: string;
};

/** Ngưỡng hiển thị thông báo mềm khi máy chủ Render đang khởi động (cold-start ~20-30s) */
const SLOW_REQUEST_NOTICE_MS = 3_800;
let activeInFlightRequests = 0;
let slowRequestTimer: ReturnType<typeof setTimeout> | null = null;
let wakingNoticeActive = false;

function emitServerStatus(detail: ApiServerStatusDetail): void {
  if (typeof window === 'undefined') return;
  if (detail.state !== 'waking') {
    wakingNoticeActive = false;
  }
  window.dispatchEvent(new CustomEvent<ApiServerStatusDetail>(API_STATUS_EVENT, { detail }));
}

function beginRequestTracking(): void {
  activeInFlightRequests += 1;
  if (!slowRequestTimer && !wakingNoticeActive) {
    slowRequestTimer = setTimeout(() => {
      slowRequestTimer = null;
      if (activeInFlightRequests > 0) {
        wakingNoticeActive = true;
        emitServerStatus({
          state: 'waking',
          message: 'Máy chủ đang khởi động lại, vui lòng chờ khoảng 20–30 giây ở lần tải đầu tiên...',
        });
      }
    }, SLOW_REQUEST_NOTICE_MS);
  }
}

function endRequestTracking(succeeded: boolean, abortedByCaller = false): void {
  activeInFlightRequests = Math.max(0, activeInFlightRequests - 1);
  if (activeInFlightRequests === 0 && slowRequestTimer) {
    clearTimeout(slowRequestTimer);
    slowRequestTimer = null;
  }
  if ((succeeded || (abortedByCaller && activeInFlightRequests === 0)) && wakingNoticeActive) {
    emitServerStatus({ state: 'online' });
  }
}

export class ApiError extends Error {
  status: number;
  isColdStart: boolean;
  isNetworkError: boolean;
  isCsrfError: boolean;
  isThirdPartyCookieBlocked: boolean;

  constructor(
    message: string,
    opts: {
      status?: number;
      isColdStart?: boolean;
      isNetworkError?: boolean;
      isCsrfError?: boolean;
      isThirdPartyCookieBlocked?: boolean;
    } = {}
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = opts.status ?? 0;
    this.isColdStart = Boolean(opts.isColdStart);
    this.isNetworkError = Boolean(opts.isNetworkError);
    this.isCsrfError = Boolean(opts.isCsrfError);
    this.isThirdPartyCookieBlocked = Boolean(opts.isThirdPartyCookieBlocked);
  }
}

export function getAdminToken(): string | null {
  try {
    return sessionStorage.getItem(ADMIN_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setAdminToken(token: string): void {
  try {
    sessionStorage.setItem(ADMIN_TOKEN_KEY, token);
    // Dọn key cũ nếu từng lưu ở localStorage
    localStorage.removeItem(ADMIN_TOKEN_KEY);
  } catch {
    // ignore storage quota / private mode errors
  }
}

export function clearAdminToken(): void {
  try {
    sessionStorage.removeItem(ADMIN_TOKEN_KEY);
    localStorage.removeItem(ADMIN_TOKEN_KEY);
  } catch {
    // ignore
  }
}

let csrfPromise: Promise<string> | null = null;

export function resetCsrfCache(): void {
  csrfPromise = null;
}

function isColdStartStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs: number = DEFAULT_API_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const externalSignal = init.signal;
  let timedOut = false;

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  beginRequestTracking();
  let gotResponse = false;
  let abortedByCaller = false;
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    gotResponse = !isColdStartStatus(res.status);
    return res;
  } catch (err) {
    if (timedOut) {
      const msg =
        'Máy chủ đang khởi động hoặc phản hồi quá chậm (hết thời gian chờ). Vui lòng đợi giây lát và thử lại.';
      emitServerStatus({ state: 'cold_start', message: msg });
      throw new ApiError(msg, { status: 504, isColdStart: true, isNetworkError: true });
    }
    if (externalSignal?.aborted) {
      abortedByCaller = true;
      throw err;
    }
    const msg =
      'Không thể kết nối tới máy chủ API. Máy chủ có thể đang khởi động hoặc kết nối mạng bị gián đoạn.';
    emitServerStatus({ state: 'offline', message: msg });
    throw new ApiError(msg, { status: 0, isColdStart: true, isNetworkError: true });
  } finally {
    clearTimeout(timer);
    endRequestTracking(gotResponse, abortedByCaller);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

export async function getCsrfToken(): Promise<string> {
  if (!csrfPromise) {
    csrfPromise = fetchWithTimeout(`${base}/api/auth/csrf`, {
      credentials: 'include',
      cache: 'no-store',
    })
      .then(async (r) => {
        if (!r.ok) {
          if (isColdStartStatus(r.status)) {
            const msg = 'Máy chủ đang khởi động (cold-start). Vui lòng đợi khoảng 20–30 giây và thử lại.';
            emitServerStatus({ state: 'cold_start', message: msg });
            throw new ApiError(msg, { status: r.status, isColdStart: true });
          }
          throw new ApiError('Không thể lấy mã bảo mật CSRF từ máy chủ. Vui lòng tải lại trang.', {
            status: r.status,
            isCsrfError: true,
          });
        }
        const contentType = r.headers.get('content-type') ?? '';
        if (!contentType.includes('application/json')) {
          throw new ApiError('Phản hồi CSRF không hợp lệ từ máy chủ.', {
            status: r.status,
            isCsrfError: true,
          });
        }
        const data = (await r.json()) as { csrfToken?: string };
        const token = typeof data?.csrfToken === 'string' ? data.csrfToken.trim() : '';
        if (!token) {
          throw new ApiError('Máy chủ không cấp mã CSRF hợp lệ.', {
            status: r.status,
            isCsrfError: true,
          });
        }
        emitServerStatus({ state: 'online' });
        return token;
      })
      .catch((err) => {
        // Tuyệt đối không giữ promise lỗi hoặc token giả trong cache
        csrfPromise = null;
        throw err;
      });
  }
  return csrfPromise;
}

export async function apiFetch(
  path: string,
  init: RequestInit & { timeoutMs?: number } = {}
): Promise<Response> {
  const { timeoutMs = DEFAULT_API_TIMEOUT_MS, ...fetchInit } = init;
  const method = (fetchInit.method ?? 'GET').toUpperCase();
  const needsCsrf = !['GET', 'HEAD', 'OPTIONS'].includes(method);

  const buildHeaders = async (): Promise<Headers> => {
    const headers = new Headers(fetchInit.headers);
    if (needsCsrf) {
      const token = await getCsrfToken();
      headers.set('X-CSRF-TOKEN', token);
    }
    if (
      fetchInit.body !== undefined &&
      typeof fetchInit.body === 'string' &&
      !headers.has('Content-Type')
    ) {
      headers.set('Content-Type', 'application/json');
    }
    const adminToken = getAdminToken();
    if (adminToken && !headers.has('Authorization')) {
      headers.set('X-Admin-Token', adminToken);
      headers.set('Authorization', `Bearer ${adminToken}`);
    }
    return headers;
  };

  let headers = await buildHeaders();
  let response = await fetchWithTimeout(
    `${base}${path}`,
    { ...fetchInit, credentials: 'include', headers },
    timeoutMs
  );

  // Tự làm mới CSRF token và retry đúng 1 lần nếu gặp 403 CSRF
  if (needsCsrf && response.status === 403) {
    const firstBody = await response.clone().text().catch(() => '');
    const looksLikeCsrf = /csrf/i.test(firstBody);
    if (looksLikeCsrf) {
      resetCsrfCache();
      headers = await buildHeaders();
      response = await fetchWithTimeout(
        `${base}${path}`,
        { ...fetchInit, credentials: 'include', headers },
        timeoutMs
      );
    }
  }

  if (isColdStartStatus(response.status)) {
    emitServerStatus({
      state: 'cold_start',
      message: 'Máy chủ đang khởi động (khoảng 20–30 giây) hoặc tạm thời gián đoạn. Vui lòng thử lại.',
    });
  } else if (response.ok) {
    emitServerStatus({ state: 'online' });
  }

  return response;
}

export async function apiJson<T>(
  path: string,
  init: RequestInit & { timeoutMs?: number } = {}
): Promise<T> {
  const r = await apiFetch(path, init);
  const text = await r.text();

  if (text.trim().startsWith('<!DOCTYPE') || r.headers.get('content-type')?.includes('text/html')) {
    const isWarming = isColdStartStatus(r.status);
    throw new ApiError(
      isWarming
        ? 'Máy chủ đang khởi động (cold-start). Vui lòng đợi giây lát rồi thử lại.'
        : 'Máy chủ API trả về định dạng không hợp lệ. Vui lòng thử lại sau.',
      { status: r.status, isColdStart: isWarming }
    );
  }

  if (!r.ok) {
    let parsedMessage: string | null = null;
    try {
      const err = JSON.parse(text) as { message?: string; error?: string };
      parsedMessage =
        typeof err.message === 'string' && err.message.trim()
          ? err.message
          : typeof err.error === 'string' && err.error.trim()
          ? err.error
          : null;
    } catch {
      parsedMessage = null;
    }

    if (isColdStartStatus(r.status)) {
      throw new ApiError(
        parsedMessage ||
          'Máy chủ đang khởi động (có thể mất 20–30 giây) hoặc tạm quá tải. Vui lòng thử lại.',
        { status: r.status, isColdStart: true }
      );
    }

    const isCsrf = r.status === 403 && Boolean(parsedMessage && /csrf/i.test(parsedMessage));
    if (isCsrf) {
      const isCrossOrigin = Boolean(base && !base.startsWith('/'));
      const cookieHint = isCrossOrigin
        ? ' Trình duyệt của bạn có thể đang chặn cookie bên thứ ba (chế độ Ẩn danh hoặc Safari ITP). Vui lòng cho phép cookie cho trang này rồi tải lại.'
        : '';
      throw new ApiError(`${parsedMessage}${cookieHint}`, {
        status: 403,
        isCsrfError: true,
        isThirdPartyCookieBlocked: isCrossOrigin,
      });
    }

    throw new ApiError(parsedMessage ?? (text || r.statusText), { status: r.status });
  }

  try {
    return text ? (JSON.parse(text) as T) : ({} as T);
  } catch {
    throw new ApiError('Không thể đọc dữ liệu phản hồi từ máy chủ.', { status: r.status });
  }
}
