const PREFIX = 'swipeshare:'

/** Small things worth remembering on this device. Storage can be off; that's fine. */
export function readPref(key: string): string | null {
  try {
    return localStorage.getItem(PREFIX + key)
  } catch {
    return null
  }
}

export function writePref(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(PREFIX + key)
    else localStorage.setItem(PREFIX + key, value)
  } catch {
    // Private mode or storage disabled. The choice just won't stick.
  }
}
