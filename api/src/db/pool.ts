import { Pool, types } from 'pg';
import { env } from '../env.js';

// Parse NUMERIC/DECIMAL as float instead of string
types.setTypeParser(1700, (val: string) => parseFloat(val));

const commonPoolOptions = {
  ssl: env.db.ssl ? { rejectUnauthorized: env.db.sslRejectUnauthorized } : undefined,
  max: 10,
  connectionTimeoutMillis: 10_000,
  idleTimeoutMillis: 30_000,
  keepAlive: true,
  keepAliveInitialDelayMillis: 10_000,
};

export const pool = env.db.connectionString
  ? new Pool({
      connectionString: env.db.connectionString,
      ...commonPoolOptions,
    })
  : new Pool({
      host: env.db.host,
      port: env.db.port,
      user: env.db.user,
      password: env.db.password,
      database: env.db.database,
      ...commonPoolOptions,
    });

// Prevent unhandled 'error' event crash when cloud PostgreSQL (Neon/Render) closes idle connections
pool.on('error', (err) => {
  console.error('[db:pool] Unexpected idle PostgreSQL client error:', err instanceof Error ? err.message : err);
});
