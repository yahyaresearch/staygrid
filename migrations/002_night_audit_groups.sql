-- Migration 002: Night Audit, Group Blocks, Housekeeping Dispatch, Promos & Domain Event Bus
-- Extends 001_init.sql for SQLite (node:sqlite) runtime.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS corporate_accounts (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    discount_bps INTEGER NOT NULL DEFAULT 0 CHECK (discount_bps >= 0 AND discount_bps <= 5000),
    credit_limit_minor INTEGER NOT NULL DEFAULT 0 CHECK (credit_limit_minor >= 0),
    payment_terms_days INTEGER NOT NULL DEFAULT 30 CHECK (payment_terms_days >= 0),
    contact_email TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS promo_codes (
    code TEXT PRIMARY KEY,
    description TEXT NOT NULL,
    discount_bps INTEGER NOT NULL CHECK (discount_bps > 0 AND discount_bps <= 5000),
    valid_from TEXT NOT NULL,
    valid_to TEXT NOT NULL,
    min_nights INTEGER NOT NULL DEFAULT 1 CHECK (min_nights >= 1),
    max_uses INTEGER NOT NULL DEFAULT 100 CHECK (max_uses >= 1),
    used_count INTEGER NOT NULL DEFAULT 0 CHECK (used_count >= 0),
    room_type_code TEXT REFERENCES room_types(code),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);

CREATE TABLE IF NOT EXISTS group_blocks (
    id TEXT PRIMARY KEY,
    block_code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    block_type TEXT NOT NULL CHECK (block_type IN ('CORPORATE', 'WEDDING', 'CONFERENCE', 'TOUR')),
    corporate_account_id TEXT REFERENCES corporate_accounts(id),
    room_type_code TEXT NOT NULL REFERENCES room_types(code),
    allocated_rooms INTEGER NOT NULL CHECK (allocated_rooms > 0),
    picked_up_rooms INTEGER NOT NULL DEFAULT 0 CHECK (picked_up_rooms >= 0),
    released_rooms INTEGER NOT NULL DEFAULT 0 CHECK (released_rooms >= 0),
    negotiated_rate_minor INTEGER NOT NULL CHECK (negotiated_rate_minor > 0),
    start_date TEXT NOT NULL,   -- Inclusive YYYY-MM-DD
    end_date TEXT NOT NULL,     -- Exclusive YYYY-MM-DD
    cutoff_date TEXT NOT NULL,  -- YYYY-MM-DD when unpicked rooms release
    status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'CUTOFF_RELEASED', 'CLOSED', 'CANCELLED')),
    created_at TEXT NOT NULL,
    released_at TEXT,
    CHECK (end_date > start_date),
    CHECK (picked_up_rooms + released_rooms <= allocated_rooms)
);

CREATE INDEX IF NOT EXISTS idx_group_blocks_dates ON group_blocks (room_type_code, status, start_date, end_date);
CREATE INDEX IF NOT EXISTS idx_group_blocks_cutoff ON group_blocks (status, cutoff_date);

CREATE TABLE IF NOT EXISTS group_block_reservations (
    id TEXT PRIMARY KEY,
    block_id TEXT NOT NULL REFERENCES group_blocks(id),
    reservation_id TEXT NOT NULL REFERENCES reservations(id),
    created_at TEXT NOT NULL,
    UNIQUE (block_id, reservation_id)
);

CREATE TABLE IF NOT EXISTS housekeeping_tasks (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL REFERENCES rooms(id),
    task_type TEXT NOT NULL CHECK (task_type IN ('CHECKOUT_TURN', 'STAYOVER_REFRESH', 'DEEP_CLEAN', 'INSPECTION', 'MAINTENANCE')),
    status TEXT NOT NULL CHECK (status IN ('PENDING', 'IN_PROGRESS', 'CLEAN', 'INSPECTED', 'REWORK')),
    priority_score INTEGER NOT NULL DEFAULT 50 CHECK (priority_score >= 0 AND priority_score <= 100),
    priority_tier TEXT NOT NULL CHECK (priority_tier IN ('URGENT', 'HIGH', 'NORMAL', 'LOW')),
    assigned_to TEXT,
    inspector_id TEXT,
    notes TEXT NOT NULL DEFAULT '',
    due_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    completed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_hk_tasks_room_status ON housekeeping_tasks (room_id, status);
CREATE INDEX IF NOT EXISTS idx_hk_tasks_priority ON housekeeping_tasks (status, priority_score DESC);

CREATE TABLE IF NOT EXISTS night_audit_runs (
    id TEXT PRIMARY KEY,
    business_date TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL CHECK (status IN ('COMPLETED', 'ROLLED_BACK')),
    total_operational_rooms INTEGER NOT NULL CHECK (total_operational_rooms >= 0),
    occupied_rooms INTEGER NOT NULL CHECK (occupied_rooms >= 0),
    occupancy_pct REAL NOT NULL CHECK (occupancy_pct >= 0 AND occupancy_pct <= 100),
    room_revenue_minor INTEGER NOT NULL DEFAULT 0,
    tax_revenue_minor INTEGER NOT NULL DEFAULT 0,
    incidental_revenue_minor INTEGER NOT NULL DEFAULT 0,
    adr_minor INTEGER NOT NULL DEFAULT 0,
    revpar_minor INTEGER NOT NULL DEFAULT 0,
    postings_count INTEGER NOT NULL DEFAULT 0,
    blocks_released_count INTEGER NOT NULL DEFAULT 0,
    no_shows_count INTEGER NOT NULL DEFAULT 0,
    run_by TEXT NOT NULL,
    executed_at TEXT NOT NULL,
    summary_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS night_audit_postings (
    id TEXT PRIMARY KEY,
    audit_run_id TEXT NOT NULL REFERENCES night_audit_runs(id),
    business_date TEXT NOT NULL,
    reservation_id TEXT NOT NULL REFERENCES reservations(id),
    room_charge_id TEXT NOT NULL,
    tax_charge_id TEXT NOT NULL,
    nightly_rate_minor INTEGER NOT NULL CHECK (nightly_rate_minor >= 0),
    tax_minor INTEGER NOT NULL CHECK (tax_minor >= 0),
    folio_target TEXT NOT NULL CHECK (folio_target IN ('CORPORATE', 'GUEST')),
    posted_at TEXT NOT NULL,
    UNIQUE (business_date, reservation_id)
);

CREATE INDEX IF NOT EXISTS idx_na_postings_date ON night_audit_postings (business_date);

CREATE TABLE IF NOT EXISTS domain_events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id TEXT NOT NULL UNIQUE,
    event_type TEXT NOT NULL,
    aggregate_type TEXT NOT NULL,
    aggregate_id TEXT NOT NULL,
    correlation_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    occurred_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_domain_events_type ON domain_events (event_type, occurred_at);
CREATE INDEX IF NOT EXISTS idx_domain_events_agg ON domain_events (aggregate_type, aggregate_id);
