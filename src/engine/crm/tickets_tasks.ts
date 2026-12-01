import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export type TicketCategory = 'CONCIERGE' | 'HOUSEKEEPING' | 'MAINTENANCE' | 'DINING' | 'BILLING' | 'VIP_REQUEST' | 'COMPLAINT';
export type TicketPriority = 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';
export type TicketStatus = 'OPEN' | 'IN_PROGRESS' | 'WAITING_GUEST' | 'RESOLVED' | 'CLOSED';

export type TaskDepartment = 'FRONT_DESK' | 'CONCIERGE' | 'HOUSEKEEPING' | 'SALES' | 'EVENTS' | 'MAINTENANCE' | 'FINANCE';
export type TaskStatus = 'TODO' | 'IN_PROGRESS' | 'DONE' | 'CANCELLED';

export interface GuestTicket {
  id: string;
  ticketNumber: string;
  guestName: string;
  roomNumber: string;
  reservationId: string;
  category: TicketCategory;
  priority: TicketPriority;
  status: TicketStatus;
  subject: string;
  description: string;
  assignedTo: string;
  resolutionNotes: string;
  slaDueAt: string;
  resolvedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface StaffTask {
  id: string;
  title: string;
  description: string;
  department: TaskDepartment;
  priority: TicketPriority;
  status: TaskStatus;
  assignedTo: string;
  relatedTicketId: string | null;
  relatedLeadId: string | null;
  dueAt: string;
  completedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateTicketInput {
  guestName: string;
  roomNumber?: string;
  reservationId?: string;
  category?: TicketCategory;
  priority?: TicketPriority;
  subject: string;
  description?: string;
  assignedTo?: string;
  slaDueAt?: string;
}

export interface CreateTaskInput {
  title: string;
  description?: string;
  department?: TaskDepartment;
  priority?: TicketPriority;
  assignedTo?: string;
  relatedTicketId?: string | null;
  relatedLeadId?: string | null;
  dueAt?: string;
}

export interface ServiceBoardSummary {
  openTickets: number;
  urgentTickets: number;
  resolvedTickets: number;
  pendingTasks: number;
  completedTasks: number;
}

const VALID_TICKET_CATS: readonly TicketCategory[] = ['CONCIERGE', 'HOUSEKEEPING', 'MAINTENANCE', 'DINING', 'BILLING', 'VIP_REQUEST', 'COMPLAINT'];
const VALID_TICKET_STATUS: readonly TicketStatus[] = ['OPEN', 'IN_PROGRESS', 'WAITING_GUEST', 'RESOLVED', 'CLOSED'];
const VALID_DEPTS: readonly TaskDepartment[] = ['FRONT_DESK', 'CONCIERGE', 'HOUSEKEEPING', 'SALES', 'EVENTS', 'MAINTENANCE', 'FINANCE'];
const VALID_TASK_STATUS: readonly TaskStatus[] = ['TODO', 'IN_PROGRESS', 'DONE', 'CANCELLED'];

function mapTicketRow(row: Record<string, unknown>): GuestTicket {
  return {
    id: String(row.id),
    ticketNumber: String(row.ticket_number),
    guestName: String(row.guest_name),
    roomNumber: String(row.room_number ?? ''),
    reservationId: String(row.reservation_id ?? ''),
    category: String(row.category) as TicketCategory,
    priority: String(row.priority) as TicketPriority,
    status: String(row.status) as TicketStatus,
    subject: String(row.subject),
    description: String(row.description ?? ''),
    assignedTo: String(row.assigned_to ?? 'Front Desk'),
    resolutionNotes: String(row.resolution_notes ?? ''),
    slaDueAt: String(row.sla_due_at ?? ''),
    resolvedAt: String(row.resolved_at ?? ''),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapTaskRow(row: Record<string, unknown>): StaffTask {
  return {
    id: String(row.id),
    title: String(row.title),
    description: String(row.description ?? ''),
    department: String(row.department) as TaskDepartment,
    priority: String(row.priority) as TicketPriority,
    status: String(row.status) as TaskStatus,
    assignedTo: String(row.assigned_to ?? 'Duty Manager'),
    relatedTicketId: row.related_ticket_id ? String(row.related_ticket_id) : null,
    relatedLeadId: row.related_lead_id ? String(row.related_lead_id) : null,
    dueAt: String(row.due_at ?? ''),
    completedAt: String(row.completed_at ?? ''),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export class TicketsTasksEngine {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  createTicket(input: CreateTicketInput): GuestTicket {
    if (!input.guestName || !input.guestName.trim()) {
      throw new Error('guestName is required');
    }
    if (!input.subject || !input.subject.trim()) {
      throw new Error('subject is required');
    }
    const category = input.category ?? 'CONCIERGE';
    if (!VALID_TICKET_CATS.includes(category)) {
      throw new Error(`Invalid ticket category: ${category}`);
    }
    const priority = input.priority ?? 'MEDIUM';
    const id = `tkt_${randomUUID().slice(0, 12)}`;
    const ticketNumber = `TKT-${randomUUID().slice(0, 6).toUpperCase()}`;
    const now = new Date().toISOString();

    this.db.prepare(`
      INSERT INTO guest_tickets (
        id, ticket_number, guest_name, room_number, reservation_id, category,
        priority, status, subject, description, assigned_to, resolution_notes,
        sla_due_at, resolved_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, ?, ?, '', ?, '', ?, ?)
    `).run(
      id,
      ticketNumber,
      input.guestName.trim(),
      (input.roomNumber ?? '').trim(),
      (input.reservationId ?? '').trim(),
      category,
      priority,
      input.subject.trim(),
      (input.description ?? '').trim(),
      (input.assignedTo ?? 'Front Desk').trim(),
      input.slaDueAt ?? '',
      now,
      now,
    );

    return this.getTicket(id)!;
  }

  getTicket(id: string): GuestTicket | null {
    const row = this.db.prepare('SELECT * FROM guest_tickets WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? mapTicketRow(row) : null;
  }

  listTickets(filters: { status?: string; category?: string } = {}): GuestTicket[] {
    const clauses: string[] = [];
    const params: string[] = [];
    if (filters.status && filters.status !== 'ALL') {
      clauses.push('status = ?');
      params.push(filters.status);
    }
    if (filters.category && filters.category !== 'ALL') {
      clauses.push('category = ?');
      params.push(filters.category);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db.prepare(`SELECT * FROM guest_tickets ${where} ORDER BY created_at DESC`).all(...params) as Record<string, unknown>[];
    return rows.map(mapTicketRow);
  }

  updateTicketStatus(id: string, status: TicketStatus, resolutionNotes = ''): GuestTicket {
    const existing = this.getTicket(id);
    if (!existing) {
      throw new Error(`Ticket not found: ${id}`);
    }
    if (!VALID_TICKET_STATUS.includes(status)) {
      throw new Error(`Invalid ticket status: ${status}`);
    }
    const now = new Date().toISOString();
    const resolvedAt = (status === 'RESOLVED' || status === 'CLOSED') ? (existing.resolvedAt || now) : '';
    const notes = resolutionNotes.trim() || existing.resolutionNotes;

    this.db.prepare(`
      UPDATE guest_tickets SET status = ?, resolution_notes = ?, resolved_at = ?, updated_at = ? WHERE id = ?
    `).run(status, notes, resolvedAt, now, id);

    return this.getTicket(id)!;
  }

  createTask(input: CreateTaskInput): StaffTask {
    if (!input.title || !input.title.trim()) {
      throw new Error('Task title is required');
    }
    const department = input.department ?? 'FRONT_DESK';
    if (!VALID_DEPTS.includes(department)) {
      throw new Error(`Invalid department: ${department}`);
    }
    const id = `tsk_${randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();

    this.db.prepare(`
      INSERT INTO staff_tasks (
        id, title, description, department, priority, status, assigned_to,
        related_ticket_id, related_lead_id, due_at, completed_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'TODO', ?, ?, ?, ?, '', ?, ?)
    `).run(
      id,
      input.title.trim(),
      (input.description ?? '').trim(),
      department,
      input.priority ?? 'MEDIUM',
      (input.assignedTo ?? 'Duty Manager').trim(),
      input.relatedTicketId ?? null,
      input.relatedLeadId ?? null,
      input.dueAt ?? '',
      now,
      now,
    );

    return this.getTask(id)!;
  }

  getTask(id: string): StaffTask | null {
    const row = this.db.prepare('SELECT * FROM staff_tasks WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? mapTaskRow(row) : null;
  }

  listTasks(filters: { status?: string; department?: string } = {}): StaffTask[] {
    const clauses: string[] = [];
    const params: string[] = [];
    if (filters.status && filters.status !== 'ALL') {
      clauses.push('status = ?');
      params.push(filters.status);
    }
    if (filters.department && filters.department !== 'ALL') {
      clauses.push('department = ?');
      params.push(filters.department);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db.prepare(`SELECT * FROM staff_tasks ${where} ORDER BY created_at DESC`).all(...params) as Record<string, unknown>[];
    return rows.map(mapTaskRow);
  }

  updateTaskStatus(id: string, status: TaskStatus): StaffTask {
    const existing = this.getTask(id);
    if (!existing) {
      throw new Error(`Task not found: ${id}`);
    }
    if (!VALID_TASK_STATUS.includes(status)) {
      throw new Error(`Invalid task status: ${status}`);
    }
    const now = new Date().toISOString();
    const completedAt = status === 'DONE' ? (existing.completedAt || now) : '';
    this.db.prepare(`
      UPDATE staff_tasks SET status = ?, completed_at = ?, updated_at = ? WHERE id = ?
    `).run(status, completedAt, now, id);
    return this.getTask(id)!;
  }

  getSummary(): ServiceBoardSummary {
    const tickets = this.listTickets();
    const tasks = this.listTasks();
    return {
      openTickets: tickets.filter((t) => t.status === 'OPEN' || t.status === 'IN_PROGRESS' || t.status === 'WAITING_GUEST').length,
      urgentTickets: tickets.filter((t) => (t.priority === 'URGENT' || t.priority === 'HIGH') && t.status !== 'RESOLVED' && t.status !== 'CLOSED').length,
      resolvedTickets: tickets.filter((t) => t.status === 'RESOLVED' || t.status === 'CLOSED').length,
      pendingTasks: tasks.filter((t) => t.status === 'TODO' || t.status === 'IN_PROGRESS').length,
      completedTasks: tasks.filter((t) => t.status === 'DONE').length,
    };
  }
}
