import { enumerateStayNights } from '../../availability.ts';
import type {
  PromoCodeRecord,
  RoomTypeRecord,
  StayQuoteSummary,
  YieldStageTrace,
} from '../../types.ts';

export interface YieldPipelineInput {
  roomType: RoomTypeRecord;
  stayDate: string;
  checkInDate: string;
  checkOutDate: string;
  bookingDate?: string;
  occupancyRatio: number;
  lengthOfStay: number;
  promoCode?: PromoCodeRecord | null;
  promoDiscountBps?: number;
  corporateDiscountBps?: number;
  corporateAccountId?: string | null;
}

export interface YieldStageState {
  readonly input: YieldPipelineInput;
  rateMinor: number;
  modifiers: string[];
  traces: YieldStageTrace[];
  promoRejectedReason: string | null;
}

export interface YieldRuleStage {
  readonly name: string;
  apply(state: YieldStageState): void;
}

export interface SeasonBand {
  label: string;
  startMmDd: string;
  endMmDd: string;
  multiplier: number;
}

const DEFAULT_SEASONS: SeasonBand[] = [
  { label: 'FESTIVE_PEAK', startMmDd: '12-20', endMmDd: '12-31', multiplier: 1.3 },
  { label: 'NEW_YEAR_PEAK', startMmDd: '01-01', endMmDd: '01-05', multiplier: 1.3 },
  { label: 'WINTER_HIGH', startMmDd: '11-15', endMmDd: '12-19', multiplier: 1.12 },
  { label: 'MONSOON_VALUE', startMmDd: '07-01', endMmDd: '08-31', multiplier: 0.9 },
];

function recordStage(
  state: YieldStageState,
  stageName: string,
  nextRate: number,
  modifierLabel: string | null,
  details: string,
): void {
  const before = state.rateMinor;
  state.rateMinor = nextRate;
  if (modifierLabel) {
    state.modifiers.push(modifierLabel);
  }
  state.traces.push({
    stageName,
    beforeRateMinor: before,
    afterRateMinor: nextRate,
    modifierLabel,
    details,
  });
}

function diffCalendarDays(earlierDate: string, laterDate: string): number {
  const a = Date.parse(`${earlierDate}T00:00:00Z`);
  const b = Date.parse(`${laterDate}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) {
    return 0;
  }
  return Math.round((b - a) / 86_400_000);
}

/**
 * Adjusts base rate for seasonal holiday peaks and off-peak shoulder windows.
 */
export class SeasonalityStage implements YieldRuleStage {
  public readonly name = 'SeasonalityStage';
  private readonly bands: SeasonBand[];

  constructor(bands: SeasonBand[] = DEFAULT_SEASONS) {
    this.bands = bands;
  }

  public apply(state: YieldStageState): void {
    const mmdd = state.input.stayDate.slice(5, 10);
    const matched = this.bands.find((b) => mmdd >= b.startMmDd && mmdd <= b.endMmDd);
    if (!matched) {
      recordStage(state, this.name, state.rateMinor, null, 'Standard shoulder season (1.00x)');
      return;
    }
    const next = Math.round(state.rateMinor * matched.multiplier);
    const pct = Math.round((matched.multiplier - 1) * 100);
    const sign = pct >= 0 ? `+${pct}%` : `${pct}%`;
    recordStage(
      state,
      this.name,
      next,
      `SEASON_${matched.label}_${sign}`,
      `Matched ${matched.label} (${matched.startMmDd}..${matched.endMmDd})`,
    );
  }
}

/**
 * Applies Friday/Saturday weekend surge pricing.
 */
export class DayOfWeekStage implements YieldRuleStage {
  public readonly name = 'DayOfWeekStage';

  public apply(state: YieldStageState): void {
    const day = new Date(`${state.input.stayDate}T00:00:00Z`).getUTCDay();
    if (day === 5 || day === 6) {
      const next = Math.round(state.rateMinor * 1.15);
      recordStage(state, this.name, next, 'WEEKEND_SURGE_+15%', 'Friday/Saturday weekend demand');
      return;
    }
    recordStage(state, this.name, state.rateMinor, null, 'Midweek rate (no weekend surge)');
  }
}

/**
 * Applies compression surges or soft-demand discounts by occupancy ratio band.
 */
export class OccupancyBandStage implements YieldRuleStage {
  public readonly name = 'OccupancyBandStage';

  public apply(state: YieldStageState): void {
    const occ = state.input.occupancyRatio;
    if (occ >= 0.95) {
      const next = Math.round(state.rateMinor * 1.35);
      recordStage(state, this.name, next, 'COMPRESSION_OCC_+35%', `Occupancy ${Math.round(occ * 100)}% >= 95%`);
    } else if (occ >= 0.85) {
      const next = Math.round(state.rateMinor * 1.25);
      recordStage(state, this.name, next, 'HIGH_OCCUPANCY_+25%', `Occupancy ${Math.round(occ * 100)}% >= 85%`);
    } else if (occ >= 0.7) {
      const next = Math.round(state.rateMinor * 1.1);
      recordStage(state, this.name, next, 'MED_OCCUPANCY_+10%', `Occupancy ${Math.round(occ * 100)}% >= 70%`);
    } else if (occ < 0.35) {
      const next = Math.round(state.rateMinor * 0.92);
      recordStage(state, this.name, next, 'LOW_OCCUPANCY_-8%', `Soft demand ${Math.round(occ * 100)}% < 35%`);
    } else {
      recordStage(state, this.name, state.rateMinor, null, `Balanced occupancy ${Math.round(occ * 100)}%`);
    }
  }
}

/**
 * Rewards multi-night extended stays with tiered length-of-stay discounts.
 */
export class LengthOfStayStage implements YieldRuleStage {
  public readonly name = 'LengthOfStayStage';

  public apply(state: YieldStageState): void {
    const los = state.input.lengthOfStay;
    if (los >= 7) {
      const next = Math.round(state.rateMinor * 0.85);
      recordStage(state, this.name, next, 'LOS_7PLUS_-15%', `${los}-night extended stay discount`);
    } else if (los >= 4) {
      const next = Math.round(state.rateMinor * 0.92);
      recordStage(state, this.name, next, 'LOS_4PLUS_-8%', `${los}-night multi-night discount`);
    } else if (los >= 3) {
      const next = Math.round(state.rateMinor * 0.95);
      recordStage(state, this.name, next, 'LOS_3NIGHT_-5%', `${los}-night stay discount`);
    } else {
      recordStage(state, this.name, state.rateMinor, null, `${los}-night standard LOS`);
    }
  }
}

/**
 * Modifies rate based on advance booking lead time (early-bird vs last-minute).
 */
export class BookingWindowStage implements YieldRuleStage {
  public readonly name = 'BookingWindowStage';

  public apply(state: YieldStageState): void {
    if (!state.input.bookingDate) {
      recordStage(state, this.name, state.rateMinor, null, 'No booking lead-time date provided');
      return;
    }
    const leadDays = diffCalendarDays(state.input.bookingDate, state.input.checkInDate);
    if (leadDays >= 21) {
      const next = Math.round(state.rateMinor * 0.9);
      recordStage(state, this.name, next, 'EARLY_BIRD_-10%', `Booked ${leadDays} days in advance`);
    } else if (leadDays <= 1 && state.input.occupancyRatio >= 0.7) {
      const next = Math.round(state.rateMinor * 1.1);
      recordStage(state, this.name, next, 'LAST_MINUTE_SURGE_+10%', `Same/next-day booking under high demand`);
    } else {
      recordStage(state, this.name, state.rateMinor, null, `Standard ${leadDays}-day booking window`);
    }
  }
}

/**
 * Validates promo codes (active, date window, min nights, usage cap, room type)
 * and stacks eligible promo + corporate discounts up to a 50% (5000 BPS) cap.
 */
export class PromoAndCorporateDiscountStage implements YieldRuleStage {
  public readonly name = 'PromoAndCorporateDiscountStage';
  private readonly maxCombinedBps: number;

  constructor(maxCombinedBps = 5000) {
    this.maxCombinedBps = maxCombinedBps;
  }

  public apply(state: YieldStageState): void {
    let promoBps = state.input.promoDiscountBps ?? 0;
    const promo = state.input.promoCode;

    if (promo) {
      const reason = this.validatePromo(promo, state.input);
      if (reason) {
        state.promoRejectedReason = reason;
      } else {
        promoBps = promo.discountBps;
      }
    }

    const corpBps = state.input.corporateDiscountBps ?? 0;
    const combinedBps = Math.min(this.maxCombinedBps, promoBps + corpBps);
    if (combinedBps > 0) {
      const next = Math.round((state.rateMinor * (10000 - combinedBps)) / 10000);
      const label = promo && !state.promoRejectedReason
        ? `PROMO_${promo.code}_-${combinedBps}BPS`
        : `DISCOUNT_-${combinedBps}BPS`;
      recordStage(
        state,
        this.name,
        next,
        label,
        `Applied ${combinedBps} bps combined discount (promo=${promoBps}, corp=${corpBps})`,
      );
      return;
    }

    const details = state.promoRejectedReason
      ? `Promo skipped: ${state.promoRejectedReason}`
      : 'No promo or corporate discount';
    recordStage(state, this.name, state.rateMinor, null, details);
  }

  private validatePromo(promo: PromoCodeRecord, input: YieldPipelineInput): string | null {
    if (!promo.active) {
      return `Promo ${promo.code} is inactive`;
    }
    if (input.stayDate < promo.validFrom || input.stayDate > promo.validTo) {
      return `Promo ${promo.code} outside validity window (${promo.validFrom}..${promo.validTo})`;
    }
    if (input.lengthOfStay < promo.minNights) {
      return `Promo ${promo.code} requires at least ${promo.minNights} nights`;
    }
    if (promo.usedCount >= promo.maxUses) {
      return `Promo ${promo.code} usage limit reached`;
    }
    if (promo.roomTypeCode && promo.roomTypeCode !== input.roomType.code) {
      return `Promo ${promo.code} applies only to ${promo.roomTypeCode}`;
    }
    return null;
  }
}

/**
 * Guarantees discounted rates never breach the room type's operating floor cost.
 */
export class FloorRateClampStage implements YieldRuleStage {
  public readonly name = 'FloorRateClampStage';

  public apply(state: YieldStageState): void {
    const floor = state.input.roomType.floorRateMinor;
    if (state.rateMinor < floor) {
      recordStage(
        state,
        this.name,
        floor,
        'FLOOR_RATE_CLAMP',
        `Clamped ${state.rateMinor} minor up to floor ${floor} minor`,
      );
      return;
    }
    recordStage(state, this.name, state.rateMinor, null, `Above floor rate (${floor} minor)`);
  }
}

/**
 * Composable multi-stage yield rule pipeline for dynamic hotel rate quoting.
 */
export class YieldRulePipeline {
  private readonly stages: YieldRuleStage[];

  constructor(stages?: YieldRuleStage[]) {
    this.stages = stages ?? [
      new SeasonalityStage(),
      new DayOfWeekStage(),
      new OccupancyBandStage(),
      new LengthOfStayStage(),
      new BookingWindowStage(),
      new PromoAndCorporateDiscountStage(),
      new FloorRateClampStage(),
    ];
  }

  public addStage(stage: YieldRuleStage): this {
    this.stages.push(stage);
    return this;
  }

  public quoteNight(input: YieldPipelineInput): {
    stayDate: string;
    baseRateMinor: number;
    appliedModifiers: string[];
    finalRateMinor: number;
    taxMinor: number;
    stageTrace: YieldStageTrace[];
    promoRejectedReason: string | null;
  } {
    const state: YieldStageState = {
      input,
      rateMinor: input.roomType.baseRateMinor,
      modifiers: [],
      traces: [],
      promoRejectedReason: null,
    };

    for (const stage of this.stages) {
      stage.apply(state);
    }

    // Indian hospitality GST slab: <= 7,500 INR (750,000 minor) -> 12%, > 7,500 INR -> 18%.
    const taxRateBps = state.rateMinor > 750_000 ? 1800 : 1200;
    const taxMinor = Math.round((state.rateMinor * taxRateBps) / 10000);

    return {
      stayDate: input.stayDate,
      baseRateMinor: input.roomType.baseRateMinor,
      appliedModifiers: state.modifiers,
      finalRateMinor: state.rateMinor,
      taxMinor,
      stageTrace: state.traces,
      promoRejectedReason: state.promoRejectedReason,
    };
  }

  public quoteStay(params: {
    roomType: RoomTypeRecord;
    checkInDate: string;
    checkOutDate: string;
    bookingDate?: string;
    occupancyRatio: number;
    promoCode?: PromoCodeRecord | null;
    promoDiscountBps?: number;
    corporateDiscountBps?: number;
    corporateAccountId?: string | null;
  }): StayQuoteSummary {
    const nights = enumerateStayNights(params.checkInDate, params.checkOutDate);
    const nightlyQuotes = nights.map((stayDate) =>
      this.quoteNight({
        roomType: params.roomType,
        stayDate,
        checkInDate: params.checkInDate,
        checkOutDate: params.checkOutDate,
        bookingDate: params.bookingDate,
        occupancyRatio: params.occupancyRatio,
        lengthOfStay: nights.length,
        promoCode: params.promoCode,
        promoDiscountBps: params.promoDiscountBps,
        corporateDiscountBps: params.corporateDiscountBps,
        corporateAccountId: params.corporateAccountId,
      }),
    );

    const baseSubtotalMinor = nightlyQuotes.reduce((sum, q) => sum + q.baseRateMinor, 0);
    const finalSubtotalMinor = nightlyQuotes.reduce((sum, q) => sum + q.finalRateMinor, 0);
    const totalTaxMinor = nightlyQuotes.reduce((sum, q) => sum + q.taxMinor, 0);
    const grandTotalMinor = finalSubtotalMinor + totalTaxMinor;
    const totalSavingsMinor = Math.max(0, baseSubtotalMinor - finalSubtotalMinor);
    const anyPromoApplied = Boolean(
      params.promoCode && nightlyQuotes.some((q) => q.promoRejectedReason === null),
    );

    return {
      roomTypeCode: params.roomType.code,
      checkInDate: params.checkInDate,
      checkOutDate: params.checkOutDate,
      nights: nights.length,
      nightlyQuotes: nightlyQuotes.map((q) => ({
        stayDate: q.stayDate,
        baseRateMinor: q.baseRateMinor,
        appliedModifiers: q.appliedModifiers,
        finalRateMinor: q.finalRateMinor,
        taxMinor: q.taxMinor,
        stageTrace: q.stageTrace,
      })),
      baseSubtotalMinor,
      finalSubtotalMinor,
      totalTaxMinor,
      grandTotalMinor,
      totalSavingsMinor,
      appliedPromoCode: anyPromoApplied ? params.promoCode!.code : null,
      appliedCorporateId: params.corporateAccountId ?? null,
    };
  }
}
