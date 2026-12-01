#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const rootDir = resolve(import.meta.dirname, '..');
const apiDir = resolve(rootDir, 'apps/api');
const require = createRequire(resolve(apiDir, 'package.json'));
const pg = require('pg');

const baseUrl = process.env.MIGRATE_DATABASE_URL;
if (!baseUrl) {
  console.error('MIGRATE_DATABASE_URL must be set to verify Prisma migration drift.');
  process.exit(1);
}

const schema = `prisma_drift_${Date.now()}_${process.pid}`;
const client = new pg.Client({ connectionString: baseUrl });
await client.connect();
await client.query(`CREATE SCHEMA "${schema}"`);

try {
  const url = new URL(baseUrl);
  url.searchParams.set('schema', schema);
  const env = { ...process.env, MIGRATE_DATABASE_URL: url.toString() };

  execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
    cwd: apiDir,
    env,
    stdio: 'pipe',
  });

  execFileSync(
    'npx',
    [
      'prisma',
      'migrate',
      'diff',
      '--from-config-datasource',
      '--to-schema=prisma/schema.prisma',
      '--exit-code',
    ],
    {
      cwd: apiDir,
      env,
      stdio: 'inherit',
    },
  );
  console.log('Prisma schema and SQL migrations are in sync (zero drift).');
} catch (error) {
  if (error && typeof error === 'object' && 'status' in error && error.status === 2) {
    console.error('\nPrisma schema drift detected: apps/api/prisma/schema.prisma does not match apps/api/prisma/migrations.');
    console.error('Generate a matching SQL migration before opening or updating this PR.');
    process.exit(2);
  }
  throw error;
} finally {
  await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => undefined);
  await client.end().catch(() => undefined);
}
