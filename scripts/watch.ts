import type { FSWatcher } from 'node:fs'
import { readdirSync, statSync, watch } from 'node:fs'
import path from 'node:path'

/** A file's size and modified time. Null if there is no such file. */
function stampOf(file: string): string | null {
  try {
    const stat = statSync(file)
    return stat.isFile() ? `${stat.mtimeMs}:${stat.size}` : null
  } catch {
    return null
  }
}

/**
 * Calls back when a file under one of the given files or folders is really
 * modified, added or removed.
 *
 * A bare file watcher fires more often than that. On Windows, just reading a
 * file can count as a change, because reading it updates its "last accessed"
 * time. So every event is checked against the size and modified time the file
 * had when it was last looked at, and only a difference counts.
 */
export function watchForChanges(
  targets: string[],
  onChange: (file: string) => void,
  ignore: (file: string) => boolean = () => false,
) {
  const stamps = new Map<string, string | null>()
  const watchers: FSWatcher[] = []

  function check(file: string) {
    if (ignore(file)) return
    const stamp = stampOf(file)
    if ((stamps.get(file) ?? null) === stamp) return
    stamps.set(file, stamp)
    onChange(file)
  }

  for (const target of targets) {
    const folder = statSync(target).isDirectory()
    const files = folder
      ? readdirSync(target, { recursive: true }).map((name) => path.join(target, String(name)))
      : [target]
    for (const file of files) stamps.set(file, stampOf(file))

    watchers.push(
      watch(target, { recursive: folder }, (_event, name) => {
        if (!folder) check(target)
        else if (name) check(path.join(target, name))
        // No name means the system couldn't say which file. Look at all of them.
        else for (const file of stamps.keys()) check(file)
      }),
    )
  }

  return {
    close() {
      for (const watcher of watchers) watcher.close()
    },
  }
}
