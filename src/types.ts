export type HousekeepingState = 'CLEAN' | 'DIRTY' | 'INSPECTED' | 'OUT_OF_ORDER';

export type ReservationStatus = 'CONFIRMED' | 'CHECKED_IN' | 'CHECKED_OUT' | 'CANCELLED';

export type FolioTarget = 'CORPORATE' | 'GUEST';

export type FolioCategory = 'ROOM' | 'TAX' | 'MINIBAR' | 'DINING' | 'LATE_CHECKOUT' | 'PAYMENT';

export interface RoomTypeRecord {
  code: string;
  name: string;
  baseRateMinor: number;
  floorRateMinor: number;
  maxOccupancy: number;
}

export interface RoomRecord {
  id: string;
  roomNumber: string;
  roomTypeCode: string;
  floorNumber: number;
  housekeepingState: HousekeepingState;
}

export interface ReservationRecord {
  id: string;
  confirmationCode: string;
  guestName: string;
  corporateAccountId: string | null;
  roomTypeCode: string;
  checkInDate: string;
  checkOutDate: string;
  status: ReservationStatus;
  otaChannel: string;
  createdAt: string;
}

export interface RoomAssignmentSegment {
  id: string;
  reservationId: string;
  roomId: string;
  startDate: string;
  endDate: string;
}

export interface FolioChargeRecord {
  id: string;
  reservationId: string;
  folioTarget: FolioTarget;
  category: FolioCategory;
  description: string;
  amountMinor: number;
  postedAt: string;
  postedBy: string;
}

export interface YieldRuleContext {
  stayDate: string;
  occupancyRatio: number; // 0.0 to 1.0
  promoDiscountBps?: number;
  corporateDiscountBps?: number;
}

export interface NightlyRateQuote {
  stayDate: string;
  baseRateMinor: number;
  appliedModifiers: string[];
  finalRateMinor: number;
  taxMinor: number;
}

export interface OtaWebhookPayload {
  eventId: string;
  channel: string;
  externalBookingRef: string;
  guestName: string;
  roomTypeCode: string;
  checkInDate: string;
  checkOutDate: string;
}

