# TAKEOVER — SAKAY (Sakay Cebu)

| | |
|---|---|
| **Tab title** | SAKAY |
| **Original session** | `ses_eee4c0171ffecq6Ff2AIx2uqXW` |
| **This directory** | `C:\Users\grimm\.local\share\opencode\worktree\d066ac\hidden-comet` |
| **Canonical copy** | `C:\Users\grimm\Desktop\MY WORKSPACE\smart-mobility` (+ `smart-mobility-backup-20261006-2239`) |
| **History status** | Chat history was lost in the Nov 25 2026 database corruption. The tab exists again but has 0 messages. **The project itself is fully intact** — this directory is a complete copy (made 2026-11-27) of the canonical source. |

## What this project is

**Sakay Cebu** — an inclusive, privacy-preserving, crowdsourced real-time transit & traffic **PWA for Metro Cebu**, built as the software artifact of a Grade 12 STEM research paper. Drivers/passengers opt-in to share live GPS probes; students see jeepney/bus positions and Heavy/Moderate/Flowing traffic. No fake data: the Philippines has no GTFS-Realtime feed, so the app crowdsources probes and uses Helsinki (HSL) + Netherlands (OVapi) keyless feeds as live international proof of the same pipeline.

Deployed on **Vercel** as project `sakay` (`prj_OGPXc81DHNg5VDZRrmxLK9SMmvNO`, region `sin1`). Source is at build **v58** (`public/sw.js` `VERSION = 'sakay-v58'`) — note `SAKAY-PROJECT-DOSSIER.txt`'s changelog only reaches **v53**, so v54–v58 shipped after the dossier was last written.

## Mechanics (how it works)

- **Frontend** — vanilla ES5, no framework. `public/index.html` + `public/app.js` (~222 KB client logic): Leaflet map (vendored in `public/vendor/`), bottom-sheet mobile UI, zero-knowledge viewing (geofence Haversine filtering happens **on-device**; the server never sees viewer coordinates), share toggle with rotating pseudonyms, first-run tour, account panel.
- **Backend** — Vercel serverless functions in `api/`:
  - `transit.js` — GTFS-Realtime protobuf → compact positional-array JSON proxy, ETag/304, 2 s edge cache.
  - `share.js` — crowd probe store. `POST /api/share` upserts one row per contributor (salted SHA-256 pseudonym, rotates every 5 min, 90 s expiry); `GET /api/share` returns all live probes. State lives in **Upstash Redis** (REST) with an in-memory 10 s fallback — serverless lambdas are stateless, Redis makes every user see every user.
  - `drivers.js` — pilot driver registry + PIN-gated verify/reject (verification does NOT gate live sharing — documented honest boundary).
  - `accounts.js` / `verify.js` / `_auth.js` / `_db.js` — opt-in identity layer: signup/login (scrypt), JWT sessions (`SAKAY_JWT_SECRET`), verification queue with on-device-downscaled document images stored as data URLs, account delete.
- **PWA** — `public/sw.js`: offline-first, versioned shell (`sakay-v58`), map tiles stale-while-revalidate, `/api/share` **never** cached. Update banner when a new SW takes over.
- **Admin** — `public/admin.html`: username/password gated (`SAKAY_ADMIN_USER`/`SAKAY_ADMIN_PASS`), plate registry + verification queue.
- **Tooling** — `tools/serve-local.js` (`npm start` → `http://127.0.0.1:8787`, mounts all `/api/*` locally), test suites (`tools/test.js`, `test-sw.js`, `test-accounts.js`, `test-tour.js`, `check-theme.js` — the last one is the regression-lock suite), `sim-share.js` (two-device antipode simulation), `bench.js`, `tools/research/` (Cebu geocoding, PH feed probes).

## Run it

```bash
npm install          # node_modules was NOT copied; package-lock.json is here
npm start            # → http://127.0.0.1:8787
npm test             # full suite (API + SW + accounts + tour + theme locks)
```

Windows gotcha (from README): Hyper-V excludes port ranges that shift per reboot — if start fails with `EACCES`, run `$env:PORT = 30000; npm start`.

Deploy (needs a fresh Vercel token — see warnings): `npx vercel --yes --prod --token $TOKEN`.

## ⚠️ Ops warnings (from the dossier — still true)

1. **The Vercel token that appears in `PROJECT-ALL-SOURCES.txt` is burned — rotate it** (Vercel → Settings → Tokens) before any deploy.
2. Set a real `SAKAY_ADMIN_PIN` in Vercel env vars (Production + Preview); `1234` is the public default.
3. `SAKAY_ADMIN_USER/PASS` + `SAKAY_JWT_SECRET` + `UPSTASH_REDIS_REST_URL/TOKEN` must be set in Vercel env for prod behavior.
4. Dossier suggests switching `admin.html` PIN storage from `localStorage` to `sessionStorage` — check whether v54–v57 already did this.

## Known state & next steps

- All P0 bugs, P1 hardening and P2 dead-code items in the dossier were **fixed and verified** (see "VERIFICATION NOTE" + changelog rounds in `SAKAY-PROJECT-DOSSIER.txt`).
- Every deploy bumps the version in **four places together**: `sw.js` `VERSION`, `index.html` `/app.min.js?v=N`, `sw.js` `SHELL_ASSETS`, and the `check-theme.js` assertion.
- Open threads from the dossier's UPGRADES section: U1 traffic pills honesty, U2 plan "last seen" as place names, U3 lock fixes into `check-theme.js`, U4 the verified-driver paragraph.
- The real next milestone is the **Cebu pilot**: terminal-standby driver participation per the paper's Appendix A protocol (consent + confidentiality templates are in the research paper, not in this repo).
- The research paper itself: `C:\Users\grimm\Desktop\MY WORKSPACE\Sakay_Cebu_Research_Paper.docx`. App data export: `C:\Users\grimm\Desktop\sakay.json` (6 MB), notes: `C:\Users\grimm\Desktop\sakay.txt`.

## Takeover prompt (paste this into the SAKAY tab)

```text
Take over the SAKAY project in this directory (hidden-comet). The previous
session's chat was lost to a database corruption, but the full project source
is here. Read README.md and SAKAY-PROJECT-DOSSIER.txt first — the dossier has
the full audit history and the deploy changelog (source is at v58, the dossier
log ends at v53, so diff-read what v54-v58 changed).

Project: Sakay Cebu, a crowdsourced transit/traffic PWA for Metro Cebu.
Stack: vanilla ES5 frontend (public/), Vercel serverless (api/*.js), Upstash
Redis, offline-first service worker. Version bump = 4 places together
(sw.js VERSION, index.html /app.min.js?v=N, sw.js SHELL_ASSETS, check-theme.js).

Run locally: npm install && npm start -> http://127.0.0.1:8787. Tests: npm test.
Deploy: npx vercel --prod (token must be freshly rotated - the old one is burned;
also set SAKAY_ADMIN_PIN, SAKAY_ADMIN_USER/PASS, SAKAY_JWT_SECRET,
UPSTASH_REDIS_REST_URL/TOKEN in Vercel env).

Before changing code: run npm test and node tools/check-theme.js so we have a
green baseline. Then ask me what to work on. Open threads: dossier UPGRADES
U1-U4, admin.html sessionStorage PIN fix, and the Cebu driver pilot.
```
