import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { Request } from 'express';
import { z } from 'zod';
import { pool } from '../db/pool.js';
import { env } from '../env.js';
import { sendOtpEmail } from './mailService.js';
import { User, UserStats } from '../types/auth.js';
import { captchaRequiredAfterFailures, recordLoginFailure, clearLoginFailure } from '../lib/loginFailures.js';
import { verifyRecaptchaV3 } from '../lib/recaptchaVerify.js';
import { logAuthLogin } from '../lib/auditLog.js';
import { httpError } from '../lib/httpError.js';
import { processImageBase64 } from '../lib/processImage.js';

const OTP_EXPIRY_MS = 5 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const OTP_MAX_SENDS_PER_PENDING = 5;
const OTP_MIN_RESEND_MS = 60 * 1000;
const BCRYPT_COST = 12;

const emailSchema = z.string().trim().toLowerCase().email().max(150);
const recaptchaTokenSchema = z.string().trim().max(4096).optional().default('');

const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(128),
  recaptchaToken: recaptchaTokenSchema,
});

const registerRequestSchema = z.object({
  full_name: z.string().trim().min(3).max(120),
  email: emailSchema,
  password: z.string().min(8).max(128),
  recaptchaToken: recaptchaTokenSchema,
});

const otpVerifySchema = z.object({
  email: emailSchema,
  otp: z.string().trim().regex(/^\d{6}$/),
});

const forgotPasswordSchema = z.object({
  email: emailSchema,
  recaptchaToken: recaptchaTokenSchema,
});

const resetPasswordSchema = z.object({
  email: emailSchema,
  otp: z.string().trim().regex(/^\d{6}$/),
  new_password: z.string().min(8).max(128),
});

const updateProfileSchema = z.object({
  full_name: z.string().trim().min(3, { message: 'Họ tên phải tối thiểu 3 ký tự' }).max(120),
  bio: z.string().trim().max(2000).optional().default(''),
});

const emailChangeRequestSchema = z.object({
  email: emailSchema,
});

const emailChangeVerifySchema = z.object({
  otp: z.string().trim().regex(/^\d{6}$/),
});

const changePasswordSchema = z.object({
  current_password: z.string().min(1).max(128),
  new_password: z.string().min(8).max(128),
});

type PendingRegistrationRow = {
  email: string;
  full_name: string;
  password_hash: string;
  otp_hash: string;
  expires_at: Date;
  attempt_count: number;
  resend_count: number;
  updated_at: Date;
};

type PasswordResetRow = {
  id: number;
  reset_token: string | null;
  reset_token_expiry: Date | null;
  reset_token_attempts: number;
};

function parsePayload<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw httpError(422, parsed.error.issues[0]?.message ?? 'Dữ liệu yêu cầu không hợp lệ.', {
      details: parsed.error.flatten(),
    });
  }
  return parsed.data;
}

function generateOtp(): string {
  return String(randomInt(100000, 1000000));
}

function hashOtp(email: string, otp: string): string {
  return `hmac:${createHmac('sha256', env.sessionSecret).update(`${email}:${otp}`).digest('hex')}`;
}

async function verifyOtpHash(email: string, otp: string, storedHash: string): Promise<boolean> {
  if (env.nodeEnv !== 'production' && /^\d{6}$/.test(env.testOtpCode) && otp === env.testOtpCode) {
    return true;
  }
  if (storedHash.startsWith('hmac:')) {
    const expected = Buffer.from(hashOtp(email, otp));
    const actual = Buffer.from(storedHash);
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }
  return bcrypt.compare(otp, storedHash);
}

function remoteIp(req: Request): string {
  return String(req.ip || req.socket.remoteAddress || '');
}

async function verifyRecaptchaIfConfigured(
  req: Request,
  token: string,
  action: string,
  message = 'Xác minh reCAPTCHA thất bại.'
): Promise<void> {
  if (process.env.NODE_ENV === 'test') return;
  if (!env.recaptchaSecretKey) return;
  if (!token || !token.trim()) {
    throw httpError(400, message, { captchaRequired: true });
  }
  const ok = await verifyRecaptchaV3(env.recaptchaSecretKey, token, action, env.recaptchaMinScore, remoteIp(req));
  if (!ok) {
    throw httpError(400, message, { captchaRequired: true });
  }
}

// Lấy thông tin người dùng hiện tại và các thống kê liên quan (số công thức nấu ăn, bài viết blog, tổng lượt xem công thức)
export async function getCurrentUser(userId: number): Promise<{ authenticated: boolean; user?: User; stats?: UserStats }> {
  const r = await pool.query<User>(
    'SELECT id, full_name, email, avatar_url, bio, created_at, updated_at FROM users WHERE id = $1 LIMIT 1',
    [userId]
  );
  const user = r.rows[0];
  if (!user) return { authenticated: false };

  const s = await pool.query<{
    recipe_count: number;
    post_count: number;
    recipe_views_sum: string | number;
  }>(
    `SELECT
       (SELECT COUNT(*)::int FROM recipes WHERE author_id = $1) AS recipe_count,
       (SELECT COUNT(*)::int FROM blog_posts WHERE author_id = $1) AS post_count,
       (SELECT COALESCE(SUM(views), 0)::bigint FROM recipes WHERE author_id = $1) AS recipe_views_sum`,
    [userId]
  );
  const st = s.rows[0];

  return {
    authenticated: true,
    user,
    stats: {
      recipe_count: Number(st.recipe_count),
      post_count: Number(st.post_count),
      recipe_views_sum: Number(st.recipe_views_sum),
    },
  };
}

// Xác thực đăng nhập người dùng bằng Email và Mật khẩu (dùng bcrypt), hỗ trợ kiểm tra chống brute-force/spam bằng reCAPTCHA v3
export async function login(req: Request) {
  const payload = parsePayload(loginSchema, req.body);

  if (env.recaptchaSecretKey) {
    await verifyRecaptchaIfConfigured(req, payload.recaptchaToken, 'login', 'Vui lòng hoàn thành xác minh reCAPTCHA.');
  }

  const r = await pool.query<{
    id: number;
    full_name: string;
    email: string;
    password_hash: string | null;
    avatar_url: string | null;
    bio: string | null;
  }>(
    'SELECT id, full_name, email, password_hash, avatar_url, bio FROM users WHERE email = $1 LIMIT 1',
    [payload.email]
  );
  const row = r.rows[0];
  if (!row) {
    recordLoginFailure('user', req);
    logAuthLogin('user', { success: false, email: payload.email, req });
    const captchaNow = Boolean(env.recaptchaSecretKey && captchaRequiredAfterFailures('user', req));
    throw httpError(401, 'Email hoặc mật khẩu không đúng.', { captchaRequired: captchaNow });
  }

  if (!row.password_hash) {
    throw httpError(
      400,
      'Tài khoản này được đăng ký bằng Google và chưa đặt mật khẩu. Vui lòng đăng nhập bằng Google hoặc dùng tính năng Quên mật khẩu để tạo mật khẩu mới.'
    );
  }

  if (!(await bcrypt.compare(payload.password, row.password_hash))) {
    recordLoginFailure('user', req);
    logAuthLogin('user', { success: false, email: payload.email, req });
    const captchaNow = Boolean(env.recaptchaSecretKey && captchaRequiredAfterFailures('user', req));
    throw httpError(401, 'Email hoặc mật khẩu không đúng.', { captchaRequired: captchaNow });
  }

  clearLoginFailure('user', req);
  const userId = Number(row.id);
  const userJson = {
    id: row.id,
    full_name: row.full_name,
    email: row.email,
    avatar_url: row.avatar_url,
    bio: row.bio,
  };

  return { userId, user: userJson };
}

interface GoogleTokenInfo {
  iss?: string;
  sub?: string;
  azp?: string;
  aud?: string;
  email?: string;
  email_verified?: string | boolean;
  name?: string;
  picture?: string;
  given_name?: string;
  family_name?: string;
  exp?: string;
  error_description?: string;
}

// Đăng nhập / Đăng ký 1 chạm bằng Google Identity Services (OAuth ID Token)
export async function loginWithGoogle(
  req: Request
): Promise<{ userId: number; user: Omit<User, 'password_hash'>; isNewUser: boolean }> {
  // Tự động đảm bảo cột google_id và password_hash nullable trên database (phòng trường hợp DB remote chưa chạy migration)
  try {
    await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS google_id VARCHAR(100) UNIQUE`);
    await pool.query(`ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL`);
  } catch (dbErr) {
    console.warn('[GoogleAuth] Lỗi kiểm tra cột google_id:', dbErr);
  }

  const accessToken = String(req.body?.access_token || '').trim();
  const credential = String(req.body?.credential || req.body?.id_token || '').trim();

  if (!accessToken && !credential) {
    throw httpError(400, 'Thiếu thông tin xác thực từ Google.');
  }

  let email: string;
  let fullName: string;
  let avatarUrl: string | null = null;
  let googleId: string | null = null;

  if (accessToken) {
    // 1. Xác thực audience/client_id của access_token qua Google tokeninfo endpoint
    if (env.googleClientId) {
      let tokenInfo: GoogleTokenInfo;
      try {
        const tiResp = await fetch(
          `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(accessToken)}`,
          { method: 'GET', signal: AbortSignal.timeout(10_000) }
        );
        if (!tiResp.ok) {
          throw httpError(401, 'Mã truy cập Google không hợp lệ hoặc đã hết hạn.');
        }
        tokenInfo = (await tiResp.json()) as GoogleTokenInfo;
      } catch (err: any) {
        if (err.status) throw err;
        throw httpError(503, 'Không thể kết nối đến máy chủ xác thực của Google.');
      }

      const tokenAudience = tokenInfo.aud || tokenInfo.azp || '';
      if (!tokenAudience || tokenAudience !== env.googleClientId) {
        console.warn(`[GoogleAuth] Access token audience mismatch. Expected: ${env.googleClientId}, Got: ${tokenAudience}`);
        throw httpError(401, 'Mã truy cập Google không thuộc về ứng dụng này.');
      }
    }

    // 2. Lấy thông tin user từ Google Userinfo endpoint
    const userinfoUrl = 'https://www.googleapis.com/oauth2/v3/userinfo';
    let info: {
      sub?: string;
      name?: string;
      picture?: string;
      email?: string;
      email_verified?: boolean | string;
    };
    try {
      const resp = await fetch(userinfoUrl, {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!resp.ok) {
        throw httpError(401, 'Mã truy cập Google không hợp lệ hoặc đã hết hạn.');
      }
      info = (await resp.json()) as typeof info;
    } catch (err: any) {
      if (err.status) throw err;
      throw httpError(503, 'Không thể kết nối đến máy chủ xác thực của Google.');
    }

    email = String(info.email || '').trim().toLowerCase();
    const isVerified = info.email_verified === true || String(info.email_verified).toLowerCase() === 'true';
    if (!email || !isVerified) {
      throw httpError(400, 'Tài khoản Google chưa được xác thực email.');
    }
    googleId = info.sub || null;
    fullName = info.name?.trim() || email.split('@')[0] || 'Người dùng Google';
    avatarUrl = info.picture || null;
  } else {
    // Gọi Google API tokeninfo để giải mã và xác thực token JWT an toàn
    const tokenInfoUrl = `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`;
    let info: GoogleTokenInfo;
    try {
      const resp = await fetch(tokenInfoUrl, { method: 'GET', signal: AbortSignal.timeout(10_000) });
      if (!resp.ok) {
        const errText = await resp.text();
        console.warn('[GoogleAuth] Xác thực token thất bại từ Google:', errText);
        throw httpError(401, 'Mã xác thực Google không hợp lệ hoặc đã hết hạn.');
      }
      info = (await resp.json()) as GoogleTokenInfo;
    } catch (err: any) {
      if (err.status) throw err;
      console.error('[GoogleAuth] Lỗi kết nối tới máy chủ Google:', err);
      throw httpError(503, 'Không thể kết nối đến máy chủ xác thực của Google.');
    }

    email = String(info.email || '').trim().toLowerCase();
    const isVerified = info.email_verified === true || String(info.email_verified).toLowerCase() === 'true';
    if (!email || !isVerified) {
      throw httpError(400, 'Email Google chưa được xác thực.');
    }

    if (env.googleClientId && info.aud !== env.googleClientId) {
      console.warn(`[GoogleAuth] Audience không khớp. Mong đợi: ${env.googleClientId}, Nhận được: ${info.aud}`);
      throw httpError(401, 'Mã xác thực Google không thuộc về ứng dụng này.');
    }

    googleId = info.sub || null;
    fullName = info.name?.trim() || email.split('@')[0] || 'Người dùng Google';
    avatarUrl = info.picture || null;
  }


  // Kiểm tra xem email đã tồn tại trong bảng users chưa
  const existingRes = await pool.query<User & { google_id?: string }>(
    'SELECT id, full_name, email, avatar_url, bio, google_id, created_at, updated_at FROM users WHERE email = $1 LIMIT 1',
    [email]
  );

  let userId: number;
  let user: Omit<User, 'password_hash'>;
  let isNewUser = false;

  if (existingRes.rows.length > 0) {
    const existing = existingRes.rows[0];
    userId = existing.id;

    // Nếu tài khoản cũ chưa từng có google_id thì đây là lần đầu liên kết Google
    if (!existing.google_id) {
      isNewUser = true;
    }

    // Cập nhật google_id hoặc avatar_url nếu chưa có
    const updates: string[] = [];
    const params: (string | number)[] = [];
    let pIdx = 1;

    if (!existing.google_id && googleId) {
      updates.push(`google_id = $${pIdx++}`);
      params.push(googleId);
    }
    if (!existing.avatar_url && avatarUrl) {
      updates.push(`avatar_url = $${pIdx++}`);
      params.push(avatarUrl);
    }

    if (updates.length > 0) {
      params.push(userId);
      await pool.query(
        `UPDATE users SET ${updates.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = $${pIdx}`,
        params
      );
    }

    user = {
      id: existing.id,
      full_name: existing.full_name,
      email: existing.email,
      avatar_url: existing.avatar_url || avatarUrl,
      bio: existing.bio,
      created_at: existing.created_at,
      updated_at: existing.updated_at,
    };
  } else {
    // Người dùng mới: Tạo trực tiếp không cần OTP vì Google đã chứng thực email
    isNewUser = true;
    const randomPassword = randomBytes(24).toString('hex');
    const passHash = await bcrypt.hash(randomPassword, BCRYPT_COST);

    const insertRes = await pool.query<User>(
      `INSERT INTO users (full_name, email, password_hash, avatar_url, google_id)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, full_name, email, avatar_url, bio, created_at, updated_at`,
      [fullName, email, passHash, avatarUrl, googleId]
    );
    const newUser = insertRes.rows[0];
    userId = newUser.id;
    user = {
      id: newUser.id,
      full_name: newUser.full_name,
      email: newUser.email,
      avatar_url: newUser.avatar_url,
      bio: newUser.bio,
      created_at: newUser.created_at,
      updated_at: newUser.updated_at,
    };
  }

  logAuthLogin('user', { success: true, email, req, subjectId: userId });
  return { userId, user, isNewUser };
}

// Cập nhật tên hiển thị người dùng (dùng sau khi đăng nhập Google)
export async function setGoogleUserName(userId: number, fullName: string) {
  const trimmed = fullName.trim();
  if (!trimmed || trimmed.length < 2) {
    throw httpError(400, 'Tên người dùng phải từ 2 ký tự trở lên.');
  }
  if (trimmed.length > 255) {
    throw httpError(400, 'Tên người dùng không được vượt quá 255 ký tự.');
  }
  const result = await pool.query<Pick<User, 'id' | 'full_name' | 'email' | 'avatar_url' | 'bio'>>(
    'UPDATE users SET full_name = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 RETURNING id, full_name, email, avatar_url, bio',
    [trimmed, userId]
  );
  if (result.rows.length === 0) {
    throw httpError(404, 'Không tìm thấy người dùng.');
  }
  return { success: true, message: 'Cập nhật tên thành công.', user: result.rows[0] };
}


// Đăng ký trực tiếp 1 bước không cần chờ email OTP
export async function registerDirect(req: Request): Promise<{ userId: number; user: Omit<User, 'password_hash'> }> {
  const payload = parsePayload(registerRequestSchema, req.body);
  await verifyRecaptchaIfConfigured(req, payload.recaptchaToken, 'register');

  const existing = await pool.query<{ id: number }>('SELECT id FROM users WHERE email = $1 LIMIT 1', [payload.email]);
  if (existing.rows.length > 0) {
    throw httpError(409, 'Email này đã được đăng ký.');
  }

  const passHash = await bcrypt.hash(payload.password, BCRYPT_COST);
  const res = await pool.query<User>(
    `INSERT INTO users (full_name, email, password_hash)
     VALUES ($1, $2, $3)
     RETURNING id, full_name, email, avatar_url, bio, created_at, updated_at`,
    [payload.full_name, payload.email, passHash]
  );
  const newUser = res.rows[0];
  const userId = newUser.id;

  // Dọn dẹp pending_registrations nếu có
  await pool.query('DELETE FROM pending_registrations WHERE email = $1', [payload.email]).catch(() => {});

  logAuthLogin('user', { success: true, email: payload.email, req, subjectId: userId });
  return {
    userId,
    user: {
      id: newUser.id,
      full_name: newUser.full_name,
      email: newUser.email,
      avatar_url: newUser.avatar_url,
      bio: newUser.bio,
      created_at: newUser.created_at,
      updated_at: newUser.updated_at,
    },
  };
}

// Gửi mã OTP đăng ký tài khoản mới về email và lưu tạm thông tin đăng ký của người dùng vào bảng pending_registrations
export async function requestRegisterOtp(req: Request) {
  const payload = parsePayload(registerRequestSchema, req.body);
  await verifyRecaptchaIfConfigured(req, payload.recaptchaToken, 'register');

  const existing = await pool.query<{ id: number }>('SELECT id FROM users WHERE email = $1 LIMIT 1', [payload.email]);
  if (existing.rows.length > 0) throw httpError(409, 'Email này đã được đăng ký.');

  const pending = await pool.query<Pick<PendingRegistrationRow, 'expires_at' | 'resend_count' | 'updated_at'>>(
    'SELECT expires_at, resend_count, updated_at FROM pending_registrations WHERE email = $1 LIMIT 1',
    [payload.email]
  );
  const activePending = pending.rows[0];
  let resendCount = 1;
  if (activePending && activePending.expires_at > new Date()) {
    const elapsedMs = Date.now() - activePending.updated_at.getTime();
    if (elapsedMs < OTP_MIN_RESEND_MS) {
      throw httpError(429, 'Vui lòng chờ khoảng 1 phút trước khi gửi lại mã OTP.');
    }
    if (activePending.resend_count >= OTP_MAX_SENDS_PER_PENDING) {
      throw httpError(429, 'Bạn đã yêu cầu quá nhiều mã OTP. Vui lòng thử lại sau.');
    }
    resendCount = activePending.resend_count + 1;
  }

  const otp = generateOtp();
  const otpHash = hashOtp(payload.email, otp);
  const exp = new Date(Date.now() + OTP_EXPIRY_MS);
  const [sent, passHash] = await Promise.all([
    sendOtpEmail(payload.email, otp, 'register'),
    bcrypt.hash(payload.password, BCRYPT_COST),
  ]);
  if (!sent) throw httpError(503, 'Không gửi được email OTP. Vui lòng kiểm tra cấu hình SMTP hoặc thử lại sau.');

  await pool.query(
    `INSERT INTO pending_registrations (email, full_name, password_hash, otp_hash, expires_at, attempt_count, resend_count)
     VALUES ($1, $2, $3, $4, $5, 0, $6)
     ON CONFLICT (email) DO UPDATE SET
       full_name = EXCLUDED.full_name,
       password_hash = EXCLUDED.password_hash,
       otp_hash = EXCLUDED.otp_hash,
       expires_at = EXCLUDED.expires_at,
       attempt_count = 0,
       resend_count = EXCLUDED.resend_count,
       updated_at = CURRENT_TIMESTAMP`,
    [payload.email, payload.full_name, passHash, otpHash, exp, resendCount]
  );

  return { success: true, message: 'Mã OTP đã được gửi tới email của bạn.' };
}

// Xác thực mã OTP đăng ký, nếu khớp sẽ chính thức tạo tài khoản mới trong bảng users và xóa bản ghi ở bảng chờ
export async function verifyRegisterOtp(body: unknown) {
  const payload = parsePayload(otpVerifySchema, body);
  const client = await pool.connect();
  let txClosed = false;

  try {
    await client.query('BEGIN');
    const r = await client.query<PendingRegistrationRow>(
      'SELECT email, full_name, password_hash, otp_hash, expires_at, attempt_count, resend_count, updated_at FROM pending_registrations WHERE email = $1 FOR UPDATE',
      [payload.email]
    );
    const row = r.rows[0];

    if (!row) throw httpError(400, 'Không tìm thấy yêu cầu đăng ký cho email này.');

    if (row.expires_at < new Date()) {
      await client.query('DELETE FROM pending_registrations WHERE email = $1', [payload.email]);
      await client.query('COMMIT');
      txClosed = true;
      throw httpError(400, 'Mã OTP đã hết hạn. Vui lòng đăng ký lại.');
    }

    if (row.attempt_count >= OTP_MAX_ATTEMPTS) {
      await client.query('DELETE FROM pending_registrations WHERE email = $1', [payload.email]);
      await client.query('COMMIT');
      txClosed = true;
      throw httpError(429, 'Nhập sai OTP quá nhiều lần. Vui lòng yêu cầu mã mới.');
    }

    const otpOk = await verifyOtpHash(payload.email, payload.otp, row.otp_hash);
    if (!otpOk) {
      const nextAttempts = row.attempt_count + 1;
      if (nextAttempts >= OTP_MAX_ATTEMPTS) {
        await client.query('DELETE FROM pending_registrations WHERE email = $1', [payload.email]);
        await client.query('COMMIT');
        txClosed = true;
        throw httpError(429, 'Nhập sai OTP quá nhiều lần. Vui lòng yêu cầu mã mới.');
      }
      await client.query('UPDATE pending_registrations SET attempt_count = $1, updated_at = CURRENT_TIMESTAMP WHERE email = $2', [
        nextAttempts,
        payload.email,
      ]);
      await client.query('COMMIT');
      txClosed = true;
      throw httpError(401, `Mã OTP không chính xác. Bạn còn lại ${OTP_MAX_ATTEMPTS - nextAttempts} lần thử.`);
    }

    await client.query('DELETE FROM pending_registrations WHERE email = $1', [payload.email]);

    const ins = await client.query<{ id: number }>(
      'INSERT INTO users (full_name, email, password_hash) VALUES ($1, $2, $3) RETURNING id',
      [row.full_name, payload.email, row.password_hash]
    );
    await client.query('COMMIT');
    txClosed = true;

    const insertId = Number(ins.rows[0]?.id);
    return {
      userId: insertId,
      user: {
        id: insertId,
        full_name: row.full_name,
        email: payload.email,
        avatar_url: null,
        bio: null,
      },
    };
  } catch (err) {
    if (!txClosed) {
      await client.query('ROLLBACK');
    }
    throw err;
  } finally {
    client.release();
  }
}

// Xử lý yêu cầu quên mật khẩu: Tạo mã OTP, lưu băm OTP vào bảng users và gửi email hướng dẫn đặt lại mật khẩu
export async function forgotPassword(req: Request) {
  const payload = parsePayload(forgotPasswordSchema, req.body);
  await verifyRecaptchaIfConfigured(req, payload.recaptchaToken, 'forgot_password');

  const u = await pool.query<{ id: number }>('SELECT id FROM users WHERE email = $1 LIMIT 1', [payload.email]);
  if (u.rows.length === 0) {
    return { success: true, message: 'Nếu email tồn tại, mã OTP đã được gửi.' };
  }

  const otp = generateOtp();
  const otpHash = await bcrypt.hash(otp, BCRYPT_COST);
  const exp = new Date(Date.now() + OTP_EXPIRY_MS);
  await pool.query(
    'UPDATE users SET reset_token = $1, reset_token_expiry = $2, reset_token_attempts = 0 WHERE email = $3',
    [otpHash, exp, payload.email]
  );

  const sent = await sendOtpEmail(payload.email, otp, 'reset');
  if (!sent) throw httpError(503, 'Không thể gửi email chứa mã OTP.');

  return { success: true, message: 'Nếu email tồn tại, mã OTP đã được gửi.' };
}

// Xác thực mã OTP reset mật khẩu và tiến hành cập nhật mật khẩu mới của người dùng (dùng transaction + FOR UPDATE)
export async function resetPassword(body: unknown) {
  const payload = parsePayload(resetPasswordSchema, body);
  const client = await pool.connect();
  let txClosed = false;

  try {
    await client.query('BEGIN');
    const r = await client.query<PasswordResetRow>(
      'SELECT id, reset_token, reset_token_expiry, reset_token_attempts FROM users WHERE email = $1 FOR UPDATE',
      [payload.email]
    );
    const row = r.rows[0];

    if (!row?.reset_token || !row.reset_token_expiry) {
      throw httpError(400, 'Không có yêu cầu đặt lại mật khẩu nào đang hoạt động.');
    }

    if (row.reset_token_expiry < new Date()) {
      await client.query(
        'UPDATE users SET reset_token = NULL, reset_token_expiry = NULL, reset_token_attempts = 0 WHERE id = $1',
        [row.id]
      );
      await client.query('COMMIT');
      txClosed = true;
      throw httpError(400, 'Mã OTP đã hết hạn. Vui lòng yêu cầu mã mới.');
    }

    if (row.reset_token_attempts >= OTP_MAX_ATTEMPTS) {
      await client.query(
        'UPDATE users SET reset_token = NULL, reset_token_expiry = NULL, reset_token_attempts = 0 WHERE id = $1',
        [row.id]
      );
      await client.query('COMMIT');
      txClosed = true;
      throw httpError(429, 'Nhập sai OTP quá nhiều lần. Vui lòng yêu cầu mã mới.');
    }

    const otpOk = await bcrypt.compare(payload.otp, row.reset_token);
    if (!otpOk) {
      const nextAttempts = row.reset_token_attempts + 1;
      if (nextAttempts >= OTP_MAX_ATTEMPTS) {
        await client.query(
          'UPDATE users SET reset_token = NULL, reset_token_expiry = NULL, reset_token_attempts = 0 WHERE id = $1',
          [row.id]
        );
        await client.query('COMMIT');
        txClosed = true;
        throw httpError(429, 'Nhập sai OTP quá nhiều lần. Vui lòng yêu cầu mã mới.');
      }
      await client.query('UPDATE users SET reset_token_attempts = $1 WHERE id = $2', [nextAttempts, row.id]);
      await client.query('COMMIT');
      txClosed = true;
      throw httpError(401, `Mã OTP không chính xác. Bạn còn lại ${OTP_MAX_ATTEMPTS - nextAttempts} lần thử.`);
    }

    const hash = await bcrypt.hash(payload.new_password, BCRYPT_COST);
    await client.query(
      'UPDATE users SET password_hash = $1, reset_token = NULL, reset_token_expiry = NULL, reset_token_attempts = 0, updated_at = CURRENT_TIMESTAMP WHERE id = $2',
      [hash, row.id]
    );
    await client.query('COMMIT');
    txClosed = true;

    return { success: true, message: 'Đặt lại mật khẩu thành công. Bạn có thể đăng nhập ngay.' };
  } catch (err) {
    if (!txClosed) {
      await client.query('ROLLBACK');
    }
    throw err;
  } finally {
    client.release();
  }
}

// Cập nhật các thông tin cơ bản trong hồ sơ cá nhân (họ tên, tiểu sử bio) của người dùng
export async function updateProfile(userId: number, body: unknown) {
  const payload = parsePayload(updateProfileSchema, body);
  const bio = payload.bio.trim() || null;

  const r = await pool.query<Pick<User, 'id' | 'full_name' | 'email' | 'avatar_url' | 'bio'>>(
    'UPDATE users SET full_name = $1, bio = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $3 RETURNING id, full_name, email, avatar_url, bio',
    [payload.full_name, bio, userId]
  );
  if (r.rows.length === 0) throw httpError(404, 'Không tìm thấy người dùng.');
  return { success: true, message: 'Cập nhật hồ sơ thành công.', user: r.rows[0] };
}

// Yêu cầu thay đổi email: Gửi mã OTP xác thực tới địa chỉ email mới và cập nhật email chờ duyệt (pending_email)
export async function requestEmailChangeOtp(userId: number, body: unknown) {
  const payload = parsePayload(emailChangeRequestSchema, body);
  const newEmail = payload.email.trim().toLowerCase();

  const current = await pool.query<{ email: string }>('SELECT email FROM users WHERE id = $1', [userId]);
  const row = current.rows[0];
  if (!row) throw httpError(404, 'Không tìm thấy người dùng.');
  if (row.email.toLowerCase() === newEmail) {
    throw httpError(400, 'Email mới trùng với email hiện tại.');
  }

  const existing = await pool.query<{ id: number }>('SELECT id FROM users WHERE email = $1 LIMIT 1', [newEmail]);
  if (existing.rows.length > 0) throw httpError(409, 'Email đã được sử dụng.');

  const otp = generateOtp();
  const otpHash = hashOtp(newEmail, otp);
  const exp = new Date(Date.now() + OTP_EXPIRY_MS);
  await pool.query(
    'UPDATE users SET pending_email = $1, email_otp = $2, email_otp_expiry = $3, email_otp_attempts = 0, updated_at = CURRENT_TIMESTAMP WHERE id = $4',
    [newEmail, otpHash, exp, userId]
  );

  const sent = await sendOtpEmail(newEmail, otp, 'email_change');
  if (!sent) {
    await pool.query(
      'UPDATE users SET pending_email = NULL, email_otp = NULL, email_otp_expiry = NULL, email_otp_attempts = 0 WHERE id = $1',
      [userId]
    );
    throw httpError(503, 'Không gửi được email OTP.');
  }

  return { success: true, message: 'Mã OTP đã được gửi tới email mới.' };
}

// Xác thực mã OTP đổi email (dùng transaction + FOR UPDATE + giới hạn 5 lần nhập sai)
export async function verifyEmailChangeOtp(userId: number, body: unknown) {
  const payload = parsePayload(emailChangeVerifySchema, body);
  const otp = payload.otp.trim();
  const client = await pool.connect();
  let txClosed = false;

  try {
    await client.query('BEGIN');
    const r = await client.query<{
      email: string;
      pending_email: string | null;
      email_otp: string | null;
      email_otp_expiry: Date | null;
      email_otp_attempts: number;
    }>(
      'SELECT email, pending_email, email_otp, email_otp_expiry, COALESCE(email_otp_attempts, 0) AS email_otp_attempts FROM users WHERE id = $1 FOR UPDATE',
      [userId]
    );
    const row = r.rows[0];
    if (!row) throw httpError(404, 'Không tìm thấy người dùng.');
    if (!row.pending_email || !row.email_otp || !row.email_otp_expiry) {
      throw httpError(400, 'Không có yêu cầu đổi email nào.');
    }

    if (row.email_otp_expiry < new Date()) {
      await client.query(
        'UPDATE users SET pending_email = NULL, email_otp = NULL, email_otp_expiry = NULL, email_otp_attempts = 0 WHERE id = $1',
        [userId]
      );
      await client.query('COMMIT');
      txClosed = true;
      throw httpError(400, 'OTP đã hết hạn. Vui lòng gửi lại mã.');
    }

    if (row.email_otp_attempts >= OTP_MAX_ATTEMPTS) {
      await client.query(
        'UPDATE users SET pending_email = NULL, email_otp = NULL, email_otp_expiry = NULL, email_otp_attempts = 0 WHERE id = $1',
        [userId]
      );
      await client.query('COMMIT');
      txClosed = true;
      throw httpError(429, 'Nhập sai OTP quá nhiều lần. Vui lòng yêu cầu mã mới.');
    }

    const otpOk = await verifyOtpHash(row.pending_email, otp, row.email_otp);
    if (!otpOk) {
      const nextAttempts = row.email_otp_attempts + 1;
      if (nextAttempts >= OTP_MAX_ATTEMPTS) {
        await client.query(
          'UPDATE users SET pending_email = NULL, email_otp = NULL, email_otp_expiry = NULL, email_otp_attempts = 0 WHERE id = $1',
          [userId]
        );
        await client.query('COMMIT');
        txClosed = true;
        throw httpError(429, 'Nhập sai OTP quá nhiều lần. Vui lòng yêu cầu mã mới.');
      }
      await client.query('UPDATE users SET email_otp_attempts = $1 WHERE id = $2', [nextAttempts, userId]);
      await client.query('COMMIT');
      txClosed = true;
      throw httpError(401, `OTP không đúng. Bạn còn lại ${OTP_MAX_ATTEMPTS - nextAttempts} lần thử.`);
    }

    const existing = await client.query<{ id: number }>(
      'SELECT id FROM users WHERE email = $1 LIMIT 1',
      [row.pending_email]
    );
    if (existing.rows.length > 0 && existing.rows[0].id !== userId) {
      throw httpError(409, 'Email đã được sử dụng.');
    }

    const updated = await client.query<Pick<User, 'id' | 'full_name' | 'email' | 'avatar_url' | 'bio'>>(
      'UPDATE users SET email = $1, pending_email = NULL, email_otp = NULL, email_otp_expiry = NULL, email_otp_attempts = 0, updated_at = CURRENT_TIMESTAMP WHERE id = $2 RETURNING id, full_name, email, avatar_url, bio',
      [row.pending_email, userId]
    );
    await client.query('COMMIT');
    txClosed = true;

    const user = updated.rows[0];
    if (!user) throw httpError(404, 'Không tìm thấy người dùng.');

    return { success: true, message: 'Đổi email thành công.', user };
  } catch (err) {
    if (!txClosed) {
      await client.query('ROLLBACK');
    }
    throw err;
  } finally {
    client.release();
  }
}

// Thay đổi mật khẩu khi người dùng đang đăng nhập (yêu cầu xác thực mật khẩu hiện tại trước khi đổi)
export async function changePassword(userId: number, body: unknown) {
  const payload = parsePayload(changePasswordSchema, body);

  const r = await pool.query<{ password_hash: string | null }>('SELECT password_hash FROM users WHERE id = $1', [userId]);
  if (r.rows.length === 0) throw httpError(404, 'Không tìm thấy người dùng.');
  const row = r.rows[0];

  if (!row.password_hash) {
    throw httpError(
      400,
      'Tài khoản đăng nhập bằng Google chưa có mật khẩu. Vui lòng sử dụng chức năng Quên mật khẩu để tạo mật khẩu mới.'
    );
  }

  const currentMatch = await bcrypt.compare(payload.current_password, row.password_hash);
  if (!currentMatch) throw httpError(401, 'Mật khẩu hiện tại không chính xác.');

  const newHash = await bcrypt.hash(payload.new_password, BCRYPT_COST);
  await pool.query('UPDATE users SET password_hash = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2', [newHash, userId]);

  return { success: true, message: 'Đổi mật khẩu thành công.' };
}

// Cập nhật ảnh đại diện mới của người dùng (xử lý base64 ảnh và cập nhật đường dẫn vào cơ sở dữ liệu)
export async function updateAvatar(userId: number, body: unknown) {
  const payload = parsePayload(
    z.object({
      avatar_data: z.string().trim(),
    }),
    body
  );

  const avatarUrl = await processImageBase64(payload.avatar_data, { folder: 'avatars' });
  if (!avatarUrl) throw httpError(400, 'Không thể xử lý ảnh đại diện.');

  const r = await pool.query<Pick<User, 'id' | 'full_name' | 'email' | 'avatar_url' | 'bio'>>(
    'UPDATE users SET avatar_url = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 RETURNING id, full_name, email, avatar_url, bio',
    [avatarUrl, userId]
  );
  if (r.rows.length === 0) throw httpError(404, 'Không tìm thấy người dùng.');

  return { success: true, message: 'Cập nhật ảnh đại diện thành công.', user: r.rows[0] };
}

