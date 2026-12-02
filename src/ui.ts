// Class lists that more than one screen uses, so each is written down once.
// Anything used in a single place is spelled out where it's used.

// ---- Type ----

/** The big line at the top of a screen. When it takes focus, it gets no ring. */
export const display = [
  'text-display/[1.04] font-extrabold tracking-tight text-balance wrap-anywhere text-ink',
  'focus:outline-none',
].join(' ')

export const label = 'font-bold text-ink'
export const lead = 'text-lead/[1.4]'
export const small = 'text-small/[1.4]'
export const fine = 'text-fine/[1.4] text-gray-medium'
export const error = 'font-bold text-alert'

// ---- Layout ----

/** The one column a screen is set in. On a wide window it sits in the middle. */
export const column = 'mx-auto flex w-full max-w-[30rem] flex-1 flex-col px-5'

/** The body of a screen: a column of blocks with even space between them. */
export const main = 'flex flex-1 flex-col gap-6 pt-5'
export const mainRoomy = 'flex flex-1 flex-col gap-8 pt-8'

/**
 * The last block of a screen, pushed to the bottom where a thumb reaches. On a
 * wide window there's no thumb, and a button pinned to the bottom of a tall
 * page just looks lost, so there it stays with the content.
 */
export const foot = 'mt-auto flex flex-col gap-3 pt-4 sm:mt-6'

// ---- Buttons ----
// Square, flat, bold: the way UMD's own buttons are.

const buttonShape = [
  'flex items-center justify-center border-2',
  'text-center leading-[1.2] font-bold tracking-[-0.01em]',
  'disabled:cursor-default disabled:opacity-55',
].join(' ')
const filled = [
  'border-action bg-action text-action-ink',
  'enabled:hover:border-action-pressed enabled:hover:bg-action-pressed',
  'enabled:active:border-action-pressed enabled:active:bg-action-pressed',
].join(' ')
const outlined = [
  'border-ink text-ink',
  'enabled:hover:bg-ink enabled:hover:text-surface',
  'enabled:active:bg-ink enabled:active:text-surface',
].join(' ')
const tall = 'min-h-14 px-5 py-2'
const compact = 'min-h-11 px-4 py-1 text-compact'

export const button = `${buttonShape} ${filled} ${tall} w-full`
export const buttonOutline = `${buttonShape} ${outlined} ${tall} w-full`
export const buttonCompact = `${buttonShape} ${filled} ${compact}`
export const buttonOutlineCompact = `${buttonShape} ${outlined} ${compact}`
/** Only as wide as its words, for sitting beside a field. */
export const buttonOutlineInline = `${buttonShape} ${outlined} ${tall} flex-none`

// ---- Links ----
// A quieter action: underlined text, still tall enough to tap. These go on
// buttons as well as on real links.

const linkShape = [
  'inline-flex min-h-11 items-center text-left text-ink underline underline-offset-[0.2em]',
  'disabled:cursor-default disabled:no-underline disabled:opacity-55',
].join(' ')

export const link = `${linkShape} font-bold decoration-2`
/** For offers that shouldn't compete with the main action. */
export const linkQuiet = `${linkShape} text-small/[1.4] font-normal decoration-1`

// ---- Fields ----

export const input = [
  'h-14 w-full appearance-none border-2 border-ink bg-white px-4 text-black',
  'placeholder:text-gray-medium focus-visible:outline-offset-2',
].join(' ')

// ---- Rows ----
// The hall list and the list of people waiting. Ruled like a timetable, and
// running edge to edge on a phone: -mx-5 undoes the screen's side padding.

export const rows = '-mx-5 border-t-2 border-ink'

/**
 * A row holding whatever has the keyboard's focus gets a red ring. Red shows
 * up against both the white rows and the black one.
 */
export const row = [
  'flex min-h-17 items-center justify-between gap-4 border-b border-ink px-5 py-3',
  'has-focus-visible:outline-3 has-focus-visible:-outline-offset-5 has-focus-visible:outline-red',
].join(' ')

/** Takes its color where it's used: a picked row turns it inside out. */
export const rowTitle = 'block leading-tight font-bold wrap-anywhere'
export const rowSub = 'block text-small/[1.35]'
