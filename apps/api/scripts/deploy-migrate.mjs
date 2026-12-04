import { spawn } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import pg from 'pg';
import { backupId } from './dist/backup/backup-files.js';
import { backupDatabase, databaseName } from './dist/backup/database-tools.js';
import { readSecretWithFallback } from './dist/backup/tools.js';

const {
  APP_DB_PASSWORD, MIGRATE_DATABASE_URL, POSTGRES_ADMIN_URL,
  BACKUP_DIR, BACKUP_PASSPHRASE, BACKUP_PASSPHRASE_FILE, BACKUP_RCLONE_REMOTE,
} = process.env;
if (!APP_DB_PASSWORD || !MIGRATE_DATABASE_URL || !POSTGRES_ADMIN_URL) {
  throw new Error('Set APP_DB_PASSWORD, MIGRATE_DATABASE_URL, and POSTGRES_ADMIN_URL for migrations');
}
if (databaseName(POSTGRES_ADMIN_URL) !== databaseName(MIGRATE_DATABASE_URL)) {
  throw new Error('The administrative and migration connections must use the same database');
}

async function backupBeforeMigration(client) {
  const { rows: [database] } = await client.query(`
    SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS has_history,
      EXISTS (SELECT FROM pg_class WHERE relnamespace = to_regnamespace('public')) AS has_tables
  `);
  if (!database.has_history && !database.has_tables) return;
  if (database.has_history) {
    const { rows } = await client.query(`
      SELECT migration_name FROM public._prisma_migrations
      WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
    `);
    const applied = new Set(rows.map(({ migration_name }) => migration_name));
    const migrations = await readdir('prisma/migrations', { withFileTypes: true });
    if (migrations.filter((entry) => entry.isDirectory()).every(({ name }) => applied.has(name))) return;
  }
  try {
    if (!BACKUP_DIR) throw new Error('BACKUP_STORAGE_FAILED');
    const passphrase = await readSecretWithFallback(
      BACKUP_PASSPHRASE_FILE, BACKUP_PASSPHRASE, 'BACKUP_PASSPHRASE_UNAVAILABLE', 16,
    );
    const createdAt = new Date();
    const id = backupId('UPGRADE', createdAt);
    const backup = await backupDatabase({
      directory: BACKUP_DIR, id, databaseUrl: MIGRATE_DATABASE_URL, passphrase,
      signal: AbortSignal.timeout(15 * 60_000),
    });
    console.log('Verified encrypted pre-migration backup saved.');
    return { id, createdAt, ...backup };
  } catch (error) {
    const reason = /^BACKUP_[A-Z_]+$/.test(error?.message) ? error.message : 'BACKUP_STORAGE_FAILED';
    const hint = reason === 'BACKUP_PASSPHRASE_UNAVAILABLE'
      ? ' Set BACKUP_PASSPHRASE in .env or mount a readable passphrase file at BACKUP_PASSPHRASE_FILE.'
      : '';
    throw new Error(`Pre-migration backup failed (${reason}). Migration stopped.${hint}`);
  }
}

const client = new pg.Client({ connectionString: POSTGRES_ADMIN_URL, connectionTimeoutMillis: 10_000 });
client.on('error', () => undefined);
try {
  await client.connect();
  // Keep the backup and migration in order even if two deployment jobs start together.
  await client.query("SELECT pg_advisory_lock(hashtext('monet-runtime-role'))");
  const backup = await backupBeforeMigration(client);
  await client.query('BEGIN');
  await client.query(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app') THEN
        CREATE ROLE app;
      END IF;
    END $$
  `);
  const { rows: [role] } = await client.query(
    "SELECT format('ALTER ROLE app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L', $1::text) AS sql",
    [APP_DB_PASSWORD],
  );
  await client.query(role.sql);
  await client.query('REVOKE ALL ON SCHEMA public FROM PUBLIC');
  await client.query('GRANT USAGE ON SCHEMA public TO app');
  const { rows: [database] } = await client.query(
    "SELECT format('GRANT CONNECT ON DATABASE %I TO app', current_database()) AS sql",
  );
  await client.query(database.sql);
  await client.query('ALTER DEFAULT PRIVILEGES FOR ROLE migrator IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app');
  await client.query('ALTER DEFAULT PRIVILEGES FOR ROLE migrator IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO app');
  await client.query('COMMIT');
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], { stdio: 'inherit' });
    child.once('error', reject);
    child.once('close', (code) => code === 0 ? resolve() : reject(new Error('Database migration failed')));
  });
  if (backup) {
    await client.query(`
      INSERT INTO public.backups (id, kind, created_at, completed_at, status, checksum, size_bytes, cloud_status)
      VALUES ($1, 'UPGRADE', $2, now(), 'VERIFIED', $3, $4, $5)
      ON CONFLICT (id) DO NOTHING
    `, [backup.id, backup.createdAt, backup.checksum, backup.size, BACKUP_RCLONE_REMOTE ? 'PENDING' : 'DISABLED']);
  }
} finally {
  await client.end();
}
