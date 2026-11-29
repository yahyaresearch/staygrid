import type { DatabaseSync } from 'node:sqlite';
import { intervalsOverlap } from '../availability.ts';
import type { FolioAndChannelService } from '../folio.ts';
import type { StayGridStorage } from '../storage.ts';
import type {
  CorporateAccountRecord,
  FolioChargeRecord,
  PromoCodeRecord,
  ReservationRecord,
  ReservationStatus,
  RoomAssignmentSegment,
  RoomRecord,
  RoomTypeRecord,
} from '../types.ts';

export interface ReservationDetailView {
  reservation: ReservationRecord;
  corporateName: string | null;
  segments: Array<RoomAssignmentSegment & { roomNumber: string; floorNumber: number }>;
  isSplitStay: boolean;
  folioSummary: { corporateBalanceMinor: number; guestBalanceMinor: number; totalBalanceMinor: number };
  charges: FolioChargeRecord[];
}

export interface TapeChartBar {
  reservationId: string;
  confirmationCode: string;
  guestName: string;
  status: ReservationStatus;
  otaChannel: string;
  corporateAccountId: string | null;
  roomId: string;
  roomNumber: string;
  startDate: string;
  endDate: string;
  isSplitSegment: boolean;
  segmentIndex: number;
  totalSegments: number;
}

export interface TapeChartPayload {
  startDate: string;
  days: number;
  dates: string[];
  roomTypes: RoomTypeRecord[];
  rooms: RoomRecord[];
  bars: TapeChartBar[];
}

function addDaysIso(dateStr: string, offsetDays: number): string {
  return new Date(Date.parse(`${dateStr}T00:00:00Z`) + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

function mapCorporateRow(r: Record<string, unknown>): CorporateAccountRecord {
  return {
    id: String(r.id),
    name: String(r.name),
    discountBps: Number(r.discount_bps),
    creditLimitMinor: Number(r.credit_limit_minor),
    paymentTermsDays: Number(r.payment_terms_days),
    contactEmail: String(r.contact_email),
    active: Number(r.active) === 1,
    createdAt: String(r.created_at),
  };
}

function mapPromoRow(r: Record<string, unknown>): PromoCodeRecord {
  return {
    code: String(r.code),
    description: String(r.description),
    discountBps: Number(r.discount_bps),
    validFrom: String(r.valid_from),
    validTo: String(r.valid_to),
    minNights: Number(r.min_nights),
    maxUses: Number(r.max_uses),
    usedCount: Number(r.used_count),
    roomTypeCode: r.room_type_code ? String(r.room_type_code) : null,
    active: Number(r.active) === 1,
  };
}

/**
 * Extended SQLite repository providing corporate accounts, promo codes,
 * tape-chart projections, enriched reservation views, and KPI aggregations.
 */
export class ExtendedPmsRepository {
  private readonly storage: StayGridStorage;
  private readonly db: DatabaseSync;

  constructor(storage: StayGridStorage) {
    this.storage = storage;
    this.db = storage.getDatabase();
  }

  public upsertCorporateAccount(account: CorporateAccountRecord): void {
    this.db
      .prepare(
        `INSERT INTO corporate_accounts (id, name, discount_bps, credit_limit_minor, payment_terms_days, contact_email, active, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, discount_bps = excluded.discount_bps,
           credit_limit_minor = excluded.credit_limit_minor, payment_terms_days = excluded.payment_terms_days,
           contact_email = excluded.contact_email, active = excluded.active`,
      )
      .run(account.id, account.name, account.discountBps, account.creditLimitMinor, account.paymentTermsDays, account.contactEmail, account.active ? 1 : 0, account.createdAt);
  }

  public getCorporateAccount(id: string): CorporateAccountRecord | null {
    const r = this.db.prepare('SELECT * FROM corporate_accounts WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return r ? mapCorporateRow(r) : null;
  }

  public listCorporateAccounts(): CorporateAccountRecord[] {
    return (this.db.prepare('SELECT * FROM corporate_accounts ORDER BY name ASC').all() as Record<string, unknown>[]).map(mapCorporateRow);
  }

  public upsertPromoCode(promo: PromoCodeRecord): void {
    this.db
      .prepare(
        `INSERT INTO promo_codes (code, description, discount_bps, valid_from, valid_to, min_nights, max_uses, used_count, room_type_code, active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(code) DO UPDATE SET description = excluded.description, discount_bps = excluded.discount_bps,
           valid_from = excluded.valid_from, valid_to = excluded.valid_to, min_nights = excluded.min_nights,
           max_uses = excluded.max_uses, room_type_code = excluded.room_type_code, active = excluded.active`,
      )
      .run(promo.code.toUpperCase(), promo.description, promo.discountBps, promo.validFrom, promo.validTo, promo.minNights, promo.maxUses, promo.usedCount, promo.roomTypeCode, promo.active ? 1 : 0);
  }

  public getPromoCode(code: string): PromoCodeRecord | null {
    const r = this.db.prepare('SELECT * FROM promo_codes WHERE code = ?').get(code.toUpperCase()) as Record<string, unknown> | undefined;
    return r ? mapPromoRow(r) : null;
  }

  public listPromoCodes(): PromoCodeRecord[] {
    return (this.db.prepare('SELECT * FROM promo_codes ORDER BY code ASC').all() as Record<string, unknown>[]).map(mapPromoRow);
  }

  public incrementPromoUsage(code: string): void {
    this.db.prepare('UPDATE promo_codes SET used_count = used_count + 1 WHERE code = ?').run(code.toUpperCase());
  }

  public getReservationDetail(reservationId: string, folioService: FolioAndChannelService): ReservationDetailView | null {
    const reservation = this.storage.getReservation(reservationId);
    if (!reservation) {
      return null;
    }
    const corp = reservation.corporateAccountId ? this.getCorporateAccount(reservation.corporateAccountId) : null;
    const segments = this.storage.listAssignmentsForReservation(reservation.id).map((seg) => {
      const room = this.storage.getRoom(seg.roomId);
      return { ...seg, roomNumber: room?.roomNumber ?? seg.roomId, floorNumber: room?.floorNumber ?? 0 };
    });
    return {
      reservation,
      corporateName: corp?.name ?? null,
      segments,
      isSplitStay: segments.length > 1,
      folioSummary: folioService.getFolioSummary(reservation.id),
      charges: this.storage.listFolioCharges(reservation.id),
    };
  }

  public listReservationDetails(folioService: FolioAndChannelService, status?: ReservationStatus): ReservationDetailView[] {
    return this.storage
      .listReservations(status)
      .map((res) => this.getReservationDetail(res.id, folioService))
      .filter((item): item is ReservationDetailView => item !== null);
  }

  public getTapeChartData(startDate: string, days = 10): TapeChartPayload {
    const clampedDays = Math.max(3, Math.min(31, days));
    const dates = Array.from({ length: clampedDays }, (_, i) => addDaysIso(startDate, i));
    const windowEnd = addDaysIso(startDate, clampedDays);
    const roomTypes = this.storage.listRoomTypes();
    const rooms = this.storage.listAllRooms();
    const roomMap = new Map(rooms.map((r) => [r.id, r]));
    const bars: TapeChartBar[] = [];

    for (const res of this.storage.listReservations().filter((r) => r.status !== 'CANCELLED')) {
      const segments = this.storage.listAssignmentsForReservation(res.id);
      segments.forEach((seg, idx) => {
        if (!intervalsOverlap(startDate, windowEnd, seg.startDate, seg.endDate)) {
          return;
        }
        bars.push({
          reservationId: res.id,
          confirmationCode: res.confirmationCode,
          guestName: res.guestName,
          status: res.status,
          otaChannel: res.otaChannel,
          corporateAccountId: res.corporateAccountId,
          roomId: seg.roomId,
          roomNumber: roomMap.get(seg.roomId)?.roomNumber ?? seg.roomId,
          startDate: seg.startDate,
          endDate: seg.endDate,
          isSplitSegment: segments.length > 1,
          segmentIndex: idx + 1,
          totalSegments: segments.length,
        });
      });
    }

    return { startDate, days: clampedDays, dates, roomTypes, rooms, bars };
  }

  public getOccupancyForDate(businessDate: string): { operationalRooms: number; occupiedRooms: number; ratio: number } {
    const rooms = this.storage.listAllRooms().filter((r) => r.housekeepingState !== 'OUT_OF_ORDER');
    const operationalRooms = rooms.length;
    if (operationalRooms === 0) {
      return { operationalRooms: 0, occupiedRooms: 0, ratio: 0 };
    }
    const nextDay = addDaysIso(businessDate, 1);
    const occupiedRooms = rooms.filter((rm) =>
      this.storage.listActiveAssignmentsForRoom(rm.id).some((s) => intervalsOverlap(businessDate, nextDay, s.startDate, s.endDate)),
    ).length;
    return { operationalRooms, occupiedRooms, ratio: Math.min(1, occupiedRooms / operationalRooms) };
  }
}
