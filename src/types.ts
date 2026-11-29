export type HousekeepingState = 'CLEAN' | 'DIRTY' | 'INSPECTED' | 'OUT_OF_ORDER';

export type ReservationStatus = 'CONFIRMED' | 'CHECKED_IN' | 'CHECKED_OUT' | 'CANCELLED';

export type FolioTarget = 'CORPORATE' | 'GUEST';

export type FolioCategory = 'ROOM' | 'TAX' | 'MINIBAR' | 'DINING' | 'LATE_CHECKOUT' | 'PAYMENT';

export type DomainEventType =
  | 'BOOKING_CREATED'
  | 'BOOKING_CANCELLED'
  | 'GUEST_CHECKED_IN'
  | 'GUEST_CHECKED_OUT'
  | 'FOLIO_POSTED'
  | 'ROOM_DIRTY'
  | 'ROOM_INSPECTED'
  | 'GROUP_BLOCK_CREATED'
  | 'GROUP_BLOCK_RELEASED'
  | 'NIGHT_AUDIT_COMPLETED';

export type GroupBlockType = 'CORPORATE' | 'WEDDING' | 'CONFERENCE' | 'TOUR';

export type GroupBlockStatus = 'ACTIVE' | 'CUTOFF_RELEASED' | 'CLOSED' | 'CANCELLED';

export type HousekeepingTaskType =
  | 'CHECKOUT_TURN'
  | 'STAYOVER_REFRESH'
  | 'DEEP_CLEAN'
  | 'INSPECTION'
  | 'MAINTENANCE';

export type HousekeepingTaskStatus = 'PENDING' | 'IN_PROGRESS' | 'CLEAN' | 'INSPECTED' | 'REWORK';

export type HousekeepingPriorityTier = 'URGENT' | 'HIGH' | 'NORMAL' | 'LOW';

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

export interface CorporateAccountRecord {
  id: string;
  name: string;
  discountBps: number;
  creditLimitMinor: number;
  paymentTermsDays: number;
  contactEmail: string;
  active: boolean;
  createdAt: string;
}

export interface PromoCodeRecord {
  code: string;
  description: string;
  discountBps: number;
  validFrom: string;
  validTo: string;
  minNights: number;
  maxUses: number;
  usedCount: number;
  roomTypeCode: string | null;
  active: boolean;
}

export interface GroupBlockRecord {
  id: string;
  blockCode: string;
  name: string;
  blockType: GroupBlockType;
  corporateAccountId: string | null;
  roomTypeCode: string;
  allocatedRooms: number;
  pickedUpRooms: number;
  releasedRooms: number;
  negotiatedRateMinor: number;
  startDate: string;
  endDate: string;
  cutoffDate: string;
  status: GroupBlockStatus;
  createdAt: string;
  releasedAt: string | null;
}

export interface HousekeepingTaskRecord {
  id: string;
  roomId: string;
  taskType: HousekeepingTaskType;
  status: HousekeepingTaskStatus;
  priorityScore: number;
  priorityTier: HousekeepingPriorityTier;
  assignedTo: string | null;
  inspectorId: string | null;
  notes: string;
  dueBy: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface NightAuditRunRecord {
  id: string;
  businessDate: string;
  status: 'COMPLETED' | 'ROLLED_BACK';
  totalOperationalRooms: number;
  occupiedRooms: number;
  occupancyPct: number;
  roomRevenueMinor: number;
  taxRevenueMinor: number;
  incidentalRevenueMinor: number;
  adrMinor: number;
  revparMinor: number;
  postingsCount: number;
  blocksReleasedCount: number;
  noShowsCount: number;
  runBy: string;
  executedAt: string;
  summaryJson: string;
}

export interface NightAuditPostingRecord {
  id: string;
  auditRunId: string;
  businessDate: string;
  reservationId: string;
  roomChargeId: string;
  taxChargeId: string;
  nightlyRateMinor: number;
  taxMinor: number;
  folioTarget: FolioTarget;
  postedAt: string;
}

export interface DomainEventRecord<TPayload = Record<string, unknown>> {
  seq?: number;
  eventId: string;
  eventType: DomainEventType;
  aggregateType: string;
  aggregateId: string;
  correlationId: string;
  actorId: string;
  payload: TPayload;
  occurredAt: string;
}

export interface YieldStageTrace {
  stageName: string;
  beforeRateMinor: number;
  afterRateMinor: number;
  modifierLabel: string | null;
  details: string;
}

export interface StayQuoteSummary {
  roomTypeCode: string;
  checkInDate: string;
  checkOutDate: string;
  nights: number;
  nightlyQuotes: Array<NightlyRateQuote & { stageTrace: YieldStageTrace[] }>;
  baseSubtotalMinor: number;
  finalSubtotalMinor: number;
  totalTaxMinor: number;
  grandTotalMinor: number;
  totalSavingsMinor: number;
  appliedPromoCode: string | null;
  appliedCorporateId: string | null;
}
