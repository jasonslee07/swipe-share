# SwipeShare

Dining hall guest passes, shared between UMD students.

A student at the door who needs a meal asks for a swipe. Students at that dining
hall who have a guest pass to spare get a notification. One of them accepts, the
two meet at the entrance, the donor swipes them in, and both tap done.

This is the MVP. It's a web app that works like a phone app: it can be added to
the Home Screen and can send notifications.

## How it works

**Asking.** Pick the hall you're at and tap "Request a swipe". The request stays
open for 15 minutes.

**Giving.** Tap "I'm at [hall]" when you're there. You're listed for 45 minutes.
If someone asks at that hall, you get a notification and see them in the app.
The first donor to accept gets the request.

**Meeting.** Both people see the hall, where to meet, and each other's first
name. Either one can add a short note ("red backpack") so they're easy to spot.
After the swipe, both tap done. If only one does, it's marked done five minutes
later.

**Location is optional.** If you turn it on, the app uses it to pick the closest
hall for you. That happens on your phone; your location is never sent to the
server. What the server knows is the hall you tapped.

**Only students.** You sign in with an `@umd.edu` or `@terpmail.umd.edu` address
and a 6-digit code sent to it. There are no passwords. Both addresses belong to
the same person, so they sign in to the same account.

## Running it

You need Node 24 or newer and pnpm.

```
pnpm install
pnpm dev
```

Open http://localhost:5173. Sign-in codes aren't emailed in development. They're
printed in the terminal where `pnpm dev` is running, so any `@umd.edu` address
works.

To see a match happen you need two people. Open a second browser profile or a
private window (so it has its own cookies), sign in there with a different
address, check in at a hall in one window and ask for a swipe at the same hall in
the other.

Notifications and location need a secure page. `localhost` counts. A phone on
your Wi-Fi reaching your laptop by IP address doesn't, so on a phone those two
features only work once the app is deployed over HTTPS. Everything else works
either way.

Other commands:

```
pnpm test     # everything outside the React app
pnpm lint
pnpm build    # type-check, then build the app into dist/
pnpm start    # serve dist/ and the API on one port
```

## What's where

```
shared/   the hall list, the timings, API types, distance math (used by both sides)
server/   sign-in, matching, live updates, push notifications, static files
src/      the React app
public/   icons, web app manifest, service worker
scripts/  the `pnpm dev` runner, and a script that redraws the PNG icons
docs/     design notes
```

A few places worth knowing:

- `shared/halls.ts` is the list of dining halls, with where to meet at each one.
  The meeting spots are generic right now ("Front entrance, before the
  registers"). Edit them to say something a student would recognize.
- `shared/rules.ts` has every timing: how long a request stays open, how long a
  check-in lasts, and so on.
- `server/matching.ts` is the whole matching model, with `matching.test.ts`
  beside it. It doesn't know about HTTP.
- `server/app.ts` is the API. Each change is pushed to the people it affects over
  a server-sent event stream, and by web push to phones that have notifications
  on.

Data lives in one SQLite file (`data/swipeshare.db` by default), created on first
run.

## Settings

All optional in development. Copy `.env.example` to `.env` to change them.

| Variable        | What it does                                                                           |
| --------------- | -------------------------------------------------------------------------------------- |
| `PORT`          | Port to listen on. 5173 for `pnpm dev`, 3000 for `pnpm start`.                         |
| `HOST`          | Interface to listen on. `pnpm dev` stays on `127.0.0.1` unless you change it.          |
| `APP_URL`       | Where the app is served, like `https://swipeshare.example`. Set this in production.    |
| `SMTP_URL`      | Mail server for sign-in codes, like `smtps://user:pass@smtp.example.com`.              |
| `MAIL_FROM`     | The From line on those emails.                                                         |
| `EMAIL_DOMAINS` | Who can sign in. Defaults to `umd.edu,terpmail.umd.edu`.                               |
| `DATABASE_PATH` | Where the SQLite file goes.                                                            |
| `VAPID_SUBJECT` | A `mailto:` or URL that push services can contact you at.                              |
| `TRUST_PROXY`   | Behind a proxy, the header with the visitor's address. `1` means `X-Forwarded-For`.    |

## Deploying

It's one Node process and one file on disk.

```
pnpm install
pnpm build
APP_URL=https://your-domain SMTP_URL=smtps://... MAIL_FROM="SwipeShare <you@your-domain>" pnpm start
```

The same settings can go in a `.env` file instead.

- It has to be served over HTTPS. Browsers won't allow notifications, location or
  the service worker otherwise.
- `pnpm start` won't run without `SMTP_URL`, because without it nobody could sign
  in. To try the built app on your own machine, put `MAIL_TO_CONSOLE=1` in `.env`
  and codes are printed in the terminal like they are in development.
- Keep the SQLite file on a disk that survives restarts. It also holds the keys
  that push subscriptions are tied to.
- If there's a proxy in front, turn off response buffering for `/api/events` and
  give it a long read timeout. That's the live connection. Also set
  `TRUST_PROXY` to the header the proxy puts the visitor's address in, or every
  visitor looks like the same address to the rate limits. Pick a header the
  proxy always writes itself, like `X-Real-IP` with nginx. `TRUST_PROXY=1` reads
  `X-Forwarded-For`, which most proxies only add to, so a visitor can fake it.
- Run a single instance. Live connections and rate limits are kept in memory.

### On Fly.io

`Dockerfile` and `fly.toml` set this up on [Fly.io](https://fly.io) as one small
machine that stays on, with the database on a volume. You need a Fly account
and [flyctl](https://fly.io/docs/flyctl/install/). From this folder:

```
fly auth login
fly apps create swipeshare
fly secrets set SMTP_URL="smtps://user:pass@smtp.example.com" MAIL_FROM="SwipeShare <you@your-domain>"
fly deploy --ha=false
```

That puts the app at `https://swipeshare.fly.dev`. From then on, `fly deploy`
updates it from whatever is in this folder.

- App names are unique across all of Fly. If `swipeshare` is taken, pick another
  and put it in `fly.toml` in two places, `app` and `APP_URL`, before deploying.
- The first deploy creates the volume the database lives on. Fly keeps a daily
  snapshot of it for five days.
- There has to be exactly one machine, because live connections are kept in
  memory. `--ha=false` keeps Fly from starting a spare, and `fly.toml` keeps the
  one from being stopped when nobody's connected.
- No mail account yet? Run `fly secrets set MAIL_TO_CONSOLE=1` instead of the
  mail line, and the codes show up in `fly logs`. That only works for trying it
  out yourself: nobody else can read your logs.
- For your own domain, run `fly certs add your-domain`, change `APP_URL` in
  `fly.toml` to match, and deploy. Sign-in breaks if the two don't match.
- `fly logs` shows what the server prints. `fly status` shows whether it's up.

## Known limits

- On an iPhone, notifications only work after adding the app to the Home Screen
  (Share, then Add to Home Screen). That's Apple's rule for web apps.
- A phone can't report its location to a website in the background, so "near a
  hall" means "opened the app near a hall". The check-in is what counts.
- There's no reporting or blocking yet, no dining hall hours, and no count of how
  many guest passes someone has left.

## Tech

React, Vite and Tailwind CSS for the app. Plain Node for the server: `node:http`,
`node:sqlite`, server-sent events, and TypeScript run directly without a build
step. The only server dependencies are `web-push` and `nodemailer`.
`node:sqlite` is still marked experimental in Node 24; all database access goes
through `server/db.ts` if that ever needs to change.

---

SwipeShare is a student project. It isn't affiliated with or endorsed by the
University of Maryland or UMD Dining Services.
