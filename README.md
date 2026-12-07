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

**Messaging.** Once they're matched, the two can message each other in the app,
so nobody has to hand out a phone number to say "I'm at the side door". The
things people say most ("I'm here", "On my way") take one tap. Each side can see
whether the other has read a message. The conversation is deleted when the match
ends, whichever way it ends.

**Location is optional.** If you turn it on, the app uses it to pick the closest
hall for you. That happens on your phone; your location is never sent to the
server. What the server knows is the hall you tapped.

**Anyone can sign in.** You sign in with Google, and any Google account works.
The only thing the app asks Google for is your email address. A UMD account has
two addresses, one ending in `@terpmail.umd.edu` and one in `@umd.edu`. Both
belong to the same person, so they sign in to the same account. A server that
isn't set up for Google emails a 6-digit code to your address instead.

## Running it

You need Node 24 or newer and pnpm.

```
pnpm install
pnpm dev
```

Open http://localhost:5173. Unless you've set up Google sign-in (see
[Settings](#settings)), development signs you in with a code, and the code isn't
emailed. It's printed in the terminal where `pnpm dev` is running, so any
address works, even a made-up one.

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
  check-in lasts, and so on. The longest a message can be is there too.
- `server/matching.ts` is the whole matching model, messages included, with
  `matching.test.ts` beside it. It doesn't know about HTTP.
- `server/app.ts` is the API. Each change is pushed to the people it affects over
  a server-sent event stream, and by web push to phones that have notifications
  on.
- `server/google.ts` is the trip to Google's sign-in page and back, and the
  checks on what comes back. `server/auth.ts` has the emailed codes and the
  sessions.

Data lives in one SQLite file (`data/swipeshare.db` by default), created on first
run.

## Settings

All optional in development. Copy `.env.example` to `.env` to change them.

| Variable               | What it does                                                                           |
| ---------------------- | -------------------------------------------------------------------------------------- |
| `PORT`                 | Port to listen on. 5173 for `pnpm dev`, 3000 for `pnpm start`.                         |
| `HOST`                 | Interface to listen on. `pnpm dev` stays on `127.0.0.1` unless you change it.          |
| `APP_URL`              | Where the app is served, like `https://swipeshare.example`. Set this in production.    |
| `GOOGLE_CLIENT_ID`     | With the secret below, turns on signing in with Google.                                |
| `GOOGLE_CLIENT_SECRET` | The other half. Keep it out of git.                                                    |
| `SMTP_URL`             | Mail server for sign-in codes, like `smtps://user:pass@smtp.example.com`.              |
| `MAIL_FROM`            | The From line on those emails.                                                         |
| `EMAIL_DOMAINS`        | The school's domains, treated as one mailbox. Defaults to `umd.edu,terpmail.umd.edu`.  |
| `DATABASE_PATH`        | Where the SQLite file goes.                                                            |
| `VAPID_SUBJECT`        | A `mailto:` or URL that push services can contact you at.                              |
| `TRUST_PROXY`          | Behind a proxy, the header with the visitor's address. `1` means `X-Forwarded-For`.    |

### Signing in with Google

With `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` set, the sign-in screen is one
button that goes to Google, and emailed codes are turned off. Any Google account
gets in, a personal Gmail account included, as long as Google has confirmed its
email address.

The two values come from a project in the
[Google Cloud console](https://console.cloud.google.com), which is free:

1. Create a project and open Google Auth Platform.
2. Under Audience, choose External. Internal only lets in accounts from your own
   organization.
3. Under Data Access, add the `openid` and `userinfo.email` scopes. The app asks
   for nothing else.
4. Under Clients, create a client of the type "Web application". Give it an
   authorized redirect URI for each address the app is opened at, with
   `/api/auth/google/callback` on the end. That's
   `https://swipeshare.example/api/auth/google/callback` for the real thing,
   and `http://localhost:5173/api/auth/google/callback` for `pnpm dev`.
5. Copy the client ID and the client secret. The secret is only shown once.

The project can stay in "Testing". An app that only asks for an email address
isn't held to its list of test users.

Google only sends people back to an address on the client's list, letter for
letter. The server makes that address from `APP_URL`. Without `APP_URL`, as in
development, it goes by the address in the browser, so open
`http://localhost:5173` and not `http://127.0.0.1:5173`.

If signing in fails for everyone, look at what the server prints. A wrong secret
is written down there, and so is not being able to reach Google.

## Deploying

It's one Node process and one file on disk.

```
pnpm install
pnpm build
APP_URL=https://your-domain GOOGLE_CLIENT_ID=... GOOGLE_CLIENT_SECRET=... pnpm start
```

The same settings can go in a `.env` file instead.

- It has to be served over HTTPS. Browsers won't allow notifications, location or
  the service worker otherwise.
- `pnpm start` won't run unless there's a way to sign in: the two Google
  settings, or `SMTP_URL` for emailed codes. To try the built app on your own
  machine with neither, put `MAIL_TO_CONSOLE=1` in `.env` and codes are printed
  in the terminal like they are in development.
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
fly secrets set GOOGLE_CLIENT_ID="..." GOOGLE_CLIENT_SECRET="..."
fly deploy --ha=false
```

That puts the app at `https://swipeshare.fly.dev`. From then on, `fly deploy`
updates it from whatever is in this folder.

- The Google client needs `https://swipeshare.fly.dev/api/auth/google/callback`
  on its list of redirect URIs. The steps are under
  [Signing in with Google](#signing-in-with-google).
- App names are unique across all of Fly. If `swipeshare` is taken, pick another
  and put it in `fly.toml` in two places, `app` and `APP_URL`, before deploying.
- The first deploy creates the volume the database lives on. Fly keeps a daily
  snapshot of it for five days.
- There has to be exactly one machine, because live connections are kept in
  memory. `--ha=false` keeps Fly from starting a spare, and `fly.toml` keeps the
  one from being stopped when nobody's connected.
- No Google project yet? Run `fly secrets set MAIL_TO_CONSOLE=1` instead of the
  Google line. Sign-in then goes by code, and the codes show up in `fly logs`.
  That only works for trying it out yourself: nobody else can read your logs.
  For codes sent by real email, set `SMTP_URL` and `MAIL_FROM` the same way.
- For your own domain, run `fly certs add your-domain`, change `APP_URL` in
  `fly.toml` to match, add the new address to the Google client's redirect
  URIs, and deploy. Sign-in breaks if the three don't match.
- `fly logs` shows what the server prints. `fly status` shows whether it's up.

## Known limits

- On an iPhone, notifications only work after adding the app to the Home Screen
  (Share, then Add to Home Screen). That's Apple's rule for web apps.
- Google won't sign anyone in from the browser built into another app, the kind
  that opens when you tap a link in Instagram or Snapchat. The page has to be
  opened in Safari or Chrome.
- A phone can't report its location to a website in the background, so "near a
  hall" means "opened the app near a hall". The check-in is what counts.
- Anyone with an email address can sign in. Nothing checks that they're a UMD
  student.
- There's no reporting or blocking yet, no dining hall hours, and no count of how
  many guest passes someone has left.
- Messages are plain text, 240 characters at most, and a conversation shows its
  newest 50. Nobody looks them over, and with no reporting yet there's no way to
  flag one. They sit in the database as written until the match ends.

## Tech

React, Vite and Tailwind CSS for the app. Plain Node for the server: `node:http`,
`node:sqlite`, server-sent events, and TypeScript run directly without a build
step. The only server dependencies are `web-push` and `nodemailer`.
`node:sqlite` is still marked experimental in Node 24; all database access goes
through `server/db.ts` if that ever needs to change.

---

SwipeShare is a student project. It isn't affiliated with or endorsed by the
University of Maryland or UMD Dining Services.
