import type { Pool } from 'pg';
import { hashPlainPasswordForAdminStorage } from '../../lib/adminPassword.js';

export type AdminSeedInput = {
  email: string;
  password: string;
  fullName: string;
  phone?: string | null;
};

export async function ensureAdminIfMissing(pool: Pool, input: AdminSeedInput): Promise<boolean> {
  const email = input.email.trim().toLowerCase();
  if (!email.includes('@')) throw new Error('ADMIN_EMAIL must be a valid email.');
  if (input.password.length < 8) {
    throw new Error('ADMIN_PASSWORD must be at least 8 characters.');
  }

  const existing = await pool.query(
    'SELECT "MaAD" FROM quantrivien WHERE LOWER("Email") = LOWER($1) LIMIT 1',
    [email],
  );
  if ((existing.rowCount ?? 0) > 0) {
    return false;
  }

  const hash = await hashPlainPasswordForAdminStorage(input.password);
  const res = await pool.query(
    `INSERT INTO quantrivien ("HoTen", "SDT", "Email", "MatKhau")
     VALUES ($1, $2, $3, $4)
     ON CONFLICT ("Email") DO NOTHING`,
    [input.fullName, input.phone ?? null, email, hash],
  );
  return (res.rowCount ?? 0) > 0;
}

export async function upsertAdmin(pool: Pool, input: AdminSeedInput): Promise<void> {
  const email = input.email.trim().toLowerCase();
  if (!email.includes('@')) throw new Error('ADMIN_EMAIL must be a valid email.');
  if (input.password.length < 8) {
    throw new Error('ADMIN_PASSWORD must be at least 8 characters.');
  }

  const hash = await hashPlainPasswordForAdminStorage(input.password);
  await pool.query(
    `INSERT INTO quantrivien ("HoTen", "SDT", "Email", "MatKhau")
     VALUES ($1, $2, $3, $4)
     ON CONFLICT ("Email") DO UPDATE SET
       "HoTen" = EXCLUDED."HoTen",
       "SDT" = EXCLUDED."SDT",
       "MatKhau" = EXCLUDED."MatKhau"`,
    [input.fullName, input.phone ?? null, email, hash],
  );
}
