import type { ServerResponse } from 'node:http'

const KEEP_ALIVE_EVERY = 25_000

export type Hub = ReturnType<typeof createHub>

/** Open server-sent event streams, by user. A user can have several (phone, laptop). */
export function createHub() {
  const streams = new Map<string, Set<ServerResponse>>()

  // Comment lines keep proxies and phones from dropping an idle connection.
  const keepAlive = setInterval(() => {
    for (const set of streams.values()) {
      for (const res of set) res.write(': keep-alive\n\n')
    }
  }, KEEP_ALIVE_EVERY)
  keepAlive.unref()

  function frame(event: string, data: unknown): string {
    return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
  }

  return {
    open(userId: string, res: ServerResponse) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      })
      res.write('retry: 2000\n\n')

      const set = streams.get(userId) ?? new Set<ServerResponse>()
      streams.set(userId, set)
      set.add(res)

      res.on('close', () => {
        set.delete(res)
        if (set.size === 0 && streams.get(userId) === set) streams.delete(userId)
      })
    },

    isOnline(userId: string): boolean {
      return streams.has(userId)
    },

    send(userId: string, event: string, data: unknown) {
      const set = streams.get(userId)
      if (!set) return
      const payload = frame(event, data)
      for (const res of set) res.write(payload)
    },

    broadcast(event: string, data: unknown) {
      if (streams.size === 0) return
      const payload = frame(event, data)
      for (const set of streams.values()) {
        for (const res of set) res.write(payload)
      }
    },

    /** Ends a user's streams, e.g. when they sign out. */
    drop(userId: string) {
      const set = streams.get(userId)
      if (!set) return
      streams.delete(userId)
      for (const res of set) res.end()
    },

    close() {
      clearInterval(keepAlive)
      for (const set of streams.values()) {
        for (const res of set) res.end()
      }
      streams.clear()
    },
  }
}
