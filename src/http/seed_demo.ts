import type { AvailabilityEngine } from '../availability.ts';
import type { GroupBlockEngine } from '../engine/operations/group_blocks.ts';
import type { HousekeepingEngine } from '../engine/operations/housekeeping.ts';
import type { FolioAndChannelService } from '../folio.ts';
import type { StayGridStorage } from '../storage.ts';
import type { ExtendedPmsRepository } from './extended_repo.ts';

export interface SeedContext {
  storage: StayGridStorage;
  repo: ExtendedPmsRepository;
  availability: AvailabilityEngine;
  folioService: FolioAndChannelService;
  housekeeping: HousekeepingEngine;
  groupBlocks: GroupBlockEngine;
}

/**
 * Seeds a realistic multi-tier hospitality property (rooms, corporate accounts,
 * promos, active/upcoming reservations, group blocks, and housekeeping turns)
 * idempotently when the database has no rooms yet.
 */
export function seedDemoHotel(ctx: SeedContext, businessDate = '2026-12-10'): boolean {
  if (ctx.storage.listAllRooms().length > 0) {
    return false;
  }

  const nowIso = `${businessDate}T08:30:00Z`;
  const roomTypes = [
    { code: 'STD', name: 'Heritage Standard Twin', baseRateMinor: 450_000, floorRateMinor: 320_000, maxOccupancy: 2 },
    { code: 'DLX', name: 'Verandah Deluxe King', baseRateMinor: 650_000, floorRateMinor: 480_000, maxOccupancy: 2 },
    { code: 'EXEC', name: 'Concierge Executive Club', baseRateMinor: 920_000, floorRateMinor: 680_000, maxOccupancy: 3 },
    { code: 'SUITE', name: 'Maharaja Courtyard Suite', baseRateMinor: 1_650_000, floorRateMinor: 1_200_000, maxOccupancy: 4 },
  ];
  for (const rt of roomTypes) {
    ctx.storage.insertRoomType(rt);
  }

  const rooms: Array<[string, string, string, number, 'INSPECTED' | 'CLEAN' | 'DIRTY' | 'OUT_OF_ORDER']> = [
    ['rm-101', '101', 'STD', 1, 'INSPECTED'], ['rm-102', '102', 'STD', 1, 'INSPECTED'],
    ['rm-103', '103', 'STD', 1, 'CLEAN'], ['rm-104', '104', 'STD', 1, 'DIRTY'],
    ['rm-201', '201', 'DLX', 2, 'INSPECTED'], ['rm-202', '202', 'DLX', 2, 'INSPECTED'],
    ['rm-203', '203', 'DLX', 2, 'CLEAN'], ['rm-204', '204', 'DLX', 2, 'INSPECTED'],
    ['rm-205', '205', 'DLX', 2, 'OUT_OF_ORDER'], ['rm-301', '301', 'EXEC', 3, 'INSPECTED'],
    ['rm-302', '302', 'EXEC', 3, 'INSPECTED'], ['rm-303', '303', 'EXEC', 3, 'DIRTY'],
    ['rm-401', '401', 'SUITE', 4, 'INSPECTED'], ['rm-402', '402', 'SUITE', 4, 'CLEAN'],
  ];
  for (const [id, roomNumber, roomTypeCode, floorNumber, housekeepingState] of rooms) {
    ctx.storage.insertRoom({ id, roomNumber, roomTypeCode, floorNumber, housekeepingState });
  }

  const corporates = [
    { id: 'CORP-INFOSYS', name: 'Infosys Global Consulting', discountBps: 1500, creditLimitMinor: 50_000_000, paymentTermsDays: 30, contactEmail: 'travel-desk@infosys-demo.example' },
    { id: 'CORP-TATA', name: 'Tata Strategic Advisory', discountBps: 1800, creditLimitMinor: 75_000_000, paymentTermsDays: 45, contactEmail: 'hospitality@tata-demo.example' },
    { id: 'CORP-MERIDIAN', name: 'Meridian Capital Partners', discountBps: 1200, creditLimitMinor: 35_000_000, paymentTermsDays: 15, contactEmail: 'concierge@meridian-demo.example' },
  ];
  for (const corp of corporates) {
    ctx.repo.upsertCorporateAccount({ ...corp, active: true, createdAt: nowIso });
  }

  const promos = [
    { code: 'EARLY15', description: '15% Early Concierge Escape (2+ nights)', discountBps: 1500, validFrom: '2026-11-01', validTo: '2027-03-31', minNights: 2, maxUses: 200, usedCount: 14, roomTypeCode: null },
    { code: 'LONGSTAY20', description: '20% Extended Residence Privilege (4+ nights)', discountBps: 2000, validFrom: '2026-11-01', validTo: '2027-06-30', minNights: 4, maxUses: 100, usedCount: 5, roomTypeCode: null },
    { code: 'SUITE25', description: '25% Presidential Suite Celebration', discountBps: 2500, validFrom: '2026-12-01', validTo: '2027-01-31', minNights: 2, maxUses: 50, usedCount: 2, roomTypeCode: 'SUITE' },
  ];
  for (const promo of promos) {
    ctx.repo.upsertPromoCode({ ...promo, active: true });
  }

  const r1 = ctx.availability.bookReservation({
    guestName: 'Aarav Mehta', corporateAccountId: 'CORP-INFOSYS', roomTypeCode: 'EXEC',
    checkInDate: '2026-12-09', checkOutDate: '2026-12-13', otaChannel: 'CORPORATE_PORTAL', allowSplitStay: false, actorId: 'seed-desk',
  });
  ctx.availability.checkIn(r1.reservation.id, 'seed-desk');
  ctx.folioService.postCharge({ reservationId: r1.reservation.id, category: 'DINING', description: 'Saffron Courtyard Tasting Dinner', amountMinor: 42_500, postedAtIso: `${businessDate}T20:15:00Z`, actorId: 'pos-dining' });
  ctx.folioService.postCharge({ reservationId: r1.reservation.id, category: 'MINIBAR', description: 'Artisanal Cold Brew & Macarons', amountMinor: 12_000, postedAtIso: `${businessDate}T21:10:00Z`, actorId: 'pos-minibar' });

  const r2 = ctx.availability.bookReservation({
    guestName: 'Clara Lindqvist', roomTypeCode: 'SUITE', checkInDate: '2026-12-10', checkOutDate: '2026-12-14',
    otaChannel: 'BOOKING_COM', allowSplitStay: false, actorId: 'seed-ota',
  });
  ctx.availability.checkIn(r2.reservation.id, 'seed-desk');
  ctx.folioService.postCharge({ reservationId: r2.reservation.id, category: 'PAYMENT', description: 'Advance Deposit Authorization', amountMinor: -1_000_000, postedAtIso: `${businessDate}T11:00:00Z`, actorId: 'seed-desk' });

  const r3 = ctx.availability.bookReservation({
    guestName: 'Rohan Deshmukh', corporateAccountId: 'CORP-TATA', roomTypeCode: 'DLX',
    checkInDate: '2026-12-09', checkOutDate: '2026-12-12', otaChannel: 'DIRECT', allowSplitStay: false, actorId: 'seed-desk',
  });
  ctx.availability.checkIn(r3.reservation.id, 'seed-desk');

  const r4 = ctx.availability.bookReservation({
    guestName: 'Sora Takahashi', roomTypeCode: 'STD', checkInDate: '2026-12-10', checkOutDate: '2026-12-12',
    otaChannel: 'EXPEDIA', allowSplitStay: false, actorId: 'seed-ota',
  });
  ctx.availability.checkIn(r4.reservation.id, 'seed-desk');

  for (const arrival of [
    { guestName: 'Maya Kapoor', corporateAccountId: 'CORP-MERIDIAN', roomTypeCode: 'DLX', checkInDate: '2026-12-11', checkOutDate: '2026-12-15', otaChannel: 'CORPORATE_PORTAL' },
    { guestName: 'Julian Vance', corporateAccountId: null, roomTypeCode: 'SUITE', checkInDate: '2026-12-12', checkOutDate: '2026-12-15', otaChannel: 'DIRECT' },
    { guestName: 'Priya Nair', corporateAccountId: null, roomTypeCode: 'STD', checkInDate: '2026-12-11', checkOutDate: '2026-12-14', otaChannel: 'MAKEMYTRIP' },
  ]) {
    ctx.availability.bookReservation({ ...arrival, allowSplitStay: false, actorId: 'seed-desk' });
  }

  const corpBlock = ctx.groupBlocks.createBlock({
    blockCode: 'INFOSYS-Q4', name: 'Infosys Leadership Offsite', blockType: 'CORPORATE', corporateAccountId: 'CORP-INFOSYS',
    roomTypeCode: 'DLX', allocatedRooms: 2, negotiatedRateMinor: 560_000, startDate: '2026-12-14', endDate: '2026-12-17', cutoffDate: '2026-12-11', actorId: 'sales-mgr',
  });
  ctx.groupBlocks.pickupReservation({ blockId: corpBlock.id, guestName: 'Vikramaditya Rao', actorId: 'sales-mgr' });

  ctx.groupBlocks.createBlock({
    blockCode: 'SINGHANIA-WED', name: 'Singhania Courtyard Wedding', blockType: 'WEDDING', roomTypeCode: 'STD',
    allocatedRooms: 2, negotiatedRateMinor: 410_000, startDate: '2026-12-16', endDate: '2026-12-19', cutoffDate: '2026-12-10', actorId: 'events-dir',
  });

  ctx.housekeeping.createTask({
    roomId: 'rm-104', taskType: 'CHECKOUT_TURN', businessDate, earlyArrival: true,
    assignedTo: 'Kavita S.', notes: 'Priority turn for afternoon Standard Twin arrival', actorId: 'hk-lead',
  });
  ctx.housekeeping.createTask({
    roomId: 'rm-303', taskType: 'DEEP_CLEAN', businessDate, isVip: true,
    assignedTo: 'Ramesh P.', notes: 'Executive lounge amenity refresh', actorId: 'hk-lead',
  });

  return true;
}
