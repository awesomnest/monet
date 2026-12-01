import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, mkdir, open, readdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export type BackupKind = 'DAILY' | 'MANUAL' | 'UPGRADE';
const idPattern = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z-(daily|manual|upgrade)-[a-f0-9]{32}$/;
const dateInBratislava = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Bratislava', dateStyle: 'short' });

export function backupId(kind: BackupKind, createdAt = new Date(), token = randomUUID().replaceAll('-', '')): string {
  return `${createdAt.toISOString().replace(/[-:.]/g, '')}-${kind.toLowerCase()}-${token}`;
}

export function backupIdentity(id: string): { createdAt: Date; kind: BackupKind } | undefined {
  const match = idPattern.exec(id);
  if (!match) return;
  const [, year, month, day, hour, minute, second, ms, kind] = match;
  const createdAt = new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}.${ms}Z`);
  if (Number.isNaN(createdAt.getTime()) || !id.startsWith(createdAt.toISOString().replace(/[-:.]/g, ''))) return;
  return { createdAt, kind: kind.toUpperCase() as BackupKind };
}

export function backupFilename(id: string): string {
  return `monet-${id}.monet-backup`;
}

export function archivePath(directory: string, id: string): string {
  if (!backupIdentity(id)) throw new Error('BACKUP_INVALID_ARCHIVE');
  return join(directory, backupFilename(id));
}

export async function openArchive(path: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error('BACKUP_INVALID_ARCHIVE');
    return { file, size: info.size };
  } catch (error) {
    await file.close();
    throw error;
  }
}

export async function publishArchive(path: string, result: string): Promise<void> {
  const file = await open(path, 'r');
  try {
    await file.sync();
  } finally {
    await file.close();
  }
  // A retry may find the verified result of an earlier attempt. Never replace it.
  await link(path, result);
  const directory = await open(dirname(result), 'r');
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

export async function prepareBackupDirectory(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
}

function monday(date: string): string {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
}

export function expiredBackups(names: string[]): string[] {
  const days = new Set<string>();
  const weeks = new Set<string>();
  let manual = 0;
  let upgrades = 0;
  return [...names].sort().reverse().filter((name) => {
    if (!name.startsWith('monet-') || !name.endsWith('.monet-backup')) return false;
    const identity = backupIdentity(name.slice(6, -'.monet-backup'.length));
    if (!identity) return false;
    if (identity.kind === 'MANUAL') return ++manual > 14;
    if (identity.kind === 'UPGRADE') return ++upgrades > 8;
    const date = dateInBratislava.format(identity.createdAt);
    if (days.has(date)) return true;
    if (days.size < 14) {
      days.add(date);
      return false;
    }
    const week = monday(date);
    if (weeks.has(week) || weeks.size === 8) return true;
    weeks.add(week);
    return false;
  });
}

export async function pruneLocalBackups(directory: string, protectedFiles: Set<string>): Promise<void> {
  const files = (await readdir(directory, { withFileTypes: true })).filter((entry) => entry.isFile());
  for (const name of expiredBackups(files.map((entry) => entry.name))) {
    if (!protectedFiles.has(name)) await rm(join(directory, name), { force: true });
  }
}
