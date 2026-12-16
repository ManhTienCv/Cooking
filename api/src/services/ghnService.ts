import { env } from '../env.js';
import https from 'node:https';
import { httpError } from '../lib/httpError.js';

interface GhnResponse<T> {
  code: number;
  message: string;
  data: T;
}

export interface GhnProvince {
  ProvinceID: number;
  ProvinceName: string;
  Code: string;
}

export interface GhnDistrict {
  DistrictID: number;
  ProvinceID: number;
  DistrictName: string;
  Code: string;
}

export interface GhnWard {
  WardCode: string;
  DistrictID: number;
  WardName: string;
}

export interface GhnFeeResult {
  total: number;
  service_fee: number;
  insurance_fee: number;
  pick_station_fee: number;
  source?: 'ghn' | 'fallback';
  warning?: string;
}

export interface CreateGhnOrderInput {
  orderId: number;
  toName: string;
  toPhone: string;
  toAddress: string;
  toDistrictId: number;
  toWardCode: string;
  weightInGrams?: number;
  codAmount?: number;
  isPaidOnline?: boolean;
  paymentMethod?: string;
  items: Array<{
    name: string;
    code?: string;
    quantity: number;
    price: number;
    weight?: number;
  }>;
  note?: string;
}

export const STANDARD_FREE_SHIPPING_THRESHOLD = 500_000;
export const STANDARD_FALLBACK_FEE = 29_000;
export const EXPRESS_FREE_SHIPPING_THRESHOLD = 300_000;
export const EXPRESS_FALLBACK_FEE = 35_000;

const GHN_REQUEST_TIMEOUT_MS = 8_000;

// In-memory cache for provinces to improve latency
let provincesCache: GhnProvince[] | null = null;
let provincesCacheTime = 0;

export function isGhnConfigured(): boolean {
  return Boolean(env.ghn.apiToken && env.ghn.shopId > 0);
}

export function isGhnSandbox(): boolean {
  return env.ghn.apiUrl.toLowerCase().includes('dev-online-gateway.ghn.vn');
}

/**
 * Internal deterministic fallback shipping fee schedule used when GHN is not configured,
 * returns an error, or when express/free-shipping thresholds apply.
 */
export function calculateInternalShippingFee(params: {
  deliveryType?: string;
  orderSubtotal?: number;
  warning?: string;
}): GhnFeeResult {
  const subtotal = Math.max(0, Number(params.orderSubtotal) || 0);
  const deliveryType = String(params.deliveryType ?? 'standard').trim().toLowerCase();

  if (deliveryType === 'instant_1h' || deliveryType === 'express') {
    const fee = subtotal >= EXPRESS_FREE_SHIPPING_THRESHOLD ? 0 : EXPRESS_FALLBACK_FEE;
    return {
      total: fee,
      service_fee: fee,
      insurance_fee: 0,
      pick_station_fee: 0,
      source: 'fallback',
      ...(params.warning ? { warning: params.warning } : {}),
    };
  }

  const fee = subtotal >= STANDARD_FREE_SHIPPING_THRESHOLD ? 0 : STANDARD_FALLBACK_FEE;
  return {
    total: fee,
    service_fee: fee,
    insurance_fee: 0,
    pick_station_fee: 0,
    source: 'fallback',
    ...(params.warning ? { warning: params.warning } : {}),
  };
}

function ghnRequest<T>(
  path: string,
  method: 'GET' | 'POST' = 'GET',
  body?: unknown
): Promise<T> {
  if (!env.ghn.apiToken) {
    return Promise.reject(
      httpError(
        503,
        'Chưa cấu hình GHN Express (thiếu GHN_API_TOKEN). Vui lòng thiết lập biến môi trường GHN_API_TOKEN và GHN_SHOP_ID.'
      )
    );
  }

  return new Promise((resolve, reject) => {
    const postData = body ? JSON.stringify(body) : '';
    const headers: Record<string, string> = {
      Token: env.ghn.apiToken,
      'Content-Type': 'application/json',
    };
    if (env.ghn.shopId > 0) {
      headers['ShopId'] = String(env.ghn.shopId);
    }
    if (postData) {
      headers['Content-Length'] = String(Buffer.byteLength(postData));
    }

    const base = env.ghn.apiUrl.replace(/\/v2\/?$/, '').replace(/\/+$/, '');
    const cleanPath = path.replace(/^\/+/, '');
    const url = new URL(`${base}/${cleanPath}`);
    const req = https.request(
      url,
      {
        method,
        headers,
        rejectUnauthorized: env.ghn.verifySsl,
        timeout: GHN_REQUEST_TIMEOUT_MS,
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => (raw += chunk));
        res.on('end', () => {
          try {
            const parsed = JSON.parse(raw) as GhnResponse<T>;
            if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300 && parsed.code === 200) {
              resolve(parsed.data);
            } else {
              const ghnMsg = parsed.message || `GHN API Error status ${res.statusCode}`;
              const status = res.statusCode === 401 || /token/i.test(ghnMsg) ? 503 : 502;
              reject(httpError(status, `GHN Express từ chối yêu cầu: ${ghnMsg}`));
            }
          } catch {
            reject(httpError(502, `Phản hồi từ GHN Express không hợp lệ (HTTP ${res.statusCode}).`));
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(httpError(504, 'Kết nối tới GHN Express quá thời gian chờ.'));
    });
    req.on('error', (err) => reject(err));
    if (postData) {
      req.write(postData);
    }
    req.end();
  });
}

/**
 * Lấy danh sách 63 Tỉnh/Thành phố từ GHN
 */
export async function getProvinces(): Promise<GhnProvince[]> {
  const now = Date.now();
  if (provincesCache && now - provincesCacheTime < 3600_000) {
    return provincesCache;
  }

  const data = await ghnRequest<GhnProvince[]>('master-data/province', 'GET');
  provincesCache = data || [];
  provincesCacheTime = now;
  return provincesCache;
}

/**
 * Lấy danh sách Quận/Huyện theo Tỉnh/Thành phố
 */
export async function getDistricts(provinceId: number): Promise<GhnDistrict[]> {
  return ghnRequest<GhnDistrict[]>('master-data/district', 'POST', {
    province_id: Number(provinceId),
  });
}

/**
 * Lấy danh sách Phường/Xã theo Quận/Huyện
 */
export async function getWards(districtId: number): Promise<GhnWard[]> {
  return ghnRequest<GhnWard[]>(`master-data/ward?district_id=${districtId}`, 'GET');
}

/**
 * Tính cước vận chuyển chuẩn GHN Express (gọi trực tiếp API GHN)
 */
export async function calculateShippingFee(params: {
  toDistrictId: number;
  toWardCode: string;
  weight?: number; // gram
  insuranceValue?: number;
}): Promise<GhnFeeResult> {
  const payload = {
    from_district_id: env.ghn.senderDistrictId,
    service_type_id: 2, // Chuẩn E-commerce
    to_district_id: Number(params.toDistrictId),
    to_ward_code: String(params.toWardCode),
    height: 10,
    length: 15,
    width: 15,
    weight: Math.max(100, Number(params.weight) || 500),
    insurance_value: Math.min(5_000_000, Math.max(0, Number(params.insuranceValue) || 0)),
  };

  const data = await ghnRequest<GhnFeeResult>('v2/shipping-order/fee', 'POST', payload);
  return { ...data, source: 'ghn' };
}

/**
 * Tính phí vận chuyển an toàn phía server:
 * - Giao hỏa tốc (`instant_1h` / `express`) hoặc đơn tiêu chuẩn >= 500.000đ: áp biểu phí nội bộ.
 * - Giao tiêu chuẩn có đủ quận/phường và đã cấu hình GHN: gọi GHN Express; nếu lỗi/chưa cấu hình
 *   sẽ fallback mượt về biểu phí nội bộ (29.000đ) thay vì ném lỗi 500 làm gián đoạn checkout.
 */
export async function calculateShippingFeeWithFallback(params: {
  deliveryType?: string;
  orderSubtotal?: number;
  toDistrictId?: number;
  toWardCode?: string;
  weight?: number;
  insuranceValue?: number;
}): Promise<GhnFeeResult> {
  const deliveryType = String(params.deliveryType ?? 'standard').trim().toLowerCase();
  const subtotal = Math.max(0, Number(params.orderSubtotal) || 0);

  if (deliveryType === 'instant_1h' || deliveryType === 'express') {
    return calculateInternalShippingFee({ deliveryType, orderSubtotal: subtotal });
  }

  if (subtotal >= STANDARD_FREE_SHIPPING_THRESHOLD) {
    return calculateInternalShippingFee({ deliveryType: 'standard', orderSubtotal: subtotal });
  }

  if (!params.toDistrictId || !params.toWardCode) {
    return calculateInternalShippingFee({ deliveryType: 'standard', orderSubtotal: subtotal });
  }

  if (!isGhnConfigured()) {
    return calculateInternalShippingFee({
      deliveryType: 'standard',
      orderSubtotal: subtotal,
      warning: 'GHN Express chưa được cấu hình (thiếu GHN_API_TOKEN/GHN_SHOP_ID); đang áp dụng phí vận chuyển tiêu chuẩn nội bộ.',
    });
  }

  try {
    const ghnFee = await calculateShippingFee({
      toDistrictId: Number(params.toDistrictId),
      toWardCode: String(params.toWardCode),
      weight: params.weight,
      insuranceValue: params.insuranceValue ?? subtotal,
    });
    if (typeof ghnFee?.total === 'number' && Number.isFinite(ghnFee.total) && ghnFee.total >= 0) {
      return ghnFee;
    }
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    console.warn('[ghn] calculateShippingFee failed, falling back to internal schedule:', reason);
  }

  return calculateInternalShippingFee({
    deliveryType: 'standard',
    orderSubtotal: subtotal,
    warning: 'Không thể kết nối GHN Express; hệ thống tạm áp dụng phí giao hàng tiêu chuẩn nội bộ.',
  });
}

/**
 * Tạo vận đơn thực tế trên hệ thống GHN Express
 */
export async function createShippingOrder(input: CreateGhnOrderInput): Promise<{
  order_code: string;
  expected_delivery_time: string;
  total_fee: number;
}> {
  if (!isGhnConfigured()) {
    throw httpError(
      503,
      'Chưa cấu hình GHN Express (GHN_API_TOKEN và GHN_SHOP_ID). Vui lòng thiết lập biến môi trường trước khi tạo vận đơn GHN.'
    );
  }

  const totalWeight = Math.max(100, input.weightInGrams || 500);
  const items = input.items.map((it) => ({
    name: it.name,
    code: it.code || `PROD-${Date.now()}`,
    quantity: it.quantity,
    price: it.price,
    weight: it.weight || Math.round(totalWeight / Math.max(1, input.items.length)),
  }));

  // Quy tắc thanh toán cước GHN:
  // 1: Người gửi trả cước (nếu đơn đã thanh toán online qua MoMo / chuyển khoản)
  // 2: Người nhận trả cước (nếu đơn COD người nhận thanh toán khi nhận hàng)
  const isPaid = Boolean(input.isPaidOnline || (input.paymentMethod && input.paymentMethod !== 'cod'));
  const paymentTypeId = isPaid ? 1 : 2;

  // Áp hạn mức thu hộ COD chuẩn thực tế (mặc định 50.000.000đ, tùy chỉnh qua GHN_MAX_COD_AMOUNT)
  let codAmount = 0;
  if (!isPaid) {
    const rawCod = Math.max(0, Math.round(Number(input.codAmount) || 0));
    codAmount = env.ghn.maxCodAmount > 0 ? Math.min(rawCod, env.ghn.maxCodAmount) : rawCod;
  }

  const payload = {
    payment_type_id: paymentTypeId,
    note: input.note || `Đơn hàng #${input.orderId} từ KitchenCook`,
    required_note: 'CHOXEMHANGKHONGTHU',
    from_district_id: env.ghn.senderDistrictId,
    from_ward_code: env.ghn.senderWardCode,
    to_name: input.toName,
    to_phone: input.toPhone,
    to_address: input.toAddress,
    to_ward_code: String(input.toWardCode),
    to_district_id: Number(input.toDistrictId),
    cod_amount: codAmount,
    weight: totalWeight,
    length: 15,
    width: 15,
    height: 10,
    service_type_id: 2,
    items,
  };

  const res = await ghnRequest<{
    order_code: string;
    expected_delivery_time: string;
    total_fee: number;
  }>('v2/shipping-order/create', 'POST', payload);

  return res;
}

/**
 * Tra cứu hành trình đơn hàng từ mã vận đơn GHN
 */
export async function getOrderDetail(orderCode: string): Promise<any> {
  return ghnRequest<any>('v2/shipping-order/detail', 'POST', { order_code: orderCode });
}
