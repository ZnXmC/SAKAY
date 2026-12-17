# Sakay Cebu 🚍 — Smart Mobility for All

An inclusive, privacy-preserving, mobile-first **crowdsourced transit & traffic** Progressive Web App (PWA) for **Cebu, Philippines** — developed as the software artifact of the Grade 12 STEM research paper *"Sakay Cebu: Designing an Inclusive, Privacy-Preserving Real-Time Public Transit Tracking Application for Metro Cebu Commuters."*

## What it does

**Real data only — no simulations.** The Philippines publishes no GTFS-Realtime feed, so instead of faking one, Sakay Cebu crowdsources it:

- **Drivers share, students see** — a driver (or any travelling passenger) flips one toggle and their live GPS position is reported while they travel. Students see where jeeps and buses are right now, and how traffic is flowing — anonymously, and off in one tap.
- **Two roles** — *Driver* probes show students where a jeep/bus is; *Passenger* probes add traffic-speed signal from inside commuting vehicles. Both appear as anonymous dots with no identity.
- **Traffic from floating-car data** — the app computes the median speed of nearby probes and reports **Heavy / Moderate / Flowing** traffic (the classic floating-car method; the literature puts optimal probe penetration at 3–8% of vehicles). With fewer than 3 probes it honestly says "No traffic read yet".
- **Terminal quick-jump** — real Cebu places (CSBT South Bus, North Bus Terminal, IT Park, Ayala, Fuente, Colon, SM Seaside, Mandaue, Lapu-Lapu) as one-tap chips, built for the late student heading to a terminal.
- **Mobile-first design** — bottom-sheet layout on phones (map always visible, thumb-reachable controls), 40 px+ touch targets, `safe-area-inset` support for notched devices.
- **Role-shaped pins** — drivers render as mini-jeepney glyphs, passengers as person glyphs; color encodes the device (stable hash into a colorblind-safe palette) so sibling jeeps are told apart.
- **One-tap role fix** — the share card always shows the current role plus a switch naming its destination, so a mis-tap is undone on the spot; Settings mirrors it as explicit pills.
- **First-run tour** — a 5-step spotlight tour after the opening route picker: everything blurs except the live component being explained (Skip on every screen, dots + arrow/Esc keys); re-open anytime from Settings > How to use or `?tour=1`.
- **Live international reference feeds** — Helsinki (HSL) and Netherlands (OVapi) keyless GTFS-Realtime feeds prove the same pipeline at international scale (600–1,900+ live vehicles observed).
- **Low-bandwidth edge proxy** — a Vercel serverless function decodes binary Protocol Buffers into compact positional-array JSON. Measured: ~74 KB protobuf → ~9.8 KB gzipped JSON (**86.7% reduction**); a crowd probe refresh is **~0.3 KB in ~8 ms**.
- **Zero-knowledge viewing** — a viewer's GPS position never leaves the device. Geofence filtering (Haversine) runs 100% in the browser; the server only ever receives feed names.
- **Opt-in sharing with privacy by architecture** — no accounts, no cookies; the client generates a random session token, the server salts and hashes it into a **pseudonym that rotates every 5 minutes**, positions live for **90 seconds** (held in serverless Redis, pruned at read time, never on persistent disk) and are never written to disk. Nobody — including the server — can reconstruct a journey.
- **Offline-first PWA** — app shell precached (versioned), map tiles stale-while-revalidate, transit data network-first with cached fallback. `/api/share` is network-only by design: a stale position would send a student to where a jeep no longer is.
- **WCAG 2.1 AA accessibility** — skip links, ARIA live regions, `aria-pressed` share button, visible focus, reduced-motion & high-contrast support; **axe-core automated audit: 28 passes, 0 violations**.

## The privacy model (two regimes, one app)

| | Viewer (student) | Sharer (driver / passenger) |
|---|---|---|
| Location | stays on device (geofencing on-device) | shared while travelling, opt-in toggle |
| What the server sees | nothing but a feed name | salted-hash pseudonym + position |
| Identity | none | none — token rotates pseudonym every 5 min |
| Storage | n/a | serverless Redis, 90-second expiry, pruned at read time, no persistent disk |
| Off switch | n/a | one tap; page-hide also stops posts |

This is the privacy-by-architecture design defended in the research paper (Ch. 3) and analyzed against the Philippine **Data Privacy Act of 2012 (RA 10173)**.

## Driver participation pilot

Real Cebu data collection is designed around **terminal-standby drivers** — drivers waiting between rush hours at terminals are viable test participants. Any testing follows the protocol in the paper (Ch. 3 + Appendix A):

- **Written confidentiality agreement** signed before any testing session (full template in Appendix A)
- Informed consent per **RA 10173** (checklist + Cebuano briefing option in Appendix A)
- Drivers share via the app toggle during agreed windows only; turning it off stops transmission instantly
- Only pseudonymous positions are collected — no names, no plate numbers, no personal identifiers
- Data-handling rules for the research team (6 items, Appendix A.4)

**Driver registry scope (read this before citing it):** plate registration plus admin verification exist as a *pilot-study record* — they do not gate, badge, or otherwise affect live sharing, which stays a rotating pseudonym for everyone. Stating that boundary plainly is the honest research position; wiring verification into the live feed (opt-in plate check, verified pin badge, plate discarded after lookup) is documented future work, not current behavior.

## Architecture

```
smart-mobility/
├── api/
│   ├── transit.js        # Vercel serverless fn: protobuf → slim JSON (+ETag/304, 2s cache)
│   ├── drivers.js        # Vercel serverless fn: driver registry + PIN-gated verify/reject
│   └── share.js          # Vercel serverless fn: crowdsourced probe store
│                         #   POST /api/share (report) · GET /api/share (live crowd)
│                         #   shared Redis (Upstash REST) w/ in-memory fallback,
│                         #   pseudonymized, 90s expiry, cross-instance visible
├── public/               # static app (Vercel outputDirectory)
│   ├── index.html        # mobile-first app shell (share toggle, bottom sheet, safe-area)
│   ├── app.js            # client logic: zero-knowledge viewing + opt-in sharing
│   ├── sw.js             # service worker (offline-first; /api/share never cached)
│   ├── admin.html        # PIN-gated driver verification panel
│   ├── manifest.webmanifest
│   ├── icons/            # PWA icons (192/512/maskable + SVG)
│   ├── vendor/           # Leaflet + axe-core, vendored (no CDN)
│   └── audit.html        # axe-core WCAG audit harness
├── docs/figures/         # paper screenshots (desktop + mobile Cebu, international)
├── tools/                # dev server, tests, bench, research scripts
│   └── research/         # PH feed probes, Cebu place geocoding (Nominatim)
├── vercel.json           # schema-validated (outputDirectory pinned)
├── LICENSE               # MIT
└── package.json
```

## Run locally

```bash
npm install
npm start          # → http://127.0.0.1:8787
```

**Windows note:** Hyper-V excludes port ranges that **shift per reboot** — if the start fails with `EACCES`, check exclusions with `netsh interface ipv4 show excludedportrange protocol=tcp` and start on a free port:

```powershell
$env:PORT = 30000   # or whichever port is free
npm start
```

Tests and benchmark:

```bash
npm test           # 16 API tests (share roundtrip/upsert/validation/expiry/stop + cross-instance + resilience + live feeds + ETag) + 13 SW offline tests + 41 account tests + 37 tour tests + static theme/a11y checks
npm run test:sw    # 13 service-worker offline tests (incl. /api/share + account APIs never cached)
npm run test:accounts  # 41 account tests: signup/login/JWT/verify/linked feed/delete
npm run sim        # antipode two-device share simulation, desktop + mobile profiles (local only; --fast skips the 100 s leg)
npm run bench      # share roundtrip + payload reduction + latency (BASE_URL env to override port)
```

## Deploy to Vercel

1. Push this folder to a GitHub repo
2. Create a **free Redis database** at [upstash.com](https://upstash.com) (Free tier: 256 MB, 500K commands/month, no credit card). Pick the region closest to your users — **Singapore (`ap-southeast-1`)** for Cebu, matching the function region below.
3. Copy the database's **REST URL** and **REST token** (Upstash console → your database → REST API section)
4. On [vercel.com](https://vercel.com) → **Add New Project** → import the repo
5. Framework Preset: **Other** — no build step
6. **Environment Variables** (Project → Settings → Environment Variables) — add to **Production, Preview, and Development**:
   - `UPSTASH_REDIS_REST_URL` — e.g. `https://useful-trout-12345.upstash.io`
   - `UPSTASH_REDIS_REST_TOKEN` — the REST token from the Upstash console
   - `SAKAY_ADMIN_USER` + `SAKAY_ADMIN_PASS` — hardcoded student-admin login (no signup exists for admin). Without these the admin panel shows a warning and falls back to dev defaults — set them before real use.
   - `SAKAY_JWT_SECRET` — long random string signing account + admin sessions. Without it, dev fallback is used — set it before real use.
7. **Deploy** — `api/*.js` → `/api/*` automatically; `public/` is served statically

Or with the CLI:

```bash
npm i -g vercel
vercel           # preview
vercel --prod    # production
```

**Why Upstash?** Vercel serverless functions are stateless — each lambda instance holds its own RAM. Without a shared store, a probe posted on one instance would be invisible to viewers served by another. Upstash Redis (HTTP-based, free tier) is the shared state: **every user sees every other user**. The function region is pinned to `sin1` (Singapore) in `vercel.json` — keep the Upstash database in the same region so each Redis hop is a few ms.

**Free-tier cost engineering** (500K commands/month):
- Viewers: the feed GET is edge-cached for 2 s (`s-maxage=2`) — 100 viewers polling cost the same as 1
- Sharers: exactly **1 Redis command per position report** (a single `HSET` upsert); posts are client-rate-limited to one per 4 s
- Shared salt: read once per 5-minute window, cached in the lambda for 4 minutes
- Probes: pruned server-side at read time (90 s logical expiry) — Redis never accumulates dead rows beyond one poll interval
- If Redis is unreachable or the quota is exceeded, the endpoint **degrades to the in-memory store** for 10 s at a time — the app keeps working (with the old per-instance behavior) instead of erroring

**Pre-deploy verification already done in this repo:**
- `vercel.json` validated against the official schema (all keys recognized)
- `api/transit.js` dependency trace verified with `@vercel/nft` — `gtfs-realtime-bindings` + `protobufjs` bundle cleanly
- `outputDirectory: "public"` pinned so the deploy never depends on dashboard preset auto-detection
- Cross-instance visibility + Redis-failure fallback covered by integration tests (tests 5/5b) with a faithful Redis mock

## API

- `GET /api/transit?feed=<id>` — feeds: `helsinki-vehicles`, `helsinki-trips`, `helsinki-alerts`, `netherlands-vehicles` (comma-separated for multi). Returns `{ header, schema, statusNames, vehicles|trips|alerts, count, label, sourceBytes }` with `ETag`/`304` support.
- `POST /api/share` — body `{ token (8–64 chars), role: "driver"|"passenger", lat, lon, speedKph?, heading?, link? }`. Returns `{ ok, live, ttlMs }`. One row per contributor (upsert by pseudonym). `link` is an optional account link token (from `/api/accounts` action `link`); valid links stamp `uid` onto the row, anything else shares anonymously as before.
- `GET /api/share` — returns `{ schema, probes: [[pid, role, lat, lon, speedKph, heading, ts, label, demo, uid, nick, v]], count, drivers, passengers, demo, backend, degraded, serverTime }` — all live probes, positional-array wire format. `uid`/`nick`/`v` ride along only for account-linked rows (opt-in identity); anonymous rows carry `''`/`''`/`0`. Edge-cached 2 s (`s-maxage=2`) so viewer count doesn't multiply origin load.

## Accounts, verification, face (opt-in identity layer)

Anonymous viewing and sharing always work with no account. Signing in (header **Sign in** button) adds a nickname + profile picture to your pin and unlocks admin verification:

- **Sign up** (passenger or driver): unique username, email, 8+ character password (scrypt-hashed server-side, never stored plain), nickname, mandatory profile picture (downscaled on-device to 128px). Auto-login on success; later logins use username **or** email + password.
- **Verification** (Account panel → Verify account): drivers submit one form (full name = license, license number + photocopy, GCash/bank account whose name must match, LTFRB plate/operator/case/route + certificate, OR/CR image, operator ID, optional CPC + Academy ID). Passengers submit a school-ID photo, a government-ID photo, or student-ID + birthdate. Photos are downscaled on-device (1024px) and stored as data URLs; the admin fetches them one at a time.
- **Account panel** (header **Sign in** button or Settings → Account): profile, verification state, nickname/email/picture editing, password change (current required), logout, full account delete (password + double-tap; erases profile and documents; shared probes decay within 90 s). Settings itself keeps a single Account row that opens this panel — map settings stay about the map.
- **Map**: linked pins show the nickname + a Verified badge on cards and in tap popups (picture lazy-loads on popup open so the 2 s feed stays tiny).
- **Admin** (`/admin.html`): username + password (the hardcoded env credentials). Drivers plate-registry tab (unchanged) + Verifications tab (pending queue, full form + document viewer, approve/reject with note).
- **Stale-tab protection**: when a newer service worker takes over, a one-tap "New version ready → Update now" banner appears (a stale tab running old code is the classic "nothing happens" report). Settings → App version names the running build (`v46`…) so reports are diagnosable; hard-refresh once after each deploy regardless.

Deliberate stack choices (spec deviations, all for reliability on the free tier): vanilla ES5 + the existing design system instead of React/Tailwind (keeps the offline PWA light and every regression lock green); Upstash Redis instead of MongoDB (already the shared store); Node `crypto.scrypt` instead of bcrypt (built-in, no native dependency to break serverless); downscaled data-URL documents in Redis instead of Vercel Blob (works with zero extra env config; per-doc 256 KB cap); school ID is a verification document (it cannot authenticate a login — login stays username/email + password).

## Privacy

- **Viewing:** the transit endpoint receives only a feed name. No cookies, no analytics, no user coordinates.
- **Sharing:** opt-in only. The client's random session token is never stored; the server derives a rotating salted-hash pseudonym (16 hex chars). Positions are held in serverless Redis for 90 seconds (pruned at read time), never persisted to disk, never logged. The paper (Ch. 3) covers the threat model and RA 10173 analysis.
- **Service worker:** `/api/share` responses are never cached — stale positions would mislead students.

## Data & licenses

- Cebu place coordinates (terminals, stations) via OpenStreetMap Nominatim (ODbL)
- GTFS-Realtime reference feeds: HSL (Helsinki) & OVapi (Netherlands) — open data
- Map tiles & Leaflet: © OpenStreetMap contributors
- Floating-car traffic methodology: Zhang, Zhou, Zhang, Wang & Nie (2025), *Journal of Traffic and Transportation Engineering (English Edition)*, 12(4)
- This code: MIT
