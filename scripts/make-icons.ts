// Draws the app icon as PNGs for the places an SVG won't do (the home screen,
// notifications). Same picture as public/favicon.svg. Run: node scripts/make-icons.ts

import { writeFileSync } from 'node:fs'
import { crc32, deflateSync } from 'node:zlib'

type Color = [number, number, number]

const RED: Color = [0xe2, 0x18, 0x33]
const WHITE: Color = [0xff, 0xff, 0xff]
const BLACK: Color = [0x00, 0x00, 0x00]

// Everything below is in the favicon's 64 x 64 coordinates.
const TILT = (-12 * Math.PI) / 180
const CARD = { x: 11, y: 18, width: 42, height: 28, radius: 2.5 }
const STRIPE = { top: 24, bottom: 31 }

/** The color of the icon at one point. */
function colorAt(x: number, y: number): Color {
  // Undo the card's tilt, so the card can be tested as an upright rectangle.
  const dx = x - 32
  const dy = y - 32
  const cx = 32 + dx * Math.cos(-TILT) - dy * Math.sin(-TILT)
  const cy = 32 + dx * Math.sin(-TILT) + dy * Math.cos(-TILT)

  // Distance past the rounded rectangle's edge, if any.
  const halfW = CARD.width / 2 - CARD.radius
  const halfH = CARD.height / 2 - CARD.radius
  const px = Math.max(0, Math.abs(cx - (CARD.x + CARD.width / 2)) - halfW)
  const py = Math.max(0, Math.abs(cy - (CARD.y + CARD.height / 2)) - halfH)
  if (Math.hypot(px, py) > CARD.radius) return RED

  return cy >= STRIPE.top && cy < STRIPE.bottom ? BLACK : WHITE
}

function render(size: number): Buffer {
  const SAMPLES = 4 // per axis, per pixel, to smooth the edges
  const rows = Buffer.alloc(size * (1 + size * 3))
  for (let y = 0; y < size; y++) {
    const row = y * (1 + size * 3)
    rows[row] = 0 // PNG filter type: none
    for (let x = 0; x < size; x++) {
      const sum = [0, 0, 0]
      for (let sy = 0; sy < SAMPLES; sy++) {
        for (let sx = 0; sx < SAMPLES; sx++) {
          const color = colorAt(
            ((x + (sx + 0.5) / SAMPLES) * 64) / size,
            ((y + (sy + 0.5) / SAMPLES) * 64) / size,
          )
          sum[0] += color[0]
          sum[1] += color[1]
          sum[2] += color[2]
        }
      }
      const at = row + 1 + x * 3
      rows[at] = Math.round(sum[0] / SAMPLES ** 2)
      rows[at + 1] = Math.round(sum[1] / SAMPLES ** 2)
      rows[at + 2] = Math.round(sum[2] / SAMPLES ** 2)
    }
  }
  return png(size, rows)
}

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const checksum = Buffer.alloc(4)
  checksum.writeUInt32BE(crc32(body))
  return Buffer.concat([length, body, checksum])
}

function png(size: number, rows: Buffer): Buffer {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header[8] = 8 // bits per channel
  header[9] = 2 // color type: RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const files: [string, number][] = [
  ['public/icon-192.png', 192],
  ['public/icon-512.png', 512],
  ['public/apple-touch-icon.png', 180],
]

for (const [file, size] of files) {
  writeFileSync(file, render(size))
  console.log(`${file}  ${size} x ${size}`)
}
