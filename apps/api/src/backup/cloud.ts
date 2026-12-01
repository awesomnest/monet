import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { expiredBackups } from './backup-files.js';
import { drain, readSecret, runTool } from './tools.js';

const cloudError = 'BACKUP_CLOUD_FAILED';
const configureError = 'BACKUP_CLOUD_CONFIG_INVALID';

async function sha256(stream: Readable): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of stream as AsyncIterable<Buffer>) hash.update(chunk);
  return hash.digest('hex');
}

async function listFiles(stream: Readable): Promise<string[]> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > 2 * 1024 * 1024) throw new Error(cloudError);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8').split('\n');
}

export async function uploadBackup(options: {
  directory: string; remote: string; passwordFile?: string; filename: string; signal: AbortSignal;
}): Promise<void> {
  const { directory, remote, passwordFile, filename, signal } = options;
  const config = join(directory, 'rclone.conf');
  const env = {
    PATH: process.env.PATH,
    SSL_CERT_FILE: process.env.SSL_CERT_FILE,
    RCLONE_CONFIG_PASS: await readSecret(passwordFile, configureError),
  };
  try {
    const handle = await open(config, 'r');
    try {
      const prefix = Buffer.alloc(512);
      await handle.read(prefix);
      if (!/^RCLONE_ENCRYPT_V0:\s*$/m.test(prefix.toString('utf8'))) throw new Error();
    } finally {
      await handle.close();
    }
  } catch {
    throw new Error(configureError);
  }

  const local = join(directory, filename);
  const objectPath = (name: string) => `${remote.endsWith(':') ? remote : remote.replace(/\/+$/, '') + '/'}${name}`;
  const args = ['--config', config, '--ask-password=false', '--contimeout', '15s', '--timeout', '1m', '--retries', '1'];
  await runTool('rclone', [...args, 'copyto', '--ignore-times', local, objectPath(filename)], env, signal, cloudError, drain);
  const remoteChecksum = await runTool('rclone', [...args, 'cat', objectPath(filename)], env, signal, cloudError, sha256);
  if (remoteChecksum !== await sha256(createReadStream(local, { signal }))) throw new Error('BACKUP_CLOUD_CHECKSUM_MISMATCH');

  const files = await runTool('rclone', [...args, 'lsf', '--files-only', remote], env, signal, cloudError, listFiles);
  for (const name of expiredBackups(files)) {
    if (name !== filename) {
      await runTool('rclone', [...args, 'deletefile', objectPath(name)], env, signal, cloudError, drain);
    }
  }
}
