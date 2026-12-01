import type { ErrorCode } from '../shared/api.ts'

export class ApiError extends Error {
  code: ErrorCode | 'offline'

  constructor(code: ErrorCode | 'offline') {
    super(code)
    this.code = code
  }
}

export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response
  try {
    response = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new ApiError('offline')
  }
  const data = (await response.json().catch(() => null)) as (T & { error?: ErrorCode }) | null
  if (!response.ok || data === null) throw new ApiError(data?.error ?? 'server_error')
  return data
}
