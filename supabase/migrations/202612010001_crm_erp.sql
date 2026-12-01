-- StayGrid Supabase Migration: Hospitality Guest CRM & Event/Sales ERP Suite with RLS

CREATE TABLE IF NOT EXISTS crm_leads (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    guest_id UUID,
    company_name TEXT NOT NULL DEFAULT '',
    contact_name TEXT NOT NULL,
    contact_email TEXT NOT NULL DEFAULT '',
    contact_phone TEXT NOT NULL DEFAULT '',
    lead_type TEXT NOT NULL DEFAULT 'CORPORATE' CHECK (lead_type IN ('GROUP', 'CORPORATE', 'WEDDING', 'VIP_STAY', 'CONFERENCE', 'TRAVEL_AGENCY')),
    stage TEXT NOT NULL DEFAULT 'NEW' CHECK (stage IN ('NEW', 'QUALIFIED', 'PROPOSAL_SENT', 'NEGOTIATION', 'WON', 'LOST')),
    source TEXT NOT NULL DEFAULT 'DIRECT' CHECK (source IN ('DIRECT', 'WEBSITE', 'REFERRAL', 'OTA', 'PHONE', 'WALK_IN', 'PARTNER')),
    estimated_value_minor BIGINT NOT NULL DEFAULT 0 CHECK (estimated_value_minor >= 0),
    currency TEXT NOT NULL DEFAULT 'USD',
    expected_check_in TEXT NOT NULL DEFAULT '',
    expected_check_out TEXT NOT NULL DEFAULT '',
    room_nights INTEGER NOT NULL DEFAULT 1 CHECK (room_nights >= 0),
    guest_count INTEGER NOT NULL DEFAULT 1 CHECK (guest_count >= 1),
    assigned_to TEXT NOT NULL DEFAULT 'Sales Desk',
    priority TEXT NOT NULL DEFAULT 'MEDIUM' CHECK (priority IN ('LOW', 'MEDIUM', 'HIGH', 'URGENT')),
    lost_reason TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_crm_leads_stage ON crm_leads (stage, priority);
CREATE INDEX IF NOT EXISTS idx_crm_leads_type ON crm_leads (lead_type);
CREATE INDEX IF NOT EXISTS idx_crm_leads_assigned ON crm_leads (assigned_to);

CREATE TRIGGER trg_crm_leads_updated_at
    BEFORE UPDATE ON crm_leads
    FOR EACH ROW
    EXECUTE FUNCTION staygrid_touch_updated_at();

CREATE TABLE IF NOT EXISTS crm_activities (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    lead_id UUID NOT NULL REFERENCES crm_leads(id) ON DELETE CASCADE,
    activity_type TEXT NOT NULL CHECK (activity_type IN ('CALL', 'EMAIL', 'MEETING', 'SITE_TOUR', 'NOTE', 'PROPOSAL', 'FOLLOW_UP')),
    subject TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    performed_by TEXT NOT NULL DEFAULT 'Sales Desk',
    due_at TEXT NOT NULL DEFAULT '',
    completed BOOLEAN NOT NULL DEFAULT FALSE,
    completed_at TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_crm_activities_lead ON crm_activities (lead_id, completed);

CREATE TABLE IF NOT EXISTS event_proposals (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    proposal_number TEXT NOT NULL UNIQUE,
    lead_id UUID REFERENCES crm_leads(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    client_name TEXT NOT NULL,
    client_email TEXT NOT NULL DEFAULT '',
    event_type TEXT NOT NULL DEFAULT 'CORPORATE' CHECK (event_type IN ('GROUP', 'CORPORATE', 'WEDDING', 'VIP_STAY', 'CONFERENCE', 'BANQUET')),
    status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SENT', 'ACCEPTED', 'DECLINED', 'CONVERTED', 'EXPIRED')),
    check_in TEXT NOT NULL,
    check_out TEXT NOT NULL,
    room_type_code TEXT NOT NULL DEFAULT '',
    rooms_requested INTEGER NOT NULL DEFAULT 1 CHECK (rooms_requested >= 0),
    attendees INTEGER NOT NULL DEFAULT 1 CHECK (attendees >= 1),
    subtotal_minor BIGINT NOT NULL DEFAULT 0 CHECK (subtotal_minor >= 0),
    discount_minor BIGINT NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
    tax_minor BIGINT NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
    total_minor BIGINT NOT NULL DEFAULT 0 CHECK (total_minor >= 0),
    currency TEXT NOT NULL DEFAULT 'USD',
    valid_until TEXT NOT NULL DEFAULT '',
    converted_reservation_id TEXT NOT NULL DEFAULT '',
    converted_invoice_id TEXT NOT NULL DEFAULT '',
    terms TEXT NOT NULL DEFAULT 'Standard 50% deposit upon confirmation.',
    notes TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_event_proposals_status ON event_proposals (status);
CREATE INDEX IF NOT EXISTS idx_event_proposals_lead ON event_proposals (lead_id);

CREATE TRIGGER trg_event_proposals_updated_at
    BEFORE UPDATE ON event_proposals
    FOR EACH ROW
    EXECUTE FUNCTION staygrid_touch_updated_at();

CREATE TABLE IF NOT EXISTS proposal_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    proposal_id UUID NOT NULL REFERENCES event_proposals(id) ON DELETE CASCADE,
    item_type TEXT NOT NULL DEFAULT 'ROOM' CHECK (item_type IN ('ROOM', 'VENUE', 'CATERING', 'AV_TECH', 'SPA', 'TRANSPORT', 'OTHER')),
    description TEXT NOT NULL,
    quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity >= 1),
    unit_price_minor BIGINT NOT NULL DEFAULT 0 CHECK (unit_price_minor >= 0),
    tax_rate_bps INTEGER NOT NULL DEFAULT 1000 CHECK (tax_rate_bps >= 0),
    line_total_minor BIGINT NOT NULL DEFAULT 0 CHECK (line_total_minor >= 0),
    sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_proposal_items_proposal ON proposal_items (proposal_id, sort_order);

CREATE TABLE IF NOT EXISTS crm_invoices (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    invoice_number TEXT NOT NULL UNIQUE,
    proposal_id UUID REFERENCES event_proposals(id) ON DELETE SET NULL,
    reservation_id TEXT NOT NULL DEFAULT '',
    lead_id UUID REFERENCES crm_leads(id) ON DELETE SET NULL,
    bill_to_name TEXT NOT NULL,
    bill_to_email TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'ISSUED' CHECK (status IN ('DRAFT', 'ISSUED', 'PARTIAL', 'PAID', 'VOID')),
    issue_date TEXT NOT NULL,
    due_date TEXT NOT NULL,
    subtotal_minor BIGINT NOT NULL DEFAULT 0 CHECK (subtotal_minor >= 0),
    tax_minor BIGINT NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
    total_minor BIGINT NOT NULL DEFAULT 0 CHECK (total_minor >= 0),
    paid_minor BIGINT NOT NULL DEFAULT 0 CHECK (paid_minor >= 0),
    currency TEXT NOT NULL DEFAULT 'USD',
    notes TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_crm_invoices_status ON crm_invoices (status);
CREATE INDEX IF NOT EXISTS idx_crm_invoices_res ON crm_invoices (reservation_id);

CREATE TRIGGER trg_crm_invoices_updated_at
    BEFORE UPDATE ON crm_invoices
    FOR EACH ROW
    EXECUTE FUNCTION staygrid_touch_updated_at();

CREATE TABLE IF NOT EXISTS guest_tickets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ticket_number TEXT NOT NULL UNIQUE,
    guest_name TEXT NOT NULL,
    room_number TEXT NOT NULL DEFAULT '',
    reservation_id TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT 'CONCIERGE' CHECK (category IN ('CONCIERGE', 'HOUSEKEEPING', 'MAINTENANCE', 'DINING', 'BILLING', 'VIP_REQUEST', 'COMPLAINT')),
    priority TEXT NOT NULL DEFAULT 'MEDIUM' CHECK (priority IN ('LOW', 'MEDIUM', 'HIGH', 'URGENT')),
    status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'IN_PROGRESS', 'WAITING_GUEST', 'RESOLVED', 'CLOSED')),
    subject TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    assigned_to TEXT NOT NULL DEFAULT 'Front Desk',
    resolution_notes TEXT NOT NULL DEFAULT '',
    sla_due_at TEXT NOT NULL DEFAULT '',
    resolved_at TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_guest_tickets_status ON guest_tickets (status, priority);
CREATE INDEX IF NOT EXISTS idx_guest_tickets_room ON guest_tickets (room_number);

CREATE TRIGGER trg_guest_tickets_updated_at
    BEFORE UPDATE ON guest_tickets
    FOR EACH ROW
    EXECUTE FUNCTION staygrid_touch_updated_at();

CREATE TABLE IF NOT EXISTS staff_tasks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    department TEXT NOT NULL DEFAULT 'FRONT_DESK' CHECK (department IN ('FRONT_DESK', 'CONCIERGE', 'HOUSEKEEPING', 'SALES', 'EVENTS', 'MAINTENANCE', 'FINANCE')),
    priority TEXT NOT NULL DEFAULT 'MEDIUM' CHECK (priority IN ('LOW', 'MEDIUM', 'HIGH', 'URGENT')),
    status TEXT NOT NULL DEFAULT 'TODO' CHECK (status IN ('TODO', 'IN_PROGRESS', 'DONE', 'CANCELLED')),
    assigned_to TEXT NOT NULL DEFAULT 'Duty Manager',
    related_ticket_id UUID REFERENCES guest_tickets(id) ON DELETE SET NULL,
    related_lead_id UUID REFERENCES crm_leads(id) ON DELETE SET NULL,
    due_at TEXT NOT NULL DEFAULT '',
    completed_at TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_staff_tasks_status ON staff_tasks (status, department);
CREATE INDEX IF NOT EXISTS idx_staff_tasks_assigned ON staff_tasks (assigned_to);

CREATE TRIGGER trg_staff_tasks_updated_at
    BEFORE UPDATE ON staff_tasks
    FOR EACH ROW
    EXECUTE FUNCTION staygrid_touch_updated_at();

-- Enable Row-Level Security (RLS)
ALTER TABLE crm_leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_activities ENABLE ROW LEVEL SECURITY;
ALTER TABLE event_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE proposal_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE guest_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_tasks ENABLE ROW LEVEL SECURITY;

-- Policies for authenticated PMS staff
CREATE POLICY "pms_staff_read_crm_leads" ON crm_leads FOR SELECT TO authenticated USING (true);
CREATE POLICY "pms_staff_write_crm_leads" ON crm_leads FOR ALL TO authenticated USING (true) WITH CHECK (true);

CREATE POLICY "pms_staff_read_crm_activities" ON crm_activities FOR SELECT TO authenticated USING (true);
CREATE POLICY "pms_staff_write_crm_activities" ON crm_activities FOR ALL TO authenticated USING (true) WITH CHECK (true);

CREATE POLICY "pms_staff_read_event_proposals" ON event_proposals FOR SELECT TO authenticated USING (true);
CREATE POLICY "pms_staff_write_event_proposals" ON event_proposals FOR ALL TO authenticated USING (true) WITH CHECK (true);

CREATE POLICY "pms_staff_read_proposal_items" ON proposal_items FOR SELECT TO authenticated USING (true);
CREATE POLICY "pms_staff_write_proposal_items" ON proposal_items FOR ALL TO authenticated USING (true) WITH CHECK (true);

CREATE POLICY "pms_staff_read_crm_invoices" ON crm_invoices FOR SELECT TO authenticated USING (true);
CREATE POLICY "pms_staff_write_crm_invoices" ON crm_invoices FOR ALL TO authenticated USING (true) WITH CHECK (true);

CREATE POLICY "pms_staff_read_guest_tickets" ON guest_tickets FOR SELECT TO authenticated USING (true);
CREATE POLICY "pms_staff_write_guest_tickets" ON guest_tickets FOR ALL TO authenticated USING (true) WITH CHECK (true);

CREATE POLICY "pms_staff_read_staff_tasks" ON staff_tasks FOR SELECT TO authenticated USING (true);
CREATE POLICY "pms_staff_write_staff_tasks" ON staff_tasks FOR ALL TO authenticated USING (true) WITH CHECK (true);
