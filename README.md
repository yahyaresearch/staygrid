# staygrid

**StayGrid** is a zero-dependency Node 24 native TypeScript Hotel Property Management System (PMS) & Channel Manager built around an **Event-Bus + Composable Yield Rule-Pipeline + Night-Audit Batch Processor** architecture.

## Core Architecture

- **Interval Room Allocation & Split-Stay Stitching** ([src/availability.ts](src/availability.ts)): Half-open `[check_in_date, check_out_date)` room assignments with greedy longest-run split-stay stitching and `OverbookingError` protection.
- **Typed Domain Event Bus** ([src/engine/events/event_bus.ts](src/engine/events/event_bus.ts)): Synchronous & async event dispatch publishing `BOOKING_CREATED`, `BOOKING_CANCELLED`, `GUEST_CHECKED_IN`, `GUEST_CHECKED_OUT`, `FOLIO_POSTED`, `ROOM_DIRTY`, `ROOM_INSPECTED`, `GROUP_BLOCK_CREATED`, `GROUP_BLOCK_RELEASED`, and `NIGHT_AUDIT_COMPLETED` with persistent `domain_events` storage.
- **Composable Yield Rule Pipeline** ([src/engine/pricing_pipeline/rule_pipeline.ts](src/engine/pricing_pipeline/rule_pipeline.ts)): Multi-stage pipeline (`SeasonalityStage`, `DayOfWeekStage`, `OccupancyBandStage`, `LengthOfStayStage`, `BookingWindowStage`, `PromoAndCorporateDiscountStage`, `FloorRateClampStage`) with Indian hospitality GST slabs (12% / 18%).
- **Housekeeping Dispatch Engine** ([src/engine/operations/housekeeping.ts](src/engine/operations/housekeeping.ts)): Auto-creates prioritized room-turn tasks on checkout, scores VIP/same-day arrivals, and enforces `DIRTY -> CLEAN -> INSPECTED` + `REWORK` transitions.
- **Group Blocks Engine** ([src/engine/operations/group_blocks.ts](src/engine/operations/group_blocks.ts)): Corporate, wedding, and conference block allocations, pickup tracking, and automated cutoff-date room releases.
- **Idempotent Night Audit Processor** ([src/engine/operations/night_audit.ts](src/engine/operations/night_audit.ts)): End-of-day batch processor posting nightly `ROOM` + `TAX` charges per `CHECKED_IN` stay with corporate/guest folio routing and ADR, RevPAR, and occupancy KPIs.
- **Concierge Front-Desk UI & Electron Desktop** ([frontend/index.html](frontend/index.html), [electron/main.cjs](electron/main.cjs)): Warm ivory/navy/gold responsive interface with an interactive room tape chart, dual-folio console, yield simulator, housekeeping queue, and night-audit dashboard.
- **Dual Schema Migrations**: SQLite (`migrations/001_init.sql`, `migrations/002_night_audit_groups.sql`) and PostgreSQL/Supabase with `btree_gist` exclusion constraints and Row-Level Security (`supabase/migrations/202611290001_supabase_init.sql`).

## Running Locally

```bash
npm test
npm start
```

Open `http://127.0.0.1:3000` in your browser, or launch the Electron wrapper with `npm run electron`.

## HTTP REST API Endpoints

- `GET /api/health` · `GET /api/dashboard` · `GET /api/rooms` · `GET /api/tape-chart`
- `GET /api/reservations` · `GET /api/reservations/:id` · `POST /api/reservations`
- `POST /api/reservations/:id/check-in` · `POST /api/reservations/:id/check-out` · `POST /api/reservations/:id/cancel`
- `POST /api/pricing/quote`
- `GET /api/folios/:id` · `POST /api/folios/:id`
- `POST /api/night-audit/run` · `GET /api/night-audit/runs`
- `GET /api/housekeeping` · `POST /api/housekeeping`
- `GET /api/blocks` · `POST /api/blocks` · `POST /api/blocks/:id/pickup` · `POST /api/blocks/release`
- `GET /api/events` · `GET /api/promos` · `GET /api/corporates`
- `POST /api/webhooks/ota`

## Containerized Run

```bash
docker build -t staygrid-pms .
docker run --rm -p 3000:3000 staygrid-pms
```
