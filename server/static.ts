import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { createGzip } from 'node:zlib'

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
  '.json': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
}

const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.svg', '.webmanifest', '.json', '.txt'])

const HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'Content-Security-Policy': [
    "default-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; '),
}

/** Serves the built app from `root`. Paths without a file extension get index.html. */
export function createStatic(root: string) {
  const base = path.resolve(root)

  return async function serve(req: IncomingMessage, res: ServerResponse) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }).end()
      return
    }

    let pathname: string
    try {
      pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname)
    } catch {
      res.writeHead(400).end()
      return
    }

    let file = path.join(base, pathname)
    if (file !== base && !file.startsWith(base + path.sep)) {
      res.writeHead(404).end()
      return
    }

    let info = await stat(file).catch(() => null)
    if (!info?.isFile()) {
      if (path.extname(pathname)) {
        res.writeHead(404).end()
        return
      }
      file = path.join(base, 'index.html')
      info = await stat(file).catch(() => null)
      if (!info) {
        res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not built yet. Run: pnpm build')
        return
      }
    }

    const ext = path.extname(file)
    const headers: Record<string, string | number> = {
      ...HEADERS,
      'Content-Type': TYPES[ext] ?? 'application/octet-stream',
      // Vite puts a content hash in every file name under /assets.
      'Cache-Control': pathname.startsWith('/assets/')
        ? 'public, max-age=31536000, immutable'
        : 'no-cache',
    }

    const gzip =
      COMPRESSIBLE.has(ext) && String(req.headers['accept-encoding'] ?? '').includes('gzip')
    if (gzip) {
      headers['Content-Encoding'] = 'gzip'
      headers.Vary = 'Accept-Encoding'
    } else {
      headers['Content-Length'] = info.size
    }

    res.writeHead(200, headers)
    if (req.method === 'HEAD') {
      res.end()
      return
    }
    const stream = createReadStream(file).on('error', () => res.destroy())
    if (gzip) stream.pipe(createGzip()).pipe(res)
    else stream.pipe(res)
  }
}
