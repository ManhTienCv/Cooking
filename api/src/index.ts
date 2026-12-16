import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import session from 'express-session';
import cors from 'cors';
import connectPgSimple from 'connect-pg-simple';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { env } from './env.js';
import { pool } from './db/pool.js';

import { ensureAdminIfMissing } from './scripts/db/createAdmin.js';

// Ensure database enums and chat structure are fully updated
void (async () => {
  try {
    const res = await pool.query(
      `SELECT 1 FROM pg_type t
       JOIN pg_enum e ON t.oid = e.enumtypid
       WHERE t.typname = 'transaction_type' AND e.enumlabel = 'payment'`
    );
    if ((res.rowCount ?? 0) === 0) {
      console.log("[db] Adding 'payment' value to transaction_type enum...");
      await pool.query("ALTER TYPE transaction_type ADD VALUE 'payment'");
      console.log("[db] transaction_type enum updated successfully!");
    }
  } catch (err) {
    console.error("[db] Failed to ensure 'payment' in transaction_type enum:", err);
  }

  try {
    console.log("[db] Ensuring google_id and nullable password_hash on users table, views on blog_posts, and description on blog_categories...");
    await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS google_id VARCHAR(100) UNIQUE`);
    await pool.query(`ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL`);
    await pool.query(`ALTER TABLE blog_posts ADD COLUMN IF NOT EXISTS views INT DEFAULT 0`);
    await pool.query(`ALTER TABLE blog_categories ADD COLUMN IF NOT EXISTS description TEXT`);
    await pool.query(`ALTER TABLE IF EXISTS users ALTER COLUMN avatar_url TYPE TEXT`);
    await pool.query(`ALTER TABLE IF EXISTS users ALTER COLUMN email_otp TYPE VARCHAR(255)`);
    await pool.query(`ALTER TABLE IF EXISTS users ADD COLUMN IF NOT EXISTS email_otp_attempts INT NOT NULL DEFAULT 0`);
    await pool.query(`ALTER TABLE IF EXISTS recipes ALTER COLUMN image_url TYPE TEXT`);
    await pool.query(`ALTER TABLE IF EXISTS blog_posts ALTER COLUMN image_url TYPE TEXT`);
    await pool.query(`ALTER TABLE IF EXISTS products ALTER COLUMN image_url TYPE TEXT`);
    await pool.query(`ALTER TABLE IF EXISTS product_bundles ALTER COLUMN image_url TYPE TEXT`);
    console.log("[db] Ensured columns successfully!");
  } catch (err) {
    console.error("[db] Failed to ensure columns on users/blog_posts/blog_categories:", err);
  }

  try {
    console.log("[db] Ensuring order_code, tracking_code, and payment_transactions table...");
    await pool.query(`
      ALTER TABLE orders
        ADD COLUMN IF NOT EXISTS order_code VARCHAR(30),
        ADD COLUMN IF NOT EXISTS tracking_code VARCHAR(100),
        ADD COLUMN IF NOT EXISTS shipping_partner VARCHAR(50) DEFAULT 'GHN Express',
        ADD COLUMN IF NOT EXISTS discount_amount DECIMAL(12,2) DEFAULT 0,
        ADD COLUMN IF NOT EXISTS cancel_reason TEXT;

      UPDATE orders 
      SET order_code = 'CAM-' || LPAD(id::text, 6, '0') 
      WHERE order_code IS NULL;

      CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_order_code ON orders(order_code);
      CREATE INDEX IF NOT EXISTS idx_orders_tracking_code ON orders(tracking_code);

      CREATE TABLE IF NOT EXISTS payment_transactions (
        id BIGSERIAL PRIMARY KEY,
        order_id INT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        gateway VARCHAR(50) NOT NULL DEFAULT 'momo',
        gateway_order_id VARCHAR(100) NULL,
        transaction_id VARCHAR(100) NULL,
        amount DECIMAL(15, 2) NOT NULL,
        status VARCHAR(50) NOT NULL DEFAULT 'pending',
        result_code INT NULL,
        message VARCHAR(255) NULL,
        request_payload JSONB NULL,
        response_payload JSONB NULL,
        paid_at TIMESTAMP NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE INDEX IF NOT EXISTS idx_payment_transactions_order_id ON payment_transactions(order_id);
      CREATE INDEX IF NOT EXISTS idx_payment_transactions_gateway_order_id ON payment_transactions(gateway_order_id);
      CREATE INDEX IF NOT EXISTS idx_payment_transactions_transaction_id ON payment_transactions(transaction_id);
    `);
    console.log("[db] Ensured payment_transactions and orders columns successfully!");
  } catch (err) {
    console.error("[db] Failed to ensure payment_transactions / orders columns:", err);
  }


  try {
    console.log("[db] Running chat migration to unify Shopee-style chats...");
    // 1. Ensure general conversations exist for all active conversations
    await pool.query(
      `INSERT INTO chat_conversations (buyer_id, seller_id, product_id, order_id)
       SELECT DISTINCT buyer_id, seller_id, NULL::integer, NULL::integer
       FROM chat_conversations
       ON CONFLICT (buyer_id, seller_id) WHERE product_id IS NULL AND order_id IS NULL DO NOTHING`
    );

    // 2. Update chat messages to point to the general conversations
    await pool.query(
      `UPDATE chat_messages cm
       SET conversation_id = gen.id
       FROM chat_conversations old_c
       JOIN chat_conversations gen ON gen.buyer_id = old_c.buyer_id 
                                  AND gen.seller_id = old_c.seller_id 
                                  AND gen.product_id IS NULL 
                                  AND gen.order_id IS NULL
       WHERE cm.conversation_id = old_c.id AND old_c.id <> gen.id`
    );

    // 3. Delete non-general duplicate conversations
    await pool.query(
      `DELETE FROM chat_conversations
       WHERE product_id IS NOT NULL OR order_id IS NOT NULL`
    );
    console.log("[db] Chat migration completed successfully!");
  } catch (err) {
    console.error("[db] Chat migration failed:", err);
  }

  try {
    const adminEmail = (process.env.ADMIN_EMAIL || '').toLowerCase().trim();
    const adminPassword = process.env.ADMIN_PASSWORD || '';
    const adminName = process.env.ADMIN_NAME?.trim() || 'Quản trị viên Hệ thống';

    if (!adminEmail || !adminPassword) {
      console.warn(
        '[db] Skipping initial admin bootstrap: ADMIN_EMAIL and ADMIN_PASSWORD environment variables are not both set.'
      );
    } else if (!adminEmail.includes('@') || adminPassword.length < 8) {
      console.warn(
        '[db] Skipping initial admin bootstrap: ADMIN_EMAIL must be valid and ADMIN_PASSWORD must be at least 8 characters.'
      );
    } else {
      const created = await ensureAdminIfMissing(pool, {
        email: adminEmail,
        password: adminPassword,
        fullName: adminName,
      });
      if (created) {
        console.log(`[db] Created initial admin account: ${adminEmail}`);
      } else {
        console.log(`[db] Admin account already exists (${adminEmail}); existing password preserved.`);
      }
    }
  } catch (err) {
    console.error('[db] Failed to bootstrap initial admin in quantrivien:', err);
  }
})();

import { authRouter } from './routes/auth.js';
import { recipesRouter } from './routes/recipes.js';
import { blogRouter } from './routes/blog.js';
import { healthRouter } from './routes/health.js';
import { adminRouter } from './routes/admin.js';
import { feedbackRouter } from './routes/feedback.js';
import { marketplaceRouter } from './routes/marketplace.js';
import { messagesRouter } from './routes/messages.js';
import { usersRouter } from './routes/users.js';
import { errorHandler } from './middleware/errorHandler.js';
import { runOrderLifecycleJobs } from './services/marketplaceService.js';

const app = express();

app.set('trust proxy', 1);

app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  })
);

app.use(cookieParser());
const pgSession = connectPgSimple(session);

const isProduction = env.nodeEnv === 'production';
const isLocalOrigin = (origin: string): boolean => {
  try {
    const { hostname } = new URL(origin);
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
  } catch {
    return false;
  }
};
const usesCrossSiteHttpsCookies =
  isProduction ||
  env.corsOrigins.some((origin) => origin.startsWith('https://') && !isLocalOrigin(origin));
const sessionCookieOptions = {
  path: '/',
  sameSite: usesCrossSiteHttpsCookies ? 'none' : 'lax',
  secure: usesCrossSiteHttpsCookies,
} as const;

app.use(
  session({
    store: new pgSession({
      pool: pool,
      tableName: 'session',
    }),
    secret: env.sessionSecret,
    resave: false,
    saveUninitialized: false,
    name: 'cook.sid',
    cookie: {
      ...sessionCookieOptions,
      httpOnly: true,
      maxAge: 7 * 24 * 60 * 60 * 1000,
    },
  })
);

if (isProduction && env.corsOrigins.length === 0) {
  console.warn(
    '[cors] WARNING: CORS_ORIGIN is empty in production. Set CORS_ORIGIN (e.g. https://cooking-lemon.vercel.app) to allow browser requests.'
  );
}

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);
      const normalizedOrigin = origin.replace(/\/+$/, '');
      if (env.corsOrigins.includes(normalizedOrigin)) return callback(null, true);
      if (!isProduction && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(normalizedOrigin)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    credentials: true,
  })
);

const bodyLimit = process.env.JSON_BODY_LIMIT?.trim() || '10mb';
app.use(express.json({ limit: bodyLimit }));
app.use(express.urlencoded({ extended: true, limit: bodyLimit }));

app.get('/api/healthz', (_req, res) => {
  res.json({ ok: true, service: 'cookapp-server' });
});

app.get('/api/readyz', async (_req, res) => {
  try {
    await pool.query('SELECT 1 AS ok');
    res.json({ ok: true, service: 'cookapp-server', db: true });
  } catch {
    res.status(503).json({ ok: false, service: 'cookapp-server', db: false });
  }
});

app.use((req, res, next) => {
  if (req.method === 'GET') {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.set('Expires', '-1');
    res.set('Pragma', 'no-cache');
  }
  next();
});

app.use('/api/auth', authRouter);
app.use('/api/admin', adminRouter);
app.use('/api/blog', blogRouter);
app.use('/api/health', healthRouter);
app.use('/api/recipes', recipesRouter);
app.use('/api/feedback', feedbackRouter);
app.use('/api/marketplace', marketplaceRouter);
app.use('/api/messages', messagesRouter);
app.use('/api/users', usersRouter);

// MoMo Webhooks and Callbacks directly matching MOMO config
import { handleMoMoIpnHandler, handleMoMoCallbackHandler } from './routes/marketplace.js';
app.post('/api/v1/payment/momo/ipn', handleMoMoIpnHandler);
app.get('/payment/momo/callback', handleMoMoCallbackHandler);

app.use(errorHandler);

console.info(
  `[SMTP] config host=${env.smtpHost || '(empty)'} port=${env.smtpPort} secure=${env.smtpSecure}`
);

app.listen(env.port, () => {
  console.log(`cookapp-server listening on http://localhost:${env.port}`);
  
  // Chạy background job kiểm tra đơn hết hạn thanh toán (Auto-release kho) và auto-confirm COD mỗi 2 phút
  void runOrderLifecycleJobs();
  setInterval(() => {
    void runOrderLifecycleJobs();
  }, 2 * 60 * 1000);
});
