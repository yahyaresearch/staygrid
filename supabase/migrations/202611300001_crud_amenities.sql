-- StayGrid Supabase Migration: Guest Profiles, Room Amenities, and Rate Plans with RLS

CREATE TABLE IF NOT EXISTS guest_profiles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    full_name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    phone TEXT NOT NULL DEFAULT '',
    loyalty_tier TEXT NOT NULL DEFAULT 'STANDARD' CHECK (loyalty_tier IN ('STANDARD', 'SILVER', 'GOLD', 'PLATINUM')),
    vip_flag BOOLEAN NOT NULL DEFAULT FALSE,
    nationality TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_guest_profiles_email ON guest_profiles (email);
CREATE INDEX IF NOT EXISTS idx_guest_profiles_loyalty ON guest_profiles (loyalty_tier, vip_flag);

CREATE TRIGGER trg_guest_profiles_updated_at
    BEFORE UPDATE ON guest_profiles
    FOR EACH ROW
    EXECUTE FUNCTION staygrid_touch_updated_at();

CREATE TABLE IF NOT EXISTS room_amenities (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('COMFORT', 'TECH', 'ACCESSIBILITY', 'VIEW', 'BATH')),
    description TEXT NOT NULL DEFAULT '',
    surcharge_minor BIGINT NOT NULL DEFAULT 0 CHECK (surcharge_minor >= 0),
    active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS rate_plans (
    code TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    room_type_code TEXT NOT NULL REFERENCES room_types(code) ON UPDATE CASCADE,
    base_rate_minor BIGINT NOT NULL CHECK (base_rate_minor > 0),
    meal_plan TEXT NOT NULL DEFAULT 'ROOM_ONLY' CHECK (meal_plan IN ('ROOM_ONLY', 'BREAKFAST', 'HALF_BOARD', 'ALL_INCLUSIVE')),
    cancellation_policy TEXT NOT NULL DEFAULT 'FLEXIBLE' CHECK (cancellation_policy IN ('FLEXIBLE', 'MODERATE', 'NON_REFUNDABLE')),
    min_stay_nights INTEGER NOT NULL DEFAULT 1 CHECK (min_stay_nights >= 1),
    active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rate_plans_room_type ON rate_plans (room_type_code, active);

CREATE TRIGGER trg_rate_plans_updated_at
    BEFORE UPDATE ON rate_plans
    FOR EACH ROW
    EXECUTE FUNCTION staygrid_touch_updated_at();

-- Enable Row-Level Security (RLS)
ALTER TABLE guest_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE room_amenities ENABLE ROW LEVEL SECURITY;
ALTER TABLE rate_plans ENABLE ROW LEVEL SECURITY;

-- Policies for authenticated PMS staff & service role
CREATE POLICY "pms_staff_read_guest_profiles" ON guest_profiles
    FOR SELECT TO authenticated USING (true);

CREATE POLICY "pms_staff_write_guest_profiles" ON guest_profiles
    FOR ALL TO authenticated USING (true) WITH CHECK (true);

CREATE POLICY "pms_staff_read_room_amenities" ON room_amenities
    FOR SELECT TO authenticated USING (true);

CREATE POLICY "pms_staff_write_room_amenities" ON room_amenities
    FOR ALL TO authenticated USING (true) WITH CHECK (true);

CREATE POLICY "pms_staff_read_rate_plans" ON rate_plans
    FOR SELECT TO authenticated USING (true);

CREATE POLICY "pms_staff_write_rate_plans" ON rate_plans
    FOR ALL TO authenticated USING (true) WITH CHECK (true);
