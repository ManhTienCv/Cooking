import { pool } from '../../db/pool.js';
import { ensureAdminIfMissing, upsertAdmin } from './createAdmin.js';

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required env var: ${name}`);
  return value;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const updatePassword =
    args.includes('--update-password') ||
    (process.env.ADMIN_UPDATE_PASSWORD ?? '').toLowerCase() === 'true';

  const email = requiredEnv('ADMIN_EMAIL').toLowerCase();
  const password = requiredEnv('ADMIN_PASSWORD');
  const fullName = process.env.ADMIN_NAME?.trim() || 'Super Admin';
  const phone = process.env.ADMIN_PHONE?.trim() || null;

  if (updatePassword) {
    await upsertAdmin(pool, { email, password, fullName, phone });
    console.log(`Admin account created/updated (password rotated): ${email}`);
  } else {
    const created = await ensureAdminIfMissing(pool, { email, password, fullName, phone });
    if (created) {
      console.log(`Admin account created: ${email}`);
    } else {
      console.log(
        `Admin account already exists (${email}); password was NOT overwritten. ` +
          `Pass --update-password (e.g. npm run admin:create -- --update-password) to update its password.`
      );
    }
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
