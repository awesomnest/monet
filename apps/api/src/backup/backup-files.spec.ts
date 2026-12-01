import { describe, expect, it } from 'vitest';
import { backupFilename, backupId, expiredBackups, type BackupKind } from './backup-files.js';

const DAY = 24 * 60 * 60 * 1_000;
const now = new Date('2026-11-23T02:00:00Z').getTime();

function archives(kind: BackupKind, count: number): string[] {
  return Array.from({ length: count }, (_, index) => backupFilename(backupId(kind, new Date(now - index * DAY))));
}

describe('backup retention', () => {
  it('keeps 14 daily dates, eight older weekly copies, and the latest manual and upgrade files', () => {
    const daily = archives('DAILY', 100);
    const manual = archives('MANUAL', 17);
    const upgrades = archives('UPGRADE', 10);
    const duplicate = backupFilename(backupId('DAILY', new Date(now - 30_000)));
    const unrelated = ['rclone.conf', 'notes.txt', 'monet-20260230T140000000Z-daily-00000000000000000000000000000000.monet-backup'];
    const expired = new Set(expiredBackups([...unrelated, duplicate, ...daily, ...manual, ...upgrades]));
    expect(expired.has(duplicate)).toBe(true);
    expect(daily.filter((name) => !expired.has(name))).toHaveLength(22);
    expect(daily.slice(0, 14).some((name) => expired.has(name))).toBe(false);
    expect(manual.filter((name) => expired.has(name))).toEqual(manual.slice(14));
    expect(upgrades.filter((name) => expired.has(name))).toEqual(upgrades.slice(8));
    expect(unrelated.some((name) => expired.has(name))).toBe(false);
  });
});
