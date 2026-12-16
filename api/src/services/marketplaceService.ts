import * as marketplaceRepo from '../repos/marketplaceRepo.js';
import * as aiService from './aiService.js';
import * as ghnService from './ghnService.js';
import * as momoService from './momoService.js';
import { processImageList } from '../lib/processImage.js';
import type { CreateOrderInput } from '../types/marketplace.js';
import { pool } from '../db/pool.js';

/* ================================================================
 * Products
 * ================================================================ */

export async function searchProducts(query: {
  q?: unknown;
  category?: unknown;
  type?: unknown;
  limit?: unknown;
  offset?: unknown;
  sort?: unknown;
}) {
  const search = query.q ? String(query.q).trim() || null : null;
  const category = query.category ? String(query.category).trim() || null : null;
  const productType = query.type ? String(query.type).trim() || null : null;
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 12));
  const offset = Math.max(0, Number(query.offset) || 0);
  const sort = String(query.sort || 'newest');

  const { rows, total } = await marketplaceRepo.searchProducts(
    search, category, productType, limit, offset, sort
  );
  return { products: rows, total, limit, offset };
}

export async function getProductDetail(slugOrId: unknown) {
  const raw = String(slugOrId ?? '').trim();
  if (!raw) throw { status: 400, message: 'Mã sản phẩm không hợp lệ' };

  const isNumeric = /^\d+$/.test(raw);
  const product = isNumeric
    ? await marketplaceRepo.getProductById(Number(raw))
    : await marketplaceRepo.getProductBySlug(raw);

  if (!product) throw { status: 404, message: 'Sản phẩm không tồn tại.' };
  return { product };
}

export async function getFeaturedProducts(limitRaw: unknown) {
  const limit = Math.min(50, Math.max(1, Number(limitRaw) || 8));
  const products = await marketplaceRepo.getFeaturedProducts(limit);
  return { products };
}

export async function getCategories(type?: string) {
  const categories = await marketplaceRepo.getCategories(type);
  return { categories };
}

/* ================================================================
 * Cart
 * ================================================================ */

export async function getCart(userId: number) {
  const items = await marketplaceRepo.getCartItems(userId);
  const count = await marketplaceRepo.getCartCount(userId);

  let total = 0;
  for (const item of items) {
    const price = item.product_sale_price ?? item.product_price;
    total += price * item.quantity;
  }

  return { items, count, total };
}

export async function addToCart(userId: number, body: Record<string, unknown>) {
  const productId = Number(body?.product_id ?? 0);
  const variantId = body?.variant_id ? Number(body.variant_id) : undefined;
  const quantity = Math.max(1, Number(body?.quantity ?? 1));

  if (!productId) throw { status: 400, message: 'Mã sản phẩm không hợp lệ' };

  const product = await marketplaceRepo.getProductById(productId);
  if (!product) throw { status: 404, message: 'Sản phẩm không tồn tại.' };
  if (!product.is_available || product.status !== 'approved') {
    throw { status: 400, message: 'Sản phẩm hiện không khả dụng.' };
  }
  if (product.seller_id === userId) {
    throw { status: 400, message: 'Bạn không thể mua sản phẩm của chính mình.' };
  }

  // Kiểm tra tồn kho theo biến thể hoặc theo sản phẩm cha
  if (variantId) {
    const variant = (product.variants || []).find((v) => v.id === variantId);
    if (!variant) throw { status: 400, message: 'Biến thể sản phẩm không tồn tại.' };
    if (variant.stock < quantity) {
      throw { status: 400, message: `Biến thể "${variant.variant_name}" chỉ còn ${variant.stock} sản phẩm trong kho.` };
    }
  } else if (product.stock < quantity) {
    throw { status: 400, message: `Chỉ còn ${product.stock} sản phẩm trong kho.` };
  }

  const id = await marketplaceRepo.addCartItem(userId, productId, quantity, variantId);
  return { id, success: true };
}

export async function updateCartItem(userId: number, itemIdRaw: unknown, body: Record<string, unknown>) {
  const itemId = Number(itemIdRaw);
  const quantity = Math.max(1, Number(body?.quantity ?? 1));
  if (!itemId) throw { status: 400, message: 'Mã mục giỏ hàng không hợp lệ' };

  const ok = await marketplaceRepo.updateCartQuantity(userId, itemId, quantity);
  if (!ok) throw { status: 404, message: 'Không tìm thấy mục giỏ hàng.' };
  return { success: true };
}

export async function removeCartItem(userId: number, itemIdRaw: unknown) {
  const itemId = Number(itemIdRaw);
  if (!itemId) throw { status: 400, message: 'Invalid cart item ID' };
  await marketplaceRepo.removeCartItem(userId, itemId);
  return { success: true };
}

export async function clearCart(userId: number) {
  await marketplaceRepo.clearCart(userId);
  return { success: true };
}

/* ================================================================
 * Orders
 * ================================================================ */

export async function createOrder(userId: number, body: Record<string, unknown>) {
  const shippingName = String(body?.shipping_name ?? '').trim();
  const shippingPhone = String(body?.shipping_phone ?? '').trim();
  const shippingAddress = String(body?.shipping_address ?? '').trim();
  const rawPaymentMethod = String(body?.payment_method ?? 'cod').trim();
  const paymentMethod = ['cod', 'momo', 'bank_transfer'].includes(rawPaymentMethod) ? rawPaymentMethod : 'cod';
  const note = String(body?.note ?? '').trim() || null;

  if (!shippingName || !shippingPhone || !shippingAddress) {
    throw { status: 422, message: 'Vui lòng nhập đầy đủ thông tin giao hàng.' };
  }

  const phoneRegex = /^[0-9]{10}$/;
  if (!phoneRegex.test(shippingPhone)) {
    throw { status: 422, message: 'Số điện thoại nhận hàng phải bao gồm đúng 10 chữ số và không chứa ký tự khác.' };
  }

  // Lấy giỏ hàng
  let cartItems = await marketplaceRepo.getCartItems(userId);
  if (cartItems.length === 0) {
    throw { status: 400, message: 'Giỏ hàng trống.' };
  }

  // Filter selected cart items if provided
  const cartItemIds = Array.isArray(body?.cart_item_ids)
    ? (body.cart_item_ids as unknown[]).map(Number).filter(Boolean)
    : null;

  if (cartItemIds && cartItemIds.length > 0) {
    cartItems = cartItems.filter(item => cartItemIds.includes(item.id));
    if (cartItems.length === 0) {
      throw { status: 400, message: 'Danh sách sản phẩm thanh toán không hợp lệ.' };
    }
  }
  
  if (cartItems.some(item => item.seller_id === userId)) {
    throw { status: 400, message: 'Bạn không thể mua sản phẩm của chính mình.' };
  }

  // Tính tổng server-side (không trust client)
  let totalAmount = 0;
  const items = cartItems.map((ci) => {
    const unitPrice = ci.product_sale_price ?? ci.product_price;
    const subtotal = unitPrice * ci.quantity;
    totalAmount += subtotal;
    return {
      product_id: ci.product_id,
      variant_id: ci.variant_id ?? null,
      variant_name: ci.variant_name || null,
      seller_id: ci.seller_id,
      product_name: ci.product_name,
      product_image: ci.product_image,
      quantity: ci.quantity,
      unit_price: unitPrice,
      subtotal,
    };
  });

  const rawDeliveryType = String(body?.delivery_type ?? 'standard').trim().toLowerCase();
  const deliveryType = ['standard', 'instant_1h', 'express'].includes(rawDeliveryType)
    ? rawDeliveryType
    : 'standard';

  const toDistrictId = body?.to_district_id ? Number(body.to_district_id) : undefined;
  const toWardCode = body?.to_ward_code ? String(body.to_ward_code).trim() || undefined : undefined;
  const totalWeightGrams = Math.max(
    500,
    items.reduce((sum, it) => sum + Math.max(1, it.quantity) * 500, 0)
  );

  // Bảo mật: Tuyệt đối KHÔNG tin tưởng shipping_fee do client gửi lên — server luôn tự tính lại phí vận chuyển
  const feeResult = await ghnService.calculateShippingFeeWithFallback({
    deliveryType,
    orderSubtotal: totalAmount,
    toDistrictId: Number.isFinite(toDistrictId) && (toDistrictId ?? 0) > 0 ? toDistrictId : undefined,
    toWardCode,
    weight: totalWeightGrams,
    insuranceValue: totalAmount,
  });
  const shippingFee = Math.max(0, Math.round(feeResult.total));
  const refRecipeId = body?.ref_recipe_id ? Number(body.ref_recipe_id) : null;
  const finalTotal = totalAmount + shippingFee;

  if (paymentMethod === 'momo' && finalTotal > momoService.MOMO_MAX_AMOUNT) {
    throw {
      status: 400,
      message: 'Đơn hàng vượt hạn mức thanh toán MoMo (tối đa 50.000.000đ). Vui lòng chọn Chuyển khoản ngân hàng (VietQR) hoặc COD.',
    };
  }

  const orderId = await marketplaceRepo.createOrder(
    userId,
    finalTotal,
    {
      name: shippingName,
      phone: shippingPhone,
      address: shippingAddress,
      payment_method: paymentMethod,
      note,
      shipping_fee: shippingFee,
      to_district_id: toDistrictId,
      to_ward_code: toWardCode,
      delivery_type: deliveryType,
      ref_recipe_id: refRecipeId,
    },
    items,
    cartItemIds
  );

  return { order_id: orderId, total_amount: finalTotal, shipping_fee: shippingFee };
}

export async function runOrderLifecycleJobs(): Promise<void> {
  try {
    // 1. Chỉ tự động xác nhận đơn COD sau 2 phút (chống tự xác nhận nhầm đơn online chưa trả tiền)
    await pool.query(`
      UPDATE orders 
      SET status = 'confirmed', updated_at = CURRENT_TIMESTAMP 
      WHERE status = 'pending' 
        AND payment_method = 'cod'
        AND created_at <= CURRENT_TIMESTAMP - INTERVAL '2 minutes'
    `);

    // 2. Tự động hủy và hoàn kho đơn thanh toán online (MoMo/Bank) chưa thanh toán quá 15 phút
    await marketplaceRepo.cancelAndRestockExpiredOrders(15);
  } catch (err) {
    console.error('[order-lifecycle] Failed to run order lifecycle jobs:', err);
  }
}

export async function getMyOrders(userId: number, limitRaw: unknown, offsetRaw: unknown, q?: string) {
  await runOrderLifecycleJobs();
  const limit = Math.min(50, Math.max(1, Number(limitRaw) || 10));
  const offset = Math.max(0, Number(offsetRaw) || 0);
  const { rows, total } = await marketplaceRepo.getOrdersByBuyer(userId, limit, offset, q);
  return { orders: rows, total, limit, offset };
}

export async function getOrderDetail(userId: number, idRaw: unknown) {
  await runOrderLifecycleJobs();
  const id = Number(idRaw);
  if (!id) throw { status: 400, message: 'Mã đơn hàng không hợp lệ' };

  const order = await marketplaceRepo.getOrderById(id);
  if (!order) throw { status: 404, message: 'Đơn hàng không tồn tại.' };
  if (order.buyer_id !== userId) {
    // Kiểm tra nếu user là seller của đơn hàng
    const sellerCheck = order.items.some((i) => i.seller_id === userId);
    if (!sellerCheck) throw { status: 403, message: 'Không có quyền xem đơn hàng này.' };
  }

  return { order };
}

const ALLOWED_ADMIN_ORDER_TRANSITIONS: Record<string, readonly string[]> = {
  pending: ['confirmed', 'cancelled'],
  confirmed: ['preparing', 'shipping', 'cancelled'],
  preparing: ['shipping', 'cancelled'],
  shipping: ['delivered'],
  delivering: ['delivered'],
  delivered: ['completed'],
  refund_pending: [],
  completed: [],
  cancelled: [],
};

export async function buyerCompleteOrder(userId: number, idRaw: unknown) {
  const id = Number(idRaw);
  if (!id) throw { status: 400, message: 'Invalid order ID' };

  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    const orderRes = await client.query<{ id: number; buyer_id: number; status: string }>(
      'SELECT id, buyer_id, status FROM orders WHERE id = $1 FOR UPDATE',
      [id]
    );
    const lockedOrder = orderRes.rows[0];
    if (!lockedOrder) throw { status: 404, message: 'Đơn hàng không tồn tại.' };
    if (lockedOrder.buyer_id !== userId) {
      throw { status: 403, message: 'Chỉ người mua mới có quyền xác nhận.' };
    }
    if (lockedOrder.status !== 'delivered') {
      throw { status: 400, message: 'Chỉ có thể xác nhận hoàn thành khi đơn hàng đã được giao.' };
    }

    await client.query(
      `UPDATE orders SET status = 'completed', updated_at = NOW() WHERE id = $1 AND status = 'delivered'`,
      [id]
    );

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  return { message: 'Đã xác nhận hoàn thành đơn hàng.' };
}

export async function getOrderReviews(userId: number, idRaw: unknown) {
  const id = Number(idRaw);
  if (!id) throw { status: 400, message: 'Invalid order ID' };

  const order = await marketplaceRepo.getOrderById(id);
  if (!order) throw { status: 404, message: 'Đơn hàng không tồn tại.' };
  if (order.buyer_id !== userId) {
    throw { status: 403, message: 'Không có quyền xem đánh giá đơn hàng này.' };
  }

  const reviews = await marketplaceRepo.getOrderReviews(id, userId);
  return { reviews };
}

export async function updateOrderStatus(
  _userId: number,
  idRaw: unknown,
  body: Record<string, unknown>,
  isAdmin: boolean
) {
  const id = Number(idRaw);
  if (!id) throw { status: 400, message: 'Invalid order ID' };

  const validStatuses = ['confirmed', 'preparing', 'shipping', 'delivered', 'completed', 'cancelled'];
  const status = String(body?.status ?? '').trim();
  if (!validStatuses.includes(status)) throw { status: 422, message: 'Trạng thái không hợp lệ.' };

  if (!isAdmin) {
    throw { status: 403, message: 'Chỉ quản trị viên mới có quyền cập nhật đơn hàng.' };
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const orderRes = await client.query<{ id: number; status: string; created_at: Date }>(
      'SELECT id, status, created_at FROM orders WHERE id = $1 FOR UPDATE',
      [id]
    );
    const order = orderRes.rows[0];
    if (!order) throw { status: 404, message: 'Đơn hàng không tồn tại.' };

    if (order.status === status) {
      await client.query('COMMIT');
      return { success: true };
    }

    if (order.status === 'cancelled') {
      throw { status: 400, message: 'Đơn hàng đã bị hủy, không thể thay đổi trạng thái.' };
    }
    if (order.status === 'refund_pending') {
      throw { status: 400, message: 'Đơn hàng đang chờ hoàn tiền. Vui lòng sử dụng thao tác Xác nhận hoàn tiền.' };
    }
    if (status === 'preparing' && order.status === 'pending') {
      throw { status: 400, message: 'Đơn hàng đang chờ được xác nhận tự động. Vui lòng quay lại sau khi đơn được xác nhận.' };
    }
    if (status === 'cancelled' && ['shipping', 'delivering', 'delivered', 'completed'].includes(order.status)) {
      throw { status: 400, message: 'Đơn hàng không được phép hủy sau khi đã vận chuyển.' };
    }

    const allowedNext = ALLOWED_ADMIN_ORDER_TRANSITIONS[order.status] ?? [];
    if (!allowedNext.includes(status)) {
      throw {
        status: 400,
        message: `Không thể chuyển trạng thái đơn hàng từ "${order.status}" sang "${status}".`,
      };
    }

    if (status === 'confirmed') {
      const timeDiffMs = Date.now() - new Date(order.created_at).getTime();
      if (timeDiffMs < 2 * 60 * 1000) {
        const remainingSecs = Math.ceil((2 * 60 * 1000 - timeDiffMs) / 1000);
        throw { status: 400, message: `Đơn hàng vừa đặt. Vui lòng đợi thêm ${remainingSecs} giây để xác nhận.` };
      }
    }

    const reason = status === 'cancelled' ? String(body?.reason ?? '').trim() || null : undefined;
    const upd =
      reason !== undefined
        ? await client.query(
            `UPDATE orders SET status = $1, cancel_reason = $2, updated_at = NOW() WHERE id = $3 AND status = $4`,
            [status, reason, id, order.status]
          )
        : await client.query(
            `UPDATE orders SET status = $1, updated_at = NOW() WHERE id = $2 AND status = $3`,
            [status, id, order.status]
          );

    if ((upd.rowCount ?? 0) === 0) {
      throw { status: 409, message: 'Trạng thái đơn hàng vừa được thay đổi bởi thao tác khác. Vui lòng tải lại.' };
    }

    // Tự động hoàn kho trong CÙNG transaction khi chuyển sang cancelled (chống double-restock)
    if (status === 'cancelled') {
      await marketplaceRepo.restockOrderItems(id, client);
    }

    await client.query('COMMIT');
    return { success: true };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/* ================================================================
 * Reviews
 * ================================================================ */

export async function getReviews(productIdRaw: unknown, limitRaw: unknown, offsetRaw: unknown) {
  const productId = Number(productIdRaw);
  if (!productId) throw { status: 400, message: 'Mã sản phẩm không hợp lệ' };

  const limit = Math.min(50, Math.max(1, Number(limitRaw) || 10));
  const offset = Math.max(0, Number(offsetRaw) || 0);
  const { rows, total } = await marketplaceRepo.getProductReviews(productId, limit, offset);
  return { reviews: rows, total, limit, offset };
}

export async function createReview(userId: number, body: Record<string, unknown>) {
  const productId = Number(body?.product_id ?? 0);
  const orderId = Number(body?.order_id ?? 0);
  const rating = Number(body?.rating ?? 0);
  const comment = String(body?.comment ?? '').trim() || null;

  if (!productId || !orderId) throw { status: 400, message: 'Thiếu mã sản phẩm hoặc mã đơn hàng.' };
  if (rating < 1 || rating > 5) throw { status: 422, message: 'Rating phải từ 1 đến 5.' };

  // Kiểm tra order thuộc về user và đã delivered/completed
  const order = await marketplaceRepo.getOrderById(orderId);
  if (!order || order.buyer_id !== userId) {
    throw { status: 403, message: 'Đơn hàng không hợp lệ.' };
  }
  if (!['delivered', 'completed'].includes(order.status)) {
    throw { status: 400, message: 'Chỉ có thể đánh giá sau khi nhận hàng.' };
  }

  if (!order.items.some((item) => item.product_id === productId)) {
    throw { status: 403, message: 'Sản phẩm không thuộc đơn hàng này.' };
  }

  const images = await processImageList(body?.images, { folder: 'reviews', maxItems: 5 });

  const rawVideo = body?.video_url ? String(body.video_url).trim() : '';
  const videoUrl = /^https?:\/\//i.test(rawVideo) ? rawVideo : null;

  const id = await marketplaceRepo.createReview(userId, productId, orderId, rating, comment, images, videoUrl);
  return { id, success: true };
}

/* ================================================================
 * Wishlist
 * ================================================================ */

export async function getWishlist(userId: number) {
  const items = await marketplaceRepo.getWishlist(userId);
  return { items };
}

export async function toggleWishlist(userId: number, productIdRaw: unknown) {
  const productId = Number(productIdRaw);
  if (!productId) throw { status: 400, message: 'Mã sản phẩm không hợp lệ' };
  const wishlisted = await marketplaceRepo.toggleWishlist(userId, productId);
  return { wishlisted };
}

export async function isWishlisted(userId: number, productIdRaw: unknown) {
  const productId = Number(productIdRaw);
  if (!productId) throw { status: 400, message: 'Invalid product ID' };
  const wishlisted = await marketplaceRepo.isInWishlist(userId, productId);
  return { wishlisted };
}

/* ================================================================
 * Bundles
 * ================================================================ */

export async function getActiveBundles(limitRaw: unknown) {
  const limit = Math.min(20, Math.max(1, Number(limitRaw) || 6));
  const bundles = await marketplaceRepo.getActiveBundles(limit);
  return { bundles };
}

export async function getBundleDetail(slugRaw: unknown) {
  const slug = String(slugRaw ?? '').trim();
  if (!slug) throw { status: 400, message: 'Mã gói combo không hợp lệ' };
  const bundle = await marketplaceRepo.getBundleBySlug(slug);
  if (!bundle) throw { status: 404, message: 'Gói combo không tồn tại.' };
  return { bundle };
}

/* ================================================================
 * Smart Features
 * ================================================================ */

/**
 * AI-powered product recommendations.
 * Dùng Gemini (ưu tiên 1 -> Groq -> OpenRouter) để gợi ý sản phẩm phù hợp dựa trên context.
 */
export async function getAiRecommendations(query: {
  recipe_title?: unknown;
  ingredients?: unknown;
  user_history?: unknown;
  context?: unknown;
}) {
  const recipeTitle = String(query.recipe_title ?? '').trim();
  const ingredients = String(query.ingredients ?? '').trim();
  const context = String(query.context ?? 'general').trim();

  // Lấy sản phẩm nổi bật từ DB để cho AI chọn
  const allFeatured = await marketplaceRepo.getFeaturedProducts(50);
  const allProducts = allFeatured.length > 0
    ? allFeatured
    : (await marketplaceRepo.searchProducts(null, null, null, 50, 0, 'popular')).rows;

  if (allProducts.length === 0) {
    return { recommendations: [], source: 'empty_catalog' };
  }

  // Build product catalog cho AI
  const catalog = allProducts.map(p => ({
    id: p.id,
    name: p.name,
    price: p.sale_price ?? p.price,
    type: p.product_type,
    category: p.category_name,
    rating: p.rating,
    sold: p.total_sold,
  }));

  const prompt = `Bạn là trợ lý mua sắm thông minh cho nền tảng nấu ăn CookingBoy.

${recipeTitle ? `Người dùng đang xem công thức: "${recipeTitle}"` : ''}
${ingredients ? `Nguyên liệu cần thiết:\n${ingredients}` : ''}
Context: ${context}

Dưới đây là danh sách sản phẩm có sẵn trong cửa hàng:
${JSON.stringify(catalog, null, 0)}

Hãy chọn 4-8 sản phẩm phù hợp nhất để gợi ý cho người dùng.
Trả về JSON array chứa các product IDs đã chọn, ưu tiên sản phẩm liên quan đến nguyên liệu/công thức.

Response format (JSON only, no explanation):
{"recommended_ids": [1, 2, 3, ...], "reason": "brief explanation in Vietnamese"}`;

  try {
    const generated = await aiService.generateContentWithMeta(prompt, false, 18_000);
    const aiResult = generated?.data;
    if (generated && aiResult && typeof aiResult === 'object' && 'recommended_ids' in aiResult) {
      const ids = (aiResult as { recommended_ids: number[] }).recommended_ids;
      if (Array.isArray(ids) && ids.length > 0) {
        const validIds = ids.filter(id => typeof id === 'number' && Number.isInteger(id) && id > 0).slice(0, 10);
        const products = validIds.length > 0 ? await marketplaceRepo.getProductsByIds(validIds) : [];
        if (products.length > 0) {
          const reason = (aiResult as { reason?: string }).reason ?? '';
          return { recommendations: products, reason, source: 'ai', provider: generated.provider };
        }
      }
    }
  } catch (err) {
    console.error('[Smart] AI recommendation failed:', err instanceof Error ? err.message : err);
  }

  // Fallback: trả về featured products
  const fallback = allProducts.slice(0, 8);
  return { recommendations: fallback, reason: 'Sản phẩm nổi bật', source: 'fallback' };
}

/**
 * Sản phẩm liên quan (cùng category hoặc cùng seller).
 */
export async function getRelatedProducts(productIdRaw: unknown, limitRaw: unknown) {
  const productId = Number(productIdRaw);
  if (!productId) throw { status: 400, message: 'Mã sản phẩm không hợp lệ' };

  const product = await marketplaceRepo.getProductById(productId);
  if (!product) return { products: [] };

  const limit = Math.min(12, Math.max(1, Number(limitRaw) || 6));

  // Lấy sản phẩm cùng category, loại trừ sản phẩm hiện tại
  const { rows } = await marketplaceRepo.searchProducts(
    null,
    product.category_slug ?? null,
    null,
    limit + 1,
    0,
    'popular'
  );

  const filtered = rows.filter(r => r.id !== productId).slice(0, limit);
  return { products: filtered };
}

export async function buyerCancelOrder(userId: number, idRaw: unknown, body: Record<string, unknown>) {
  const id = Number(idRaw);
  if (!id) throw { status: 400, message: 'Mã đơn hàng không hợp lệ' };

  const reason = String(body?.reason ?? '').trim() || 'Người mua yêu cầu hủy';
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    const orderRes = await client.query<{
      id: number;
      buyer_id: number;
      status: string;
      payment_status: string | null;
    }>(
      'SELECT id, buyer_id, status, payment_status FROM orders WHERE id = $1 FOR UPDATE',
      [id]
    );
    const order = orderRes.rows[0];
    if (!order) throw { status: 404, message: 'Đơn hàng không tồn tại.' };

    if (order.buyer_id !== userId) {
      throw { status: 403, message: 'Chỉ người mua mới có quyền hủy đơn hàng này.' };
    }
    if (order.status === 'cancelled') {
      throw { status: 400, message: 'Đơn hàng đã được hủy trước đó.' };
    }
    if (order.status === 'refund_pending') {
      throw { status: 400, message: 'Đơn hàng đang chờ quản trị viên xử lý hoàn tiền.' };
    }
    if (order.status === 'completed') {
      throw { status: 400, message: 'Không thể hủy đơn hàng đã hoàn thành.' };
    }
    if (!['pending', 'confirmed', 'preparing'].includes(order.status)) {
      throw { status: 400, message: 'Đơn hàng đang hoặc đã được vận chuyển, không thể hủy.' };
    }

    const isPaid = order.payment_status === 'paid';
    if (isPaid) {
      const upd = await client.query(
        `UPDATE orders
         SET status = 'refund_pending',
             refund_reason = $2,
             cancel_reason = $2,
             updated_at = NOW()
         WHERE id = $1 AND status IN ('pending', 'confirmed', 'preparing')`,
        [id, reason]
      );
      if ((upd.rowCount ?? 0) === 0) {
        throw { status: 400, message: 'Không thể gửi yêu cầu hoàn tiền.' };
      }
      await client.query('COMMIT');
      return {
        success: true,
        refund_pending: true,
        message: 'Đơn hàng đã thanh toán. Đã chuyển sang trạng thái Chờ hoàn tiền, KitchenCook sẽ đối soát và hoàn tiền cho bạn.',
      };
    }

    // Đơn chưa thanh toán: Hủy và hoàn kho atomic trong CÙNG transaction (chống double-restock)
    const upd = await client.query(
      `UPDATE orders
       SET status = 'cancelled',
           cancel_reason = $2,
           updated_at = NOW()
       WHERE id = $1 AND status IN ('pending', 'confirmed', 'preparing')`,
      [id, reason]
    );
    if ((upd.rowCount ?? 0) === 0) {
      throw { status: 400, message: 'Không thể hủy đơn hàng.' };
    }

    await marketplaceRepo.restockOrderItems(id, client);
    await client.query('COMMIT');

    return {
      success: true,
      refund_pending: false,
      message: 'Đã hủy đơn hàng thành công và hoàn trả số lượng vào kho.',
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function adminConfirmRefund(
  idRaw: unknown,
  payload?: { transactionCode?: string; note?: string }
) {
  const id = Number(idRaw);
  if (!id) throw { status: 400, message: 'Mã đơn hàng không hợp lệ' };

  const transCode = payload?.transactionCode ? String(payload.transactionCode).trim().slice(0, 100) : null;
  const refundNote = payload?.note ? String(payload.note).trim().slice(0, 500) : null;
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    const orderRes = await client.query<{ id: number; status: string }>(
      'SELECT id, status FROM orders WHERE id = $1 FOR UPDATE',
      [id]
    );
    const order = orderRes.rows[0];
    if (!order) throw { status: 404, message: 'Đơn hàng không tồn tại.' };
    if (order.status !== 'refund_pending') {
      throw { status: 400, message: 'Đơn hàng không ở trạng thái chờ hoàn tiền.' };
    }

    const upd = await client.query(
      `UPDATE orders
       SET status = 'cancelled',
           payment_status = 'refunded',
           refund_transaction_code = COALESCE($2, refund_transaction_code),
           refund_note = COALESCE($3, refund_note),
           refunded_at = NOW(),
           updated_at = NOW()
       WHERE id = $1 AND status = 'refund_pending'`,
      [id, transCode, refundNote]
    );
    if ((upd.rowCount ?? 0) === 0) {
      throw { status: 400, message: 'Xác nhận hoàn tiền thất bại.' };
    }

    await marketplaceRepo.restockOrderItems(id, client);
    await client.query('COMMIT');
    return { success: true, message: 'Đã duyệt hoàn tiền thành công và hoàn kho sản phẩm.' };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function getPendingOrdersCount(userId: number) {
  await runOrderLifecycleJobs();
  const { pool } = await import('../db/pool.js');

  // Đếm đơn hàng đang chờ xác nhận (status = 'pending') của người mua
  const buyerRes = await pool.query(
    "SELECT COUNT(*) AS count FROM orders WHERE buyer_id = $1 AND status = 'pending'",
    [userId]
  );
  const buyerPending = Number(buyerRes.rows[0]?.count ?? 0);

  return {
    pendingCount: buyerPending,
    buyerPending,
    sellerPending: 0
  };
}
