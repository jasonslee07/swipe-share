const MINUTE = 60_000

/** How long a request stays open before it lapses. */
export const REQUEST_TTL = 15 * MINUTE

/** How long a donor stays listed at a hall after checking in. */
export const CHECKIN_TTL = 45 * MINUTE

/** How long a matched pair has to meet and confirm. */
export const MATCH_TTL = 30 * MINUTE

/** Once one side confirms, the other side's confirmation is assumed after this. */
export const DONE_GRACE = 5 * MINUTE

/** How long a finished request keeps showing its result screen if nobody dismisses it. */
export const RESULT_TTL = 10 * MINUTE

export const CODE_TTL = 10 * MINUTE
export const CODE_LENGTH = 6
export const CODE_MAX_TRIES = 5
/** Minimum gap between two code emails to the same address. */
export const CODE_RESEND_GAP = 30_000

export const NAME_MAX = 24
export const NOTE_MAX = 60

/** The longest one message between a matched pair can be. */
export const MESSAGE_MAX = 240
/** A conversation shows its newest messages, up to this many. */
export const THREAD_MAX = 50
