import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { enumerateStayNights, intervalsOverlap, OverbookingError, type AvailabilityEngine } from '../../availability.ts';
import type { PmsEventBus } from '../events/event_bus.ts';
import type { StayGridStorage } from '../../storage.ts';
import type { GroupBlockRecord, GroupBlockStatus, GroupBlockType, ReservationRecord, RoomAssignmentSegment } from '../../types.ts';

function mapGroupBlockRow(r: Record<string, unknown>): GroupBlockRecord {
  return {
    id: String(r.id),
    blockCode: String(r.block_code),
    name: String(r.name),
    blockType: r.block_type as GroupBlockType,
    corporateAccountId: r.corporate_account_id ? String(r.corporate_account_id) : null,
    roomTypeCode: String(r.room_type_code),
    allocatedRooms: Number(r.allocated_rooms),
    pickedUpRooms: Number(r.picked_up_rooms),
    releasedRooms: Number(r.released_rooms),
    negotiatedRateMinor: Number(r.negotiated_rate_minor),
    startDate: String(r.start_date),
    endDate: String(r.end_date),
    cutoffDate: String(r.cutoff_date),
    status: r.status as GroupBlockStatus,
    createdAt: String(r.created_at),
    releasedAt: r.released_at ? String(r.released_at) : null,
  };
}

export interface GroupBlockReleaseSummary {
  blockId: string;
  blockCode: string;
  releasedRooms: number;
  pickedUpRooms: number;
}

/**
 * Manages corporate, conference, and wedding room-block allocations,
 * pickup tracking, and automated cutoff-date unpicked room release.
 */
export class GroupBlockEngine {
  private readonly storage: StayGridStorage;
  private readonly db: DatabaseSync;
  private readonly availability: AvailabilityEngine;
  private readonly eventBus: PmsEventBus | null;

  constructor(storage: StayGridStorage, availability: AvailabilityEngine, eventBus: PmsEventBus | null = null) {
    this.storage = storage;
    this.db = storage.getDatabase();
    this.availability = availability;
    this.eventBus = eventBus;
  }

  public createBlock(params: {
    blockCode: string;
    name: string;
    blockType: GroupBlockType;
    corporateAccountId?: string | null;
    roomTypeCode: string;
    allocatedRooms: number;
    negotiatedRateMinor: number;
    startDate: string;
    endDate: string;
    cutoffDate: string;
    actorId: string;
  }): GroupBlockRecord {
    const nights = enumerateStayNights(params.startDate, params.endDate);
    if (params.allocatedRooms <= 0) throw new Error('allocatedRooms must be positive');
    if (params.cutoffDate > params.startDate) {
      throw new Error(`cutoffDate (${params.cutoffDate}) cannot be after startDate (${params.startDate})`);
    }

    const created = this.storage.transaction(() => {
      const roomType = this.storage.getRoomType(params.roomTypeCode);
      if (!roomType) throw new Error(`Unknown room type ${params.roomTypeCode}`);
      if (params.negotiatedRateMinor < roomType.floorRateMinor) {
        throw new Error(`Negotiated rate ${params.negotiatedRateMinor} cannot be below floor rate ${roomType.floorRateMinor}`);
      }

      const operationalRooms = this.storage.listRoomsByType(params.roomTypeCode);
      const activeBlocks = this.listBlocks('ACTIVE').filter((b) => b.roomTypeCode === params.roomTypeCode);

      for (const night of nights) {
        const nextDay = new Date(Date.parse(`${night}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
        const occupiedCount = operationalRooms.filter((rm) =>
          this.storage.listActiveAssignmentsForRoom(rm.id).some((s) => intervalsOverlap(night, nextDay, s.startDate, s.endDate)),
        ).length;
        const heldByBlocks = activeBlocks
          .filter((b) => intervalsOverlap(night, nextDay, b.startDate, b.endDate))
          .reduce((sum, b) => sum + Math.max(0, b.allocatedRooms - b.pickedUpRooms - b.releasedRooms), 0);

        const available = operationalRooms.length - occupiedCount - heldByBlocks;
        if (available < params.allocatedRooms) {
          throw new OverbookingError(`Insufficient ${params.roomTypeCode} inventory on ${night}: requested ${params.allocatedRooms}, available ${available}`);
        }
      }

      const record: GroupBlockRecord = {
        id: randomUUID(),
        blockCode: params.blockCode.trim().toUpperCase(),
        name: params.name.trim(),
        blockType: params.blockType,
        corporateAccountId: params.corporateAccountId ?? null,
        roomTypeCode: params.roomTypeCode,
        allocatedRooms: params.allocatedRooms,
        pickedUpRooms: 0,
        releasedRooms: 0,
        negotiatedRateMinor: params.negotiatedRateMinor,
        startDate: params.startDate,
        endDate: params.endDate,
        cutoffDate: params.cutoffDate,
        status: 'ACTIVE',
        createdAt: new Date().toISOString(),
        releasedAt: null,
      };

      this.db
        .prepare(
          `INSERT INTO group_blocks (id, block_code, name, block_type, corporate_account_id, room_type_code,
             allocated_rooms, picked_up_rooms, released_rooms, negotiated_rate_minor, start_date, end_date, cutoff_date, status, created_at, released_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          record.id, record.blockCode, record.name, record.blockType, record.corporateAccountId, record.roomTypeCode,
          record.allocatedRooms, record.pickedUpRooms, record.releasedRooms, record.negotiatedRateMinor,
          record.startDate, record.endDate, record.cutoffDate, record.status, record.createdAt, record.releasedAt,
        );

      this.storage.logAudit('GROUP_BLOCK', record.id, 'CREATE', params.actorId, record);
      return record;
    });

    this.eventBus?.publish({
      eventType: 'GROUP_BLOCK_CREATED',
      aggregateType: 'GROUP_BLOCK',
      aggregateId: created.id,
      actorId: params.actorId,
      payload: { blockCode: created.blockCode, roomTypeCode: created.roomTypeCode, allocatedRooms: created.allocatedRooms, cutoffDate: created.cutoffDate },
    });
    return created;
  }

  public pickupReservation(params: {
    blockId: string;
    guestName: string;
    checkInDate?: string;
    checkOutDate?: string;
    allowSplitStay?: boolean;
    actorId: string;
  }): { block: GroupBlockRecord; reservation: ReservationRecord; segments: RoomAssignmentSegment[] } {
    const block = this.getBlock(params.blockId);
    if (!block) throw new Error(`Unknown group block ${params.blockId}`);
    if (block.status !== 'ACTIVE') throw new OverbookingError(`Group block ${block.blockCode} is ${block.status} and cannot accept pickups`);

    const remaining = block.allocatedRooms - block.pickedUpRooms - block.releasedRooms;
    if (remaining <= 0) throw new OverbookingError(`Group block ${block.blockCode} has no remaining rooms`);

    const checkInDate = params.checkInDate ?? block.startDate;
    const checkOutDate = params.checkOutDate ?? block.endDate;
    if (checkInDate < block.startDate || checkOutDate > block.endDate) {
      throw new Error(`Pickup dates [${checkInDate}, ${checkOutDate}) must fall within block [${block.startDate}, ${block.endDate})`);
    }

    const booked = this.availability.bookReservation({
      guestName: params.guestName,
      corporateAccountId: block.corporateAccountId,
      roomTypeCode: block.roomTypeCode,
      checkInDate,
      checkOutDate,
      otaChannel: `GROUP:${block.blockCode}`,
      allowSplitStay: params.allowSplitStay ?? false,
      actorId: params.actorId,
    });

    const updatedBlock = this.storage.transaction(() => {
      const nextPickedUp = block.pickedUpRooms + 1;
      const nextStatus: GroupBlockStatus = nextPickedUp + block.releasedRooms >= block.allocatedRooms ? 'CLOSED' : 'ACTIVE';
      this.db.prepare('INSERT INTO group_block_reservations (id, block_id, reservation_id, created_at) VALUES (?, ?, ?, ?)').run(randomUUID(), block.id, booked.reservation.id, new Date().toISOString());
      this.db.prepare('UPDATE group_blocks SET picked_up_rooms = ?, status = ? WHERE id = ?').run(nextPickedUp, nextStatus, block.id);
      this.storage.logAudit('GROUP_BLOCK', block.id, 'PICKUP', params.actorId, { reservationId: booked.reservation.id, pickedUpRooms: nextPickedUp });
      return this.getBlock(block.id)!;
    });

    return { block: updatedBlock, reservation: booked.reservation, segments: booked.segments };
  }

  public releaseExpiredBlocks(businessDate: string, actorId: string): GroupBlockReleaseSummary[] {
    const expiredRows = this.db
      .prepare("SELECT * FROM group_blocks WHERE status = 'ACTIVE' AND cutoff_date <= ? ORDER BY cutoff_date ASC")
      .all(businessDate) as Record<string, unknown>[];
    if (expiredRows.length === 0) return [];

    const summaries: GroupBlockReleaseSummary[] = [];
    const now = new Date().toISOString();

    this.storage.transaction(() => {
      for (const row of expiredRows) {
        const block = mapGroupBlockRow(row);
        const unpicked = Math.max(0, block.allocatedRooms - block.pickedUpRooms - block.releasedRooms);
        this.db.prepare("UPDATE group_blocks SET released_rooms = ?, status = 'CUTOFF_RELEASED', released_at = ? WHERE id = ?").run(block.releasedRooms + unpicked, now, block.id);
        this.storage.logAudit('GROUP_BLOCK', block.id, 'CUTOFF_RELEASE', actorId, { businessDate, releasedRooms: unpicked, pickedUpRooms: block.pickedUpRooms });
        summaries.push({ blockId: block.id, blockCode: block.blockCode, releasedRooms: unpicked, pickedUpRooms: block.pickedUpRooms });
      }
    });

    for (const item of summaries) {
      this.eventBus?.publish({
        eventType: 'GROUP_BLOCK_RELEASED',
        aggregateType: 'GROUP_BLOCK',
        aggregateId: item.blockId,
        actorId,
        payload: { blockCode: item.blockCode, businessDate, releasedRooms: item.releasedRooms, pickedUpRooms: item.pickedUpRooms },
      });
    }
    return summaries;
  }

  public getNegotiatedRateForReservation(reservationId: string): number | null {
    const row = this.db
      .prepare('SELECT gb.negotiated_rate_minor FROM group_block_reservations gbr JOIN group_blocks gb ON gb.id = gbr.block_id WHERE gbr.reservation_id = ? LIMIT 1')
      .get(reservationId) as { negotiated_rate_minor?: number } | undefined;
    return row?.negotiated_rate_minor !== undefined ? Number(row.negotiated_rate_minor) : null;
  }

  public getBlock(blockId: string): GroupBlockRecord | null {
    const row = this.db.prepare('SELECT * FROM group_blocks WHERE id = ?').get(blockId) as Record<string, unknown> | undefined;
    return row ? mapGroupBlockRow(row) : null;
  }

  public getBlockByCode(blockCode: string): GroupBlockRecord | null {
    const row = this.db.prepare('SELECT * FROM group_blocks WHERE block_code = ?').get(blockCode.toUpperCase()) as Record<string, unknown> | undefined;
    return row ? mapGroupBlockRow(row) : null;
  }

  public listBlocks(status?: GroupBlockStatus): GroupBlockRecord[] {
    const rows = (status
      ? this.db.prepare('SELECT * FROM group_blocks WHERE status = ? ORDER BY start_date ASC').all(status)
      : this.db.prepare('SELECT * FROM group_blocks ORDER BY start_date ASC').all()) as Record<string, unknown>[];
    return rows.map(mapGroupBlockRow);
  }
}
