import type { PoolClient } from 'pg';
import { pool } from '../db/pool.js';
import { httpError } from '../lib/httpError.js';

interface OrderAccessRow {
  id: number;
  buyer_id: number;
  status: string;
  estimated_delivery_at: string | Date | null;
  actual_delivery_at: string | Date | null;
  carrier_name: string | null;
  tracking_number: string | null;
  delay_resolution: string | null;
}

/** Check if user has access to order (buyer or seller) */
async function verifyOrderAccess(
  client: PoolClient,
  orderId: number,
  userId: number
): Promise<{ isBuyer: boolean; isSeller: boolean; order: OrderAccessRow }> {
  const orderRes = await client.query<OrderAccessRow>(
    `SELECT id, buyer_id, status, estimated_delivery_at, actual_delivery_at,
            carrier_name, tracking_number, delay_resolution
     FROM orders
     WHERE id = $1`,
    [orderId]
  );
  const order = orderRes.rows[0];
  if (!order) {
    throw httpError(404, 'Đơn hàng không tồn tại.');
  }

  const itemsRes = await client.query<{ seller_id: number | null }>(
    'SELECT DISTINCT seller_id FROM order_items WHERE order_id = $1',
    [orderId]
  );
  const sellerIds = itemsRes.rows.map((r) => Number(r.seller_id));

  const isBuyer = Number(order.buyer_id) === userId;
  const isSeller = sellerIds.includes(userId);

  if (!isBuyer && !isSeller) {
    throw httpError(403, 'Không có quyền truy cập thông tin đơn hàng này.');
  }

  return { isBuyer, isSeller, order };
}

/** Get transit logs and delivery details of an order */
export async function getTransitLogs(orderId: number, userId: number) {
  const client = await pool.connect();
  try {
    const { order } = await verifyOrderAccess(client, orderId, userId);

    const logsRes = await client.query(
      'SELECT * FROM order_transit_logs WHERE order_id = $1 ORDER BY created_at DESC',
      [orderId]
    );

    let isCurrentlyDelayed = order.status === 'delayed';
    if (
      order.status === 'shipping' &&
      order.estimated_delivery_at &&
      new Date() > new Date(order.estimated_delivery_at)
    ) {
      isCurrentlyDelayed = true;
    }

    return {
      order_id: orderId,
      status: order.status,
      estimated_delivery_at: order.estimated_delivery_at,
      actual_delivery_at: order.actual_delivery_at,
      carrier_name: order.carrier_name,
      tracking_number: order.tracking_number,
      delay_resolution: order.delay_resolution,
      is_delayed: isCurrentlyDelayed,
      logs: logsRes.rows,
    };
  } finally {
    client.release();
  }
}
