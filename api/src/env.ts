import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

function loadDotEnv(): void {
  const root = resolve(__dirname, '..');
  const path = resolve(root, '.env');
  if (!existsSync(path)) return;
  const raw = readFileSync(path, 'utf8');
  for (const line of raw.split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq <= 0) continue;
    const key = t.slice(0, eq).trim();
    let val = t.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = val;
  }
}

loadDotEnv();

function isProduction(): boolean {
  return (process.env.NODE_ENV ?? 'development') === 'production';
}

function getEnvOrDefault(name: string, fallback: string): string {
  const val = process.env[name];
  if (val !== undefined && val.trim() !== '') return val;
  if (isProduction()) {
    throw new Error(`Missing required env var: ${name}`);
  }
  return fallback;
}

const rawDatabaseUrl = (process.env.DATABASE_URL ?? '').trim();
const hasDatabaseUrl = Boolean(rawDatabaseUrl);
const dbHost = (process.env.DB_HOST ?? 'localhost').trim();
const isRemoteHost = dbHost !== 'localhost' && dbHost !== '127.0.0.1' && !dbHost.startsWith('192.168.');

const useSsl =
  (process.env.DB_SSL ?? '').toLowerCase() === 'true' ||
  (process.env.PGSSLMODE ?? '').toLowerCase() === 'require' ||
  (hasDatabaseUrl && !rawDatabaseUrl.includes('localhost') && !rawDatabaseUrl.includes('127.0.0.1')) ||
  isRemoteHost;

export const env = {
  port: Number(process.env.PORT) || 3001,
  nodeEnv: process.env.NODE_ENV ?? 'development',
  db: {
    connectionString: rawDatabaseUrl || undefined,
    ssl: useSsl,
    sslRejectUnauthorized: (process.env.DB_SSL_REJECT_UNAUTHORIZED ?? 'true').toLowerCase() !== 'false',
    host: process.env.DB_HOST ?? 'localhost',
    port: Number(process.env.DB_PORT) || 5432,
    user: process.env.DB_USER ?? 'Cooking',
    password: hasDatabaseUrl
      ? (process.env.DB_PASSWORD ?? '')
      : getEnvOrDefault('DB_PASSWORD', 'change-me-local-db-password'),
    database: process.env.DB_NAME ?? 'CookingDB',
  },
  sessionSecret: getEnvOrDefault('SESSION_SECRET', 'dev-only-change-me'),
  corsOrigins: (process.env.CORS_ORIGIN ?? (isProduction() ? '' : 'http://localhost:5173'))
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean),
  aiApiKey: (process.env.GEMINI_API_KEY ?? '').trim() || (process.env.AI_API_KEY ?? '').trim(),
  geminiModel: (process.env.GEMINI_MODEL ?? 'gemini-3-flash-preview').trim() || 'gemini-3-flash-preview',
  frontendUrl: (process.env.FRONTEND_URL ?? '').trim().replace(/\/+$/, ''),
  googleClientId: process.env.GOOGLE_CLIENT_ID ?? '',

  /** SMTP — để gửi OTP; nếu trống, dev sẽ log OTP ra console */
  smtpHost: process.env.SMTP_HOST ?? '',
  smtpPort: Number(process.env.SMTP_PORT) || 587,
  smtpSecure: (process.env.SMTP_SECURE ?? '').toLowerCase() === 'true',
  smtpRejectUnauthorized: isProduction()
    ? true
    : (process.env.SMTP_REJECT_UNAUTHORIZED ?? 'true').toLowerCase() !== 'false',
  smtpUser: process.env.SMTP_USER ?? '',
  smtpPass: process.env.SMTP_PASS ?? '',
  mailFrom: process.env.MAIL_FROM ?? 'CookingWeb <noreply@localhost>',
  /** Tên hiển thị trong template email OTP */
  mailBrand: process.env.MAIL_BRAND ?? 'CookingWeb',

  /** Brevo (HTTP API) — preferred on cloud where SMTP is blocked */
  brevoApiKey: process.env.BREVO_API_KEY ?? '',
  brevoSenderEmail: process.env.BREVO_SENDER_EMAIL ?? '',
  brevoSenderName: process.env.BREVO_SENDER_NAME ?? '',

  /** Resend (HTTP API) — alternative cloud provider */
  resendApiKey: process.env.RESEND_API_KEY ?? '',
  resendSenderEmail: process.env.RESEND_SENDER_EMAIL ?? '',

  /** Google reCAPTCHA v3 secret. Login checks are enforced after repeated failures. */
  otpEmailMode: (process.env.OTP_EMAIL_MODE ?? 'auto').toLowerCase(),
  testOtpCode: (process.env.NODE_ENV === 'production' ? '' : (process.env.TEST_OTP_CODE ?? '')).trim(),
  recaptchaSecretKey: process.env.RECAPTCHA_SECRET_KEY ?? '',
  recaptchaMinScore: Number(process.env.RECAPTCHA_MIN_SCORE) || 0.5,

  /** Cloud image storage (Cloudinary — optional; falls back to validated compressed Data URI) */
  cloudinary: {
    cloudName: (process.env.CLOUDINARY_CLOUD_NAME ?? '').trim(),
    apiKey: (process.env.CLOUDINARY_API_KEY ?? '').trim(),
    apiSecret: (process.env.CLOUDINARY_API_SECRET ?? '').trim(),
    uploadPreset: (process.env.CLOUDINARY_UPLOAD_PRESET ?? '').trim(),
    folder: (process.env.CLOUDINARY_FOLDER ?? 'cookingboy').trim() || 'cookingboy',
  },

  /** GHN Express API */
  ghn: {
    apiUrl: (process.env.GHN_API_URL ?? 'https://online-gateway.ghn.vn/shiip/public-api').trim().replace(/\/+$/, ''),
    apiToken: (process.env.GHN_API_TOKEN ?? '').trim(),
    shopId: Number(process.env.GHN_SHOP_ID) || 0,
    verifySsl: isProduction() ? true : (process.env.GHN_VERIFY_SSL ?? 'true').toLowerCase() !== 'false',
    senderDistrictId: Number(process.env.GHN_SENDER_DISTRICT_ID) || 1485,
    senderWardCode: String(process.env.GHN_SENDER_WARD_CODE ?? '1A0607').replace(/['"]/g, '').trim(),
    maxCodAmount: Math.max(0, Number(process.env.GHN_MAX_COD_AMOUNT) || 50_000_000),
  },

  /** MoMo All-In-One Payment Gateway (Napas ATM + QR + Visa) */
  momo: {
    partnerCode: (process.env.MOMO_PARTNER_CODE ?? (isProduction() ? '' : 'MOMOBKUN20180529')).trim(),
    accessKey: (process.env.MOMO_ACCESS_KEY ?? (isProduction() ? '' : 'klm05TvNBzhg7h7j')).trim(),
    secretKey: (process.env.MOMO_SECRET_KEY ?? (isProduction() ? '' : 'at67qH6mk8w5Y1nAyMoYKMWACiEi2bsa')).trim(),
    endpoint: (process.env.MOMO_ENDPOINT ?? 'https://test-payment.momo.vn/v2/gateway/api/create').trim(),
    redirectUrl: (
      process.env.MOMO_REDIRECT_URL ??
      (isProduction() ? '' : `http://localhost:${Number(process.env.PORT) || 3001}/payment/momo/callback`)
    ).trim(),
    ipnUrl: (
      process.env.MOMO_IPN_URL ??
      (isProduction() ? '' : `http://localhost:${Number(process.env.PORT) || 3001}/api/v1/payment/momo/ipn`)
    ).trim(),
    requestType: (process.env.MOMO_REQUEST_TYPE ?? 'payWithMethod').trim(),
    verifySsl: isProduction() ? true : (process.env.MOMO_VERIFY_SSL ?? 'true').toLowerCase() !== 'false',
  },
};
