# Library Migrator — Local-First Spotify Account Migration Tool

[![CI](https://github.com/Gh-divyansh/spotify-migrator/actions/workflows/ci.yml/badge.svg)](https://github.com/Gh-divyansh/spotify-migrator/actions/workflows/ci.yml)
![Node.js](https://img.shields.io/badge/Node.js-24%2B-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white)
![Next.js](https://img.shields.io/badge/Next.js-16-000000?logo=next.js&logoColor=white)
![Fastify](https://img.shields.io/badge/Fastify-5-000000?logo=fastify&logoColor=white)
![Prisma](https://img.shields.io/badge/Prisma-6.19-2D3748?logo=prisma&logoColor=white)
![Vitest](https://img.shields.io/badge/Tests-41%20passing-6E9F18?logo=vitest&logoColor=white)
[![License: MIT](https://img.shields.io/badge/License-MIT-1db954.svg)](./LICENSE)

A production-grade, **local-first** monorepo for safely inspecting, snapshotting, matching, migrating, verifying, and reporting supported user data from a **SOURCE** (old) Spotify account to a **DESTINATION** (new) Spotify account.

Zero Redis. Zero Docker. Zero cloud hosting. Your source account is **strictly read-only**, and OAuth credentials stay encrypted at rest on localhost using **AES-256-GCM**.

---

## Architecture

```mermaid
flowchart LR
  Web["apps/web\nNext.js 16 + Tailwind v4\n(localhost:3000)"]
  API["apps/api\nFastify 5 + Zod\n(127.0.0.1:4000)"]
  Worker["apps/worker\nPersistent Job Runner\n(SQLite-backed queue)"]
  DB[("SQLite (WAL mode)\nPrisma 6.19 ORM\nAES-256-GCM vault")]
  Spotify["Spotify Web API (v1)\n2026 Personal Tier"]

  Web -->|"REST (CORS locked)"| API
  API -->|"Read / Write"| DB
  Worker -->|"Poll / Checkpoint / Recover"| DB
  API -->|"PKCE OAuth + GET only on SOURCE"| Spotify
  Worker -->|"Batched writes to DESTINATION"| Spotify
```

---

## Engineering Highlights & Real-World Findings

- **Built against Spotify’s 2026 Web API changes:**
  - Personal Tier rules (app owner requires Spotify Premium, 5-user allowlist cap).
  - Consolidated **`PUT /me/library`** & **`GET /me/library/contains`** (max 40 URIs/request) for Liked Songs, Saved Albums, and Followed Artists.
  - **`POST /me/playlists`** and **`POST /playlists/{playlist_id}/items`** (max 100 URIs/request) instead of legacy removed endpoints.
  - Live **Capability Registry** distinguishing `SUPPORTED`, `UNSUPPORTED`, `PERMISSION_DENIED`, `RESTRICTED_BY_TIER`, `NOT_YET_TESTED`, and `TEMPORARILY_UNAVAILABLE` without mutating user accounts.
- **Security by design:**
  - Dual independent **OAuth 2.0 Authorization Code + PKCE (`S256`)** flows with single-use `timingSafeEqual` CSRF state protection and `409` guards preventing connecting the same account twice.
  - Separate `OAuthCredential` table encrypting tokens at rest with **AES-256-GCM** (random 12-byte IV, authenticated 16-byte tag); master key never touches SQLite.
  - Localhost-only API binding (`127.0.0.1`), `@fastify/helmet`, origin-predicate CORS, redacted `Authorization`/`Cookie` logs, and path-traversal-guarded exports.
- **Idempotent, crash-recoverable worker:**
  - Persistent SQLite-backed job queue (`WAL` mode + `busy_timeout = 5000`) with unique `idempotencyKey` per playlist creation and batch write.
  - Preserves exact playlist track ordering and repeated tracks; stops before later batches on failure so ordering is never corrupted.
  - Startup recovery resets orphaned `IN_PROGRESS` operations so interrupted migrations resume without duplicating completed work.
- **Real-world performance lesson caught on a live library (39 playlists, 3,427 unique tracks, 621 Liked Songs, 9 albums, 92 artists):**
  - Initial matching called `GET /search` sequentially for every track — hitting slow latency and leaving matching incomplete when migration started.
  - Fixed by preferring **global Spotify IDs (`EXACT_ID`) directly first** (falling back to conservative `GET /search` only when an ID is absent), cutting match time from 20+ minutes to **seconds** with zero unnecessary search calls, plus adding a `409 matching_incomplete` guard on `POST /migration/start` so empty playlists can never be migrated silently.
- **Honest UX & built-in User Guide (`/guide`):**
  - Live 6-step pipeline stepper on `/`, playlist names + mini progress bars + Spotify links on `/progress`, side-by-side ambiguous review cards on `/preview`, full tabbed verification report on `/report`, and a dedicated `/guide` page with troubleshooting & capability matrix.

---

## Project Structure

```text
spotify-migrator/
├── apps/
│   ├── web/        # Next.js 16 (App Router) + React 19 + TypeScript + Tailwind CSS v4 + Lucide
│   ├── api/        # Fastify 5 REST API + Zod validation + OAuth PKCE + scanner/matcher/reports
│   └── worker/     # Persistent SQLite-backed worker orchestrator & batch processors
├── packages/
│   ├── database/   # SQLite + Prisma 6.19 ORM + AES-256-GCM crypto + repositories
│   └── spotify/    # Spotify Web API client, PKCE OAuth, pagination, matcher, capabilities, writers
├── .github/workflows/ci.yml
├── data/           # Local SQLite database (gitignored)
├── exports/        # Local JSON library snapshots (gitignored)
├── reports/        # Generated migration & history reports (gitignored)
├── LICENSE         # MIT
└── package.json
```

---

## Requirements

- **Node.js** `>= 24.0.0` (verified on `v24.13.1`)
- **npm** `>= 11` (workspaces)
- A **Spotify Developer application** with active Premium on the app owner account

---

## Quick Start

### 1. Install dependencies
```bash
npm install
```

### 2. Create a Spotify Developer Application
1. Go to <https://developer.spotify.com/dashboard> and create an app.
2. Add the exact Redirect URI:
   ```text
   http://127.0.0.1:4000/auth/spotify/callback
   ```
3. Under **User Management**, allowlist both your **SOURCE** and **DESTINATION** Spotify accounts (name + email).
4. Copy the app's **Client ID**.

### 3. Configure `.env`
```bash
cp .env.example .env
```
Generate a 32-byte (64-hex-character) encryption master key:
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```
Populate `.env`:
```env
SPOTIFY_CLIENT_ID=<your-client-id>
SPOTIFY_CLIENT_SECRET=<optional-for-pkce>
SPOTIFY_REDIRECT_URI=http://127.0.0.1:4000/auth/spotify/callback
DATABASE_URL=file:../../../data/spotify-migrator.db
TOKEN_ENCRYPTION_KEY=<64-hex-character-key>
APP_BASE_URL=http://localhost:3000
API_BASE_URL=http://127.0.0.1:4000
API_HOST=127.0.0.1
API_PORT=4000
```
> `DATABASE_URL` resolves relative to `packages/database/prisma/schema.prisma`, so `file:../../../data/spotify-migrator.db` points to `<repo-root>/data/spotify-migrator.db`. `api`, `worker`, and Prisma scripts load `../../.env` automatically via Node.js `--env-file-if-exists`.

### 4. Initialize SQLite & start
```bash
npm run db:migrate
npm run dev
```
Open <http://localhost:3000>.

---

## Guided Workflow

1. **Accounts (`/accounts`):** Connect **SOURCE** and **DESTINATION** separately, then run **Test Capabilities**.
2. **Scanner (`/scanner`):** Scan `SOURCE` read-only into SQLite + `exports/snapshot-<id>.json`. Optionally drop a Spotify `StreamingHistory*.json` file to generate a **local-only** listening history report.
3. **Preview (`/preview`):** Run matching, review any `AMBIGUOUS` tracks side-by-side (**Approve** / **Reject**), and inspect unsupported operations.
4. **Progress (`/progress`):** Choose modules (`Playlists`, `Liked Songs`, `Saved Albums`, `Followed Artists`), start the worker, and monitor live per-playlist progress with safe **Pause / Resume / Cancel**.
5. **Report (`/report`):** Click **Verify Destination** to compare counts and flag playlist mismatches, inspect missing/unmatched items, and export **CSV** or **JSON**.
6. **User Guide (`/guide`):** Built-in setup checklist, support matrix, and interactive troubleshooting FAQ.

---

## Commands

| Command | Description |
| --- | --- |
| `npm run dev` | Run `web` (`:3000`), `api` (`127.0.0.1:4000`), and `worker` concurrently |
| `npm run dev:web` | Run Next.js dashboard |
| `npm run dev:api` | Run Fastify API server |
| `npm run dev:worker` | Run background migration worker |
| `npm run build` | Build all workspaces (`database`, `spotify`, `api`, `worker`, `web`) |
| `npm run lint` | Run ESLint across the repository |
| `npm run typecheck` | Run TypeScript `--noEmit` across all workspaces |
| `npm run test` | Run Vitest suite (mocked Spotify APIs + temp SQLite DBs) |
| `npm run db:generate` | Regenerate Prisma Client |
| `npm run db:migrate` | Apply Prisma migrations to SQLite |
| `npm run db:studio` | Open Prisma Studio |

---

## REST API Reference

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/health` | Service health & configuration booleans (never exposes secrets) |
| `GET` | `/auth/spotify/connect?role=source\|destination` | Start PKCE OAuth flow (`format=json` returns URL instead of 302) |
| `GET` | `/auth/spotify/callback` | CSRF-validated OAuth callback; encrypts & stores credentials |
| `GET` | `/accounts` | List connected accounts (public profile fields only) |
| `DELETE` | `/accounts/:role` | Disconnect account and delete stored OAuth credentials |
| `GET` | `/capabilities` | Read stored capabilities (`?refresh=true` runs safe probes) |
| `POST` | `/capabilities/check` | Run safe read-only probes & persist to SQLite |
| `POST` | `/migration/scan` | Read-only scan of `SOURCE` + JSON backup in `exports/` |
| `GET` | `/migration/snapshots/latest` | Latest completed snapshot inventory |
| `POST` | `/migration/match` | Match tracks, albums, and artists (`EXACT_ID` first, conservative `/search` fallback) |
| `GET` | `/migration/preview` | Source vs destination counts, matches, ambiguous samples, unsupported ops |
| `GET` | `/migration/matches` | Paginated match records (`?status=&limit=&offset=`) |
| `POST` | `/migration/matches/:matchId/review` | Approve or reject an ambiguous match |
| `POST` | `/migration/start` | Create persistent job + ordered tasks (`409` on conflict or incomplete matching) |
| `POST` | `/migration/pause` | Pause active job |
| `POST` | `/migration/resume` | Re-queue paused/failed job for worker pickup |
| `POST` | `/migration/cancel` | Cancel active job |
| `GET` | `/migration/status` | Job state, enriched task labels, progress counts, recent errors |
| `GET` | `/migration/report` | Generate/persist report (`?verify=true` probes destination) |
| `GET` | `/migration/export/json` | Download report as JSON attachment |
| `GET` | `/migration/export/csv` | Download report as escaped CSV attachment |
| `POST` | `/history/import` | Parse Spotify history JSON export into local report (never imported to Spotify) |

---

## Known Spotify API Restrictions

- **Personal Tier (formerly Development Mode):** App owner requires active **Spotify Premium**; maximum **5 authorized users** in the Developer Dashboard.
- **Not supported by Spotify Web API (reported explicitly, never faked):**
  - Followers list and transfer.
  - Importing full listening history into Spotify (local archival JSON report only).
  - Personalized recommendations and playback statistics.
  - Preserving original `added_at` timestamps on Liked Songs or Saved Albums.
  - Automatic recreation of collaborative playlist state (recreated as private playlists with a warning).
  - Account identity, subscription ownership, offline downloads, local audio files (`is_local: true`), and removed/unavailable catalog items.

---

## Testing & Verification

- **41 Vitest tests across 15 test files** covering OAuth PKCE & CSRF state, AES-256-GCM encryption/tamper rejection, token refresh, pagination loop guards, capability classification, conservative matching, playlist batching/ordering/idempotency, unified `/me/library` batching & conservative artist guard, worker crash recovery, job control API, and report verification/CSV escaping.
- All automated tests mock Spotify API traffic and run against isolated temporary SQLite databases.

---

## Security Notes

- Never commit `.env`, `data/*.db*`, `exports/*.json`, or `reports/*.json|csv` (all ignored in `.gitignore`).
- `OAuthStateStore` is in-memory (single-process localhost API, 10-minute single-use TTL).
- Disconnecting an account (`DELETE /accounts/:role`) permanently deletes its stored `OAuthCredential` row while preserving historical migration reports.

---

## License

[MIT](./LICENSE) © 2026 Divyanshu Tailor
