import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { buildZipArchive } from './zip.js';

describe('buildZipArchive', () => {
  it('builds a valid UTF-8 ZIP archive whose entries inflate back cleanly', () => {
    const zip = buildZipArchive([
      { name: '01-test.csv', data: 'a,b\r\n1,Žluťoučký\r\n' },
      { name: 'README.txt', data: 'MONET Annual Export' },
    ]);

    expect(zip.readUInt32LE(0)).toBe(0x04034b50); // Local file header signature
    const nameLen = zip.readUInt16LE(26);
    const compLen = zip.readUInt32LE(18);
    const name = zip.subarray(30, 30 + nameLen).toString('utf8');
    expect(name).toBe('01-test.csv');

    const inflated = inflateRawSync(zip.subarray(30 + nameLen, 30 + nameLen + compLen)).toString('utf8');
    expect(inflated).toBe('a,b\r\n1,Žluťoučký\r\n');
  });
});
