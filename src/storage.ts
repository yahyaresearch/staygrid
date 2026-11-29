import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type {
  FolioCategory,
  FolioChargeRecord,
  FolioTarget,
  HousekeepingState,
  ReservationRecord,
  ReservationStatus,
  RoomAssignmentSegment,
  RoomRecord,
  RoomTypeRecord,
} from './types.ts';

function mapRoomTypeRow(r: Record<string, unknown>): RoomTypeRecord {
  return {
    code: String(r.code),
    name: String(r.name),
    baseRateMinor: Number(r.base_rate_minor),
    floorRateMinor: Number(r.floor_rate_minor),
    maxOccupancy: Number(r.max_occupancy),
  };
}

function mapRoomRow(r: Record<string, unknown>): RoomRecord {
  return {
    id: String(r.id),
    roomNumber: String(r.room_number),
    roomTypeCode: String(r.room_type_code),
    floorNumber: Number(r.floor_number),
    housekeepingState: r.housekeeping_state as HousekeepingState,
  };
}

function mapReservationRow(r: Record<string, unknown>): ReservationRecord {
  return {
    id: String(r.id),
    confirmationCode: String(r.confirmation_code),
    guestName: String(r.guest_name),
    corporateAccountId: r.corporate_account_id ? String(r.corporate_account_id) : null,
    roomTypeCode: String(r.room_type_code),
    checkInDate: String(r.check_in_date),
    checkOutDate: String(r.check_out_date),
    status: r.status as ReservationStatus,
    otaChannel: String(r.ota_channel),
    createdAt: String(r.created_at),
  };
}

function mapSegmentRow(r: Record<string, unknown>): RoomAssignmentSegment {
  return {
    id: String(r.id),
    reservationId: String(r.reservation_id),
    roomId: String(r.room_id),
    startDate: String(r.start_date),
    endDate: String(r.end_date),
  };
}

/**
 * Persistence layer for staygrid PMS storing room types, physical rooms,
 * reservation segments, split folios, OTA webhook idempotency keys, and audit logs.
 */
export class StayGridStorage {
  private readonly db: DatabaseSync;

  constructor(dbPath: string = ':memory:') {
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
  }

  public getDatabase(): DatabaseSync {
    return this.db;
  }

  public runMigration(sqlPath: string): void {
    this.db.exec(readFileSync(sqlPath, 'utf8'));
  }

  public close(): void {
    this.db.close();
  }

  public transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const result = fn();
      this.db.exec('COMMIT;');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
  }

  public insertRoomType(rt: RoomTypeRecord): void {
    this.db
      .prepare('INSERT INTO room_types (code, name, base_rate_minor, floor_rate_minor, max_occupancy) VALUES (?, ?, ?, ?, ?)')
      .run(rt.code, rt.name, rt.baseRateMinor, rt.floorRateMinor, rt.maxOccupancy);
  }

  public getRoomType(code: string): RoomTypeRecord | null {
    const r = this.db
      .prepare('SELECT code, name, base_rate_minor, floor_rate_minor, max_occupancy FROM room_types WHERE code = ?')
      .get(code) as Record<string, unknown> | undefined;
    return r ? mapRoomTypeRow(r) : null;
  }

  public listRoomTypes(): RoomTypeRecord[] {
    const rows = this.db
      .prepare('SELECT code, name, base_rate_minor, floor_rate_minor, max_occupancy FROM room_types ORDER BY base_rate_minor ASC')
      .all() as Record<string, unknown>[];
    return rows.map(mapRoomTypeRow);
  }

  public insertRoom(room: RoomRecord): void {
    this.db
      .prepare('INSERT INTO rooms (id, room_number, room_type_code, floor_number, housekeeping_state) VALUES (?, ?, ?, ?, ?)')
      .run(room.id, room.roomNumber, room.roomTypeCode, room.floorNumber, room.housekeepingState);
  }

  public getRoom(roomId: string): RoomRecord | null {
    const r = this.db
      .prepare('SELECT id, room_number, room_type_code, floor_number, housekeeping_state FROM rooms WHERE id = ?')
      .get(roomId) as Record<string, unknown> | undefined;
    return r ? mapRoomRow(r) : null;
  }

  public listAllRooms(): RoomRecord[] {
    const rows = this.db
      .prepare('SELECT id, room_number, room_type_code, floor_number, housekeeping_state FROM rooms ORDER BY room_number ASC')
      .all() as Record<string, unknown>[];
    return rows.map(mapRoomRow);
  }

  public listRoomsByType(roomTypeCode: string): RoomRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, room_number, room_type_code, floor_number, housekeeping_state
         FROM rooms WHERE room_type_code = ? AND housekeeping_state != 'OUT_OF_ORDER'
         ORDER BY room_number ASC`,
      )
      .all(roomTypeCode) as Record<string, unknown>[];
    return rows.map(mapRoomRow);
  }

  public updateRoomHousekeepingState(roomId: string, state: HousekeepingState): void {
    this.db.prepare('UPDATE rooms SET housekeeping_state = ? WHERE id = ?').run(state, roomId);
  }

  public insertReservation(res: ReservationRecord): void {
    this.db
      .prepare(
        `INSERT INTO reservations (id, confirmation_code, guest_name, corporate_account_id, room_type_code,
           check_in_date, check_out_date, status, ota_channel, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(res.id, res.confirmationCode, res.guestName, res.corporateAccountId, res.roomTypeCode, res.checkInDate, res.checkOutDate, res.status, res.otaChannel, res.createdAt);
  }

  public getReservation(reservationId: string): ReservationRecord | null {
    const r = this.db
      .prepare(
        `SELECT id, confirmation_code, guest_name, corporate_account_id, room_type_code,
                check_in_date, check_out_date, status, ota_channel, created_at
         FROM reservations WHERE id = ?`,
      )
      .get(reservationId) as Record<string, unknown> | undefined;
    return r ? mapReservationRow(r) : null;
  }

  public listReservations(status?: ReservationStatus): ReservationRecord[] {
    const base = `SELECT id, confirmation_code, guest_name, corporate_account_id, room_type_code,
                         check_in_date, check_out_date, status, ota_channel, created_at FROM reservations`;
    const rows = (status
      ? this.db.prepare(`${base} WHERE status = ? ORDER BY check_in_date ASC, created_at DESC`).all(status)
      : this.db.prepare(`${base} ORDER BY check_in_date ASC, created_at DESC`).all()) as Record<string, unknown>[];
    return rows.map(mapReservationRow);
  }

  public updateReservationStatus(reservationId: string, status: ReservationStatus): void {
    this.db.prepare('UPDATE reservations SET status = ? WHERE id = ?').run(status, reservationId);
  }

  public insertRoomAssignment(seg: RoomAssignmentSegment): void {
    this.db
      .prepare('INSERT INTO room_assignments (id, reservation_id, room_id, start_date, end_date) VALUES (?, ?, ?, ?, ?)')
      .run(seg.id, seg.reservationId, seg.roomId, seg.startDate, seg.endDate);
  }

  public deleteAssignmentsForReservation(reservationId: string): void {
    this.db.prepare('DELETE FROM room_assignments WHERE reservation_id = ?').run(reservationId);
  }

  public listAssignmentsForReservation(reservationId: string): RoomAssignmentSegment[] {
    const rows = this.db
      .prepare('SELECT id, reservation_id, room_id, start_date, end_date FROM room_assignments WHERE reservation_id = ? ORDER BY start_date ASC')
      .all(reservationId) as Record<string, unknown>[];
    return rows.map(mapSegmentRow);
  }

  public listActiveAssignmentsForRoom(roomId: string): RoomAssignmentSegment[] {
    const rows = this.db
      .prepare(
        `SELECT ra.id, ra.reservation_id, ra.room_id, ra.start_date, ra.end_date
         FROM room_assignments ra JOIN reservations r ON r.id = ra.reservation_id
         WHERE ra.room_id = ? AND r.status != 'CANCELLED' ORDER BY ra.start_date ASC`,
      )
      .all(roomId) as Record<string, unknown>[];
    return rows.map(mapSegmentRow);
  }

  public insertFolioCharge(charge: FolioChargeRecord): void {
    this.db
      .prepare(
        `INSERT INTO folio_charges (id, reservation_id, folio_target, category, description, amount_minor, posted_at, posted_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(charge.id, charge.reservationId, charge.folioTarget, charge.category, charge.description, charge.amountMinor, charge.postedAt, charge.postedBy);
  }

  public listFolioCharges(reservationId: string, folioTarget?: FolioTarget): FolioChargeRecord[] {
    const cols = 'id, reservation_id, folio_target, category, description, amount_minor, posted_at, posted_by';
    const rows = (folioTarget
      ? this.db.prepare(`SELECT ${cols} FROM folio_charges WHERE reservation_id = ? AND folio_target = ? ORDER BY posted_at ASC`).all(reservationId, folioTarget)
      : this.db.prepare(`SELECT ${cols} FROM folio_charges WHERE reservation_id = ? ORDER BY posted_at ASC`).all(reservationId)) as Record<string, unknown>[];

    return rows.map((r) => ({
      id: String(r.id),
      reservationId: String(r.reservation_id),
      folioTarget: r.folio_target as FolioTarget,
      category: r.category as FolioCategory,
      description: String(r.description),
      amountMinor: Number(r.amount_minor),
      postedAt: String(r.posted_at),
      postedBy: String(r.posted_by),
    }));
  }

  public getWebhookEvent(eventId: string): { eventId: string; outcome: string } | null {
    const r = this.db
      .prepare('SELECT event_id, outcome FROM ota_webhook_events WHERE event_id = ?')
      .get(eventId) as { event_id: string; outcome: string } | undefined;
    return r ? { eventId: r.event_id, outcome: r.outcome } : null;
  }

  public recordWebhookEvent(params: {
    eventId: string;
    channel: string;
    externalBookingRef: string;
    payloadHash: string;
    outcome: string;
    processedAt: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO ota_webhook_events (event_id, channel, external_booking_ref, payload_hash, outcome, processed_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(params.eventId, params.channel, params.externalBookingRef, params.payloadHash, params.outcome, params.processedAt);
  }

  public logAudit(entityType: string, entityId: string, action: string, actorId: string, snapshot: unknown): void {
    this.db
      .prepare(
        `INSERT INTO pms_audit_log (event_id, entity_type, entity_id, action, actor_id, snapshot_json, recorded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(randomUUID(), entityType, entityId, action, actorId, JSON.stringify(snapshot), new Date().toISOString());
  }
}
