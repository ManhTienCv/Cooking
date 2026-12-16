import { Router } from 'express';
import { requireAuth } from '../middleware/requireAuth.js';
import { requireCsrf } from '../middleware/csrf.js';
import {
  aiRecommendRateLimit,
  orderCreateRateLimit,
  reviewCreateRateLimit,
} from '../middleware/rateLimits.js';
import * as marketplaceService from '../services/marketplaceService.js';
import * as logisticsService from '../services/logisticsService.js';
import * as ghnService from '../services/ghnService.js';
import * as momoService from '../services/momoService.js';
import { pool } from '../db/pool.js';
import { env } from '../env.js';
import { httpError } from '../lib/httpError.js';
import { asyncHandler } from '../lib/asyncHandler.js';

export const marketplaceRouter = Router();

/* ================================================================
 * Public: Products
 * ================================================================ */

// GET /api/marketplace/products — search & browse
marketplaceRouter.get('/products', asyncHandler(async (req, res) => {
  const result = await marketplaceService.searchProducts({
    q: req.query.q as string,
    category: req.query.category as string,
    type: req.query.type as string,
    limit: req.query.limit as string,
    offset: req.query.offset as string,
    sort: req.query.sort as string,
  });
  res.json({ success: true, ...result });
}));

// GET /api/marketplace/products/featured
marketplaceRouter.get('/products/featured', asyncHandler(async (req, res) => {
  const result = await marketplaceService.getFeaturedProducts(req.query.limit as string);
  res.json({ success: true, ...result });
}));

// GET /api/marketplace/products/:slugOrId — detail
marketplaceRouter.get('/products/:slugOrId', asyncHandler(async (req, res) => {
  const result = await marketplaceService.getProductDetail(req.params.slugOrId);
  res.json({ success: true, ...result });
}));

// GET /api/marketplace/categories
marketplaceRouter.get('/categories', asyncHandler(async (req, res) => {
  const type = req.query.type ? String(req.query.type) : undefined;
  const result = await marketplaceService.getCategories(type);
  res.json({ success: true, ...result });
}));

// GET /api/marketplace/products/:id/reviews
marketplaceRouter.get('/products/:id/reviews', asyncHandler(async (req, res) => {
  const result = await marketplaceService.getReviews(req.params.id, req.query.limit as string, req.query.offset as string);
  res.json({ success: true, ...result });
}));

// GET /api/marketplace/bundles
marketplaceRouter.get('/bundles', asyncHandler(async (req, res) => {
  const result = await marketplaceService.getActiveBundles(req.query.limit as string);
  res.json({ success: true, ...result });
}));

// GET /api/marketplace/bundles/:slug
marketplaceRouter.get('/bundles/:slug', asyncHandler(async (req, res) => {
  const result = await marketplaceService.getBundleDetail(req.params.slug);
  res.json({ success: true, ...result });
}));

/* ================================================================
 * Smart Features (AI-powered)
 * ================================================================ */

// GET /api/marketplace/smart/recommend — AI gợi ý sản phẩm (Gemini ưu tiên)
marketplaceRouter.get('/smart/recommend', aiRecommendRateLimit, asyncHandler(async (req, res) => {
  const result = await marketplaceService.getAiRecommendations({
    recipe_title: req.query.recipe_title as string,
    ingredients: req.query.ingredients as string,
    context: req.query.context as string,
  });
  res.json({ success: true, ...result });
}));

// GET /api/marketplace/products/:id/related — sản phẩm liên quan
marketplaceRouter.get('/products/:id/related', asyncHandler(async (req, res) => {
  const result = await marketplaceService.getRelatedProducts(req.params.id, req.query.limit as string);
  res.json({ success: true, ...result });
}));

/* ================================================================
 * Auth Required: Cart
 * ================================================================ */

marketplaceRouter.get('/cart', asyncHandler(async (req, res) => {
  if (!req.session?.userId) {
    res.json({ success: true, items: [], count: 0, total: 0 });
    return;
  }
  const result = await marketplaceService.getCart(req.session.userId);
  res.json({ success: true, ...result });
}));

marketplaceRouter.post('/cart', requireAuth, requireCsrf, asyncHandler(async (req, res) => {
  const result = await marketplaceService.addToCart(req.session.userId!, req.body);
  res.json(result);
}));

marketplaceRouter.put('/cart/:id', requireAuth, requireCsrf, asyncHandler(async (req, res) => {
  const result = await marketplaceService.updateCartItem(req.session.userId!, req.params.id, req.body);
  res.json(result);
}));

marketplaceRouter.delete('/cart/:id', requireAuth, requireCsrf, asyncHandler(async (req, res) => {
  const result = await marketplaceService.removeCartItem(req.session.userId!, req.params.id);
  res.json(result);
}));

marketplaceRouter.delete('/cart', requireAuth, requireCsrf, asyncHandler(async (req, res) => {
  const result = await marketplaceService.clearCart(req.session.userId!);
  res.json(result);
}));

/* ================================================================
 * Auth Required: Orders
 * ================================================================ */

marketplaceRouter.post('/orders', requireAuth, requireCsrf, orderCreateRateLimit, asyncHandler(async (req, res) => {
  const result = await marketplaceService.createOrder(req.session.userId!, req.body);
  res.json({ success: true, ...result });
}));

marketplaceRouter.get('/orders', requireAuth, asyncHandler(async (req, res) => {
  const result = await marketplaceService.getMyOrders(
    req.session.userId!,
    req.query.limit as string,
    req.query.offset as string,
    req.query.q as string
  );
  res.json({ success: true, ...result });
}));

marketplaceRouter.get('/orders/pending-count', requireAuth, asyncHandler(async (req, res) => {
  const result = await marketplaceService.getPendingOrdersCount(req.session.userId!);
  res.json({ success: true, ...result });
}));

marketplaceRouter.get('/orders/:id', requireAuth, asyncHandler(async (req, res) => {
  const result = await marketplaceService.getOrderDetail(req.session.userId!, req.params.id);
  res.json({ success: true, ...result });
}));

marketplaceRouter.put('/orders/:id/cancel', requireAuth, requireCsrf, asyncHandler(async (req, res) => {
  const result = await marketplaceService.buyerCancelOrder(req.session.userId!, req.params.id, req.body);
  res.json(result);
}));

marketplaceRouter.post('/orders/:id/cancel', requireAuth, requireCsrf, asyncHandler(async (req, res) => {
  const result = await marketplaceService.buyerCancelOrder(req.session.userId!, req.params.id, req.body);
  res.json(result);
}));

marketplaceRouter.get('/orders/:id/transit-logs', requireAuth, asyncHandler(async (req, res) => {
  const result = await logisticsService.getTransitLogs(Number(req.params.id), req.session.userId!);
  res.json({ success: true, ...result });
}));

marketplaceRouter.put('/orders/:id/complete', requireAuth, requireCsrf, asyncHandler(async (req, res) => {
  const result = await marketplaceService.buyerCompleteOrder(req.session.userId!, req.params.id);
  res.json({ success: true, ...result });
}));

marketplaceRouter.get('/orders/:id/reviews', requireAuth, asyncHandler(async (req, res) => {
  const result = await marketplaceService.getOrderReviews(req.session.userId!, req.params.id);
  res.json({ success: true, ...result });
}));

/* ================================================================
 * Auth Required: Reviews
 * ================================================================ */

marketplaceRouter.post('/reviews', requireAuth, requireCsrf, reviewCreateRateLimit, asyncHandler(async (req, res) => {
  const result = await marketplaceService.createReview(req.session.userId!, req.body);
  res.json(result);
}));

/* ================================================================
 * Auth Required: Wishlist
 * ================================================================ */

marketplaceRouter.get('/wishlist', requireAuth, asyncHandler(async (req, res) => {
  const result = await marketplaceService.getWishlist(req.session.userId!);
  res.json({ success: true, ...result });
}));

marketplaceRouter.get('/wishlist/:productId', requireAuth, asyncHandler(async (req, res) => {
  const result = await marketplaceService.isWishlisted(req.session.userId!, req.params.productId);
  res.json({ success: true, ...result });
}));

marketplaceRouter.post('/wishlist/:productId', requireAuth, requireCsrf, asyncHandler(async (req, res) => {
  const result = await marketplaceService.toggleWishlist(req.session.userId!, req.params.productId);
  res.json({ success: true, ...result });
}));


/* ================================================================
 * MoMo Payment Gateway
 * ================================================================ */

function getMoMoClientBaseUrl(): string {
  return (env.frontendUrl || env.corsOrigins[0] || 'http://localhost:5173').replace(/\/+$/, '');
}

async function processVerifiedMoMoPayment(params: {
  gatewayOrderId: string;
  resultCode: number;
  amount: number;
  transId?: string;
  requestId?: string;
  message?: string;
  rawPayload: Record<string, unknown>;
  source: 'callback' | 'ipn';
}): Promise<{ orderId: number; paid: boolean }> {
  const numOrderId = momoService.extractOrderIdFromGatewayOrderId(params.gatewayOrderId);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Ghi nhận kết quả giao dịch (đã lọc secret trước khi lưu JSONB)
    await momoService.updatePaymentTransaction(
      {
        orderId: numOrderId,
        gatewayOrderId: params.gatewayOrderId,
        transId: params.transId,
        resultCode: params.resultCode,
        message: params.message || '',
        responsePayload: params.rawPayload,
      },
      client
    );

    let paid = false;
    if (params.resultCode === 0 && numOrderId > 0) {
      const orderRes = await client.query<{
        id: number;
        total_amount: number;
        status: string;
        payment_status: string | null;
      }>(
        'SELECT id, total_amount, status, payment_status FROM orders WHERE id = $1 FOR UPDATE',
        [numOrderId]
      );
      const order = orderRes.rows[0];
      if (order) {
        if (order.payment_status === 'paid') {
          // Idempotent: đơn đã được đánh dấu thanh toán trước đó (từ IPN hoặc Callback)
          paid = true;
        } else if (order.status === 'cancelled' || order.status === 'refund_pending') {
          console.warn(
            `[MoMo ${params.source}] Nhận thanh toán cho đơn #${numOrderId} đang ở trạng thái ${order.status}; bỏ qua cập nhật tự động để đối soát thủ công.`
          );
        } else {
          const expectedTotal = Number(order.total_amount);
          const paidAmount = Number(params.amount) || 0;
          if (paidAmount >= expectedTotal) {
            const upd = await client.query(
              `UPDATE orders
               SET payment_status = 'paid',
                   paid_amount = $1,
                   paid_via = 'momo',
                   status = CASE WHEN status = 'pending' THEN 'confirmed' ELSE status END,
                   momo_trans_id = $2,
                   momo_request_id = $3,
                   updated_at = NOW()
               WHERE id = $4
                 AND COALESCE(payment_status, '') <> 'paid'
                 AND status NOT IN ('cancelled', 'refund_pending')`,
              [paidAmount, params.transId || '', params.requestId || '', numOrderId]
            );
            paid = (upd.rowCount ?? 0) > 0;
          } else {
            console.warn(
              `[MoMo ${params.source}] Số tiền thanh toán (${paidAmount}) nhỏ hơn tổng đơn hàng (${expectedTotal}) cho đơn #${numOrderId}!`
            );
          }
        }
      }
    }

    await client.query('COMMIT');
    return { orderId: numOrderId, paid };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// POST /api/marketplace/orders/:id/momo — Tạo liên kết thanh toán MoMo
marketplaceRouter.post('/orders/:id/momo', requireAuth, requireCsrf, asyncHandler(async (req, res) => {
  const orderId = Number(req.params.id);
  const userId = req.session.userId!;

  const { rows } = await pool.query('SELECT * FROM orders WHERE id = $1', [orderId]);
  const order = rows[0];
  if (!order) {
    throw httpError(404, 'Đơn hàng không tồn tại.');
  }
  if (order.buyer_id !== userId) {
    throw httpError(403, 'Bạn không có quyền thanh toán đơn hàng này.');
  }
  if (order.payment_status === 'paid') {
    return res.json({ success: true, message: 'Đơn hàng đã được thanh toán.', paid: true });
  }
  if (order.status === 'cancelled' || order.status === 'refund_pending') {
    throw httpError(400, 'Không thể thanh toán đơn hàng đã bị hủy hoặc đang hoàn tiền.');
  }

  const result = await momoService.createPaymentUrl({
    orderId: order.id,
    amount: Number(order.total_amount),
    orderInfo: `Thanh toan don hang #${order.order_code || order.id} tai KitchenCook`,
  });

  await pool.query('UPDATE orders SET momo_request_id = $1, updated_at = NOW() WHERE id = $2', [
    result.requestId,
    order.id,
  ]);

  res.json({
    success: true,
    payUrl: result.payUrl,
    qrCodeUrl: result.qrCodeUrl,
    deeplink: result.deeplink,
    orderId: order.id,
    orderCode: order.order_code || `CAM-${String(order.id).padStart(6, '0')}`,
  });
}));

// POST /api/marketplace/orders/:id/momo-repay — Thanh toán lại đơn hàng MoMo
marketplaceRouter.post('/orders/:id/momo-repay', requireAuth, requireCsrf, asyncHandler(async (req, res) => {
  const orderId = Number(req.params.id);
  const userId = req.session.userId!;

  const { rows } = await pool.query('SELECT * FROM orders WHERE id = $1', [orderId]);
  const order = rows[0];
  if (!order) {
    throw httpError(404, 'Đơn hàng không tồn tại.');
  }
  if (order.buyer_id !== userId) {
    throw httpError(403, 'Bạn không có quyền thanh toán đơn hàng này.');
  }
  if (order.payment_status === 'paid') {
    return res.json({ success: true, message: 'Đơn hàng đã được thanh toán trước đó.', paid: true });
  }
  if (order.status === 'cancelled' || order.status === 'refund_pending') {
    throw httpError(400, 'Không thể thanh toán đơn hàng đã bị hủy hoặc đang hoàn tiền.');
  }

  const result = await momoService.createPaymentUrl({
    orderId: order.id,
    amount: Number(order.total_amount),
    orderInfo: `Thanh toan lai don hang #${order.order_code || order.id} tai KitchenCook`,
  });

  await pool.query('UPDATE orders SET momo_request_id = $1, updated_at = NOW() WHERE id = $2', [
    result.requestId,
    order.id,
  ]);

  res.json({
    success: true,
    payUrl: result.payUrl,
    qrCodeUrl: result.qrCodeUrl,
    deeplink: result.deeplink,
    orderId: order.id,
    orderCode: order.order_code || `CAM-${String(order.id).padStart(6, '0')}`,
  });
}));

// GET /api/marketplace/payment/momo/callback & /payment/momo/callback — Xử lý kết quả khi khách thanh toán xong quay về
export async function handleMoMoCallbackHandler(req: any, res: any) {
  const clientBase = getMoMoClientBaseUrl();
  try {
    const query = (req.query ?? {}) as Record<string, unknown>;
    const isValid = momoService.verifyIpnSignature(query);
    if (!isValid) {
      // BẮT BUỘC chặn trước khi ghi bất kỳ dữ liệu nào vào DB khi chữ ký không hợp lệ
      console.warn('[MoMo Callback] Từ chối callback có chữ ký không hợp lệ.');
      const errMsg = encodeURIComponent('Chữ ký xác thực từ cổng thanh toán không hợp lệ.');
      return res.redirect(`${clientBase}/orders?payment=momo&status=failed&message=${errMsg}`);
    }

    const gatewayOrderId = String(query.orderId ?? '');
    const resultCode = Number(query.resultCode);
    const amount = Number(query.amount) || 0;
    const transId = query.transId ? String(query.transId) : undefined;
    const requestId = query.requestId ? String(query.requestId) : undefined;
    const message = String(query.message ?? '');

    console.info(`[MoMo Callback] GatewayOrderId=${gatewayOrderId}, ResultCode=${resultCode}, TransId=${transId ?? '-'}`);

    const { orderId, paid } = await processVerifiedMoMoPayment({
      gatewayOrderId,
      resultCode,
      amount,
      transId,
      requestId,
      message,
      rawPayload: query,
      source: 'callback',
    });

    if (resultCode === 0 && paid && orderId > 0) {
      return res.redirect(`${clientBase}/order-success?id=${orderId}&payment=momo&status=success`);
    }

    const errMsg = encodeURIComponent(message || 'Giao dịch MoMo không thành công hoặc đã bị hủy');
    return res.redirect(`${clientBase}/orders?payment=momo&status=failed&orderId=${orderId}&message=${errMsg}`);
  } catch (err) {
    console.error('[MoMo Callback] Lỗi xử lý callback:', err);
    return res.redirect(`${clientBase}/orders?payment=momo&status=error`);
  }
}

marketplaceRouter.get('/payment/momo/callback', handleMoMoCallbackHandler);

// POST /api/marketplace/payment/momo/ipn — Webhook IPN xử lý kết quả MoMo
export async function handleMoMoIpnHandler(req: any, res: any) {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const isValid = momoService.verifyIpnSignature(body);
    if (!isValid) {
      console.warn('[MoMo IPN] Chữ ký không hợp lệ; từ chối không ghi DB.');
      return res.status(400).json({ message: 'Invalid signature' });
    }

    const gatewayOrderId = String(body.orderId ?? '');
    const resultCode = Number(body.resultCode);
    const amount = Number(body.amount) || 0;
    const transId = body.transId ? String(body.transId) : undefined;
    const requestId = body.requestId ? String(body.requestId) : undefined;
    const message = String(body.message ?? '');

    console.info(`[MoMo IPN] GatewayOrderId=${gatewayOrderId}, ResultCode=${resultCode}, TransId=${transId ?? '-'}`);

    await processVerifiedMoMoPayment({
      gatewayOrderId,
      resultCode,
      amount,
      transId,
      requestId,
      message,
      rawPayload: body,
      source: 'ipn',
    });

    return res.status(204).send();
  } catch (err) {
    console.error('[MoMo IPN] Lỗi xử lý webhook:', err);
    return res.status(500).json({ message: 'Internal Server Error' });
  }
}

marketplaceRouter.post('/payment/momo/ipn', handleMoMoIpnHandler);

/* ================================================================
 * Integration Status (non-secret boolean flags for Sandbox/Demo UI)
 * ================================================================ */

// GET /api/marketplace/integrations/status
marketplaceRouter.get('/integrations/status', (_req, res) => {
  res.json({
    success: true,
    momo: {
      configured: momoService.isMoMoConfigured(),
      sandbox: momoService.isMoMoSandbox(),
    },
    ghn: {
      configured: ghnService.isGhnConfigured(),
      sandbox: ghnService.isGhnSandbox(),
    },
  });
});

/* ================================================================
 * GHN Express Logistics API
 * ================================================================ */

// GET /api/marketplace/shipping/ghn/provinces — Danh sách tỉnh thành
marketplaceRouter.get('/shipping/ghn/provinces', asyncHandler(async (_req, res) => {
  if (!ghnService.isGhnConfigured()) {
    res.json({
      success: true,
      data: [],
      configured: false,
      warning: 'Dịch vụ GHN Express chưa được cấu hình (thiếu GHN_API_TOKEN/GHN_SHOP_ID).',
    });
    return;
  }
  try {
    const provinces = await ghnService.getProvinces();
    res.json({ success: true, data: provinces, configured: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Không thể tải danh sách tỉnh/thành từ GHN.';
    console.warn('[ghn] getProvinces failed:', message);
    res.json({
      success: true,
      data: [],
      configured: false,
      warning: 'Không thể kết nối GHN Express. Bạn vẫn có thể nhập địa chỉ giao hàng trực tiếp.',
    });
  }
}));

// GET /api/marketplace/shipping/ghn/districts/:provinceId — Danh sách quận huyện
marketplaceRouter.get('/shipping/ghn/districts/:provinceId', asyncHandler(async (req, res) => {
  const provinceId = Number(req.params.provinceId);
  if (!provinceId || provinceId <= 0) {
    throw httpError(400, 'Mã tỉnh/thành không hợp lệ.');
  }
  if (!ghnService.isGhnConfigured()) {
    res.json({
      success: true,
      data: [],
      configured: false,
      warning: 'Dịch vụ GHN Express chưa được cấu hình.',
    });
    return;
  }
  try {
    const districts = await ghnService.getDistricts(provinceId);
    res.json({ success: true, data: districts, configured: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Không thể tải danh sách quận/huyện từ GHN.';
    console.warn('[ghn] getDistricts failed:', message);
    res.json({
      success: true,
      data: [],
      configured: false,
      warning: 'Không thể kết nối GHN Express. Bạn vẫn có thể nhập địa chỉ giao hàng trực tiếp.',
    });
  }
}));

// GET /api/marketplace/shipping/ghn/wards/:districtId — Danh sách phường xã
marketplaceRouter.get('/shipping/ghn/wards/:districtId', asyncHandler(async (req, res) => {
  const districtId = Number(req.params.districtId);
  if (!districtId || districtId <= 0) {
    throw httpError(400, 'Mã quận/huyện không hợp lệ.');
  }
  if (!ghnService.isGhnConfigured()) {
    res.json({
      success: true,
      data: [],
      configured: false,
      warning: 'Dịch vụ GHN Express chưa được cấu hình.',
    });
    return;
  }
  try {
    const wards = await ghnService.getWards(districtId);
    res.json({ success: true, data: wards, configured: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Không thể tải danh sách phường/xã từ GHN.';
    console.warn('[ghn] getWards failed:', message);
    res.json({
      success: true,
      data: [],
      configured: false,
      warning: 'Không thể kết nối GHN Express. Bạn vẫn có thể nhập địa chỉ giao hàng trực tiếp.',
    });
  }
}));

// POST /api/marketplace/shipping/ghn/fee — Tính phí vận chuyển GHN (tự fallback phí nội bộ khi GHN lỗi/chưa cấu hình)
marketplaceRouter.post('/shipping/ghn/fee', requireCsrf, asyncHandler(async (req, res) => {
  const { to_district_id, to_ward_code, weight, insurance_value, delivery_type, order_subtotal } = req.body ?? {};
  const fee = await ghnService.calculateShippingFeeWithFallback({
    deliveryType: delivery_type ? String(delivery_type) : 'standard',
    orderSubtotal: Number(order_subtotal ?? insurance_value) || 0,
    toDistrictId: to_district_id ? Number(to_district_id) : undefined,
    toWardCode: to_ward_code ? String(to_ward_code) : undefined,
    weight: Number(weight) || 500,
    insuranceValue: Number(insurance_value) || 0,
  });
  res.json({ success: true, data: fee });
}));


