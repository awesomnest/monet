import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { PassThrough, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

function validateSecret(raw: string | undefined, failure: string, minLength: number): string {
  if (raw === undefined) throw new Error(failure);
  const secret = raw.replace(/\r?\n$/, '');
  if (secret.length < minLength || secret.length > 8192 || secret.includes('\0')) {
    throw new Error(failure);
  }
  return secret;
}

async function readSecretFile(path: string, failure: string, minLength: number): Promise<string> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const file = await handle.stat();
    if (!file.isFile() || file.size > 8192) throw new Error(failure);
    return validateSecret(await handle.readFile('utf8'), failure, minLength);
  } finally {
    await handle.close();
  }
}

export async function readSecret(path: string | undefined, failure: string, minLength = 1): Promise<string> {
  try {
    if (!path) throw new Error();
    return await readSecretFile(path, failure, minLength);
  } catch {
    throw new Error(failure);
  }
}

export async function readSecretWithFallback(
  path: string | undefined,
  fallback: string | undefined,
  failure: string,
  minLength = 1,
): Promise<string> {
  if (path) {
    try {
      return await readSecretFile(path, failure, minLength);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return validateSecret(fallback, failure, minLength);
      }
      throw new Error(failure);
    }
  }
  return validateSecret(fallback, failure, minLength);
}

export async function runTool<T>(
  command: string, args: string[], env: NodeJS.ProcessEnv,
  signal: AbortSignal, failure: string, read: (stdout: Readable) => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  const child = spawn(command, args, {
    env, signal, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'ignore'],
  });
  const completed = new Promise<void>((resolve, reject) => {
    child.once('error', () => reject(new Error(failure)));
    child.once('close', (code) => code === 0 ? resolve() : reject(new Error(failure)));
  });
  // Begin consuming immediately, even when the reader must derive an encryption key first.
  const stream = new PassThrough();
  const streaming = pipeline(child.stdout, stream);
  const output = read(stream);
  try {
    const [result] = await Promise.all([output, completed, streaming]);
    return result;
  } catch (error) {
    child.kill('SIGKILL');
    stream.destroy();
    await Promise.allSettled([output, completed, streaming]);
    signal.throwIfAborted();
    throw error;
  }
}

export async function drain(stream: Readable): Promise<void> {
  for await (const _chunk of stream) {
    // Consume stdout without logging it.
  }
}
