import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { enumerateStayNights } from '../../availability.ts';
import type { FolioAndChannelService } from '../../folio.ts';
import type { PmsEventBus } from '../events/event_bus.ts';
import type { YieldRulePipeline } from '../pricing_pipeline/rule_pipeline.ts';
import type { GroupBlockEngine } from './group_blocks.ts';
import type { StayGridStorage } from '../../storage.ts';
import type { FolioTarget, NightAuditPostingRecord, NightAuditRunRecord, ReservationRecord } from '../../types.ts';

function mapRunRow(r: Record<string, unknown>): NightAuditRunRecord {
  return {
    id: String(r.id),
    businessDate: String(r.business_date),
    status: r.status as 'COMPLETED' | 'ROLLED_BACK',
    totalOperationalRooms: Number(r.total_operational_rooms),
    occupiedRooms: Number(r.occupied_rooms),
    occupancyPct: Number(r.occupancy_pct),
    roomRevenueMinor: Number(r.room_revenue_minor),
    taxRevenueMinor: Number(r.tax_revenue_minor),
    incidentalRevenueMinor: Number(r.incidental_revenue_minor),
    adrMinor: Number(r.adr_minor),
    revparMinor: Number(r.revpar_minor),
    postingsCount: Number(r.postings_count),
    blocksReleasedCount: Number(r.blocks_released_count),
    noShowsCount: Number(r.no_shows_count),
    runBy: String(r.run_by),
    executedAt: String(r.executed_at),
    summaryJson: String(r.summary_json),
  };
}

export interface NightAuditExecutionResult {
  idempotentReplay: boolean;
  run: NightAuditRunRecord;
  postings: NightAuditPostingRecord[];
  releasedBlocks: Array<{ blockId: string; blockCode: string; releasedRooms: number }>;
}

/**
 * End-of-day Night Audit processor: releases expired group blocks, posts nightly
 * ROOM + GST charges idempotently for all CHECKED_IN stays, and computes ADR,
 * RevPAR, and occupancy KPIs per business date.
 */
export class NightAuditProcessor {
  private readonly storage: StayGridStorage;
  private readonly db: DatabaseSync;
  private readonly folioService: FolioAndChannelService;
  private readonly pricingPipeline: YieldRulePipeline;
  private readonly groupBlockEngine: GroupBlockEngine;
  private readonly eventBus: PmsEventBus | null;

  constructor(
    storage: StayGridStorage,
    folioService: FolioAndChannelService,
    pricingPipeline: YieldRulePipeline,
    groupBlockEngine: GroupBlockEngine,
    eventBus: PmsEventBus | null = null,
  ) {
    this.storage = storage;
    this.db = storage.getDatabase();
    this.folioService = folioService;
    this.pricingPipeline = pricingPipeline;
    this.groupBlockEngine = groupBlockEngine;
    this.eventBus = eventBus;
  }

  public runNightAudit(params: { businessDate: string; actorId: string }): NightAuditExecutionResult {
    const existingRun = this.getRun(params.businessDate);
    if (existingRun && existingRun.status === 'COMPLETED') {
      return { idempotentReplay: true, run: existingRun, postings: this.listPostingsForDate(params.businessDate), releasedBlocks: [] };
    }

    const releasedBlocks = this.groupBlockEngine.releaseExpiredBlocks(params.businessDate, params.actorId);
    const totalOperationalRooms = this.storage.listAllRooms().filter((r) => r.housekeepingState !== 'OUT_OF_ORDER').length;

    const checkedInRows = this.db
      .prepare(
        `SELECT id, confirmation_code, guest_name, corporate_account_id, room_type_code,
                check_in_date, check_out_date, status, ota_channel, created_at
         FROM reservations WHERE status = 'CHECKED_IN' AND check_in_date <= ? AND check_out_date > ? ORDER BY created_at ASC`,
      )
      .all(params.businessDate, params.businessDate) as Record<string, unknown>[];

    const noShowRow = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM reservations WHERE status = 'CONFIRMED' AND check_in_date <= ?")
      .get(params.businessDate) as { cnt?: number } | undefined;

    const occupiedRooms = checkedInRows.length;
    const occupancyRatio = totalOperationalRooms > 0 ? Math.min(1, occupiedRooms / totalOperationalRooms) : 0;
    const occupancyPct = totalOperationalRooms > 0 ? Number(((occupiedRooms / totalOperationalRooms) * 100).toFixed(2)) : 0;

    const auditRunId = randomUUID();
    const executedAt = new Date().toISOString();
    const postings: NightAuditPostingRecord[] = [];
    let roomRevenueMinor = 0;
    let taxRevenueMinor = 0;

    for (const row of checkedInRows) {
      const reservation: ReservationRecord = {
        id: String(row.id),
        confirmationCode: String(row.confirmation_code),
        guestName: String(row.guest_name),
        corporateAccountId: row.corporate_account_id ? String(row.corporate_account_id) : null,
        roomTypeCode: String(row.room_type_code),
        checkInDate: String(row.check_in_date),
        checkOutDate: String(row.check_out_date),
        status: 'CHECKED_IN',
        otaChannel: String(row.ota_channel),
        createdAt: String(row.created_at),
      };

      const alreadyPosted = this.db
        .prepare('SELECT id FROM night_audit_postings WHERE business_date = ? AND reservation_id = ?')
        .get(params.businessDate, reservation.id) as { id?: string } | undefined;
      if (alreadyPosted?.id) continue;

      const { nightlyRateMinor, taxMinor } = this.computeNightlyCharge(reservation, params.businessDate, occupancyRatio);
      const postedAt = `${params.businessDate}T23:55:00Z`;
      const roomTarget = this.folioService.postCharge({
        reservationId: reservation.id,
        category: 'ROOM',
        description: `Night Audit Room Charge (${params.businessDate} - ${reservation.roomTypeCode})`,
        amountMinor: nightlyRateMinor,
        postedAtIso: postedAt,
        actorId: params.actorId,
      });
      this.folioService.postCharge({
        reservationId: reservation.id,
        category: 'TAX',
        description: `Night Audit GST (${params.businessDate})`,
        amountMinor: taxMinor,
        postedAtIso: postedAt,
        actorId: params.actorId,
        explicitTarget: roomTarget,
      });

      const charges = this.storage.listFolioCharges(reservation.id, roomTarget);
      postings.push({
        id: randomUUID(),
        auditRunId,
        businessDate: params.businessDate,
        reservationId: reservation.id,
        roomChargeId: charges[charges.length - 2]?.id ?? randomUUID(),
        taxChargeId: charges[charges.length - 1]?.id ?? randomUUID(),
        nightlyRateMinor,
        taxMinor,
        folioTarget: roomTarget as FolioTarget,
        postedAt,
      });
      roomRevenueMinor += nightlyRateMinor;
      taxRevenueMinor += taxMinor;
    }

    const incidentalRow = this.db
      .prepare("SELECT COALESCE(SUM(amount_minor), 0) AS total FROM folio_charges WHERE category IN ('MINIBAR', 'DINING', 'LATE_CHECKOUT') AND substr(posted_at, 1, 10) = ?")
      .get(params.businessDate) as { total?: number } | undefined;

    const runRecord: NightAuditRunRecord = {
      id: auditRunId,
      businessDate: params.businessDate,
      status: 'COMPLETED',
      totalOperationalRooms,
      occupiedRooms,
      occupancyPct,
      roomRevenueMinor,
      taxRevenueMinor,
      incidentalRevenueMinor: Number(incidentalRow?.total ?? 0),
      adrMinor: occupiedRooms > 0 ? Math.round(roomRevenueMinor / occupiedRooms) : 0,
      revparMinor: totalOperationalRooms > 0 ? Math.round(roomRevenueMinor / totalOperationalRooms) : 0,
      postingsCount: postings.length,
      blocksReleasedCount: releasedBlocks.length,
      noShowsCount: Number(noShowRow?.cnt ?? 0),
      runBy: params.actorId,
      executedAt,
      summaryJson: JSON.stringify({ businessDate: params.businessDate, occupancyPct, postingsCount: postings.length, blocksReleasedCount: releasedBlocks.length }),
    };

    this.storage.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO night_audit_runs (id, business_date, status, total_operational_rooms, occupied_rooms, occupancy_pct,
             room_revenue_minor, tax_revenue_minor, incidental_revenue_minor, adr_minor, revpar_minor, postings_count,
             blocks_released_count, no_shows_count, run_by, executed_at, summary_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          runRecord.id, runRecord.businessDate, runRecord.status, runRecord.totalOperationalRooms, runRecord.occupiedRooms,
          runRecord.occupancyPct, runRecord.roomRevenueMinor, runRecord.taxRevenueMinor, runRecord.incidentalRevenueMinor,
          runRecord.adrMinor, runRecord.revparMinor, runRecord.postingsCount, runRecord.blocksReleasedCount,
          runRecord.noShowsCount, runRecord.runBy, runRecord.executedAt, runRecord.summaryJson,
        );

      const stmt = this.db.prepare(
        `INSERT INTO night_audit_postings (id, audit_run_id, business_date, reservation_id, room_charge_id, tax_charge_id, nightly_rate_minor, tax_minor, folio_target, posted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const p of postings) {
        stmt.run(p.id, p.auditRunId, p.businessDate, p.reservationId, p.roomChargeId, p.taxChargeId, p.nightlyRateMinor, p.taxMinor, p.folioTarget, p.postedAt);
      }
      this.storage.logAudit('NIGHT_AUDIT', runRecord.id, 'RUN', params.actorId, runRecord);
    });

    this.eventBus?.publish({
      eventType: 'NIGHT_AUDIT_COMPLETED',
      aggregateType: 'NIGHT_AUDIT',
      aggregateId: runRecord.id,
      actorId: params.actorId,
      payload: {
        businessDate: runRecord.businessDate,
        occupiedRooms: runRecord.occupiedRooms,
        occupancyPct: runRecord.occupancyPct,
        adrMinor: runRecord.adrMinor,
        revparMinor: runRecord.revparMinor,
        roomRevenueMinor: runRecord.roomRevenueMinor,
        taxRevenueMinor: runRecord.taxRevenueMinor,
        postingsCount: runRecord.postingsCount,
      },
    });

    return {
      idempotentReplay: false,
      run: runRecord,
      postings,
      releasedBlocks: releasedBlocks.map((b) => ({ blockId: b.blockId, blockCode: b.blockCode, releasedRooms: b.releasedRooms })),
    };
  }

  public getRun(businessDate: string): NightAuditRunRecord | null {
    const row = this.db.prepare('SELECT * FROM night_audit_runs WHERE business_date = ?').get(businessDate) as Record<string, unknown> | undefined;
    return row ? mapRunRow(row) : null;
  }

  public listRuns(limit = 30): NightAuditRunRecord[] {
    return (this.db.prepare('SELECT * FROM night_audit_runs ORDER BY business_date DESC LIMIT ?').all(limit) as Record<string, unknown>[]).map(mapRunRow);
  }

  public listPostingsForDate(businessDate: string): NightAuditPostingRecord[] {
    return (this.db.prepare('SELECT * FROM night_audit_postings WHERE business_date = ? ORDER BY posted_at ASC').all(businessDate) as Record<string, unknown>[]).map((r) => ({
      id: String(r.id),
      auditRunId: String(r.audit_run_id),
      businessDate: String(r.business_date),
      reservationId: String(r.reservation_id),
      roomChargeId: String(r.room_charge_id),
      taxChargeId: String(r.tax_charge_id),
      nightlyRateMinor: Number(r.nightly_rate_minor),
      taxMinor: Number(r.tax_minor),
      folioTarget: r.folio_target as FolioTarget,
      postedAt: String(r.posted_at),
    }));
  }

  private computeNightlyCharge(reservation: ReservationRecord, businessDate: string, occupancyRatio: number): { nightlyRateMinor: number; taxMinor: number } {
    const negotiated = this.groupBlockEngine.getNegotiatedRateForReservation(reservation.id);
    if (negotiated !== null) {
      const taxRateBps = negotiated > 750_000 ? 1800 : 1200;
      return { nightlyRateMinor: negotiated, taxMinor: Math.round((negotiated * taxRateBps) / 10000) };
    }
    const roomType = this.storage.getRoomType(reservation.roomTypeCode);
    if (!roomType) throw new Error(`Missing room type ${reservation.roomTypeCode}`);

    const corp = reservation.corporateAccountId
      ? (this.db.prepare('SELECT discount_bps FROM corporate_accounts WHERE id = ? AND active = 1').get(reservation.corporateAccountId) as { discount_bps?: number } | undefined)
      : undefined;

    const nights = enumerateStayNights(reservation.checkInDate, reservation.checkOutDate);
    const quote = this.pricingPipeline.quoteNight({
      roomType,
      stayDate: businessDate,
      checkInDate: reservation.checkInDate,
      checkOutDate: reservation.checkOutDate,
      bookingDate: reservation.createdAt.slice(0, 10),
      occupancyRatio,
      lengthOfStay: nights.length,
      corporateDiscountBps: Number(corp?.discount_bps ?? 0),
      corporateAccountId: reservation.corporateAccountId,
    });
    return { nightlyRateMinor: quote.finalRateMinor, taxMinor: quote.taxMinor };
  }
}
