-- Harden email change OTP storage: widen email_otp for HMAC hash and track failed attempts
ALTER TABLE IF EXISTS users ALTER COLUMN email_otp TYPE VARCHAR(255);
ALTER TABLE IF EXISTS users ADD COLUMN IF NOT EXISTS email_otp_attempts INT NOT NULL DEFAULT 0;
