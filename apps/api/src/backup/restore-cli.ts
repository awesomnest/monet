import { resolve } from 'node:path';
import { restoreDatabase } from './database-tools.js';
import { readSecret, readSecretWithFallback } from './tools.js';

async function main() {
  const [, , archive, ...other] = process.argv;
  if (!archive || other.length) throw new Error('Usage: node dist/backup/restore-cli.js <encrypted-backup-file>');
  await restoreDatabase({
    archive: resolve(archive),
    passphrase: await readSecretWithFallback(
      process.env.BACKUP_PASSPHRASE_FILE,
      process.env.BACKUP_PASSPHRASE,
      'BACKUP_PASSPHRASE_UNAVAILABLE',
      16,
    ),
    databaseUrl: await readSecret(process.env.BACKUP_RESTORE_DATABASE_URL_FILE, 'BACKUP_RESTORE_NOT_CONFIGURED'),
    signal: AbortSignal.timeout(15 * 60_000),
  });
  console.log('Backup authenticated and restored into the recovery database.');
}

try {
  await main();
} catch (error) {
  const reason = error instanceof Error ? error.message : '';
  const messages: Record<string, string> = {
    BACKUP_PASSPHRASE_UNAVAILABLE: 'The backup passphrase is missing, unreadable or too short. Set BACKUP_PASSPHRASE or mount BACKUP_PASSPHRASE_FILE.',
    BACKUP_INVALID_ARCHIVE: 'The file is not a Monet backup archive.',
    BACKUP_AUTH_FAILED: 'The passphrase is incorrect or the archive has been corrupted.',
    BACKUP_CHECKSUM_MISMATCH: 'The dump checksum did not match the archive.',
    BACKUP_RESTORE_NOT_CONFIGURED: 'Set BACKUP_RESTORE_DATABASE_URL_FILE to a file containing the recovery database URL.',
    BACKUP_DATABASE_URL_INVALID: 'The recovery database URL is invalid.',
    BACKUP_RESTORE_TARGET_UNSAFE: 'The recovery database must be empty and available for restore.',
    BACKUP_RESTORE_FAILED: 'PostgreSQL could not restore the dump. Check database privileges and PostgreSQL compatibility.',
  };
  console.error(messages[reason] ?? (reason.startsWith('Usage:') ? reason : 'Restore failed. Check the archive path and database connection.'));
  process.exitCode = 1;
}
