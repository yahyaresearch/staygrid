import { createHash, randomUUID } from 'node:crypto';
import type { AvailabilityEngine } from './availability.ts';
import type { PmsEventBus } from './engine/events/event_bus.ts';
import type { StayGridStorage } from './storage.ts';
import type { FolioCategory, FolioTarget, OtaWebhookPayload } from './types.ts';

/**
 * Routes folio charges between Corporate master accounts and Guest personal
 * folios, calculates net balances per folio, and enforces idempotent OTA webhook sync.
 */
export class FolioAndChannelService {
  private readonly storage: StayGridStorage;
  private readonly availability: AvailabilityEngine;
  private readonly eventBus: PmsEventBus | null;

  constructor(
    storage: StayGridStorage,
    availability: AvailabilityEngine,
    eventBus: PmsEventBus | null = null,
  ) {
    this.storage = storage;
    this.availability = availability;
    this.eventBus = eventBus;
  }

  /**
   * Automatically routes ROOM and TAX charges to CORPORATE when a corporate account
   * is attached to the reservation, keeping incidental spend (MINIBAR, DINING) on GUEST.
   */
  public postCharge(params: {
    reservationId: string;
    category: FolioCategory;
    description: string;
    amountMinor: number;
    postedAtIso: string;
    actorId: string;
    explicitTarget?: FolioTarget;
  }): FolioTarget {
    const result = this.storage.transaction(() => {
      const res = this.storage.getReservation(params.reservationId);
      if (!res) {
        throw new Error(`Unknown reservation ${params.reservationId}`);
      }

      let target: FolioTarget;
      if (params.explicitTarget) {
        target = params.explicitTarget;
      } else if (
        res.corporateAccountId &&
        (params.category === 'ROOM' || params.category === 'TAX')
      ) {
        target = 'CORPORATE';
      } else {
        target = 'GUEST';
      }

      const chargeId = randomUUID();
      this.storage.insertFolioCharge({
        id: chargeId,
        reservationId: res.id,
        folioTarget: target,
        category: params.category,
        description: params.description,
        amountMinor: params.amountMinor,
        postedAt: params.postedAtIso,
        postedBy: params.actorId,
      });

      return { target, chargeId };
    });

    if (this.eventBus) {
      this.eventBus.publish({
        eventType: 'FOLIO_POSTED',
        aggregateType: 'FOLIO',
        aggregateId: params.reservationId,
        actorId: params.actorId,
        payload: {
          chargeId: result.chargeId,
          reservationId: params.reservationId,
          folioTarget: result.target,
          category: params.category,
          amountMinor: params.amountMinor,
          description: params.description,
        },
      });
    }

    return result.target;
  }

  public getFolioSummary(reservationId: string): {
    corporateBalanceMinor: number;
    guestBalanceMinor: number;
    totalBalanceMinor: number;
  } {
    const corp = this.storage.listFolioCharges(reservationId, 'CORPORATE');
    const guest = this.storage.listFolioCharges(reservationId, 'GUEST');
    const corporateBalanceMinor = corp.reduce((s, c) => s + c.amountMinor, 0);
    const guestBalanceMinor = guest.reduce((s, c) => s + c.amountMinor, 0);
    return {
      corporateBalanceMinor,
      guestBalanceMinor,
      totalBalanceMinor: corporateBalanceMinor + guestBalanceMinor,
    };
  }

  /**
   * Processes incoming OTA (Booking.com / Expedia / MakeMyTrip) booking webhooks.
   * Duplicate deliveries with the same `eventId` short-circuit cleanly without
   * creating double room bookings.
   */
  public processOtaBookingWebhook(payload: OtaWebhookPayload, actorId: string): {
    deduplicated: boolean;
    outcome: string;
    reservationId: string | null;
  } {
    const existing = this.storage.getWebhookEvent(payload.eventId);
    if (existing) {
      return {
        deduplicated: true,
        outcome: existing.outcome,
        reservationId: null,
      };
    }

    const payloadHash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');

    try {
      const booked = this.availability.bookReservation({
        guestName: payload.guestName,
        roomTypeCode: payload.roomTypeCode,
        checkInDate: payload.checkInDate,
        checkOutDate: payload.checkOutDate,
        otaChannel: payload.channel,
        allowSplitStay: false,
        actorId,
      });

      this.storage.recordWebhookEvent({
        eventId: payload.eventId,
        channel: payload.channel,
        externalBookingRef: payload.externalBookingRef,
        payloadHash,
        outcome: `CONFIRMED:${booked.reservation.confirmationCode}`,
        processedAt: new Date().toISOString(),
      });

      return {
        deduplicated: false,
        outcome: `CONFIRMED:${booked.reservation.confirmationCode}`,
        reservationId: booked.reservation.id,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'UNKNOWN_ERROR';
      this.storage.recordWebhookEvent({
        eventId: payload.eventId,
        channel: payload.channel,
        externalBookingRef: payload.externalBookingRef,
        payloadHash,
        outcome: `REJECTED:${msg}`,
        processedAt: new Date().toISOString(),
      });
      return {
        deduplicated: false,
        outcome: `REJECTED:${msg}`,
        reservationId: null,
      };
    }
  }
}

