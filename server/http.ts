import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ErrorCode } from '../shared/api.ts'
import type { Clock } from './util.ts'

export class HttpError extends Error {
  status: number
  code: ErrorCode

  constructor(status: number, code: ErrorCode) {
    super(code)
    this.status = status
    this.code = code
  }
}

/** Sends the browser to another page. For the few requests that are page loads rather than fetches. */
export function sendRedirect(res: ServerResponse, location: string, cookies: string[] = []) {
  res.writeHead(302, {
    Location: location,
    'Cache-Control': 'no-store',
    // The address being left can have a one-time code in it.
    'Referrer-Policy': 'no-referrer',
    ...(cookies.length > 0 ? { 'Set-Cookie': cookies } : {}),
  })
  res.end()
}

export function sendJson(res: ServerResponse, status: number, body: unknown) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  })
  res.end(payload)
}

/** Reads a small JSON object body. Anything else is a bad request. */
export async function readJson(
  req: IncomingMessage,
  limit = 8 * 1024,
): Promise<Record<string, unknown>> {
  const type = req.headers['content-type'] ?? ''
  if (!type.toLowerCase().startsWith('application/json')) throw new HttpError(415, 'bad_request')

  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > limit) throw new HttpError(413, 'bad_request')
    chunks.push(chunk)
  }

  let value: unknown
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new HttpError(400, 'bad_request')
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new HttpError(400, 'bad_request')
  }
  return value as Record<string, unknown>
}

export function readCookie(req: IncomingMessage, name: string): string | null {
  const header = req.headers.cookie
  if (!header) return null
  for (const part of header.split(';')) {
    const eq = part.indexOf('=')
    if (eq !== -1 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim()
  }
  return null
}

export function cookie(name: string, value: string, maxAgeSeconds: number, secure: boolean) {
  const parts = [
    `${name}=${value}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ]
  if (secure) parts.push('Secure')
  return parts.join('; ')
}

/**
 * The visitor's address. Behind a proxy that's what the proxy wrote in `header`
 * (the first address, if it's a list). A header is only believed when the
 * server was told to expect one: anyone can send a header.
 */
export function clientIp(req: IncomingMessage, header: string | null): string {
  if (header) {
    const value = req.headers[header]
    const first = (Array.isArray(value) ? value[0] : value)?.split(',')[0].trim()
    if (first) return first
  }
  return req.socket.remoteAddress ?? 'unknown'
}

/** Fixed-window counter, kept in memory. Good enough for one process. */
export function createLimiter(now: Clock) {
  const windows = new Map<string, { count: number; resetAt: number }>()

  return {
    /** Counts one attempt. False once `max` attempts have landed in the window. */
    allow(key: string, max: number, windowMs: number): boolean {
      const t = now()
      const current = windows.get(key)
      if (!current || current.resetAt <= t) {
        windows.set(key, { count: 1, resetAt: t + windowMs })
        return true
      }
      current.count += 1
      return current.count <= max
    },
    prune() {
      const t = now()
      for (const [key, window] of windows) {
        if (window.resetAt <= t) windows.delete(key)
      }
    },
  }
}
