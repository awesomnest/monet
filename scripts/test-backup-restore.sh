#!/usr/bin/env bash
# Run against an API image built from this checkout using a disposable PostgreSQL server.
set -euo pipefail
image=${1:?Usage: scripts/test-backup-restore.sh <monet-api-image>}
network=$(docker network create --internal "monet-restore-test-$$")
postgres=""
cleanup() {
  if [[ -n "$postgres" ]]; then docker rm -f "$postgres" >/dev/null; fi
  docker network rm "$network" >/dev/null
}
trap cleanup EXIT
postgres=$(docker run --rm -d --network "$network" --network-alias postgres \
  -e POSTGRES_PASSWORD=restore-test-only postgres:16)
for _ in {1..30}; do
  if docker exec "$postgres" pg_isready -h 127.0.0.1 -q; then break; fi
  sleep 1
done
docker exec "$postgres" pg_isready -h 127.0.0.1 -q

docker run --rm -i --network "$network" --entrypoint node "$image" --input-type=module - <<'JS'
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { backupId, backupFilename } from './dist/backup/backup-files.js';
import { backupDatabase, restoreDatabase } from './dist/backup/database-tools.js';
import { uploadBackup } from './dist/backup/cloud.js';

const adminUrl = 'postgresql://postgres:restore-test-only@postgres';
const ownerUrl = 'postgresql://migrator:restore-test-owner@postgres';
const appUrl = 'postgresql://app:restore-test-app@postgres';
const signal = AbortSignal.timeout(60_000);
const passphrase = randomBytes(32).toString('hex');
const directory = await mkdtemp(join(tmpdir(), 'monet-restore-test-'));

async function query(connectionString, sql) {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    return (await client.query(sql)).rows;
  } finally {
    await client.end();
  }
}

await query(`${adminUrl}/postgres`, "CREATE ROLE migrator LOGIN PASSWORD 'restore-test-owner'");
await query(`${adminUrl}/postgres`, "CREATE ROLE app LOGIN PASSWORD 'restore-test-app'");
for (const name of ['source', 'recovery', 'upgrade']) {
  await query(`${adminUrl}/postgres`, `CREATE DATABASE ${name} OWNER migrator TEMPLATE template0`);
}
await query(`${ownerUrl}/source`, `
  REVOKE ALL ON SCHEMA public FROM PUBLIC;
  GRANT USAGE ON SCHEMA public TO app;
  CREATE TABLE receipts (id integer PRIMARY KEY, total numeric(14,2) NOT NULL);
  CREATE TABLE receipt_items (id integer PRIMARY KEY, receipt_id integer NOT NULL REFERENCES receipts);
  INSERT INTO receipts VALUES (1, 3.25), (2, 12.49);
  INSERT INTO receipt_items VALUES (1, 1), (2, 1), (3, 2);
  GRANT SELECT ON receipts, receipt_items TO app;
`);

const id = backupId('MANUAL');
const { checksum } = await backupDatabase({ id, directory, databaseUrl: `${appUrl}/source`, passphrase, signal });
assert.match(checksum, /^[0-9a-f]{64}$/);
const filename = backupFilename(id);
const archive = join(directory, filename);
const encrypted = await readFile(archive);
assert.equal(encrypted.subarray(0, 8).toString(), 'MONETBK1');
const target = { archive, databaseUrl: `${ownerUrl}/recovery`, passphrase, signal };
await assert.rejects(restoreDatabase({ ...target, passphrase: 'wrong-test-passphrase' }), /BACKUP_AUTH_FAILED/);
const tampered = Buffer.from(encrypted);
tampered[tampered.length - 1] ^= 1;
const damaged = join(directory, 'damaged');
await writeFile(damaged, tampered);
await assert.rejects(restoreDatabase({ ...target, archive: damaged }), /BACKUP_AUTH_FAILED/);
const counts = 'SELECT (SELECT count(*) FROM receipts) AS receipts, (SELECT count(*) FROM receipt_items) AS items';
const original = await query(`${appUrl}/source`, counts);
assert.deepEqual(original, [{ receipts: '2', items: '3' }]);
const secret = join(directory, 'passphrase');
const recoveryUrlFile = join(directory, 'restore-database-url');
await writeFile(secret, passphrase, { mode: 0o600 });
await writeFile(recoveryUrlFile, target.databaseUrl, { mode: 0o600 });
execFileSync(process.execPath, ['dist/backup/restore-cli.js', archive], { env: {
  ...process.env,
  BACKUP_PASSPHRASE_FILE: secret,
  BACKUP_RESTORE_DATABASE_URL_FILE: recoveryUrlFile,
} });
assert.deepEqual(await query(`${appUrl}/recovery`, counts), original);
assert.deepEqual(await query(`${appUrl}/recovery`, 'SELECT total FROM receipts WHERE id=1'), [{ total: '3.25' }]);
await assert.rejects(restoreDatabase(target), /BACKUP_RESTORE_TARGET_UNSAFE/);
assert.deepEqual(await query(`${appUrl}/source`, counts), original);
console.log('Restored PostgreSQL 16 data into an empty database and verified row counts and grants.');

const cloud = join(directory, 'remote');
const rcloneConfig = join(directory, 'rclone.conf');
const rclonePasswordFile = join(directory, 'rclone-password');
await mkdir(cloud);
await writeFile(rclonePasswordFile, randomBytes(32).toString('hex'), { mode: 0o600 });
await writeFile(rcloneConfig, `[test-remote]\ntype = alias\nremote = ${cloud}\n`, { mode: 0o600 });
const upload = { directory, remote: 'test-remote:', passwordFile: rclonePasswordFile, filename, signal };
await assert.rejects(uploadBackup(upload), /BACKUP_CLOUD_CONFIG_INVALID/);
execFileSync('rclone', ['--config', rcloneConfig, '--password-command', `cat ${rclonePasswordFile}`, 'config', 'encryption', 'set']);
await uploadBackup(upload);
assert.deepEqual(await readFile(join(cloud, filename)), encrypted);
console.log('Uploaded and verified the encrypted file through rclone using an isolated local remote.');

const upgradeDir = join(directory, 'upgrades');
const upgradeSecret = join(directory, 'upgrade-passphrase');
const migrationEnv = {
  ...process.env,
  POSTGRES_ADMIN_URL: `${adminUrl}/upgrade`,
  MIGRATE_DATABASE_URL: `${ownerUrl}/upgrade`,
  APP_DB_PASSWORD: 'restore-test-app',
  BACKUP_DIR: upgradeDir,
  BACKUP_PASSPHRASE_FILE: upgradeSecret,
};
const migrate = () => execFileSync(process.execPath, ['monet-deploy-migrate.mjs'], { env: migrationEnv, stdio: 'pipe' });
migrate();
const extraMigration = 'prisma/migrations/99990101000000_restore_smoke_test';
await mkdir(extraMigration);
await writeFile(join(extraMigration, 'migration.sql'), 'CREATE TABLE backup_upgrade_test (id integer PRIMARY KEY);');
const upgradeProbe = "SELECT to_regclass('public.backup_upgrade_test') IS NOT NULL AS applied";
await assert.rejects(async () => migrate(), (error) => error.stderr.toString().includes('Pre-migration backup failed'));
assert.deepEqual(await query(`${ownerUrl}/upgrade`, upgradeProbe), [{ applied: false }]);
await writeFile(upgradeSecret, passphrase, { mode: 0o600 });
migrate();
assert.deepEqual(await query(`${ownerUrl}/upgrade`, upgradeProbe), [{ applied: true }]);
const checkpoints = await readdir(upgradeDir);
assert.equal(checkpoints.length, 1);
assert.match(checkpoints[0], /-upgrade-.*\.monet-backup$/);
migrate();
assert.deepEqual(await readdir(upgradeDir), checkpoints);

const envMigration = 'prisma/migrations/99990102000000_env_passphrase_smoke_test';
await mkdir(envMigration);
await writeFile(join(envMigration, 'migration.sql'), 'CREATE TABLE backup_env_upgrade_test (id integer PRIMARY KEY);');
const envUpgradeProbe = "SELECT to_regclass('public.backup_env_upgrade_test') IS NOT NULL AS applied";
const envPassphrase = randomBytes(32).toString('hex');
execFileSync(process.execPath, ['monet-deploy-migrate.mjs'], {
  env: {
    ...migrationEnv,
    BACKUP_PASSPHRASE_FILE: join(directory, 'missing-passphrase'),
    BACKUP_PASSPHRASE: envPassphrase,
  },
  stdio: 'pipe',
});
assert.deepEqual(await query(`${ownerUrl}/upgrade`, envUpgradeProbe), [{ applied: true }]);
const allCheckpoints = await readdir(upgradeDir);
assert.equal(allCheckpoints.length, 2);
const envCheckpoint = allCheckpoints.find((name) => !checkpoints.includes(name));
assert.ok(envCheckpoint);
await query(`${adminUrl}/postgres`, 'CREATE DATABASE recovery_env OWNER migrator TEMPLATE template0');
const recoveryEnvUrlFile = join(directory, 'restore-env-database-url');
await writeFile(recoveryEnvUrlFile, `${ownerUrl}/recovery_env`, { mode: 0o600 });
execFileSync(process.execPath, ['dist/backup/restore-cli.js', join(upgradeDir, envCheckpoint)], {
  env: {
    ...process.env,
    BACKUP_PASSPHRASE_FILE: join(directory, 'missing-passphrase'),
    BACKUP_PASSPHRASE: envPassphrase,
    BACKUP_RESTORE_DATABASE_URL_FILE: recoveryEnvUrlFile,
  },
});
assert.deepEqual(await query(`${ownerUrl}/recovery_env`, upgradeProbe), [{ applied: true }]);
console.log('Verified that upgrades require an encrypted checkpoint, support BACKUP_PASSPHRASE fallback, and no-op deployments take no dump.');
JS
