import type { Request, Response, NextFunction } from 'express';
import { verifyAdminTokenStrict } from '../lib/adminToken.js';

export function extractAdminBearerToken(req: Request): string {
  const authHeader = req.headers['authorization'] || req.headers['x-admin-token'];
  const raw = typeof authHeader === 'string' ? authHeader : Array.isArray(authHeader) ? authHeader[0] : '';
  return raw.replace(/^Bearer\s+/i, '').trim();
}

export async function requireAdmin(req: Request, res: Response, next: NextFunction): Promise<void> {
  // 1. Ưu tiên phiên đăng nhập qua HttpOnly Session Cookie
  let adminId = req.session?.adminId;

  // 2. Fallback Bearer token ngắn hạn (có thu hồi phía server) cho trình duyệt chặn 3rd-party cookie
  if (!adminId) {
    const token = extractAdminBearerToken(req);
    if (token) {
      const verifiedId = await verifyAdminTokenStrict(token);
      if (verifiedId) {
        adminId = verifiedId;
        if (req.session) {
          req.session.adminId = verifiedId;
        }
      }
    }
  }

  if (!adminId) {
    // Phân tách rõ: đã đăng nhập user thường (không có quyền Admin) -> 403 Forbidden; chưa đăng nhập -> 401 Unauthorized
    if (req.session?.userId) {
      res.status(403).json({ success: false, message: 'Bạn không có quyền truy cập khu vực quản trị.' });
      return;
    }
    res.status(401).json({ success: false, message: 'Admin auth required.' });
    return;
  }

  next();
}
