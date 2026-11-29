import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { AvailabilityEngine, OverbookingError } from '../src/availability.ts';
import { PmsEventBus } from '../src/engine/events/event_bus.ts';
import { GroupBlockEngine } from '../src/engine/operations/group_blocks.ts';
import { HousekeepingEngine } from '../src/engine/operations/housekeeping.ts';
import { NightAuditProcessor } from '../src/engine/operations/night_audit.ts';
import {
  BookingWindowStage,
  DayOfWeekStage,
  FloorRateClampStage,
  LengthOfStayStage,
  OccupancyBandStage,
  PromoAndCorporateDiscountStage,
  SeasonalityStage,
  YieldRulePipeline,
} from '../src/engine/pricing_pipeline/rule_pipeline.ts';
import { FolioAndChannelService } from '../src/folio.ts';
import { ExtendedPmsRepository } from '../src/http/extended_repo.ts';
import { StayGridStorage } from '../src/storage.ts';
import type { PromoCodeRecord, RoomTypeRecord } from '../src/types.ts';

const MIGRATION_001 = join(import.meta.dirname, '..', 'migrations', '001_init.sql');
const MIGRATION_002 = join(import.meta.dirname, '..', 'migrations', '002_night_audit_groups.sql');

describe('Event-Bus, Yield Rule Pipeline, Housekeeping, Group Blocks & Night Audit', () => {
  let storage: StayGridStorage;
  let eventBus: PmsEventBus;
  let availability: AvailabilityEngine;
  let folioService: FolioAndChannelService;
  let pricingPipeline: YieldRulePipeline;
  let housekeeping: HousekeepingEngine;
  let groupBlocks: GroupBlockEngine;
  let nightAudit: NightAuditProcessor;
  let repo: ExtendedPmsRepository;

  beforeEach(() => {
    storage = new StayGridStorage(':memory:');
    storage.runMigration(MIGRATION_001);
    storage.runMigration(MIGRATION_002);

    eventBus = new PmsEventBus(storage.getDatabase());
    availability = new AvailabilityEngine(storage, eventBus);
    folioService = new FolioAndChannelService(storage, availability, eventBus);
    pricingPipeline = new YieldRulePipeline();
    housekeeping = new HousekeepingEngine(storage, eventBus);
    housekeeping.attachToEventBus();
    groupBlocks = new GroupBlockEngine(storage, availability, eventBus);
    nightAudit = new NightAuditProcessor(
      storage,
      folioService,
      pricingPipeline,
      groupBlocks,
      eventBus,
    );
    repo = new ExtendedPmsRepository(storage);

    storage.insertRoomType({
      code: 'DLX',
      name: 'Deluxe King',
      baseRateMinor: 600_000,
      floorRateMinor: 420_000,
      maxOccupancy: 2,
    });
    storage.insertRoomType({
      code: 'SUITE',
      name: 'Courtyard Suite',
      baseRateMinor: 1_200_000,
      floorRateMinor: 850_000,
      maxOccupancy: 4,
    });

    for (const num of ['201', '202', '203', '204']) {
      storage.insertRoom({
        id: `rm-${num}`,
        roomNumber: num,
        roomTypeCode: 'DLX',
        floorNumber: 2,
        housekeepingState: 'INSPECTED',
      });
    }
    storage.insertRoom({
      id: 'rm-401',
      roomNumber: '401',
      roomTypeCode: 'SUITE',
      floorNumber: 4,
      housekeepingState: 'INSPECTED',
    });

    repo.upsertCorporateAccount({
      id: 'CORP-INFOSYS',
      name: 'Infosys Consulting',
      discountBps: 1500,
      creditLimitMinor: 20_000_000,
      paymentTermsDays: 30,
      contactEmail: 'travel@infosys.example',
      active: true,
      createdAt: '2026-12-01T00:00:00Z',
    });
  });

  afterEach(() => {
    storage.close();
  });

  it('publishes sync/async domain events, persists to domain_events, and isolates listener failures', async () => {
    const received: string[] = [];
    const unsubscribe = eventBus.on('BOOKING_CREATED', (ev) => {
      received.push(ev.aggregateId);
    });

    eventBus.on('BOOKING_CREATED', async () => {
      throw new Error('simulated downstream webhook hiccup');
    });

    const booked = availability.bookReservation({
      guestName: 'Kiran Rao',
      roomTypeCode: 'DLX',
      checkInDate: '2026-12-10',
      checkOutDate: '2026-12-12',
      otaChannel: 'DIRECT',
      allowSplitStay: false,
      actorId: 'desk-1',
    });

    await eventBus.drain();
    assert.deepEqual(received, [booked.reservation.id]);

    const persisted = eventBus.listEvents({ eventType: 'BOOKING_CREATED' });
    assert.equal(persisted.length, 1);
    assert.equal(persisted[0].aggregateId, booked.reservation.id);
    assert.equal(eventBus.getStats().recentErrors.length, 1);

    unsubscribe();

    const asyncRes = await eventBus.publishAsync({
      eventType: 'FOLIO_POSTED',
      aggregateType: 'FOLIO',
      aggregateId: booked.reservation.id,
      actorId: 'desk-1',
      payload: { amountMinor: 25_000 },
    });
    assert.equal(asyncRes.errors.length, 0);
    assert.ok(asyncRes.event.seq && asyncRes.event.seq > 1);
  });

  it('executes composable multi-stage yield pipeline with seasonality, LOS, early-bird, promo & floor clamp', () => {
    const rt: RoomTypeRecord = storage.getRoomType('DLX')!;
    const promo: PromoCodeRecord = {
      code: 'EARLY15',
      description: '15% off 2+ nights',
      discountBps: 1500,
      validFrom: '2026-12-01',
      validTo: '2026-12-31',
      minNights: 2,
      maxUses: 10,
      usedCount: 0,
      roomTypeCode: null,
      active: true,
    };

    const customPipeline = new YieldRulePipeline([
      new SeasonalityStage(),
      new DayOfWeekStage(),
      new OccupancyBandStage(),
      new LengthOfStayStage(),
      new BookingWindowStage(),
      new PromoAndCorporateDiscountStage(),
      new FloorRateClampStage(),
    ]);

    // 4-night stay starting Friday 2026-12-18 (WINTER_HIGH +12%, Fri/Sat +15%, 90% occ +25%,
    // LOS 4+ -8%, Early bird 25 days ahead -10%, promo 15% + corp 15% = -30%)
    const summary = customPipeline.quoteStay({
      roomType: rt,
      checkInDate: '2026-12-18',
      checkOutDate: '2026-12-22',
      bookingDate: '2026-11-23',
      occupancyRatio: 0.9,
      promoCode: promo,
      corporateDiscountBps: 1500,
      corporateAccountId: 'CORP-INFOSYS',
    });

    assert.equal(summary.nights, 4);
    assert.equal(summary.appliedPromoCode, 'EARLY15');
    assert.equal(summary.nightlyQuotes[0].stageTrace.length, 7);
    assert.ok(summary.nightlyQuotes[0].appliedModifiers.includes('LOS_4PLUS_-8%'));
    assert.ok(summary.nightlyQuotes[0].appliedModifiers.includes('EARLY_BIRD_-10%'));
    assert.ok(summary.nightlyQuotes[2].appliedModifiers.includes('SEASON_FESTIVE_PEAK_+30%'));

    // Verify floor-rate clamp protects low-demand midweek stacked discounts
    const floored = customPipeline.quoteNight({
      roomType: rt,
      stayDate: '2026-10-13',
      checkInDate: '2026-10-13',
      checkOutDate: '2026-10-20',
      bookingDate: '2026-09-01',
      occupancyRatio: 0.2,
      lengthOfStay: 7,
      promoDiscountBps: 3000,
      corporateDiscountBps: 2000,
    });
    assert.equal(floored.finalRateMinor, rt.floorRateMinor);
    assert.ok(floored.appliedModifiers.includes('FLOOR_RATE_CLAMP'));
  });

  it('auto-dispatches housekeeping turn on checkout, scores VIP arrivals higher, and enforces DIRTY -> CLEAN -> INSPECTED', () => {
    const stay = availability.bookReservation({
      guestName: 'Meera Iyer',
      roomTypeCode: 'DLX',
      checkInDate: '2026-12-08',
      checkOutDate: '2026-12-10',
      otaChannel: 'DIRECT',
      allowSplitStay: false,
      actorId: 'desk-1',
    });
    const assignedRoomId = stay.segments[0].roomId;

    // Book a same-day incoming corporate arrival on 2026-12-10 for another room or the same room
    availability.checkIn(stay.reservation.id, 'desk-1');
    availability.checkOut(stay.reservation.id, 'desk-1');

    // Room should now be DIRTY and have an auto-created CHECKOUT_TURN task
    assert.equal(storage.getRoom(assignedRoomId)?.housekeepingState, 'DIRTY');
    const queue = housekeeping.listQueue();
    const autoTask = queue.find((t) => t.roomId === assignedRoomId);
    assert.ok(autoTask);
    assert.equal(autoTask.status, 'PENDING');

    // Create a VIP SUITE turn task and confirm it outranks standard task
    const vipTask = housekeeping.createTask({
      roomId: 'rm-401',
      taskType: 'CHECKOUT_TURN',
      businessDate: '2026-12-10',
      isVip: true,
      earlyArrival: true,
      actorId: 'hk-lead',
    });
    assert.ok(vipTask.priorityScore >= 85);
    assert.equal(vipTask.priorityTier, 'URGENT');

    // Transition autoTask: PENDING -> IN_PROGRESS -> CLEAN -> REWORK -> CLEAN -> INSPECTED
    housekeeping.startTask(autoTask.id, 'att-1');
    housekeeping.markClean(autoTask.id, 'att-1', 'Sanitized & restocked');
    assert.equal(storage.getRoom(assignedRoomId)?.housekeepingState, 'CLEAN');

    const rework = housekeeping.inspectTask(autoTask.id, 'sup-1', false, 'Mirror streak');
    assert.equal(rework.status, 'REWORK');
    assert.equal(storage.getRoom(assignedRoomId)?.housekeepingState, 'DIRTY');

    housekeeping.markClean(autoTask.id, 'att-1', 'Polished mirror');
    const passed = housekeeping.inspectTask(autoTask.id, 'sup-1', true);
    assert.equal(passed.status, 'INSPECTED');
    assert.equal(storage.getRoom(assignedRoomId)?.housekeepingState, 'INSPECTED');
  });

  it('allocates group blocks within capacity, tracks pickups, and releases unpicked rooms on cutoff date', () => {
    // Only 4 DLX rooms exist; allocating 5 must fail
    assert.throws(
      () =>
        groupBlocks.createBlock({
          blockCode: 'OVER-CAP',
          name: 'Too Large Block',
          blockType: 'CONFERENCE',
          roomTypeCode: 'DLX',
          allocatedRooms: 5,
          negotiatedRateMinor: 520_000,
          startDate: '2026-12-14',
          endDate: '2026-12-16',
          cutoffDate: '2026-12-12',
          actorId: 'sales-1',
        }),
      OverbookingError,
    );

    const block = groupBlocks.createBlock({
      blockCode: 'INFOSYS-SUMMIT',
      name: 'Infosys Winter Summit',
      blockType: 'CORPORATE',
      corporateAccountId: 'CORP-INFOSYS',
      roomTypeCode: 'DLX',
      allocatedRooms: 3,
      negotiatedRateMinor: 540_000,
      startDate: '2026-12-14',
      endDate: '2026-12-17',
      cutoffDate: '2026-12-11',
      actorId: 'sales-1',
    });

    const pickup = groupBlocks.pickupReservation({
      blockId: block.id,
      guestName: 'Arjun Malhotra',
      actorId: 'desk-1',
    });
    assert.equal(pickup.block.pickedUpRooms, 1);
    assert.equal(pickup.reservation.corporateAccountId, 'CORP-INFOSYS');

    // On cutoff date 2026-12-11, remaining 2 unpicked rooms release automatically
    const releases = groupBlocks.releaseExpiredBlocks('2026-12-11', 'night-audit');
    assert.equal(releases.length, 1);
    assert.equal(releases[0].releasedRooms, 2);

    const afterRelease = groupBlocks.getBlock(block.id)!;
    assert.equal(afterRelease.status, 'CUTOFF_RELEASED');
    assert.equal(afterRelease.releasedRooms, 2);

    // Further pickup from released block must be rejected
    assert.throws(
      () =>
        groupBlocks.pickupReservation({
          blockId: block.id,
          guestName: 'Late Guest',
          actorId: 'desk-1',
        }),
      OverbookingError,
    );
  });

  it('runs Night Audit idempotently per business date, routes corporate vs guest folios, and computes ADR & RevPAR', () => {
    // Check in 2 guests covering 2026-12-10: one corporate DLX, one personal SUITE
    const corpStay = availability.bookReservation({
      guestName: 'Deepak Kulkarni',
      corporateAccountId: 'CORP-INFOSYS',
      roomTypeCode: 'DLX',
      checkInDate: '2026-12-09',
      checkOutDate: '2026-12-12',
      otaChannel: 'CORPORATE_PORTAL',
      allowSplitStay: false,
      actorId: 'desk-1',
    });
    availability.checkIn(corpStay.reservation.id, 'desk-1');

    const suiteStay = availability.bookReservation({
      guestName: 'Sophia Laurent',
      roomTypeCode: 'SUITE',
      checkInDate: '2026-12-10',
      checkOutDate: '2026-12-13',
      otaChannel: 'DIRECT',
      allowSplitStay: false,
      actorId: 'desk-1',
    });
    availability.checkIn(suiteStay.reservation.id, 'desk-1');

    // Post an incidental minibar charge on 2026-12-10
    folioService.postCharge({
      reservationId: corpStay.reservation.id,
      category: 'MINIBAR',
      description: 'Sparkling water',
      amountMinor: 10_000,
      postedAtIso: '2026-12-10T18:00:00Z',
      actorId: 'pos',
    });

    const firstRun = nightAudit.runNightAudit({
      businessDate: '2026-12-10',
      actorId: 'night-auditor',
    });
    assert.equal(firstRun.idempotentReplay, false);
    assert.equal(firstRun.run.occupiedRooms, 2);
    assert.equal(firstRun.run.totalOperationalRooms, 5);
    assert.equal(firstRun.run.occupancyPct, 40);
    assert.equal(firstRun.run.postingsCount, 2);
    assert.equal(firstRun.run.incidentalRevenueMinor, 10_000);
    assert.equal(
      firstRun.run.adrMinor,
      Math.round(firstRun.run.roomRevenueMinor / 2),
    );
    assert.equal(
      firstRun.run.revparMinor,
      Math.round(firstRun.run.roomRevenueMinor / 5),
    );

    // Corporate stay ROOM + TAX routed to CORPORATE, MINIBAR kept on GUEST
    const corpFolio = folioService.getFolioSummary(corpStay.reservation.id);
    assert.ok(corpFolio.corporateBalanceMinor > 0);
    assert.equal(corpFolio.guestBalanceMinor, 10_000);

    // Personal suite stay routed ROOM + TAX to GUEST
    const suiteFolio = folioService.getFolioSummary(suiteStay.reservation.id);
    assert.equal(suiteFolio.corporateBalanceMinor, 0);
    assert.ok(suiteFolio.guestBalanceMinor > 0);

    // Running Night Audit a second time for 2026-12-10 must replay idempotently without duplicate charges
    const replayRun = nightAudit.runNightAudit({
      businessDate: '2026-12-10',
      actorId: 'night-auditor',
    });
    assert.equal(replayRun.idempotentReplay, true);
    assert.equal(replayRun.run.id, firstRun.run.id);
    assert.deepEqual(
      folioService.getFolioSummary(corpStay.reservation.id),
      corpFolio,
    );
  });
});
