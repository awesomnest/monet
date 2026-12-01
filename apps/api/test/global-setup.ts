import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Redis } from 'ioredis';
import pg from 'pg';

/**
 * Integration tests never touch the dev data (plan section 23). Before the run this creates a
 * throwaway PostgreSQL schema, applies every migration into it, selects it through DATABASE_SCHEMA, and switches Redis to database 1. After the run the schema is dropped.
 * Needs MIGRATE_DATABASE_URL (the `migrator` role owns the schema) and the normal .env values.
 */
const schema = `test_${Date.now()}_${process.pid}`;

export async function setup(): Promise<void> {
  const migrateUrl = process.env.MIGRATE_DATABASE_URL;
  const appUrl = process.env.DATABASE_URL;
  const redisUrl = process.env.REDIS_URL;
  if (!migrateUrl || !appUrl || !redisUrl) throw new Error('MIGRATE_DATABASE_URL, DATABASE_URL and REDIS_URL are required');

  const client = new pg.Client({ connectionString: migrateUrl });
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`GRANT USAGE ON SCHEMA "${schema}" TO app`);
    // Same privileges as production: the app role gets rights on future tables of migrator,
    // then the migration itself removes UPDATE/DELETE on audit_logs again.
    await client.query(
      `ALTER DEFAULT PRIVILEGES FOR ROLE migrator IN SCHEMA "${schema}" GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app`,
    );
    await client.query(
      `ALTER DEFAULT PRIVILEGES FOR ROLE migrator IN SCHEMA "${schema}" GRANT USAGE, SELECT ON SEQUENCES TO app`,
    );
    const migrationsDir = join(import.meta.dirname, '../prisma/migrations');
    const dirs = readdirSync(migrationsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
    await client.query(`SET search_path TO "${schema}"`);
    for (const dir of dirs) {
      await client.query(readFileSync(join(migrationsDir, dir, 'migration.sql'), 'utf8'));
    }
  } finally {
    await client.end();
  }

  process.env.DATABASE_SCHEMA = schema;

  const redis = new URL(redisUrl);
  redis.pathname = '/1';
  process.env.REDIS_URL = redis.toString();
  // The daily eKasa counter lives in Redis and survives between runs. Start every run from zero, and leave room for it.
  process.env.EKASA_DAILY_CAP = '1000';
  const cleaner = new Redis(process.env.REDIS_URL);
  try {
    const old = await cleaner.keys('ekasa:day:*');
    if (old.length) await cleaner.del(...old);
  } finally {
    cleaner.disconnect();
  }
  // No first-admin seeding in tests: they create their own users.
  delete process.env.ADMIN_EMAIL;
  delete process.env.ADMIN_PASSWORD;
}

export async function teardown(): Promise<void> {
  const client = new pg.Client({ connectionString: process.env.MIGRATE_DATABASE_URL });
  await client.connect();
  try {
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  } finally {
    await client.end();
  }
  const redis = new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: 1 });
  redis.on('error', () => undefined);
  try {
    let cursor = '0';
    do {
      const [next, keys] = await redis.scan(cursor, 'MATCH', `monet-${schema}:*`, 'COUNT', 100);
      if (keys.length) await redis.unlink(...keys);
      cursor = next;
    } while (cursor !== '0');
  } finally {
    redis.disconnect();
  }
}
