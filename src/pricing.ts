import type { NightlyRateQuote, RoomTypeRecord, YieldRuleContext } from './types.ts';

/**
 * Computes nightly room rates with dynamic yield multipliers (weekend demand,
 * occupancy surge tiers), stacked discounts, and hard floor-rate protection so
 * overlapping promos never push revenue below operating cost.
 */
export function quoteNightlyRate(roomType: RoomTypeRecord, ctx: YieldRuleContext): NightlyRateQuote {
  let rate = roomType.baseRateMinor;
  const modifiers: string[] = [];

  const dayOfWeek = new Date(`${ctx.stayDate}T00:00:00Z`).getUTCDay();
  // Friday (5) and Saturday (6) carry a standard +15% weekend yield surge.
  if (dayOfWeek === 5 || dayOfWeek === 6) {
    rate = Math.round(rate * 1.15);
    modifiers.push('WEEKEND_SURGE_+15%');
  }

  if (ctx.occupancyRatio >= 0.85) {
    rate = Math.round(rate * 1.25);
    modifiers.push('HIGH_OCCUPANCY_+25%');
  } else if (ctx.occupancyRatio >= 0.7) {
    rate = Math.round(rate * 1.1);
    modifiers.push('MED_OCCUPANCY_+10%');
  }

  const promoBps = ctx.promoDiscountBps ?? 0;
  const corpBps = ctx.corporateDiscountBps ?? 0;
  const combinedDiscountBps = Math.min(5000, promoBps + corpBps);
  if (combinedDiscountBps > 0) {
    rate = Math.round((rate * (10000 - combinedDiscountBps)) / 10000);
    modifiers.push(`DISCOUNT_-${combinedDiscountBps}BPS`);
  }

  if (rate < roomType.floorRateMinor) {
    rate = roomType.floorRateMinor;
    modifiers.push('FLOOR_RATE_CLAMP');
  }

  // Indian hospitality GST slab: <= 7500 INR (750000 minor) -> 12%, > 7500 INR -> 18%.
  const taxRateBps = rate > 750_000 ? 1800 : 1200;
  const taxMinor = Math.round((rate * taxRateBps) / 10000);

  return {
    stayDate: ctx.stayDate,
    baseRateMinor: roomType.baseRateMinor,
    appliedModifiers: modifiers,
    finalRateMinor: rate,
    taxMinor,
  };
}

