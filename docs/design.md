# Design notes

SwipeShare should look like it belongs at Maryland and like someone made it on
purpose. It gets used standing at a dining hall door with one hand, so it has to
read at a glance. These are the rules the screens follow.

## Color

The four University of Maryland colors, from [brand.umd.edu](https://brand.umd.edu/visual-identity/colors),
and nothing else.

| Color         | Hex       | Used for                                                   |
| ------------- | --------- | ---------------------------------------------------------- |
| Maryland red  | `#e21833` | The one main button on a screen. The "matched" screen.     |
| Maryland gold | `#ffd200` | The "waiting" screen.                                      |
| Black         | `#000000` | Headings, rules, the chosen row. The "done" screen.        |
| White         | `#ffffff` | Everything at rest.                                        |
| Dark gray     | `#454545` | Body text on white (UMD's rule: body copy isn't black).    |
| Medium gray   | `#757575` | The tab that isn't selected, fine print.                   |

Color means state. A screen is white until something is happening, gold while a
request is open, red once two people are matched, black when it's over. Someone
glancing at their phone knows where things stand before reading a word.

Only pairings that pass contrast: black on white or gold, white on red or black.
Never white on gold, never black on red.

## Type

[Overpass](https://fonts.google.com/specimen/Overpass), the open-source face UMD
approves in place of Interstate ([brand.umd.edu](https://brand.umd.edu/visual-identity/typography)).
It's bundled with the app, not loaded from a font service.

- Headings: weight 800, tight, sentence case.
- Buttons and labels: weight 700.
- Body: weight 400, 17px, dark gray.
- Numbers that change (the timer, counts) use tabular figures so they don't jiggle.

## Shape and layout

- Square corners. No shadows, no gradients, no blur. UMD's own design system is
  flat and square, and so is this.
- Lists are ruled rows that run edge to edge, like a timetable. Nothing sits in a
  card.
- Left aligned. One column. One main action per screen. Anything the other person
  will feel (cancelling a match, backing out) is a plain underlined link that
  asks before it acts.
- Buttons are 56px tall and full width. Anything tappable is at least 44px tall.
- Nothing moves for decoration. Screens change instantly. The only thing that
  animates is the clock on the waiting screen, because it's a clock.
- No icons except the mark in the corner. Labels are words.

## Words

- Say what will happen: “Request a swipe at South Campus”, “I’m at 251 North”,
  “Done, they’re in”.
- Short sentences, sentence case, no exclamation marks.
- Be straight about limits. If nobody is checked in, say so. If notifications
  can't work in this browser, say that and say what to do instead.
- Real apostrophes (’), not straight ones.

## Things this app doesn't do

Each of these is a default that makes an app look like every other app:

- Purple, indigo or any color that isn't in the table above.
- Gradients, glows, glass effects, drop shadows.
- Rounded cards, pill buttons, pill-shaped status badges.
- Emoji, or an icon in a tinted circle next to every line.
- Centered hero text with two buttons under it.
- Inter, or the system font, for everything.
- Things that fade, slide or scale on hover.
- Shimmering placeholders, toasts, confetti.
- "Welcome back!", "seamless", "effortless", made-up statistics.

## Where the values live

The app is styled with Tailwind classes, written on the elements themselves.

- `src/index.css` is the Tailwind theme: the colors, the font and the type
  sizes. Tailwind's own palette is switched off there, so the colors in the
  table above are the only ones a class can name.
- The same file defines the four surfaces (white, gold, red, black). A
  component reads its colors from the surface it's on (`text-ink`, `bg-action`
  and so on), so the same button works on all of them.
- `src/ui.ts` has the class lists more than one screen shares: buttons, links,
  fields, list rows and the text styles.
- `src/components/Screen.tsx` picks the surface for a screen.
