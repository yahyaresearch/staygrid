-- StayGrid Hotel PMS & Channel Manager - Production PostgreSQL / Supabase Schema
-- Uses UUID primary keys, BIGINT minor currency units, DATE half-open daterange
-- exclusion constraints (btree_gist), JSONB payloads, and Row-Level Security (RLS).

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE OR REPLACE FUNCTION staygrid_touch_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$;

CREATE TABLE IF NOT EXISTS room_types (
    code TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    base_rate_minor BIGINT NOT NULL CHECK (base_rate_minor > 0),
    floor_rate_minor BIGINT NOT NULL CHECK (floor_rate_minor > 0 AND floor_rate_minor <= base_rate_minor),
    max_occupancy INTEGER NOT NULL CHECK (max_occupancy > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS rooms (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    room_number TEXT NOT NULL UNIQUE,
    room_type_code TEXT NOT NULL REFERENCES room_types(code) ON UPDATE CASCADE,
    floor_number INTEGER NOT NULL CHECK (floor_number >= 0),
    housekeeping_state TEXT NOT NULL CHECK (housekeeping_state IN ('CLEAN', 'DIRTY', 'INSPECTED', 'OUT_OF_ORDER')),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rooms_type_state ON rooms (room_type_code, housekeeping_state);

CREATE TABLE IF NOT EXISTS corporate_accounts (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    discount_bps INTEGER NOT NULL DEFAULT 0 CHECK (discount_bps BETWEEN 0 AND 5000),
    credit_limit_minor BIGINT NOT NULL DEFAULT 0 CHECK (credit_limit_minor >= 0),
    payment_terms_days INTEGER NOT NULL DEFAULT 30 CHECK (payment_terms_days >= 0),
    contact_email TEXT NOT NULL,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS promo_codes (
    code TEXT PRIMARY KEY,
    description TEXT NOT NULL,
    discount_bps INTEGER NOT NULL CHECK (discount_bps > 0 AND discount_bps <= 5000),
    valid_from DATE NOT NULL,
    valid_to DATE NOT NULL,
    min_nights INTEGER NOT NULL DEFAULT 1 CHECK (min_nights >= 1),
    max_uses INTEGER NOT NULL DEFAULT 100 CHECK (max_uses >= 1),
    used_count INTEGER NOT NULL DEFAULT 0 CHECK (used_count >= 0 AND used_count <= max_uses),
    room_type_code TEXT REFERENCES room_types(code) ON UPDATE CASCADE,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    CHECK (valid_to >= valid_from)
);

CREATE TABLE IF NOT EXISTS reservations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    confirmation_code TEXT NOT NULL UNIQUE,
    guest_name TEXT NOT NULL,
    corporate_account_id TEXT REFERENCES corporate_accounts(id),
    room_type_code TEXT NOT NULL REFERENCES room_types(code),
    check_in_date DATE NOT NULL,
    check_out_date DATE NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('CONFIRMED', 'CHECKED_IN', 'CHECKED_OUT', 'CANCELLED')),
    ota_channel TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (check_out_date > check_in_date)
);

CREATE INDEX IF NOT EXISTS idx_reservations_dates ON reservations (status, check_in_date, check_out_date);
CREATE INDEX IF NOT EXISTS idx_reservations_corp ON reservations (corporate_account_id) WHERE corporate_account_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS room_assignments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    reservation_id UUID NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
    room_id UUID NOT NULL REFERENCES rooms(id),
    start_date DATE NOT NULL,
    end_date DATE NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (end_date > start_date),
    -- Database-enforced half-open interval mutual exclusion: [start_date, end_date)
    CONSTRAINT excl_room_assignment_no_overlap EXCLUDE USING gist (
        room_id WITH =,
        daterange(start_date, end_date, '[)') WITH &&
    ) WHERE (is_active = TRUE)
);

CREATE INDEX IF NOT EXISTS idx_room_assign_res ON room_assignments (reservation_id);

CREATE TABLE IF NOT EXISTS folio_charges (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    reservation_id UUID NOT NULL REFERENCES reservations(id),
    folio_target TEXT NOT NULL CHECK (folio_target IN ('CORPORATE', 'GUEST')),
    category TEXT NOT NULL CHECK (category IN ('ROOM', 'TAX', 'MINIBAR', 'DINING', 'LATE_CHECKOUT', 'PAYMENT')),
    description TEXT NOT NULL,
    amount_minor BIGINT NOT NULL,
    posted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    posted_by TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_folio_res_target ON folio_charges (reservation_id, folio_target, posted_at);

CREATE TABLE IF NOT EXISTS group_blocks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    block_code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    block_type TEXT NOT NULL CHECK (block_type IN ('CORPORATE', 'WEDDING', 'CONFERENCE', 'TOUR')),
    corporate_account_id TEXT REFERENCES corporate_accounts(id),
    room_type_code TEXT NOT NULL REFERENCES room_types(code),
    allocated_rooms INTEGER NOT NULL CHECK (allocated_rooms > 0),
    picked_up_rooms INTEGER NOT NULL DEFAULT 0 CHECK (picked_up_rooms >= 0),
    released_rooms INTEGER NOT NULL DEFAULT 0 CHECK (released_rooms >= 0),
    negotiated_rate_minor BIGINT NOT NULL CHECK (negotiated_rate_minor > 0),
    start_date DATE NOT NULL,
    end_date DATE NOT NULL,
    cutoff_date DATE NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'CUTOFF_RELEASED', 'CLOSED', 'CANCELLED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    released_at TIMESTAMPTZ,
    CHECK (end_date > start_date),
    CHECK (picked_up_rooms + released_rooms <= allocated_rooms)
);

CREATE INDEX IF NOT EXISTS idx_pg_group_blocks_cutoff ON group_blocks (status, cutoff_date);

CREATE TABLE IF NOT EXISTS group_block_reservations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    block_id UUID NOT NULL REFERENCES group_blocks(id) ON DELETE CASCADE,
    reservation_id UUID NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (block_id, reservation_id)
);

CREATE TABLE IF NOT EXISTS housekeeping_tasks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    room_id UUID NOT NULL REFERENCES rooms(id),
    task_type TEXT NOT NULL CHECK (task_type IN ('CHECKOUT_TURN', 'STAYOVER_REFRESH', 'DEEP_CLEAN', 'INSPECTION', 'MAINTENANCE')),
    status TEXT NOT NULL CHECK (status IN ('PENDING', 'IN_PROGRESS', 'CLEAN', 'INSPECTED', 'REWORK')),
    priority_score INTEGER NOT NULL DEFAULT 50 CHECK (priority_score BETWEEN 0 AND 100),
    priority_tier TEXT NOT NULL CHECK (priority_tier IN ('URGENT', 'HIGH', 'NORMAL', 'LOW')),
    assigned_to TEXT,
    inspector_id TEXT,
    notes TEXT NOT NULL DEFAULT '',
    due_by TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_pg_hk_queue ON housekeeping_tasks (status, priority_score DESC);

CREATE TABLE IF NOT EXISTS night_audit_runs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    business_date DATE NOT NULL UNIQUE,
    status TEXT NOT NULL CHECK (status IN ('COMPLETED', 'ROLLED_BACK')),
    total_operational_rooms INTEGER NOT NULL CHECK (total_operational_rooms >= 0),
    occupied_rooms INTEGER NOT NULL CHECK (occupied_rooms >= 0),
    occupancy_pct NUMERIC(5,2) NOT NULL CHECK (occupancy_pct >= 0 AND occupancy_pct <= 100),
    room_revenue_minor BIGINT NOT NULL DEFAULT 0,
    tax_revenue_minor BIGINT NOT NULL DEFAULT 0,
    incidental_revenue_minor BIGINT NOT NULL DEFAULT 0,
    adr_minor BIGINT NOT NULL DEFAULT 0,
    revpar_minor BIGINT NOT NULL DEFAULT 0,
    postings_count INTEGER NOT NULL DEFAULT 0,
    blocks_released_count INTEGER NOT NULL DEFAULT 0,
    no_shows_count INTEGER NOT NULL DEFAULT 0,
    run_by TEXT NOT NULL,
    executed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    summary_json JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS night_audit_postings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    audit_run_id UUID NOT NULL REFERENCES night_audit_runs(id) ON DELETE CASCADE,
    business_date DATE NOT NULL,
    reservation_id UUID NOT NULL REFERENCES reservations(id),
    room_charge_id UUID NOT NULL,
    tax_charge_id UUID NOT NULL,
    nightly_rate_minor BIGINT NOT NULL CHECK (nightly_rate_minor >= 0),
    tax_minor BIGINT NOT NULL CHECK (tax_minor >= 0),
    folio_target TEXT NOT NULL CHECK (folio_target IN ('CORPORATE', 'GUEST')),
    posted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (business_date, reservation_id)
);

CREATE TABLE IF NOT EXISTS ota_webhook_events (
    event_id TEXT PRIMARY KEY,
    channel TEXT NOT NULL,
    external_booking_ref TEXT NOT NULL,
    payload_hash TEXT NOT NULL,
    outcome TEXT NOT NULL,
    processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS domain_events (
    seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    event_id UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
    event_type TEXT NOT NULL,
    aggregate_type TEXT NOT NULL,
    aggregate_id TEXT NOT NULL,
    correlation_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    payload_json JSONB NOT NULL,
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pg_domain_events ON domain_events (event_type, occurred_at DESC);

CREATE TABLE IF NOT EXISTS pms_audit_log (
    seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    event_id UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    action TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    snapshot_json JSONB NOT NULL,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Updated-at triggers
DROP TRIGGER IF EXISTS trg_room_types_updated ON room_types;
CREATE TRIGGER trg_room_types_updated BEFORE UPDATE ON room_types FOR EACH ROW EXECUTE FUNCTION staygrid_touch_updated_at();
DROP TRIGGER IF EXISTS trg_rooms_updated ON rooms;
CREATE TRIGGER trg_rooms_updated BEFORE UPDATE ON rooms FOR EACH ROW EXECUTE FUNCTION staygrid_touch_updated_at();
DROP TRIGGER IF EXISTS trg_reservations_updated ON reservations;
CREATE TRIGGER trg_reservations_updated BEFORE UPDATE ON reservations FOR EACH ROW EXECUTE FUNCTION staygrid_touch_updated_at();
DROP TRIGGER IF EXISTS trg_hk_tasks_updated ON housekeeping_tasks;
CREATE TRIGGER trg_hk_tasks_updated BEFORE UPDATE ON housekeeping_tasks FOR EACH ROW EXECUTE FUNCTION staygrid_touch_updated_at();

-- Row-Level Security (RLS)
ALTER TABLE room_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE corporate_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE promo_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE room_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE folio_charges ENABLE ROW LEVEL SECURITY;
ALTER TABLE group_blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE housekeeping_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE night_audit_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE night_audit_postings ENABLE ROW LEVEL SECURITY;
ALTER TABLE domain_events ENABLE ROW LEVEL SECURITY;

-- Public catalog read for authenticated hotel staff & guests
CREATE POLICY pms_staff_read_room_types ON room_types FOR SELECT TO authenticated USING (TRUE);
CREATE POLICY pms_staff_read_promos ON promo_codes FOR SELECT TO authenticated USING (active = TRUE);

-- Front-desk & manager full operational access via JWT app_metadata.role
CREATE POLICY pms_frontdesk_reservations ON reservations FOR ALL TO authenticated
    USING ((auth.jwt() -> 'app_metadata' ->> 'role') IN ('front_desk', 'manager', 'night_audit'))
    WITH CHECK ((auth.jwt() -> 'app_metadata' ->> 'role') IN ('front_desk', 'manager', 'night_audit'));

CREATE POLICY pms_corporate_portal_reservations ON reservations FOR SELECT TO authenticated
    USING (
        (auth.jwt() -> 'app_metadata' ->> 'role') = 'corporate_portal'
        AND corporate_account_id = (auth.jwt() -> 'app_metadata' ->> 'corporate_account_id')
    );

CREATE POLICY pms_frontdesk_folios ON folio_charges FOR ALL TO authenticated
    USING ((auth.jwt() -> 'app_metadata' ->> 'role') IN ('front_desk', 'manager', 'night_audit'))
    WITH CHECK ((auth.jwt() -> 'app_metadata' ->> 'role') IN ('front_desk', 'manager', 'night_audit'));

CREATE POLICY pms_corporate_portal_folios ON folio_charges FOR SELECT TO authenticated
    USING (
        folio_target = 'CORPORATE'
        AND (auth.jwt() -> 'app_metadata' ->> 'role') = 'corporate_portal'
        AND EXISTS (
            SELECT 1 FROM reservations r
            WHERE r.id = folio_charges.reservation_id
              AND r.corporate_account_id = (auth.jwt() -> 'app_metadata' ->> 'corporate_account_id')
        )
    );

CREATE POLICY pms_housekeeping_tasks_access ON housekeeping_tasks FOR ALL TO authenticated
    USING ((auth.jwt() -> 'app_metadata' ->> 'role') IN ('housekeeping', 'front_desk', 'manager'))
    WITH CHECK ((auth.jwt() -> 'app_metadata' ->> 'role') IN ('housekeeping', 'front_desk', 'manager'));

CREATE POLICY pms_night_audit_only ON night_audit_runs FOR ALL TO authenticated
    USING ((auth.jwt() -> 'app_metadata' ->> 'role') IN ('night_audit', 'manager'))
    WITH CHECK ((auth.jwt() -> 'app_metadata' ->> 'role') IN ('night_audit', 'manager'));

CREATE POLICY pms_group_blocks_access ON group_blocks FOR ALL TO authenticated
    USING ((auth.jwt() -> 'app_metadata' ->> 'role') IN ('front_desk', 'manager', 'night_audit'))
    WITH CHECK ((auth.jwt() -> 'app_metadata' ->> 'role') IN ('front_desk', 'manager', 'night_audit'));
