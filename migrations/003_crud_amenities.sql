-- Migration 003: Guest Profiles, Room Amenities, and Rate Plans for CRUD Operations
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS guest_profiles (
    id TEXT PRIMARY KEY,
    full_name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    phone TEXT NOT NULL DEFAULT '',
    loyalty_tier TEXT NOT NULL DEFAULT 'STANDARD' CHECK (loyalty_tier IN ('STANDARD', 'SILVER', 'GOLD', 'PLATINUM')),
    vip_flag INTEGER NOT NULL DEFAULT 0 CHECK (vip_flag IN (0, 1)),
    nationality TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_guest_profiles_email ON guest_profiles (email);
CREATE INDEX IF NOT EXISTS idx_guest_profiles_loyalty ON guest_profiles (loyalty_tier, vip_flag);

CREATE TABLE IF NOT EXISTS room_amenities (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('COMFORT', 'TECH', 'ACCESSIBILITY', 'VIEW', 'BATH')),
    description TEXT NOT NULL DEFAULT '',
    surcharge_minor INTEGER NOT NULL DEFAULT 0 CHECK (surcharge_minor >= 0),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rate_plans (
    code TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    room_type_code TEXT NOT NULL REFERENCES room_types(code),
    base_rate_minor INTEGER NOT NULL CHECK (base_rate_minor > 0),
    meal_plan TEXT NOT NULL DEFAULT 'ROOM_ONLY' CHECK (meal_plan IN ('ROOM_ONLY', 'BREAKFAST', 'HALF_BOARD', 'ALL_INCLUSIVE')),
    cancellation_policy TEXT NOT NULL DEFAULT 'FLEXIBLE' CHECK (cancellation_policy IN ('FLEXIBLE', 'MODERATE', 'NON_REFUNDABLE')),
    min_stay_nights INTEGER NOT NULL DEFAULT 1 CHECK (min_stay_nights >= 1),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rate_plans_room_type ON rate_plans (room_type_code, active);
