import { randomUUID } from 'node:crypto';
import type { PmsEventBus } from './engine/events/event_bus.ts';
import type { StayGridStorage } from './storage.ts';
import type { ReservationRecord, RoomAssignmentSegment } from './types.ts';

export class OverbookingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OverbookingError';
  }
}

/**
 * Generates an inclusive-start, exclusive-end sequence of calendar YYYY-MM-DD stay nights.
 */
export function enumerateStayNights(checkInDate: string, checkOutDate: string): string[] {
  const startMs = Date.parse(`${checkInDate}T00:00:00Z`);
  const endMs = Date.parse(`${checkOutDate}T00:00:00Z`);
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs <= startMs) {
    throw new Error(`Invalid stay interval [${checkInDate}, ${checkOutDate})`);
  }

  const nights: string[] = [];
  for (let ms = startMs; ms < endMs; ms += 86_400_000) {
    nights.push(new Date(ms).toISOString().slice(0, 10));
  }
  return nights;
}

/**
 * Half-open interval overlap check: [startA, endA) overlaps [startB, endB) iff
 * startA < endB && startB < endA. Allows same-day checkout/checkin handoffs without conflict.
 */
export function intervalsOverlap(startA: string, endA: string, startB: string, endB: string): boolean {
  return startA < endB && startB < endA;
}

/**
 * Calendar availability and room assignment engine supporting continuous single-room
 * placement as well as greedy split-stay stitching during peak occupancy.
 */
export class AvailabilityEngine {
  private readonly storage: StayGridStorage;
  private readonly eventBus: PmsEventBus | null;

  constructor(storage: StayGridStorage, eventBus: PmsEventBus | null = null) {
    this.storage = storage;
    this.eventBus = eventBus;
  }

  public bookReservation(params: {
    guestName: string;
    corporateAccountId?: string | null;
    roomTypeCode: string;
    checkInDate: string;
    checkOutDate: string;
    otaChannel: string;
    allowSplitStay: boolean;
    actorId: string;
  }): { reservation: ReservationRecord; segments: RoomAssignmentSegment[] } {
    const nights = enumerateStayNights(params.checkInDate, params.checkOutDate);

    const booked = this.storage.transaction(() => {
      const roomType = this.storage.getRoomType(params.roomTypeCode);
      if (!roomType) {
        throw new Error(`Unknown room type ${params.roomTypeCode}`);
      }

      const rooms = this.storage.listRoomsByType(params.roomTypeCode);
      if (rooms.length === 0) {
        throw new OverbookingError(`No operational rooms configured for ${params.roomTypeCode}`);
      }

      const assignmentsByRoom = new Map<string, RoomAssignmentSegment[]>();
      for (const rm of rooms) {
        assignmentsByRoom.set(rm.id, this.storage.listActiveAssignmentsForRoom(rm.id));
      }

      // First try to assign a single contiguous room for the entire stay.
      const contiguousRoom = rooms.find((rm) => {
        const existing = assignmentsByRoom.get(rm.id) ?? [];
        return !existing.some((seg) =>
          intervalsOverlap(params.checkInDate, params.checkOutDate, seg.startDate, seg.endDate),
        );
      });

      const reservationId = randomUUID();
      const confirmationCode = `SG-${reservationId.slice(0, 8).toUpperCase()}`;
      const reservation: ReservationRecord = {
        id: reservationId,
        confirmationCode,
        guestName: params.guestName,
        corporateAccountId: params.corporateAccountId ?? null,
        roomTypeCode: params.roomTypeCode,
        checkInDate: params.checkInDate,
        checkOutDate: params.checkOutDate,
        status: 'CONFIRMED',
        otaChannel: params.otaChannel,
        createdAt: new Date().toISOString(),
      };

      const plannedSegments: RoomAssignmentSegment[] = [];

      if (contiguousRoom) {
        plannedSegments.push({
          id: randomUUID(),
          reservationId,
          roomId: contiguousRoom.id,
          startDate: params.checkInDate,
          endDate: params.checkOutDate,
        });
      } else {
        if (!params.allowSplitStay) {
          throw new OverbookingError(
            `No contiguous ${params.roomTypeCode} room available for [${params.checkInDate}, ${params.checkOutDate})`,
          );
        }

        // Greedy longest-run stitching across available rooms so split-stays minimize room moves.
        let idx = 0;
        while (idx < nights.length) {
          let bestRoomId: string | null = null;
          let bestRunEnd = idx;

          for (const rm of rooms) {
            const existing = assignmentsByRoom.get(rm.id) ?? [];
            let cursor = idx;
            while (cursor < nights.length) {
              const nightStart = nights[cursor];
              const nightEnd = new Date(Date.parse(`${nightStart}T00:00:00Z`) + 86_400_000)
                .toISOString()
                .slice(0, 10);
              const blocked = existing.some((seg) =>
                intervalsOverlap(nightStart, nightEnd, seg.startDate, seg.endDate),
              );
              if (blocked) {
                break;
              }
              cursor += 1;
            }
            if (cursor > bestRunEnd) {
              bestRunEnd = cursor;
              bestRoomId = rm.id;
            }
          }

          if (!bestRoomId || bestRunEnd === idx) {
            throw new OverbookingError(
              `Sold out on ${nights[idx]} for room type ${params.roomTypeCode}`,
            );
          }

          const segStart = nights[idx];
          const segEnd =
            bestRunEnd < nights.length
              ? nights[bestRunEnd]
              : params.checkOutDate;

          plannedSegments.push({
            id: randomUUID(),
            reservationId,
            roomId: bestRoomId,
            startDate: segStart,
            endDate: segEnd,
          });
          idx = bestRunEnd;
        }
      }

      this.storage.insertReservation(reservation);
      for (const seg of plannedSegments) {
        this.storage.insertRoomAssignment(seg);
      }

      this.storage.logAudit('RESERVATION', reservationId, 'BOOK', params.actorId, {
        reservation,
        segments: plannedSegments,
      });

      return { reservation, segments: plannedSegments };
    });

    if (this.eventBus) {
      this.eventBus.publish({
        eventType: 'BOOKING_CREATED',
        aggregateType: 'RESERVATION',
        aggregateId: booked.reservation.id,
        actorId: params.actorId,
        payload: {
          confirmationCode: booked.reservation.confirmationCode,
          guestName: booked.reservation.guestName,
          roomTypeCode: booked.reservation.roomTypeCode,
          checkInDate: booked.reservation.checkInDate,
          checkOutDate: booked.reservation.checkOutDate,
          corporateAccountId: booked.reservation.corporateAccountId,
          otaChannel: booked.reservation.otaChannel,
          roomIds: booked.segments.map((s) => s.roomId),
        },
      });
    }

    return booked;
  }

  public cancelReservation(reservationId: string, actorId: string): void {
    const cancelled = this.storage.transaction(() => {
      const existing = this.storage.getReservation(reservationId);
      if (!existing) {
        throw new Error(`Unknown reservation ${reservationId}`);
      }
      if (existing.status === 'CANCELLED') {
        return null;
      }
      this.storage.updateReservationStatus(reservationId, 'CANCELLED');
      this.storage.deleteAssignmentsForReservation(reservationId);
      this.storage.logAudit('RESERVATION', reservationId, 'CANCEL', actorId, { reservationId });
      return existing;
    });

    if (cancelled && this.eventBus) {
      this.eventBus.publish({
        eventType: 'BOOKING_CANCELLED',
        aggregateType: 'RESERVATION',
        aggregateId: reservationId,
        actorId,
        payload: {
          confirmationCode: cancelled.confirmationCode,
          roomTypeCode: cancelled.roomTypeCode,
        },
      });
    }
  }

  /**
   * Transitions a confirmed booking to CHECKED_IN, recording who verified guest ID
   * and preventing duplicate check-ins or cancelled arrivals.
   */
  public checkIn(reservationId: string, actorId: string): void {
    const info = this.storage.transaction(() => {
      const existing = this.storage.getReservation(reservationId);
      if (!existing) {
        throw new Error(`Unknown reservation ${reservationId}`);
      }
      if (existing.status !== 'CONFIRMED') {
        throw new OverbookingError(`Cannot check in reservation in status ${existing.status}`);
      }
      this.storage.updateReservationStatus(reservationId, 'CHECKED_IN');
      const segments = this.storage.listAssignmentsForReservation(reservationId);
      this.storage.logAudit('RESERVATION', reservationId, 'CHECK_IN', actorId, {
        confirmationCode: existing.confirmationCode,
      });
      return { existing, roomIds: segments.map((s) => s.roomId) };
    });

    if (this.eventBus) {
      this.eventBus.publish({
        eventType: 'GUEST_CHECKED_IN',
        aggregateType: 'RESERVATION',
        aggregateId: reservationId,
        actorId,
        payload: {
          confirmationCode: info.existing.confirmationCode,
          guestName: info.existing.guestName,
          roomIds: info.roomIds,
        },
      });
    }
  }

  /**
   * Completes guest departure. Callers should verify folio settlement prior to
   * marking CHECKED_OUT when credit terms are disabled.
   */
  public checkOut(reservationId: string, actorId: string): void {
    const info = this.storage.transaction(() => {
      const existing = this.storage.getReservation(reservationId);
      if (!existing) {
        throw new Error(`Unknown reservation ${reservationId}`);
      }
      if (existing.status !== 'CHECKED_IN') {
        throw new OverbookingError(`Cannot check out reservation in status ${existing.status}`);
      }
      this.storage.updateReservationStatus(reservationId, 'CHECKED_OUT');
      const segments = this.storage.listAssignmentsForReservation(reservationId);
      const uniqueRoomIds = Array.from(new Set(segments.map((s) => s.roomId)));
      for (const roomId of uniqueRoomIds) {
        const room = this.storage.getRoom(roomId);
        if (room && room.housekeepingState !== 'OUT_OF_ORDER') {
          this.storage.updateRoomHousekeepingState(roomId, 'DIRTY');
        }
      }
      this.storage.logAudit('RESERVATION', reservationId, 'CHECK_OUT', actorId, {
        confirmationCode: existing.confirmationCode,
      });
      return { existing, roomIds: uniqueRoomIds };
    });

    if (this.eventBus) {
      this.eventBus.publish({
        eventType: 'GUEST_CHECKED_OUT',
        aggregateType: 'RESERVATION',
        aggregateId: reservationId,
        actorId,
        payload: {
          confirmationCode: info.existing.confirmationCode,
          guestName: info.existing.guestName,
          checkOutDate: info.existing.checkOutDate,
          corporateAccountId: info.existing.corporateAccountId,
          roomIds: info.roomIds,
        },
      });
      for (const roomId of info.roomIds) {
        this.eventBus.publish({
          eventType: 'ROOM_DIRTY',
          aggregateType: 'ROOM',
          aggregateId: roomId,
          actorId,
          payload: {
            roomId,
            reason: 'CHECKOUT_TURN',
            reservationId,
          },
        });
      }
    }
  }
}
