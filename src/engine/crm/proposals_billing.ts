import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { AvailabilityEngine } from '../../availability.ts';
import type { StayGridStorage } from '../../storage.ts';
import type { LeadsPipelineEngine } from './leads_pipeline.ts';

export type ProposalEventType = 'GROUP' | 'CORPORATE' | 'WEDDING' | 'VIP_STAY' | 'CONFERENCE' | 'BANQUET';
export type ProposalStatus = 'DRAFT' | 'SENT' | 'ACCEPTED' | 'DECLINED' | 'CONVERTED' | 'EXPIRED';
export type ProposalItemType = 'ROOM' | 'VENUE' | 'CATERING' | 'AV_TECH' | 'SPA' | 'TRANSPORT' | 'OTHER';
export type InvoiceStatus = 'DRAFT' | 'ISSUED' | 'PARTIAL' | 'PAID' | 'VOID';

export interface ProposalItem {
  id: string;
  proposalId: string;
  itemType: ProposalItemType;
  description: string;
  quantity: number;
  unitPriceMinor: number;
  taxRateBps: number;
  lineTotalMinor: number;
  sortOrder: number;
}

export interface EventProposal {
  id: string;
  proposalNumber: string;
  leadId: string | null;
  title: string;
  clientName: string;
  clientEmail: string;
  eventType: ProposalEventType;
  status: ProposalStatus;
  checkIn: string;
  checkOut: string;
  roomTypeCode: string;
  roomsRequested: number;
  attendees: number;
  subtotalMinor: number;
  discountMinor: number;
  taxMinor: number;
  totalMinor: number;
  currency: string;
  validUntil: string;
  convertedReservationId: string;
  convertedInvoiceId: string;
  terms: string;
  notes: string;
  createdAt: string;
  updatedAt: string;
  items: ProposalItem[];
}

export interface CrmInvoice {
  id: string;
  invoiceNumber: string;
  proposalId: string | null;
  reservationId: string;
  leadId: string | null;
  billToName: string;
  billToEmail: string;
  status: InvoiceStatus;
  issueDate: string;
  dueDate: string;
  subtotalMinor: number;
  taxMinor: number;
  totalMinor: number;
  paidMinor: number;
  currency: string;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateProposalInput {
  leadId?: string | null;
  title: string;
  clientName: string;
  clientEmail?: string;
  eventType?: ProposalEventType;
  checkIn: string;
  checkOut: string;
  roomTypeCode?: string;
  roomsRequested?: number;
  attendees?: number;
  discountMinor?: number;
  validUntil?: string;
  terms?: string;
  notes?: string;
  items?: Array<{
    itemType?: ProposalItemType;
    description: string;
    quantity: number;
    unitPriceMinor: number;
    taxRateBps?: number;
  }>;
}

export interface ConversionResult {
  proposal: EventProposal;
  reservationId: string;
  invoice: CrmInvoice;
}

const VALID_PROPOSAL_STATUS: readonly ProposalStatus[] = ['DRAFT', 'SENT', 'ACCEPTED', 'DECLINED', 'CONVERTED', 'EXPIRED'];

function mapItemRow(row: Record<string, unknown>): ProposalItem {
  return {
    id: String(row.id),
    proposalId: String(row.proposal_id),
    itemType: String(row.item_type) as ProposalItemType,
    description: String(row.description),
    quantity: Number(row.quantity),
    unitPriceMinor: Number(row.unit_price_minor),
    taxRateBps: Number(row.tax_rate_bps),
    lineTotalMinor: Number(row.line_total_minor),
    sortOrder: Number(row.sort_order),
  };
}

function mapProposalRow(row: Record<string, unknown>, items: ProposalItem[]): EventProposal {
  return {
    id: String(row.id),
    proposalNumber: String(row.proposal_number),
    leadId: row.lead_id ? String(row.lead_id) : null,
    title: String(row.title),
    clientName: String(row.client_name),
    clientEmail: String(row.client_email ?? ''),
    eventType: String(row.event_type) as ProposalEventType,
    status: String(row.status) as ProposalStatus,
    checkIn: String(row.check_in),
    checkOut: String(row.check_out),
    roomTypeCode: String(row.room_type_code ?? ''),
    roomsRequested: Number(row.rooms_requested ?? 1),
    attendees: Number(row.attendees ?? 1),
    subtotalMinor: Number(row.subtotal_minor ?? 0),
    discountMinor: Number(row.discount_minor ?? 0),
    taxMinor: Number(row.tax_minor ?? 0),
    totalMinor: Number(row.total_minor ?? 0),
    currency: String(row.currency ?? 'USD'),
    validUntil: String(row.valid_until ?? ''),
    convertedReservationId: String(row.converted_reservation_id ?? ''),
    convertedInvoiceId: String(row.converted_invoice_id ?? ''),
    terms: String(row.terms ?? ''),
    notes: String(row.notes ?? ''),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    items,
  };
}

function mapInvoiceRow(row: Record<string, unknown>): CrmInvoice {
  return {
    id: String(row.id),
    invoiceNumber: String(row.invoice_number),
    proposalId: row.proposal_id ? String(row.proposal_id) : null,
    reservationId: String(row.reservation_id ?? ''),
    leadId: row.lead_id ? String(row.lead_id) : null,
    billToName: String(row.bill_to_name),
    billToEmail: String(row.bill_to_email ?? ''),
    status: String(row.status) as InvoiceStatus,
    issueDate: String(row.issue_date),
    dueDate: String(row.due_date),
    subtotalMinor: Number(row.subtotal_minor ?? 0),
    taxMinor: Number(row.tax_minor ?? 0),
    totalMinor: Number(row.total_minor ?? 0),
    paidMinor: Number(row.paid_minor ?? 0),
    currency: String(row.currency ?? 'USD'),
    notes: String(row.notes ?? ''),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export class ProposalsBillingEngine {
  private readonly db: DatabaseSync;
  private readonly storage: StayGridStorage;
  private readonly availability: AvailabilityEngine;
  private readonly leads: LeadsPipelineEngine;

  constructor(
    db: DatabaseSync,
    storage: StayGridStorage,
    availability: AvailabilityEngine,
    leads: LeadsPipelineEngine,
  ) {
    this.db = db;
    this.storage = storage;
    this.availability = availability;
    this.leads = leads;
  }

  createProposal(input: CreateProposalInput): EventProposal {
    if (!input.title || !input.title.trim()) {
      throw new Error('Proposal title is required');
    }
    if (!input.clientName || !input.clientName.trim()) {
      throw new Error('clientName is required');
    }
    if (!input.checkIn || !input.checkOut) {
      throw new Error('checkIn and checkOut are required');
    }

    const id = `prop_${randomUUID().slice(0, 12)}`;
    const proposalNumber = `PRP-${randomUUID().slice(0, 6).toUpperCase()}`;
    const now = new Date().toISOString();
    const discountMinor = Math.max(0, Math.round(input.discountMinor ?? 0));

    this.db.prepare(`
      INSERT INTO event_proposals (
        id, proposal_number, lead_id, title, client_name, client_email, event_type,
        status, check_in, check_out, room_type_code, rooms_requested, attendees,
        subtotal_minor, discount_minor, tax_minor, total_minor, currency, valid_until,
        converted_reservation_id, converted_invoice_id, terms, notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, ?, ?, ?, ?, 0, ?, 0, 0, 'USD', ?, '', '', ?, ?, ?, ?)
    `).run(
      id,
      proposalNumber,
      input.leadId ?? null,
      input.title.trim(),
      input.clientName.trim(),
      (input.clientEmail ?? '').trim(),
      input.eventType ?? 'CORPORATE',
      input.checkIn,
      input.checkOut,
      input.roomTypeCode ?? '',
      Math.max(0, Math.round(input.roomsRequested ?? 1)),
      Math.max(1, Math.round(input.attendees ?? 1)),
      discountMinor,
      input.validUntil ?? '',
      input.terms ?? 'Standard 50% deposit upon confirmation.',
      (input.notes ?? '').trim(),
      now,
      now,
    );

    if (input.items && input.items.length > 0) {
      for (let i = 0; i < input.items.length; i += 1) {
        const item = input.items[i]!;
        this.insertProposalItem(id, {
          itemType: item.itemType ?? 'ROOM',
          description: item.description,
          quantity: item.quantity,
          unitPriceMinor: item.unitPriceMinor,
          taxRateBps: item.taxRateBps ?? 1000,
          sortOrder: i,
        });
      }
      this.recalculateTotals(id);
    }

    return this.getProposal(id)!;
  }

  private insertProposalItem(
    proposalId: string,
    item: {
      itemType: ProposalItemType;
      description: string;
      quantity: number;
      unitPriceMinor: number;
      taxRateBps: number;
      sortOrder: number;
    },
  ): ProposalItem {
    const id = `pit_${randomUUID().slice(0, 12)}`;
    const qty = Math.max(1, Math.round(item.quantity));
    const unitPrice = Math.max(0, Math.round(item.unitPriceMinor));
    const lineTotal = qty * unitPrice;

    this.db.prepare(`
      INSERT INTO proposal_items (
        id, proposal_id, item_type, description, quantity, unit_price_minor, tax_rate_bps, line_total_minor, sort_order
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, proposalId, item.itemType, item.description.trim(), qty, unitPrice, item.taxRateBps, lineTotal, item.sortOrder);

    const row = this.db.prepare('SELECT * FROM proposal_items WHERE id = ?').get(id) as Record<string, unknown>;
    return mapItemRow(row);
  }

  addProposalItem(
    proposalId: string,
    item: {
      itemType?: ProposalItemType;
      description: string;
      quantity: number;
      unitPriceMinor: number;
      taxRateBps?: number;
    },
  ): EventProposal {
    const proposal = this.getProposal(proposalId);
    if (!proposal) {
      throw new Error(`Proposal not found: ${proposalId}`);
    }
    this.insertProposalItem(proposalId, {
      itemType: item.itemType ?? 'OTHER',
      description: item.description,
      quantity: item.quantity,
      unitPriceMinor: item.unitPriceMinor,
      taxRateBps: item.taxRateBps ?? 1000,
      sortOrder: proposal.items.length,
    });
    this.recalculateTotals(proposalId);
    return this.getProposal(proposalId)!;
  }

  private recalculateTotals(proposalId: string): void {
    const rows = this.db.prepare('SELECT * FROM proposal_items WHERE proposal_id = ?').all(proposalId) as Record<string, unknown>[];
    let subtotal = 0;
    let tax = 0;
    for (const r of rows) {
      const lineTotal = Number(r.line_total_minor);
      const bps = Number(r.tax_rate_bps);
      subtotal += lineTotal;
      tax += Math.round((lineTotal * bps) / 10000);
    }
    const propRow = this.db.prepare('SELECT discount_minor FROM event_proposals WHERE id = ?').get(proposalId) as Record<string, unknown>;
    const discount = Number(propRow?.discount_minor ?? 0);
    const total = Math.max(0, subtotal - discount + tax);
    const now = new Date().toISOString();

    this.db.prepare(`
      UPDATE event_proposals SET subtotal_minor = ?, tax_minor = ?, total_minor = ?, updated_at = ? WHERE id = ?
    `).run(subtotal, tax, total, now, proposalId);
  }

  getProposal(id: string): EventProposal | null {
    const row = this.db.prepare('SELECT * FROM event_proposals WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    const itemRows = this.db.prepare('SELECT * FROM proposal_items WHERE proposal_id = ? ORDER BY sort_order ASC').all(id) as Record<string, unknown>[];
    return mapProposalRow(row, itemRows.map(mapItemRow));
  }

  listProposals(filters: { status?: string } = {}): EventProposal[] {
    const clauses: string[] = [];
    const params: string[] = [];
    if (filters.status && filters.status !== 'ALL') {
      clauses.push('status = ?');
      params.push(filters.status);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db.prepare(`SELECT * FROM event_proposals ${where} ORDER BY created_at DESC`).all(...params) as Record<string, unknown>[];
    return rows.map((r) => {
      const itemRows = this.db.prepare('SELECT * FROM proposal_items WHERE proposal_id = ? ORDER BY sort_order ASC').all(String(r.id)) as Record<string, unknown>[];
      return mapProposalRow(r, itemRows.map(mapItemRow));
    });
  }

  updateProposalStatus(id: string, status: ProposalStatus): EventProposal {
    const existing = this.getProposal(id);
    if (!existing) {
      throw new Error(`Proposal not found: ${id}`);
    }
    if (!VALID_PROPOSAL_STATUS.includes(status)) {
      throw new Error(`Invalid proposal status: ${status}`);
    }
    const now = new Date().toISOString();
    this.db.prepare('UPDATE event_proposals SET status = ?, updated_at = ? WHERE id = ?').run(status, now, id);
    return this.getProposal(id)!;
  }

  convertProposalToBookingAndInvoice(proposalId: string): ConversionResult {
    const proposal = this.getProposal(proposalId);
    if (!proposal) {
      throw new Error(`Proposal not found: ${proposalId}`);
    }
    if (proposal.status === 'CONVERTED') {
      throw new Error(`Proposal ${proposal.proposalNumber} is already converted`);
    }
    if (proposal.status === 'DECLINED' || proposal.status === 'EXPIRED') {
      throw new Error(`Cannot convert ${proposal.status} proposal`);
    }

    const roomTypes = this.storage.listRoomTypes();
    const targetRoomType = proposal.roomTypeCode && roomTypes.some((rt) => rt.code === proposal.roomTypeCode)
      ? proposal.roomTypeCode
      : (roomTypes[0]?.code ?? 'DLX');

    const reservation = this.availability.createReservation({
      guestName: proposal.clientName,
      roomTypeCode: targetRoomType,
      checkIn: proposal.checkIn,
      checkOut: proposal.checkOut,
      channel: 'DIRECT',
      totalAmountMinor: proposal.totalMinor,
      corporateAccountId: proposal.eventType === 'CORPORATE' ? proposal.proposalNumber : undefined,
    });

    const invoiceId = `inv_${randomUUID().slice(0, 12)}`;
    const invoiceNumber = `INV-${randomUUID().slice(0, 6).toUpperCase()}`;
    const now = new Date().toISOString();
    const issueDate = now.slice(0, 10);

    this.db.prepare(`
      INSERT INTO crm_invoices (
        id, invoice_number, proposal_id, reservation_id, lead_id, bill_to_name, bill_to_email,
        status, issue_date, due_date, subtotal_minor, tax_minor, total_minor, paid_minor, currency, notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'ISSUED', ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
    `).run(
      invoiceId,
      invoiceNumber,
      proposal.id,
      reservation.id,
      proposal.leadId,
      proposal.clientName,
      proposal.clientEmail,
      issueDate,
      proposal.checkIn,
      proposal.subtotalMinor,
      proposal.taxMinor,
      proposal.totalMinor,
      proposal.currency,
      `Generated from proposal ${proposal.proposalNumber}`,
      now,
      now,
    );

    this.db.prepare(`
      UPDATE event_proposals
      SET status = 'CONVERTED', converted_reservation_id = ?, converted_invoice_id = ?, updated_at = ?
      WHERE id = ?
    `).run(reservation.id, invoiceId, now, proposal.id);

    if (proposal.leadId) {
      try {
        this.leads.advanceStage(proposal.leadId, 'WON');
      } catch {
        // Ignore if lead was deleted
      }
    }

    return {
      proposal: this.getProposal(proposal.id)!,
      reservationId: reservation.id,
      invoice: this.getInvoice(invoiceId)!,
    };
  }

  getInvoice(id: string): CrmInvoice | null {
    const row = this.db.prepare('SELECT * FROM crm_invoices WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? mapInvoiceRow(row) : null;
  }

  listInvoices(filters: { status?: string } = {}): CrmInvoice[] {
    const clauses: string[] = [];
    const params: string[] = [];
    if (filters.status && filters.status !== 'ALL') {
      clauses.push('status = ?');
      params.push(filters.status);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db.prepare(`SELECT * FROM crm_invoices ${where} ORDER BY created_at DESC`).all(...params) as Record<string, unknown>[];
    return rows.map(mapInvoiceRow);
  }

  recordInvoicePayment(invoiceId: string, amountMinor: number): CrmInvoice {
    const inv = this.getInvoice(invoiceId);
    if (!inv) {
      throw new Error(`Invoice not found: ${invoiceId}`);
    }
    const payment = Math.max(0, Math.round(amountMinor));
    const newPaid = Math.min(inv.totalMinor, inv.paidMinor + payment);
    const nextStatus: InvoiceStatus = newPaid >= inv.totalMinor ? 'PAID' : (newPaid > 0 ? 'PARTIAL' : inv.status);
    const now = new Date().toISOString();

    this.db.prepare(`
      UPDATE crm_invoices SET paid_minor = ?, status = ?, updated_at = ? WHERE id = ?
    `).run(newPaid, nextStatus, now, invoiceId);

    return this.getInvoice(invoiceId)!;
  }
}
