import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { encryptDump, verifyArchive } from './archive.js';
import { archivePath, prepareBackupDirectory, publishArchive } from './backup-files.js';
import { drain, runTool } from './tools.js';

function parseDatabaseUrl(connectionString: string): URL {
  try {
    const url = new URL(connectionString);
    if (!['postgresql:', 'postgres:'].includes(url.protocol) || !url.hostname || !url.username || url.pathname.length < 2) {
      throw new Error();
    }
    // Prisma can include other parameters. Keep libpq and node-postgres on the same endpoint.
    const options = new URLSearchParams();
    for (const option of ['sslmode', 'sslcert', 'sslkey', 'sslrootcert']) {
      const value = url.searchParams.get(option);
      if (value !== null) options.set(option, value);
    }
    url.search = options.toString();
    return url;
  } catch {
    throw new Error('BACKUP_DATABASE_URL_INVALID');
  }
}

export function databaseName(connectionString: string): string {
  try {
    return decodeURIComponent(parseDatabaseUrl(connectionString).pathname.slice(1));
  } catch {
    throw new Error('BACKUP_DATABASE_URL_INVALID');
  }
}

function postgresEnv(url: URL): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    PGHOST: url.hostname.replace(/^\[|\]$/g, ''),
    PGPORT: url.port || '5432',
    PGDATABASE: decodeURIComponent(url.pathname.slice(1)),
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGCONNECT_TIMEOUT: '10',
    PGSSLMODE: url.searchParams.get('sslmode') ?? undefined,
    PGSSLCERT: url.searchParams.get('sslcert') ?? undefined,
    PGSSLKEY: url.searchParams.get('sslkey') ?? undefined,
    PGSSLROOTCERT: url.searchParams.get('sslrootcert') ?? undefined,
  };
}

export async function backupDatabase(options: {
  directory: string; id: string; databaseUrl: string; passphrase: string; signal: AbortSignal; schema?: string;
}) {
  const { directory, id, databaseUrl, passphrase, signal, schema } = options;
  await prepareBackupDirectory(directory);
  const result = archivePath(directory, id);
  try {
    return await verifyArchive(result, passphrase, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const stagingDir = await mkdtemp(join(directory, '.dump-'));
  try {
    const staging = join(stagingDir, 'archive');
    const args = ['--format=custom', '--no-password'];
    if (schema) args.push('--schema', schema);
    await runTool('pg_dump', args, postgresEnv(parseDatabaseUrl(databaseUrl)), signal, 'BACKUP_DUMP_FAILED',
      (dump) => encryptDump(dump, staging, passphrase, signal));
    const verified = await verifyArchive(staging, passphrase, signal);
    signal.throwIfAborted();
    try {
      await publishArchive(staging, result);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      return await verifyArchive(result, passphrase, signal);
    }
    return verified;
  } finally {
    await rm(stagingDir, { recursive: true, force: true });
  }
}

export async function restoreDatabase(options: {
  archive: string; databaseUrl: string; passphrase: string; signal: AbortSignal; sourceDatabaseUrl?: string;
}): Promise<void> {
  const { archive, databaseUrl, passphrase, signal, sourceDatabaseUrl } = options;
  const target = parseDatabaseUrl(databaseUrl);
  const name = databaseName(databaseUrl);
  if (['postgres', 'template0', 'template1'].includes(name)
    || (sourceDatabaseUrl && name === databaseName(sourceDatabaseUrl))) {
    throw new Error('BACKUP_RESTORE_TARGET_UNSAFE');
  }

  const temporary = await mkdtemp(join(tmpdir(), 'monet-restore-'));
  try {
    const dump = join(temporary, 'dump');
    await verifyArchive(archive, passphrase, signal, dump);
    signal.throwIfAborted();

    const client = new pg.Client({ connectionString: target.toString(), connectionTimeoutMillis: 10_000, query_timeout: 10_000 });
    client.on('error', () => undefined);
    try {
      await client.connect();
      const { rows: [row] } = await client.query<{ locked: boolean; occupied: boolean }>(`
        SELECT pg_try_advisory_lock(hashtext('monet-backup-restore')) AS locked,
          (EXISTS (SELECT FROM pg_namespace WHERE nspname NOT IN ('public', 'information_schema') AND nspname !~ '^pg_')
          OR EXISTS (SELECT FROM pg_class WHERE relnamespace = to_regnamespace('public'))
          OR EXISTS (SELECT FROM pg_proc WHERE pronamespace = to_regnamespace('public'))
          OR EXISTS (SELECT FROM pg_type WHERE typnamespace = to_regnamespace('public'))
          OR EXISTS (SELECT FROM pg_extension WHERE extname <> 'plpgsql')) AS occupied
      `);
      if (!row?.locked || row.occupied) throw new Error('BACKUP_RESTORE_TARGET_UNSAFE');

      // pg_restore needs an explicit database argument to restore instead of producing SQL.
      // Keep credentials in the environment and encode the name as a URI path.
      const args = ['--dbname', `postgresql:///${encodeURIComponent(name)}`, '--no-password', '--single-transaction', '--no-owner', dump];
      await runTool('pg_restore', args, postgresEnv(target), signal, 'BACKUP_RESTORE_FAILED', drain);
    } finally {
      await client.end();
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
