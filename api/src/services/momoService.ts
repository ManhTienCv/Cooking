import crypto from 'node:crypto';
import https from 'node:https';
import type { PoolClient } from 'pg';
import { env } from '../env.js';
import { pool } from '../db/pool.js';
import { httpError } from '../lib/httpError.js';

export const MOMO_MIN_AMOUNT = 1_000;
export const MOMO_MAX_AMOUNT = 50_000_000;

export interface MoMoCreatePaymentResponse {
  partnerCode: string;
  orderId: string;
  requestId: string;
  amount: number;
  responseTime: number;
  message: string;
  resultCode: number;
  payUrl?: string;
  shortLink?: string;
  deeplink?: string;
  qrCodeUrl?: string;
}

export interface MoMoIpnBody {
  partnerCode: string;
  orderId: string;
  requestId: string;
  amount: number | string;
  orderInfo: string;
  orderType: string;
  transId: number | string;
  resultCode: number | string;
  message: string;
  payType: string;
  responseTime: number | string;
  extraData: string;
  signature: string;
}

const SENSITIVE_MOMO_KEYS = new Set(['accessKey', 'secretKey', 'signature']);

export function sanitizeMoMoPayload(payload: unknown): Record<string, unknown> | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload as Record<string, unknown>)) {
    if (SENSITIVE_MOMO_KEYS.has(key)) continue;
    clean[key] = value;
  }
  return clean;
}

/**
 * Extracts our numeric internal order ID from gateway orderId formats:
 * - Current format: "ORD123_1765800000000_a1b2c3" -> 123
 * - Legacy formats: "123", "CAM-000123" -> 123
 */
export function extractOrderIdFromGatewayOrderId(raw: unknown): number {
  const str = String(raw ?? '').trim();
  const match = /^(?:ORD|CAM-?)?0*(\d+)(?:[_-]|$)/i.exec(str);
  if (!match) return 0;
  const num = Number(match[1]);
  return Number.isSafeInteger(num) && num > 0 ? num : 0;
}

export function isMoMoConfigured(): boolean {
  return Boolean(
    env.momo.partnerCode &&
      env.momo.accessKey &&
      env.momo.secretKey &&
      env.momo.endpoint &&
      env.momo.redirectUrl &&
      env.momo.ipnUrl
  );
}

export function isMoMoSandbox(): boolean {
  return env.momo.endpoint.toLowerCase().includes('test-payment.momo.vn');
}

/**
 * Ghi nhận giao dịch thanh toán khởi tạo vào bảng payment_transactions (đã lọc secret)
 */
export async function recordPaymentTransaction(params: {
  orderId: number;
  gatewayOrderId: string;
  amount: number;
  status: string;
  requestPayload?: unknown;
}): Promise<number> {
  try {
    const safePayload = sanitizeMoMoPayload(params.requestPayload);
    const res = await pool.query<{ id: number }>(
      `INSERT INTO payment_transactions (order_id, gateway, gateway_order_id, amount, status, request_payload, created_at, updated_at)
       VALUES ($1, 'momo', $2, $3, $4, $5, NOW(), NOW())
       RETURNING id`,
      [
        params.orderId,
        params.gatewayOrderId,
        params.amount,
        params.status,
        safePayload ? JSON.stringify(safePayload) : null,
      ]
    );
    return res.rows[0]?.id ?? 0;
  } catch (err) {
    console.warn('[MoMo] Lưu payment_transactions thất bại:', err);
    return 0;
  }
}

/**
 * Cập nhật kết quả giao dịch thanh toán vào bảng payment_transactions (đã lọc secret)
 */
export async function updatePaymentTransaction(
  params: {
    orderId?: number;
    gatewayOrderId?: string;
    transId?: string | number;
    resultCode: number;
    message?: string;
    responsePayload?: unknown;
  },
  db: Pick<PoolClient, 'query'> = pool
): Promise<boolean> {
  try {
    const isSuccess = Number(params.resultCode) === 0;
    const status = isSuccess ? 'paid' : 'failed';
    const safePayload = sanitizeMoMoPayload(params.responsePayload);
    const gatewayOrderId = String(params.gatewayOrderId ?? '').trim();
    const whereClause = gatewayOrderId ? 'WHERE gateway_order_id = $6' : 'WHERE order_id = $6';
    const matchVal: string | number = gatewayOrderId || Number(params.orderId || 0);

    const query = `
      UPDATE payment_transactions
      SET status = $1,
          result_code = $2,
          message = $3,
          transaction_id = $4,
          response_payload = $5,
          paid_at = ${isSuccess ? 'NOW()' : 'paid_at'},
          updated_at = NOW()
      ${whereClause}
    `;
    const res = await db.query(query, [
      status,
      params.resultCode,
      params.message || '',
      params.transId ? String(params.transId) : null,
      safePayload ? JSON.stringify(safePayload) : null,
      matchVal,
    ]);
    return (res.rowCount ?? 0) > 0;
  } catch (err) {
    console.warn('[MoMo] Cập nhật payment_transactions thất bại:', err);
    return false;
  }
}

/**
 * Tạo URL thanh toán MoMo All-In-One (payWithMethod: Quét QR + Thẻ ATM Napas/NCB + Visa)
 */
export async function createPaymentUrl(params: {
  orderId: number | string;
  amount: number;
  orderInfo?: string;
  redirectUrl?: string;
  ipnUrl?: string;
  requestType?: string;
}): Promise<MoMoCreatePaymentResponse> {
  const partnerCode = env.momo.partnerCode;
  const accessKey = env.momo.accessKey;
  const secretKey = env.momo.secretKey;
  const redirectUrl = (params.redirectUrl || env.momo.redirectUrl || '').trim();
  const ipnUrl = (params.ipnUrl || env.momo.ipnUrl || '').trim();

  if (!partnerCode || !accessKey || !secretKey || !redirectUrl || !ipnUrl) {
    throw httpError(
      503,
      'Cổng thanh toán MoMo chưa được cấu hình đầy đủ (thiếu MOMO_PARTNER_CODE, MOMO_ACCESS_KEY, MOMO_SECRET_KEY, MOMO_REDIRECT_URL hoặc MOMO_IPN_URL).'
    );
  }

  const numericOrderId = extractOrderIdFromGatewayOrderId(params.orderId);
  if (!numericOrderId) {
    throw httpError(400, 'Mã đơn hàng không hợp lệ để tạo liên kết thanh toán MoMo.');
  }

  const amount = Math.round(Number(params.amount));
  if (!Number.isFinite(amount) || amount < MOMO_MIN_AMOUNT) {
    throw httpError(400, 'Số tiền thanh toán MoMo tối thiểu là 1.000đ.');
  }
  if (amount > MOMO_MAX_AMOUNT) {
    throw httpError(
      400,
      'Đơn hàng vượt hạn mức thanh toán qua MoMo (tối đa 50.000.000đ). Vui lòng chọn Chuyển khoản ngân hàng (VietQR) hoặc COD.'
    );
  }

  // Sinh gatewayOrderId & requestId duy nhất cho từng lần tạo / thanh toán lại (momo-repay)
  const uniqueSuffix = `${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const gatewayOrderId = `ORD${numericOrderId}_${uniqueSuffix}`;
  const requestId = `REQ${numericOrderId}_${uniqueSuffix}`;

  const orderInfo = params.orderInfo || `Thanh toan don hang #${numericOrderId} tai KitchenCook`;
  const requestType = params.requestType || env.momo.requestType || 'payWithMethod';
  const extraData = '';

  const rawSignature = `accessKey=${accessKey}&amount=${amount}&extraData=${extraData}&ipnUrl=${ipnUrl}&orderId=${gatewayOrderId}&orderInfo=${orderInfo}&partnerCode=${partnerCode}&redirectUrl=${redirectUrl}&requestId=${requestId}&requestType=${requestType}`;
  const signature = crypto.createHmac('sha256', secretKey).update(rawSignature).digest('hex');

  const payloadObj = {
    partnerCode,
    accessKey,
    requestId,
    amount,
    orderId: gatewayOrderId,
    orderInfo,
    redirectUrl,
    ipnUrl,
    extraData,
    requestType,
    signature,
    lang: 'vi',
  };
  const requestBody = JSON.stringify(payloadObj);

  // Ghi nhận transaction khởi tạo (đã lọc bỏ accessKey và signature)
  await recordPaymentTransaction({
    orderId: numericOrderId,
    gatewayOrderId,
    amount,
    status: 'initiated',
    requestPayload: payloadObj,
  });

  const url = new URL(env.momo.endpoint);

  return new Promise((resolve, reject) => {
    const req = https.request(
      url,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(requestBody),
        },
        rejectUnauthorized: env.momo.verifySsl,
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => (raw += chunk));
        res.on('end', () => {
          try {
            const data = JSON.parse(raw) as MoMoCreatePaymentResponse;
            if (data.resultCode === 0 && data.payUrl) {
              resolve(data);
            } else {
              reject(httpError(502, data.message || `MoMo Error code ${data.resultCode}`));
            }
          } catch {
            reject(httpError(502, 'Phản hồi từ cổng thanh toán MoMo không hợp lệ.'));
          }
        });
      }
    );

    req.setTimeout(8000, () => {
      req.destroy(httpError(504, 'Kết nối tới cổng thanh toán MoMo quá thời gian chờ (8s).'));
    });

    req.on('error', (err) => reject(err));
    req.write(requestBody);
    req.end();
  });
}

/**
 * Xác thực chữ ký HMAC-SHA256 của Webhook IPN / Callback gửi từ MoMo
 */
export function verifyIpnSignature(body: Record<string, unknown> | null | undefined): boolean {
  if (!body || typeof body !== 'object') return false;
  if (typeof body.signature !== 'string' || !body.signature.trim()) return false;

  const accessKey = env.momo.accessKey;
  const secretKey = env.momo.secretKey;
  if (!accessKey || !secretKey) return false;

  const rawSignature =
    `accessKey=${accessKey}` +
    `&amount=${body.amount ?? ''}` +
    `&extraData=${body.extraData ?? ''}` +
    `&message=${body.message ?? ''}` +
    `&orderId=${body.orderId ?? ''}` +
    `&orderInfo=${body.orderInfo ?? ''}` +
    `&orderType=${body.orderType ?? ''}` +
    `&partnerCode=${body.partnerCode ?? ''}` +
    `&payType=${body.payType ?? ''}` +
    `&requestId=${body.requestId ?? ''}` +
    `&responseTime=${body.responseTime ?? ''}` +
    `&resultCode=${body.resultCode ?? ''}` +
    `&transId=${body.transId ?? ''}`;

  const calculatedSignature = crypto
    .createHmac('sha256', secretKey)
    .update(rawSignature)
    .digest('hex');

  const expectedBuf = Buffer.from(calculatedSignature, 'utf8');
  const actualBuf = Buffer.from(body.signature.trim(), 'utf8');
  if (expectedBuf.length !== actualBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

export function verifyMoMoSignature(body: Record<string, unknown> | null | undefined): boolean {
  return verifyIpnSignature(body);
}
