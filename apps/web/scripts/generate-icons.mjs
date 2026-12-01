#!/usr/bin/env node
/**
 * Deterministically generates MONET's PWA PNG icons, Apple touch icon, Android push badge,
 * and favicon.ico from SVG brand definitions using sharp (from workspace node_modules).
 */
import { writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const __dirname = dirname(fileURLToPath(import.meta.url))
const publicDir = resolve(__dirname, '../public')

const STANDARD_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect width="512" height="512" rx="112" fill="#17191b"/>
  <rect x="18" y="18" width="476" height="476" rx="94" fill="none" stroke="#303437" stroke-width="10"/>
  <path d="M112 384V128h64l80 132 80-132h64v256h-60V236l-84 136-84-136v148z" fill="#ff750c"/>
</svg>`

// Full-bleed opaque background with generous safe-zone padding (inside 64% central area) for Android maskable & iOS.
const FULL_BLEED_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect width="512" height="512" fill="#17191b"/>
  <path d="M144 360V152h52l60 102 60-102h52v208h-48V240l-64 106-64-106v120z" fill="#ff750c"/>
</svg>`

// Monochrome white-on-transparent silhouette for Android notification status bar badges.
const BADGE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96">
  <path d="M16 78V18h15l17 29 17-29h15v60H66V43L48 73 30 43v35z" fill="#ffffff"/>
</svg>`

/** Packs PNG buffers into a standard multi-size ICO file (PNG-encoded entries). */
function packIco(entries) {
  const headerSize = 6
  const dirEntrySize = 16
  let offset = headerSize + dirEntrySize * entries.length
  const header = Buffer.alloc(headerSize)
  header.writeUInt16LE(0, 0) // reserved
  header.writeUInt16LE(1, 2) // type: icon
  header.writeUInt16LE(entries.length, 4)

  const dirs = entries.map(({ size, png }) => {
    const dir = Buffer.alloc(dirEntrySize)
    dir.writeUInt8(size >= 256 ? 0 : size, 0)
    dir.writeUInt8(size >= 256 ? 0 : size, 1)
    dir.writeUInt8(0, 2) // palette
    dir.writeUInt8(0, 3) // reserved
    dir.writeUInt16LE(1, 4) // color planes
    dir.writeUInt16LE(32, 6) // bits per pixel
    dir.writeUInt32LE(png.length, 8)
    dir.writeUInt32LE(offset, 12)
    offset += png.length
    return dir
  })

  return Buffer.concat([header, ...dirs, ...entries.map((e) => e.png)])
}

async function main() {
  const standard = Buffer.from(STANDARD_SVG)
  const fullBleed = Buffer.from(FULL_BLEED_SVG)
  const badge = Buffer.from(BADGE_SVG)

  await sharp(standard).resize(192, 192).png({ compressionLevel: 9 }).toFile(resolve(publicDir, 'icon-192.png'))
  await sharp(standard).resize(512, 512).png({ compressionLevel: 9 }).toFile(resolve(publicDir, 'icon-512.png'))
  await sharp(fullBleed).resize(512, 512).png({ compressionLevel: 9 }).toFile(resolve(publicDir, 'icon-maskable-512.png'))
  await sharp(fullBleed).resize(180, 180).png({ compressionLevel: 9 }).toFile(resolve(publicDir, 'apple-touch-icon.png'))
  await sharp(badge).resize(96, 96).png({ compressionLevel: 9 }).toFile(resolve(publicDir, 'badge-96.png'))

  const ico16 = await sharp(standard).resize(16, 16).png({ compressionLevel: 9 }).toBuffer()
  const ico32 = await sharp(standard).resize(32, 32).png({ compressionLevel: 9 }).toBuffer()
  const ico48 = await sharp(standard).resize(48, 48).png({ compressionLevel: 9 }).toBuffer()
  writeFileSync(resolve(publicDir, 'favicon.ico'), packIco([
    { size: 16, png: ico16 },
    { size: 32, png: ico32 },
    { size: 48, png: ico48 },
  ]))

  console.log('Generated MONET PWA icons in', publicDir)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
