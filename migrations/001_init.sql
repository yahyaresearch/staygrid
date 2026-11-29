-- Schema for staygrid Hotel PMS: room inventory, date-interval reservations,
-- dynamic pricing rules, split corporate/guest folios, and OTA webhook deduplication.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS room_types (
    code TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    base_rate_minor INTEGER NOT NULL CHECK (base_rate_minor > 0),
    floor_rate_minor INTEGER NOT NULL CHECK (floor_rate_minor > 0),
    max_occupancy INTEGER NOT NULL CHECK (max_occupancy > 0)
);

CREATE TABLE IF NOT EXISTS rooms (
    id TEXT PRIMARY KEY,
    room_number TEXT NOT NULL UNIQUE,
    room_type_code TEXT NOT NULL REFERENCES room_types(code),
    floor_number INTEGER NOT NULL,
    housekeeping_state TEXT NOT NULL CHECK (housekeeping_state IN ('CLEAN', 'DIRTY', 'INSPECTED', 'OUT_OF_ORDER'))
);

CREATE TABLE IF NOT EXISTS reservations (
    id TEXT PRIMARY KEY,
    confirmation_code TEXT NOT NULL UNIQUE,
    guest_name TEXT NOT NULL,
    corporate_account_id TEXT,
    room_type_code TEXT NOT NULL REFERENCES room_types(code),
    check_in_date TEXT NOT NULL,  -- Inclusive YYYY-MM-DD
    check_out_date TEXT NOT NULL, -- Exclusive YYYY-MM-DD
    status TEXT NOT NULL CHECK (status IN ('CONFIRMED', 'CHECKED_IN', 'CHECKED_OUT', 'CANCELLED')),
    ota_channel TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS room_assignments (
    id TEXT PRIMARY KEY,
    reservation_id TEXT NOT NULL REFERENCES reservations(id),
    room_id TEXT NOT NULL REFERENCES rooms(id),
    start_date TEXT NOT NULL, -- Inclusive
    end_date TEXT NOT NULL    -- Exclusive
);

CREATE INDEX IF NOT EXISTS idx_room_assign_dates ON room_assignments (room_id, start_date, end_date);

CREATE TABLE IF NOT EXISTS folio_charges (
    id TEXT PRIMARY KEY,
    reservation_id TEXT NOT NULL REFERENCES reservations(id),
    folio_target TEXT NOT NULL CHECK (folio_target IN ('CORPORATE', 'GUEST')),
    category TEXT NOT NULL CHECK (category IN ('ROOM', 'TAX', 'MINIBAR', 'DINING', 'LATE_CHECKOUT', 'PAYMENT')),
    description TEXT NOT NULL,
    amount_minor INTEGER NOT NULL, -- Positive for charge, negative for payment/credit
    posted_at TEXT NOT NULL,
    posted_by TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_folio_res ON folio_charges (reservation_id, folio_target);

-- Stores processed OTA webhook delivery IDs to guarantee idempotent retries and
-- keep an auditable record of cross-channel inventory sync events.
CREATE TABLE IF NOT EXISTS ota_webhook_events (
    event_id TEXT PRIMARY KEY,
    channel TEXT NOT NULL,
    external_booking_ref TEXT NOT NULL,
    payload_hash TEXT NOT NULL,
    outcome TEXT NOT NULL,
    processed_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pms_audit_log (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id TEXT NOT NULL UNIQUE,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    action TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    snapshot_json TEXT NOT NULL,
    recorded_at TEXT NOT NULL
);

