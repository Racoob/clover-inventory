# Clover Inventory (Clouds Smoke Shop)

Phone web app for a vape/smoke shop's Clover inventory: see stock, adjust counts,
track back-room boxes, get Restock/Reorder warnings, track orders. The owner is not a
developer; explain things in plain language and keep changes small and safe.

Live app: https://clover-inventory.cloudssmokeshop.workers.dev
Setup/usage guide for the owner: `SETUP.md` (keep it updated when behavior changes).

## Working from two computers

This project is edited from two computers. Always pull the latest from GitHub before
starting, and always commit and push to the main branch when done. Cloudflare deploys
automatically from main.

## How it's built

- **Cloudflare Worker** (`src/worker.js`) serves the app and the `/api/*` routes.
  Holds the Clover token; the phone never sees it. All API calls need the
  `X-App-Password` header.
- **Static app** in `public/` (plain HTML/CSS/JS, no build step): `index.html`,
  `app.js`, `style.css`, `sw.js` (service worker), `rules.js`.
- **`public/rules.js`** holds the Restock/Reorder rules and is shared by the app and
  the worker (`import "../public/rules.js"` sets `globalThis.InvRules`). Change rules
  there only, so both sides always agree.
- **Cloudflare KV** (binding `KV`): per-location settings at `settings:<locId>`:
  `back` (boxes in back room), `itemRules`, `categoryRules`, `orders`, `lastShelf`,
  `ignored`. Also `alerted:<locId>` (which reorder alerts were already sent) and,
  in demo mode, `demo:items:<locId>`.
- **Cron every 30 min** (`scheduled`): applies shelf changes, clears arrived orders,
  pushes Reorder alerts via ntfy.
- **Secrets** (never in files): `APP_PASSWORD`, `CLOVER_LOCATIONS` (JSON list of
  `{id, name, merchantId, token, region}`), `NTFY_TOPIC`. While `CLOVER_LOCATIONS`
  is unset the app runs a "Clouds Smoke Shop" demo with sample items.

## Shop rules (decided with the owner, don't change without asking)

- Clover's count = **shelf only**. Back-room stock lives only in this app, in boxes.
- **Restock** = shelf <= restock level AND boxes in back -> "bring out a box"
  (one box at a time; no "how many to bring out" math).
- **Reorder** = shelf <= reorder level AND nothing in back -> phone alert.
  Disposable vapes: restock at 3, reorder at 4, 5 per box (some boxes are 4/6/10:
  set per item). Other categories have starting levels in `rules.js`.
- Levels are set **per item only** in the UI (no "save for whole category" button).
- When the shelf count goes up by at least half a box's worth (in the app or on the
  Clover station), take that many boxes off the back automatically.
- **Ordered** clears automatically when the shelf rises above its lowest point since
  ordering, or when the total (shelf + back) rises. Reorder list hides ordered items.
- **Stop reordering** (discontinued items): never in Reorder, never alerts; Restock
  still works while boxes remain.
- App auto-refreshes every 2 min while open (skips while typing); pull-to-refresh.

## Look and feel

Matte black with orange accent (`--accent: #ff7a1a`). Restock = yellow, Reorder = red,
Ordered = silver. Clean and understated: **no emojis**, nothing flashy. Mobile first
(iPhone); tap targets at least 44-48px; no horizontal overflow.

## Making changes

1. Edit files. Run `node --check` on any JS you touch.
2. Test locally: `npx wrangler dev` (uses `.dev.vars` for `APP_PASSWORD`; create it
   locally with `APP_PASSWORD=demo123` if missing, it's git-ignored). Demo data only.
3. **Bump the version** whenever anything in `public/` changes, or phones may keep an
   old copy: change every `?v=N` in `public/index.html` and `CACHE = "inventory-vN"`
   in `public/sw.js` to the next number.
4. Deploy: `npx wrangler deploy` (cloud sessions need `CLOUDFLARE_API_TOKEN` and
   `CLOUDFLARE_ACCOUNT_ID` set in the environment).
5. After a demo-data schema change, reset demo keys:
   `npx wrangler kv key delete <key> --binding KV --remote`
   (`demo:items:demo`, `settings:demo`, `alerted:demo`). Never do this once a real
   Clover location is connected: real `settings:<id>` holds the owner's data.
6. Update `SETUP.md` if the owner-facing behavior changed.

Never commit secrets (Clover token, app password, ntfy topic, Cloudflare token).
