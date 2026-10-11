@AGENTS.md

# Evolve — slot-manager

EV charging **slot-booking** web app for an Accenture office campus. Users reserve hourly
charging slots; admins manage rules, maintenance, and view analytics. App name is **Evolve**
(package name `slot-manager`, repo folder `equipe-nullPointers`).

## Architecture (important)

This app is **not self-contained** — it depends on an external **CSMS** (charging-station
management system, the "NexLevel" hackathon platform) that lives in a **separate repo**:
`…/Documents/REPO/simulators`.

```
Browser ──> slot-manager (Next.js, :3001) ──REST──> CSMS (:3000) ──OCPP/WS──> charge points (:9000)
                    │                                   │
                    └── Postgres "slotmanager"          └── Postgres "csms"   (both in podman container "evolve-pg")
```

- **slot-manager** owns bookings, users, reliability scores, notifications, rules, analytics.
- **CSMS** owns stations, connectors, charging sessions, RFID tag authorization, OCPP. Only
  two charge points exist there: `CP-NEX-001`, `CP-NEX-002`. **Seed/analytics data must only
  use those two identities** or the dashboard shows stations you can't book.
- The app talks to the CSMS via `lib/csms.ts` (REST). It **degrades gracefully** when the CSMS
  is unreachable (see Degraded mode below).

Ports: **3001** app · **3000** CSMS REST · **9000** OCPP WS · **5432** Postgres · **11434** Ollama.

## Tech stack

Next.js 16 (App Router; `proxy.ts` is the middleware), React 19, TypeScript, Tailwind v4 +
shadcn/radix, Recharts, Prisma on PostgreSQL, JWT auth (`jose` + `bcryptjs`). Local **Ollama**
(`llama3.2:3b`) powers the admin AI Insights.

## Key directories

- `app/` — pages + `app/api/**` route handlers (auth, bookings, transfers, notifications,
  sessions, admin/*, csms/*, simulator/*).
- `lib/` — `csms.ts` (resilient CSMS REST client + circuit breaker), `db.ts` (Prisma singleton),
  `auth.ts`, `grading.ts`, `booking-resolution.ts`, `station-cache.ts`, `booking-auth.ts`,
  `insights.ts`, `ollama.ts`, `notification-scheduler.ts`, `maintenance-scheduler.ts`, `slots.ts`,
  `quota.ts`, `tenure.ts`.
- `instrumentation.ts` — Next boot hook; starts the background pollers (notifications,
  maintenance, station-cache/booking reconciliation, grading).
- `prisma/` — `schema.prisma`, migrations, `seed.ts` (5 base users, pw `evolve123`),
  `seed-analytics.ts`, `seed-demo.ts`.
- `simulator/charge-point` — OCPP 1.6J CLI simulator (talks to the CSMS).

## Environment (`.env`)

```
DATABASE_URL="postgresql://postgres:postgres@localhost:5432/slotmanager?schema=public"
CSMS_BASE_URL="http://localhost:3000/api"
JWT_SECRET="…"
# EVOLVE_AUTH_MODE=enabled   # unset = dev mode (no login wall)
# OLLAMA_URL (default http://localhost:11434), OLLAMA_MODEL (default llama3.2:3b)
```

Seed logins: `admin@accenture.com` (admin) + alice/bob/carol/dan (users), all `evolve123`.

## Run / restart

Postgres and the CSMS must be up first. Data persists in the podman `evolve-pg` container
across stop/start (it has no named volume — do not `podman rm` it or you lose the data).

1. `podman start evolve-pg` (`podman machine start` first if the WSL VM is down)
2. CSMS (own terminal): `cd …/REPO/simulators/csms && npm run dev`
3. App (own terminal): `cd …/equipe-nullPointers && npx next dev -p 3001`
4. Ollama (for Insights): auto-starts on Windows; verify `curl http://localhost:11434/api/tags`

First-time / after `podman rm`: recreate the container, `CREATE DATABASE slotmanager` (+ `csms_test`),
then `npx prisma migrate deploy && npx prisma db seed && npm run seed:demo`. The CSMS recreates
its own schema + stations on boot.

Windows gotcha: a running `next dev` locks the Prisma query-engine DLL, so **stop the app before
`prisma generate` / `migrate dev`**, then restart it.

## Major features (all built on top of the base app)

- **Simulator stop handling** — graceful stop (SIGINT/SIGTERM/stdin) sends StopTransaction +
  Available; CSMS also closes dangling sessions & frees connectors on disconnect, so a connector
  never gets stuck "Charging".
- **Maintenance blocks** — scheduled activation at `startAt` / auto-lift at `endAt` (poller);
  only the block's slots show as maintenance, plus a configurable **buffer** of N slots after
  (`maintenance_buffer_slots`); admins can **extend** a block (+1h). A maintenance-active
  connector no longer greys out the whole day (only genuine `Faulted` does).
- **Degraded mode** — when the CSMS is unreachable: `network-status` serves a cached station
  snapshot (never 503), a global amber banner shows, and **booking still works** (the CSMS tag
  auth is deferred and replayed on recovery). See `lib/station-cache.ts`, `lib/csms.ts` breaker.
- **Reliability grading** — behaviour score (no-show −, completed charge +, weekly decay);
  grades Good/Fair/Low. Two uses: (1) **staggered slot-release notifications** (Good notified
  immediately, Fair/Low after configurable delays); (2) **booking contention** — bookings are
  NOT instant; a request enters a short **contention window** (`poll_window_near/far_minutes`,
  2/5 min), then the resolver picks the winner by **score → tenure → time**, reserving the winner
  and rejecting the rest. See `lib/grading.ts`, `lib/booking-resolution.ts`.
- **AI Insights** (admin) — `lib/insights.ts` aggregates 90 days of PII-free stats; `lib/ollama.ts`
  asks the local model for operational insights. Degrades gracefully if Ollama is down.

## Admin-configurable rules (admin → Rules, stored in `BookingRule`)

`daily_minutes_per_user`, `slot_duration_minutes`, `booking_window_days`, `reminder_lead_minutes`,
`transfer_cutoff_minutes`, `release_delay_{good,fair,low}_minutes`, `poll_window_{near,far}_minutes`,
`maintenance_buffer_slots`.

## Demo data

`npm run seed:demo` — isolated `@evolve.seed` users + rich 90-day history (sessions with peak/
growth/imbalance patterns, bookings across all statuses, maintenance, transfers, score events).
Idempotent; only touches its own data. `npm run seed:analytics` = larger 80-user session dataset.

## Conventions

- Booking statuses: `pending` (in a contention window) → `reserved` → `active` → `completed`;
  plus `cancelled`, `released`, `transferred`, `rejected` (lost contention), `no_show`.
- Only `reserved`/`active` block a slot; `pending` stays joinable (that's how contention happens);
  `pending` counts toward per-user quota.
- Background work runs in in-process pollers started by `instrumentation.ts` (self-throttled).
- Verify TypeScript with IDE diagnostics after edits; there's no separate test suite for the app.
