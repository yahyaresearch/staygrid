import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { PmsEventBus } from '../events/event_bus.ts';
import type { StayGridStorage } from '../../storage.ts';
import type {
  HousekeepingPriorityTier,
  HousekeepingState,
  HousekeepingTaskRecord,
  HousekeepingTaskStatus,
  HousekeepingTaskType,
} from '../../types.ts';

export interface HousekeepingQueueEntry extends HousekeepingTaskRecord {
  roomNumber: string;
  roomTypeCode: string;
  floorNumber: number;
  roomHousekeepingState: HousekeepingState;
}

function derivePriorityTier(score: number): HousekeepingPriorityTier {
  if (score >= 85) return 'URGENT';
  if (score >= 65) return 'HIGH';
  if (score >= 40) return 'NORMAL';
  return 'LOW';
}

function mapTaskRow(r: Record<string, unknown>): HousekeepingTaskRecord {
  return {
    id: String(r.id),
    roomId: String(r.room_id),
    taskType: r.task_type as HousekeepingTaskType,
    status: r.status as HousekeepingTaskStatus,
    priorityScore: Number(r.priority_score),
    priorityTier: r.priority_tier as HousekeepingPriorityTier,
    assignedTo: r.assigned_to ? String(r.assigned_to) : null,
    inspectorId: r.inspector_id ? String(r.inspector_id) : null,
    notes: String(r.notes ?? ''),
    dueBy: r.due_by ? String(r.due_by) : null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
    completedAt: r.completed_at ? String(r.completed_at) : null,
  };
}

/**
 * Manages room-turn housekeeping workflows, priority scoring for VIP/same-day
 * arrivals, attendant dispatch, and inspector sign-off transitions.
 */
export class HousekeepingEngine {
  private readonly storage: StayGridStorage;
  private readonly db: DatabaseSync;
  private readonly eventBus: PmsEventBus | null;
  private unsubscribeDirty: (() => void) | null = null;

  constructor(storage: StayGridStorage, eventBus: PmsEventBus | null = null) {
    this.storage = storage;
    this.db = storage.getDatabase();
    this.eventBus = eventBus;
  }

  public attachToEventBus(): () => void {
    if (!this.eventBus) return () => {};
    if (this.unsubscribeDirty) return this.unsubscribeDirty;

    this.unsubscribeDirty = this.eventBus.on('ROOM_DIRTY', (event) => {
      const roomId = String(event.payload.roomId ?? event.aggregateId);
      const reason = String(event.payload.reason ?? 'CHECKOUT_TURN');
      const existingOpen = this.db
        .prepare("SELECT id FROM housekeeping_tasks WHERE room_id = ? AND status IN ('PENDING', 'IN_PROGRESS', 'CLEAN', 'REWORK') LIMIT 1")
        .get(roomId) as { id?: string } | undefined;
      if (existingOpen?.id) return;

      this.createTask({
        roomId,
        taskType: reason === 'DEEP_CLEAN' ? 'DEEP_CLEAN' : 'CHECKOUT_TURN',
        businessDate: event.occurredAt.slice(0, 10),
        notes: `Auto-dispatched from ${reason} (${event.eventId.slice(0, 8)})`,
        actorId: event.actorId,
      });
    });
    return this.unsubscribeDirty;
  }

  public computePriority(params: {
    roomId: string;
    taskType: HousekeepingTaskType;
    businessDate: string;
    isVip?: boolean;
    earlyArrival?: boolean;
  }): { score: number; tier: HousekeepingPriorityTier; hasSameDayArrival: boolean } {
    let score = 30;
    if (params.taskType === 'CHECKOUT_TURN') score += 20;
    else if (params.taskType === 'DEEP_CLEAN') score += 10;
    else if (params.taskType === 'MAINTENANCE') score += 15;

    const arrival = this.db
      .prepare(
        `SELECT r.id, r.corporate_account_id FROM room_assignments ra
         JOIN reservations r ON r.id = ra.reservation_id
         WHERE ra.room_id = ? AND ra.start_date = ? AND r.status = 'CONFIRMED' LIMIT 1`,
      )
      .get(params.roomId, params.businessDate) as { id: string; corporate_account_id: string | null } | undefined;

    const hasSameDayArrival = Boolean(arrival);
    if (hasSameDayArrival) {
      score += 30;
      if (arrival?.corporate_account_id) score += 10;
    }

    const room = this.storage.getRoom(params.roomId);
    if (room && (room.roomTypeCode === 'SUITE' || room.roomTypeCode === 'EXEC')) score += 10;
    if (params.isVip) score += 15;
    if (params.earlyArrival) score += 15;

    const clamped = Math.max(0, Math.min(100, score));
    return { score: clamped, tier: derivePriorityTier(clamped), hasSameDayArrival };
  }

  public createTask(params: {
    roomId: string;
    taskType: HousekeepingTaskType;
    businessDate?: string;
    isVip?: boolean;
    earlyArrival?: boolean;
    assignedTo?: string | null;
    notes?: string;
    dueBy?: string | null;
    actorId: string;
  }): HousekeepingTaskRecord {
    const room = this.storage.getRoom(params.roomId);
    if (!room) throw new Error(`Unknown room ${params.roomId}`);

    const businessDate = params.businessDate ?? new Date().toISOString().slice(0, 10);
    const priority = this.computePriority({ roomId: params.roomId, taskType: params.taskType, businessDate, isVip: params.isVip, earlyArrival: params.earlyArrival });
    const now = new Date().toISOString();
    const task: HousekeepingTaskRecord = {
      id: randomUUID(),
      roomId: params.roomId,
      taskType: params.taskType,
      status: 'PENDING',
      priorityScore: priority.score,
      priorityTier: priority.tier,
      assignedTo: params.assignedTo ?? null,
      inspectorId: null,
      notes: params.notes ?? '',
      dueBy: params.dueBy ?? (priority.hasSameDayArrival ? `${businessDate}T13:00:00Z` : null),
      createdAt: now,
      updatedAt: now,
      completedAt: null,
    };

    this.storage.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO housekeeping_tasks (id, room_id, task_type, status, priority_score, priority_tier,
             assigned_to, inspector_id, notes, due_by, created_at, updated_at, completed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(task.id, task.roomId, task.taskType, task.status, task.priorityScore, task.priorityTier, task.assignedTo, task.inspectorId, task.notes, task.dueBy, task.createdAt, task.updatedAt, task.completedAt);

      if (room.housekeepingState !== 'OUT_OF_ORDER' && (params.taskType === 'CHECKOUT_TURN' || params.taskType === 'DEEP_CLEAN')) {
        this.storage.updateRoomHousekeepingState(room.id, 'DIRTY');
      }
      this.storage.logAudit('HOUSEKEEPING', task.id, 'CREATE_TASK', params.actorId, task);
    });
    return task;
  }

  public getTask(taskId: string): HousekeepingTaskRecord | null {
    const row = this.db.prepare('SELECT * FROM housekeeping_tasks WHERE id = ?').get(taskId) as Record<string, unknown> | undefined;
    return row ? mapTaskRow(row) : null;
  }

  public startTask(taskId: string, attendantId: string): HousekeepingTaskRecord {
    return this.storage.transaction(() => {
      const existing = this.getTask(taskId);
      if (!existing) throw new Error(`Unknown housekeeping task ${taskId}`);
      if (existing.status !== 'PENDING' && existing.status !== 'REWORK') {
        throw new Error(`Cannot start task from status ${existing.status}`);
      }
      this.db.prepare("UPDATE housekeeping_tasks SET status = 'IN_PROGRESS', assigned_to = ?, updated_at = ? WHERE id = ?").run(attendantId, new Date().toISOString(), taskId);
      this.storage.logAudit('HOUSEKEEPING', taskId, 'START_TASK', attendantId, { previousStatus: existing.status });
      return this.getTask(taskId)!;
    });
  }

  public markClean(taskId: string, attendantId: string, notes?: string): HousekeepingTaskRecord {
    return this.storage.transaction(() => {
      const existing = this.getTask(taskId);
      if (!existing) throw new Error(`Unknown housekeeping task ${taskId}`);
      if (existing.status !== 'PENDING' && existing.status !== 'IN_PROGRESS' && existing.status !== 'REWORK') {
        throw new Error(`Cannot mark task CLEAN from status ${existing.status}`);
      }
      const nextNotes = notes ? `${existing.notes ? `${existing.notes} | ` : ''}${notes}` : existing.notes;
      this.db.prepare("UPDATE housekeeping_tasks SET status = 'CLEAN', assigned_to = COALESCE(assigned_to, ?), notes = ?, updated_at = ? WHERE id = ?").run(attendantId, nextNotes, new Date().toISOString(), taskId);

      const room = this.storage.getRoom(existing.roomId);
      if (room && room.housekeepingState !== 'OUT_OF_ORDER') {
        this.storage.updateRoomHousekeepingState(existing.roomId, 'CLEAN');
      }
      this.storage.logAudit('HOUSEKEEPING', taskId, 'MARK_CLEAN', attendantId, { roomId: existing.roomId });
      return this.getTask(taskId)!;
    });
  }

  public inspectTask(taskId: string, inspectorId: string, approved: boolean, notes?: string): HousekeepingTaskRecord {
    const updated = this.storage.transaction(() => {
      const existing = this.getTask(taskId);
      if (!existing) throw new Error(`Unknown housekeeping task ${taskId}`);
      if (existing.status !== 'CLEAN') throw new Error(`Task must be CLEAN before inspection (current: ${existing.status})`);

      const now = new Date().toISOString();
      const nextStatus: HousekeepingTaskStatus = approved ? 'INSPECTED' : 'REWORK';
      const nextRoomState: HousekeepingState = approved ? 'INSPECTED' : 'DIRTY';
      const nextNotes = notes ? `${existing.notes ? `${existing.notes} | ` : ''}${notes}` : existing.notes;

      this.db
        .prepare('UPDATE housekeeping_tasks SET status = ?, inspector_id = ?, notes = ?, updated_at = ?, completed_at = ? WHERE id = ?')
        .run(nextStatus, inspectorId, nextNotes, now, approved ? now : null, taskId);
      this.storage.updateRoomHousekeepingState(existing.roomId, nextRoomState);
      this.storage.logAudit('HOUSEKEEPING', taskId, approved ? 'INSPECT_PASS' : 'INSPECT_REWORK', inspectorId, { roomId: existing.roomId, approved });
      return this.getTask(taskId)!;
    });

    if (this.eventBus) {
      this.eventBus.publish({
        eventType: approved ? 'ROOM_INSPECTED' : 'ROOM_DIRTY',
        aggregateType: 'ROOM',
        aggregateId: updated.roomId,
        actorId: inspectorId,
        payload: { taskId: updated.id, roomId: updated.roomId, approved, reason: approved ? 'INSPECTION_PASSED' : 'INSPECTION_REWORK' },
      });
    }
    return updated;
  }

  public setRoomOutOfOrder(roomId: string, reason: string, actorId: string): void {
    this.storage.transaction(() => {
      if (!this.storage.getRoom(roomId)) throw new Error(`Unknown room ${roomId}`);
      this.storage.updateRoomHousekeepingState(roomId, 'OUT_OF_ORDER');
      this.storage.logAudit('ROOM', roomId, 'OUT_OF_ORDER', actorId, { reason });
    });
  }

  public returnRoomToService(roomId: string, actorId: string): HousekeepingTaskRecord {
    if (!this.storage.getRoom(roomId)) throw new Error(`Unknown room ${roomId}`);
    this.storage.updateRoomHousekeepingState(roomId, 'DIRTY');
    return this.createTask({ roomId, taskType: 'INSPECTION', notes: 'Returned from maintenance - pre-arrival inspection required', actorId });
  }

  public listQueue(filter?: { status?: HousekeepingTaskStatus; includeCompleted?: boolean }): HousekeepingQueueEntry[] {
    const clauses: string[] = [];
    const params: string[] = [];
    if (filter?.status) {
      clauses.push('t.status = ?');
      params.push(filter.status);
    } else if (!filter?.includeCompleted) {
      clauses.push("t.status != 'INSPECTED'");
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare(
        `SELECT t.*, r.room_number, r.room_type_code, r.floor_number, r.housekeeping_state AS room_hk_state
         FROM housekeeping_tasks t JOIN rooms r ON r.id = t.room_id ${where}
         ORDER BY t.priority_score DESC, t.created_at ASC`,
      )
      .all(...params) as Record<string, unknown>[];

    return rows.map((row) => ({
      ...mapTaskRow(row),
      roomNumber: String(row.room_number),
      roomTypeCode: String(row.room_type_code),
      floorNumber: Number(row.floor_number),
      roomHousekeepingState: row.room_hk_state as HousekeepingState,
    }));
  }

  public getRoomStateCounts(): Record<HousekeepingState, number> {
    const counts: Record<HousekeepingState, number> = { CLEAN: 0, DIRTY: 0, INSPECTED: 0, OUT_OF_ORDER: 0 };
    for (const room of this.storage.listAllRooms()) {
      counts[room.housekeepingState] += 1;
    }
    return counts;
  }
}
