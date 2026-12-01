import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export type LeadType = 'GROUP' | 'CORPORATE' | 'WEDDING' | 'VIP_STAY' | 'CONFERENCE' | 'TRAVEL_AGENCY';
export type LeadStage = 'NEW' | 'QUALIFIED' | 'PROPOSAL_SENT' | 'NEGOTIATION' | 'WON' | 'LOST';
export type LeadSource = 'DIRECT' | 'WEBSITE' | 'REFERRAL' | 'OTA' | 'PHONE' | 'WALK_IN' | 'PARTNER';
export type LeadPriority = 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';
export type ActivityType = 'CALL' | 'EMAIL' | 'MEETING' | 'SITE_TOUR' | 'NOTE' | 'PROPOSAL' | 'FOLLOW_UP';

export interface CrmLead {
  id: string;
  guestId: string | null;
  companyName: string;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  leadType: LeadType;
  stage: LeadStage;
  source: LeadSource;
  estimatedValueMinor: number;
  currency: string;
  expectedCheckIn: string;
  expectedCheckOut: string;
  roomNights: number;
  guestCount: number;
  assignedTo: string;
  priority: LeadPriority;
  lostReason: string;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface CrmActivity {
  id: string;
  leadId: string;
  activityType: ActivityType;
  subject: string;
  description: string;
  performedBy: string;
  dueAt: string;
  completed: boolean;
  completedAt: string;
  createdAt: string;
}

export interface CreateLeadInput {
  guestId?: string | null;
  companyName?: string;
  contactName: string;
  contactEmail?: string;
  contactPhone?: string;
  leadType?: LeadType;
  stage?: LeadStage;
  source?: LeadSource;
  estimatedValueMinor?: number;
  currency?: string;
  expectedCheckIn?: string;
  expectedCheckOut?: string;
  roomNights?: number;
  guestCount?: number;
  assignedTo?: string;
  priority?: LeadPriority;
  notes?: string;
}

export interface UpdateLeadInput {
  companyName?: string;
  contactName?: string;
  contactEmail?: string;
  contactPhone?: string;
  leadType?: LeadType;
  stage?: LeadStage;
  source?: LeadSource;
  estimatedValueMinor?: number;
  expectedCheckIn?: string;
  expectedCheckOut?: string;
  roomNights?: number;
  guestCount?: number;
  assignedTo?: string;
  priority?: LeadPriority;
  lostReason?: string;
  notes?: string;
}

export interface LogActivityInput {
  leadId: string;
  activityType: ActivityType;
  subject: string;
  description?: string;
  performedBy?: string;
  dueAt?: string;
  completed?: boolean;
}

export interface PipelineSummary {
  totalLeads: number;
  openLeads: number;
  wonLeads: number;
  lostLeads: number;
  totalPipelineValueMinor: number;
  wonValueMinor: number;
  conversionRatePct: number;
  byStage: Record<LeadStage, { count: number; valueMinor: number }>;
}

const VALID_STAGES: readonly LeadStage[] = ['NEW', 'QUALIFIED', 'PROPOSAL_SENT', 'NEGOTIATION', 'WON', 'LOST'];
const VALID_TYPES: readonly LeadType[] = ['GROUP', 'CORPORATE', 'WEDDING', 'VIP_STAY', 'CONFERENCE', 'TRAVEL_AGENCY'];
const VALID_PRIORITIES: readonly LeadPriority[] = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'];
const VALID_SOURCES: readonly LeadSource[] = ['DIRECT', 'WEBSITE', 'REFERRAL', 'OTA', 'PHONE', 'WALK_IN', 'PARTNER'];
const VALID_ACTIVITIES: readonly ActivityType[] = ['CALL', 'EMAIL', 'MEETING', 'SITE_TOUR', 'NOTE', 'PROPOSAL', 'FOLLOW_UP'];

function mapLeadRow(row: Record<string, unknown>): CrmLead {
  return {
    id: String(row.id),
    guestId: row.guest_id ? String(row.guest_id) : null,
    companyName: String(row.company_name ?? ''),
    contactName: String(row.contact_name),
    contactEmail: String(row.contact_email ?? ''),
    contactPhone: String(row.contact_phone ?? ''),
    leadType: String(row.lead_type) as LeadType,
    stage: String(row.stage) as LeadStage,
    source: String(row.source) as LeadSource,
    estimatedValueMinor: Number(row.estimated_value_minor ?? 0),
    currency: String(row.currency ?? 'USD'),
    expectedCheckIn: String(row.expected_check_in ?? ''),
    expectedCheckOut: String(row.expected_check_out ?? ''),
    roomNights: Number(row.room_nights ?? 1),
    guestCount: Number(row.guest_count ?? 1),
    assignedTo: String(row.assigned_to ?? 'Sales Desk'),
    priority: String(row.priority) as LeadPriority,
    lostReason: String(row.lost_reason ?? ''),
    notes: String(row.notes ?? ''),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapActivityRow(row: Record<string, unknown>): CrmActivity {
  return {
    id: String(row.id),
    leadId: String(row.lead_id),
    activityType: String(row.activity_type) as ActivityType,
    subject: String(row.subject),
    description: String(row.description ?? ''),
    performedBy: String(row.performed_by ?? 'Sales Desk'),
    dueAt: String(row.due_at ?? ''),
    completed: Number(row.completed) === 1,
    completedAt: String(row.completed_at ?? ''),
    createdAt: String(row.created_at),
  };
}

function escapeCsvCell(value: string | number): string {
  const str = String(value);
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export class LeadsPipelineEngine {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  createLead(input: CreateLeadInput): CrmLead {
    if (!input.contactName || !input.contactName.trim()) {
      throw new Error('contactName is required');
    }
    const leadType = input.leadType ?? 'CORPORATE';
    if (!VALID_TYPES.includes(leadType)) {
      throw new Error(`Invalid leadType: ${leadType}`);
    }
    const stage = input.stage ?? 'NEW';
    if (!VALID_STAGES.includes(stage)) {
      throw new Error(`Invalid stage: ${stage}`);
    }
    const source = input.source ?? 'DIRECT';
    if (!VALID_SOURCES.includes(source)) {
      throw new Error(`Invalid source: ${source}`);
    }
    const priority = input.priority ?? 'MEDIUM';
    if (!VALID_PRIORITIES.includes(priority)) {
      throw new Error(`Invalid priority: ${priority}`);
    }
    const estimatedValueMinor = Math.max(0, Math.round(input.estimatedValueMinor ?? 0));
    const roomNights = Math.max(0, Math.round(input.roomNights ?? 1));
    const guestCount = Math.max(1, Math.round(input.guestCount ?? 1));
    const now = new Date().toISOString();
    const id = `lead_${randomUUID().slice(0, 12)}`;

    this.db.prepare(`
      INSERT INTO crm_leads (
        id, guest_id, company_name, contact_name, contact_email, contact_phone,
        lead_type, stage, source, estimated_value_minor, currency,
        expected_check_in, expected_check_out, room_nights, guest_count,
        assigned_to, priority, lost_reason, notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?)
    `).run(
      id,
      input.guestId ?? null,
      (input.companyName ?? '').trim(),
      input.contactName.trim(),
      (input.contactEmail ?? '').trim(),
      (input.contactPhone ?? '').trim(),
      leadType,
      stage,
      source,
      estimatedValueMinor,
      input.currency ?? 'USD',
      input.expectedCheckIn ?? '',
      input.expectedCheckOut ?? '',
      roomNights,
      guestCount,
      (input.assignedTo ?? 'Sales Desk').trim(),
      priority,
      (input.notes ?? '').trim(),
      now,
      now,
    );

    return this.getLead(id)!;
  }

  getLead(id: string): CrmLead | null {
    const row = this.db.prepare('SELECT * FROM crm_leads WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? mapLeadRow(row) : null;
  }

  listLeads(filters: { stage?: string; leadType?: string; search?: string } = {}): CrmLead[] {
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (filters.stage && filters.stage !== 'ALL') {
      clauses.push('stage = ?');
      params.push(filters.stage);
    }
    if (filters.leadType && filters.leadType !== 'ALL') {
      clauses.push('lead_type = ?');
      params.push(filters.leadType);
    }
    if (filters.search && filters.search.trim()) {
      const q = `%${filters.search.trim().toLowerCase()}%`;
      clauses.push('(LOWER(contact_name) LIKE ? OR LOWER(company_name) LIKE ? OR LOWER(contact_email) LIKE ?)');
      params.push(q, q, q);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db.prepare(`SELECT * FROM crm_leads ${where} ORDER BY updated_at DESC`).all(...params) as Record<string, unknown>[];
    return rows.map(mapLeadRow);
  }

  updateLead(id: string, patch: UpdateLeadInput): CrmLead {
    const existing = this.getLead(id);
    if (!existing) {
      throw new Error(`Lead not found: ${id}`);
    }
    if (patch.stage && !VALID_STAGES.includes(patch.stage)) {
      throw new Error(`Invalid stage: ${patch.stage}`);
    }
    if (patch.leadType && !VALID_TYPES.includes(patch.leadType)) {
      throw new Error(`Invalid leadType: ${patch.leadType}`);
    }
    if (patch.priority && !VALID_PRIORITIES.includes(patch.priority)) {
      throw new Error(`Invalid priority: ${patch.priority}`);
    }

    const now = new Date().toISOString();
    this.db.prepare(`
      UPDATE crm_leads SET
        company_name = ?,
        contact_name = ?,
        contact_email = ?,
        contact_phone = ?,
        lead_type = ?,
        stage = ?,
        source = ?,
        estimated_value_minor = ?,
        expected_check_in = ?,
        expected_check_out = ?,
        room_nights = ?,
        guest_count = ?,
        assigned_to = ?,
        priority = ?,
        lost_reason = ?,
        notes = ?,
        updated_at = ?
      WHERE id = ?
    `).run(
      patch.companyName !== undefined ? patch.companyName.trim() : existing.companyName,
      patch.contactName !== undefined ? patch.contactName.trim() : existing.contactName,
      patch.contactEmail !== undefined ? patch.contactEmail.trim() : existing.contactEmail,
      patch.contactPhone !== undefined ? patch.contactPhone.trim() : existing.contactPhone,
      patch.leadType ?? existing.leadType,
      patch.stage ?? existing.stage,
      patch.source ?? existing.source,
      patch.estimatedValueMinor !== undefined ? Math.max(0, Math.round(patch.estimatedValueMinor)) : existing.estimatedValueMinor,
      patch.expectedCheckIn ?? existing.expectedCheckIn,
      patch.expectedCheckOut ?? existing.expectedCheckOut,
      patch.roomNights !== undefined ? Math.max(0, Math.round(patch.roomNights)) : existing.roomNights,
      patch.guestCount !== undefined ? Math.max(1, Math.round(patch.guestCount)) : existing.guestCount,
      patch.assignedTo !== undefined ? patch.assignedTo.trim() : existing.assignedTo,
      patch.priority ?? existing.priority,
      patch.lostReason !== undefined ? patch.lostReason.trim() : existing.lostReason,
      patch.notes !== undefined ? patch.notes.trim() : existing.notes,
      now,
      id,
    );

    return this.getLead(id)!;
  }

  advanceStage(id: string, nextStage: LeadStage, lostReason = ''): CrmLead {
    return this.updateLead(id, { stage: nextStage, lostReason });
  }

  deleteLead(id: string): boolean {
    const res = this.db.prepare('DELETE FROM crm_leads WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  logActivity(input: LogActivityInput): CrmActivity {
    if (!this.getLead(input.leadId)) {
      throw new Error(`Lead not found: ${input.leadId}`);
    }
    if (!VALID_ACTIVITIES.includes(input.activityType)) {
      throw new Error(`Invalid activityType: ${input.activityType}`);
    }
    if (!input.subject || !input.subject.trim()) {
      throw new Error('Activity subject is required');
    }
    const id = `act_${randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    const completed = input.completed ? 1 : 0;
    const completedAt = input.completed ? now : '';

    this.db.prepare(`
      INSERT INTO crm_activities (
        id, lead_id, activity_type, subject, description, performed_by, due_at, completed, completed_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      input.leadId,
      input.activityType,
      input.subject.trim(),
      (input.description ?? '').trim(),
      (input.performedBy ?? 'Sales Desk').trim(),
      input.dueAt ?? '',
      completed,
      completedAt,
      now,
    );

    const row = this.db.prepare('SELECT * FROM crm_activities WHERE id = ?').get(id) as Record<string, unknown>;
    return mapActivityRow(row);
  }

  listActivities(leadId: string): CrmActivity[] {
    const rows = this.db.prepare('SELECT * FROM crm_activities WHERE lead_id = ? ORDER BY created_at DESC').all(leadId) as Record<string, unknown>[];
    return rows.map(mapActivityRow);
  }

  completeActivity(activityId: string): CrmActivity {
    const now = new Date().toISOString();
    const res = this.db.prepare('UPDATE crm_activities SET completed = 1, completed_at = ? WHERE id = ?').run(now, activityId);
    if (Number(res.changes) === 0) {
      throw new Error(`Activity not found: ${activityId}`);
    }
    const row = this.db.prepare('SELECT * FROM crm_activities WHERE id = ?').get(activityId) as Record<string, unknown>;
    return mapActivityRow(row);
  }

  getPipelineSummary(): PipelineSummary {
    const leads = this.listLeads();
    const byStage: Record<LeadStage, { count: number; valueMinor: number }> = {
      NEW: { count: 0, valueMinor: 0 },
      QUALIFIED: { count: 0, valueMinor: 0 },
      PROPOSAL_SENT: { count: 0, valueMinor: 0 },
      NEGOTIATION: { count: 0, valueMinor: 0 },
      WON: { count: 0, valueMinor: 0 },
      LOST: { count: 0, valueMinor: 0 },
    };

    let totalPipelineValueMinor = 0;
    let wonValueMinor = 0;
    let openLeads = 0;
    let wonLeads = 0;
    let lostLeads = 0;

    for (const lead of leads) {
      byStage[lead.stage].count += 1;
      byStage[lead.stage].valueMinor += lead.estimatedValueMinor;
      if (lead.stage === 'WON') {
        wonLeads += 1;
        wonValueMinor += lead.estimatedValueMinor;
      } else if (lead.stage === 'LOST') {
        lostLeads += 1;
      } else {
        openLeads += 1;
        totalPipelineValueMinor += lead.estimatedValueMinor;
      }
    }

    const closed = wonLeads + lostLeads;
    const conversionRatePct = closed > 0 ? Math.round((wonLeads / closed) * 1000) / 10 : 0;

    return {
      totalLeads: leads.length,
      openLeads,
      wonLeads,
      lostLeads,
      totalPipelineValueMinor,
      wonValueMinor,
      conversionRatePct,
      byStage,
    };
  }

  exportLeadsCsv(filters: { stage?: string; leadType?: string; search?: string } = {}): string {
    const leads = this.listLeads(filters);
    const headers = [
      'ID', 'Company', 'Contact Name', 'Email', 'Phone', 'Type', 'Stage',
      'Priority', 'Est. Value ($)', 'Check-In', 'Check-Out', 'Room Nights',
      'Guests', 'Assigned To', 'Created At',
    ];
    const lines = [headers.map(escapeCsvCell).join(',')];
    for (const l of leads) {
      lines.push([
        l.id,
        l.companyName,
        l.contactName,
        l.contactEmail,
        l.contactPhone,
        l.leadType,
        l.stage,
        l.priority,
        (l.estimatedValueMinor / 100).toFixed(2),
        l.expectedCheckIn,
        l.expectedCheckOut,
        l.roomNights,
        l.guestCount,
        l.assignedTo,
        l.createdAt,
      ].map(escapeCsvCell).join(','));
    }
    return lines.join('\n');
  }
}
