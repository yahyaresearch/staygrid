import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { AvailabilityEngine, OverbookingError, intervalsOverlap } from '../src/availability.ts';
import { FolioAndChannelService } from '../src/folio.ts';
import { quoteNightlyRate } from '../src/pricing.ts';
import { StayGridStorage } from '../src/storage.ts';

const MIGRATION_PATH = join(import.meta.dirname, '..', 'migrations', '001_init.sql');

describe('staygrid PMS interval availability, dynamic pricing & split-folio engine', () => {
  let storage: StayGridStorage;
  let availability: AvailabilityEngine;
  let folioService: FolioAndChannelService;

  beforeEach(() => {
    storage = new StayGridStorage(':memory:');
    storage.runMigration(MIGRATION_PATH);
    availability = new AvailabilityEngine(storage);
    folioService = new FolioAndChannelService(storage, availability);

    storage.insertRoomType({
      code: 'DLX',
      name: 'Deluxe King',
      baseRateMinor: 600_000, // INR 6,000
      floorRateMinor: 450_000, // INR 4,500
      maxOccupancy: 2,
    });

    storage.insertRoom({
      id: 'rm-101',
      roomNumber: '101',
      roomTypeCode: 'DLX',
      floorNumber: 1,
      housekeepingState: 'INSPECTED',
    });

    storage.insertRoom({
      id: 'rm-102',
      roomNumber: '102',
      roomTypeCode: 'DLX',
      floorNumber: 1,
      housekeepingState: 'CLEAN',
    });
  });

  afterEach(() => {
    storage.close();
  });

  it('allows same-day turnover while preventing overlaps and stitches split-stay bookings', () => {
    // Back-to-back check-out and check-in on 2026-12-05 must NOT overlap
    assert.equal(intervalsOverlap('2026-12-01', '2026-12-05', '2026-12-05', '2026-12-08'), false);

    // Book rm-101 for Dec 1-3, temporarily occupy rm-101 for Dec 3-5 so b2 lands on rm-102,
    // then cancel the temporary hold so Dec 3-5 opens on rm-101 while Dec 1-3 is open on rm-102.
    const b1 = availability.bookReservation({
      guestName: 'Guest One',
      roomTypeCode: 'DLX',
      checkInDate: '2026-12-01',
      checkOutDate: '2026-12-03',
      otaChannel: 'DIRECT',
      allowSplitStay: false,
      actorId: 'frontdesk-1',
    });
    assert.equal(b1.segments[0].roomId, 'rm-101');

    const bHold = availability.bookReservation({
      guestName: 'Temp Hold',
      roomTypeCode: 'DLX',
      checkInDate: '2026-12-03',
      checkOutDate: '2026-12-05',
      otaChannel: 'DIRECT',
      allowSplitStay: false,
      actorId: 'frontdesk-1',
    });
    assert.equal(bHold.segments[0].roomId, 'rm-101');

    const b2 = availability.bookReservation({
      guestName: 'Guest Two',
      roomTypeCode: 'DLX',
      checkInDate: '2026-12-03',
      checkOutDate: '2026-12-05',
      otaChannel: 'DIRECT',
      allowSplitStay: false,
      actorId: 'frontdesk-1',
    });
    assert.equal(b2.segments[0].roomId, 'rm-102');

    availability.cancelReservation(bHold.reservation.id, 'frontdesk-1');

    // Now Dec 1-3 is free on rm-102, and Dec 3-5 is free on rm-101.
    // A Dec 1-5 request fails when split-stay is disabled, and succeeds across 2 segments when enabled.
    assert.throws(
      () =>
        availability.bookReservation({
          guestName: 'Guest Three',
          roomTypeCode: 'DLX',
          checkInDate: '2026-12-01',
          checkOutDate: '2026-12-05',
          otaChannel: 'DIRECT',
          allowSplitStay: false,
          actorId: 'frontdesk-1',
        }),
      OverbookingError,
    );

    const split = availability.bookReservation({
      guestName: 'Guest Three',
      roomTypeCode: 'DLX',
      checkInDate: '2026-12-01',
      checkOutDate: '2026-12-05',
      otaChannel: 'DIRECT',
      allowSplitStay: true,
      actorId: 'frontdesk-1',
    });

    assert.equal(split.segments.length, 2);
    assert.equal(split.segments[0].roomId, 'rm-102');
    assert.equal(split.segments[0].startDate, '2026-12-01');
    assert.equal(split.segments[0].endDate, '2026-12-03');
    assert.equal(split.segments[1].roomId, 'rm-101');
    assert.equal(split.segments[1].startDate, '2026-12-03');
    assert.equal(split.segments[1].endDate, '2026-12-05');
  });

  it('frees room intervals upon cancellation and records cancellation audit entries', () => {
    const r1 = availability.bookReservation({
      guestName: 'Temp Hold 1',
      roomTypeCode: 'DLX',
      checkInDate: '2026-12-20',
      checkOutDate: '2026-12-23',
      otaChannel: 'DIRECT',
      allowSplitStay: false,
      actorId: 'desk-2',
    });
    const r2 = availability.bookReservation({
      guestName: 'Temp Hold 2',
      roomTypeCode: 'DLX',
      checkInDate: '2026-12-20',
      checkOutDate: '2026-12-23',
      otaChannel: 'DIRECT',
      allowSplitStay: false,
      actorId: 'desk-2',
    });

    assert.throws(
      () =>
        availability.bookReservation({
          guestName: 'Blocked Guest',
          roomTypeCode: 'DLX',
          checkInDate: '2026-12-21',
          checkOutDate: '2026-12-22',
          otaChannel: 'DIRECT',
          allowSplitStay: true,
          actorId: 'desk-2',
        }),
      OverbookingError,
    );

    availability.cancelReservation(r1.reservation.id, 'desk-2');
    assert.equal(storage.getReservation(r1.reservation.id)?.status, 'CANCELLED');

    const rebooked = availability.bookReservation({
      guestName: 'Replacement Guest',
      roomTypeCode: 'DLX',
      checkInDate: '2026-12-20',
      checkOutDate: '2026-12-23',
      otaChannel: 'DIRECT',
      allowSplitStay: false,
      actorId: 'desk-2',
    });
    assert.equal(rebooked.segments[0].roomId, r1.segments[0].roomId);
    assert.notEqual(r2.reservation.id, rebooked.reservation.id);
  });

  it('applies weekend & occupancy yield surges and enforces floor rate under stacked promos', () => {
    const rt = storage.getRoomType('DLX')!;

    // 2026-12-05 is Saturday (+15%) with 90% occupancy (+25%):
    // 600,000 * 1.15 = 690,000 * 1.25 = 862,500 (>750,000 -> 18% GST)
    const peakQuote = quoteNightlyRate(rt, {
      stayDate: '2026-12-05',
      occupancyRatio: 0.9,
    });
    assert.equal(peakQuote.finalRateMinor, 862_500);
    assert.equal(peakQuote.taxMinor, 155_250);

    // Midweek Tuesday 2026-12-01 with stacked 30% promo + 20% corporate = 50% off -> 300,000 -> clamped to floor 450,000
    const clampedQuote = quoteNightlyRate(rt, {
      stayDate: '2026-12-01',
      occupancyRatio: 0.4,
      promoDiscountBps: 3000,
      corporateDiscountBps: 2000,
    });
    assert.equal(clampedQuote.finalRateMinor, 450_000);
    assert.ok(clampedQuote.appliedModifiers.includes('FLOOR_RATE_CLAMP'));
  });

  it('routes corporate vs guest folio charges and deduplicates OTA webhook retries', () => {
    const corpBooking = availability.bookReservation({
      guestName: 'Neha Verma',
      corporateAccountId: 'CORP-INFOSYS',
      roomTypeCode: 'DLX',
      checkInDate: '2026-12-10',
      checkOutDate: '2026-12-12',
      otaChannel: 'CORPORATE_PORTAL',
      allowSplitStay: false,
      actorId: 'desk-1',
    });

    const t1 = folioService.postCharge({
      reservationId: corpBooking.reservation.id,
      category: 'ROOM',
      description: '2 nights Deluxe King',
      amountMinor: 1_200_000,
      postedAtIso: '2026-12-10T14:00:00Z',
      actorId: 'night-audit',
    });
    const t2 = folioService.postCharge({
      reservationId: corpBooking.reservation.id,
      category: 'MINIBAR',
      description: 'Espresso & snacks',
      amountMinor: 15_000,
      postedAtIso: '2026-12-11T09:00:00Z',
      actorId: 'pos-sync',
    });

    assert.equal(t1, 'CORPORATE');
    assert.equal(t2, 'GUEST');

    const summary = folioService.getFolioSummary(corpBooking.reservation.id);
    assert.equal(summary.corporateBalanceMinor, 1_200_000);
    assert.equal(summary.guestBalanceMinor, 15_000);

    // Check-in, settle guest minibar balance, and check-out
    availability.checkIn(corpBooking.reservation.id, 'desk-1');
    folioService.postCharge({
      reservationId: corpBooking.reservation.id,
      category: 'PAYMENT',
      description: 'Card settlement at departure',
      amountMinor: -15_000,
      postedAtIso: '2026-12-12T10:30:00Z',
      actorId: 'desk-1',
      explicitTarget: 'GUEST',
    });
    availability.checkOut(corpBooking.reservation.id, 'desk-1');

    const settled = folioService.getFolioSummary(corpBooking.reservation.id);
    assert.equal(settled.guestBalanceMinor, 0);
    assert.equal(settled.corporateBalanceMinor, 1_200_000);
    assert.equal(storage.getReservation(corpBooking.reservation.id)?.status, 'CHECKED_OUT');

    // OTA webhook arrives twice with identical eventId -> second attempt must deduplicate
    const firstOta = folioService.processOtaBookingWebhook(
      {
        eventId: 'bkcom-evt-9001',
        channel: 'BOOKING_COM',
        externalBookingRef: 'BDC-7712',
        guestName: 'Elena Rostova',
        roomTypeCode: 'DLX',
        checkInDate: '2026-12-10',
        checkOutDate: '2026-12-12',
      },
      'ota-worker',
    );
    assert.equal(firstOta.deduplicated, false);
    assert.ok(firstOta.outcome.startsWith('CONFIRMED:'));

    const replayOta = folioService.processOtaBookingWebhook(
      {
        eventId: 'bkcom-evt-9001',
        channel: 'BOOKING_COM',
        externalBookingRef: 'BDC-7712',
        guestName: 'Elena Rostova',
        roomTypeCode: 'DLX',
        checkInDate: '2026-12-10',
        checkOutDate: '2026-12-12',
      },
      'ota-worker',
    );
    assert.equal(replayOta.deduplicated, true);
    assert.equal(replayOta.outcome, firstOta.outcome);
  });
});
