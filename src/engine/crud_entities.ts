import { randomUUID } from 'node:crypto';
import type { HousekeepingState, RoomRecord, RoomTypeRecord } from '../types.ts';

export interface CrudRepo {
  roomTypes: Map<string, RoomTypeRecord>;
  rooms: Map<string, RoomRecord>;
}

export type LoyaltyTier = 'STANDARD' | 'SILVER' | 'GOLD' | 'PLATINUM';
export type MealPlan = 'ROOM_ONLY' | 'BREAKFAST' | 'HALF_BOARD' | 'ALL_INCLUSIVE';
export type CancellationPolicy = 'FLEXIBLE' | 'MODERATE' | 'NON_REFUNDABLE';

export interface GuestProfileRecord {
  id: string;
  fullName: string;
  email: string;
  phone: string;
  loyaltyTier: LoyaltyTier;
  vipFlag: boolean;
  nationality: string;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface RatePlanRecord {
  code: string;
  name: string;
  roomTypeCode: string;
  baseRateMinor: number;
  mealPlan: MealPlan;
  cancellationPolicy: CancellationPolicy;
  minStayNights: number;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export class CrudValidationError extends Error {
  readonly statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = 'CrudValidationError';
  }
}

export class CrudNotFoundError extends Error {
  readonly statusCode = 404;
  constructor(message: string) {
    super(message);
    this.name = 'CrudNotFoundError';
  }
}

export class CrudConflictError extends Error {
  readonly statusCode = 409;
  constructor(message: string) {
    super(message);
    this.name = 'CrudConflictError';
  }
}

const VALID_HOUSEKEEPING_STATES: ReadonlySet<string> = new Set([
  'CLEAN',
  'DIRTY',
  'INSPECTED',
  'OUT_OF_ORDER',
]);

const VALID_LOYALTY_TIERS: ReadonlySet<string> = new Set([
  'STANDARD',
  'SILVER',
  'GOLD',
  'PLATINUM',
]);

const VALID_MEAL_PLANS: ReadonlySet<string> = new Set([
  'ROOM_ONLY',
  'BREAKFAST',
  'HALF_BOARD',
  'ALL_INCLUSIVE',
]);

const VALID_CANCELLATION_POLICIES: ReadonlySet<string> = new Set([
  'FLEXIBLE',
  'MODERATE',
  'NON_REFUNDABLE',
]);

function requireNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new CrudValidationError(`${field} must be a non-empty string`);
  }
  return value.trim();
}

function requirePositiveInt(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new CrudValidationError(`${field} must be a positive integer`);
  }
  return value;
}

function requireNonNegativeInt(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new CrudValidationError(`${field} must be a non-negative integer`);
  }
  return value;
}

export class CrudEntityService {
  private readonly repo: CrudRepo;
  private readonly guests = new Map<string, GuestProfileRecord>();
  private readonly ratePlans = new Map<string, RatePlanRecord>();

  constructor(repo: CrudRepo) {
    this.repo = repo;
  }

  // ---------------------------------------------------------------------------
  // Room Types CRUD
  // ---------------------------------------------------------------------------

  listRoomTypes(): RoomTypeRecord[] {
    return Array.from(this.repo.roomTypes.values()).sort((a, b) =>
      a.code.localeCompare(b.code),
    );
  }

  getRoomType(code: string): RoomTypeRecord {
    const normalized = requireNonEmptyString(code, 'code').toUpperCase();
    const found = this.repo.roomTypes.get(normalized);
    if (!found) {
      throw new CrudNotFoundError(`Room type ${normalized} not found`);
    }
    return found;
  }

  createRoomType(input: {
    code: string;
    name: string;
    baseRateMinor: number;
    floorRateMinor: number;
    maxOccupancy: number;
  }): RoomTypeRecord {
    const code = requireNonEmptyString(input.code, 'code').toUpperCase();
    const name = requireNonEmptyString(input.name, 'name');
    const baseRateMinor = requirePositiveInt(input.baseRateMinor, 'baseRateMinor');
    const floorRateMinor = requirePositiveInt(input.floorRateMinor, 'floorRateMinor');
    const maxOccupancy = requirePositiveInt(input.maxOccupancy, 'maxOccupancy');

    if (floorRateMinor > baseRateMinor) {
      throw new CrudValidationError('floorRateMinor cannot exceed baseRateMinor');
    }
    if (this.repo.roomTypes.has(code)) {
      throw new CrudConflictError(`Room type ${code} already exists`);
    }

    const record: RoomTypeRecord = {
      code,
      name,
      baseRateMinor,
      floorRateMinor,
      maxOccupancy,
    };
    this.repo.roomTypes.set(code, record);
    return record;
  }

  updateRoomType(
    code: string,
    patch: Partial<Omit<RoomTypeRecord, 'code'>>,
  ): RoomTypeRecord {
    const existing = this.getRoomType(code);
    const name =
      patch.name !== undefined ? requireNonEmptyString(patch.name, 'name') : existing.name;
    const baseRateMinor =
      patch.baseRateMinor !== undefined
        ? requirePositiveInt(patch.baseRateMinor, 'baseRateMinor')
        : existing.baseRateMinor;
    const floorRateMinor =
      patch.floorRateMinor !== undefined
        ? requirePositiveInt(patch.floorRateMinor, 'floorRateMinor')
        : existing.floorRateMinor;
    const maxOccupancy =
      patch.maxOccupancy !== undefined
        ? requirePositiveInt(patch.maxOccupancy, 'maxOccupancy')
        : existing.maxOccupancy;

    if (floorRateMinor > baseRateMinor) {
      throw new CrudValidationError('floorRateMinor cannot exceed baseRateMinor');
    }

    const updated: RoomTypeRecord = {
      code: existing.code,
      name,
      baseRateMinor,
      floorRateMinor,
      maxOccupancy,
    };
    this.repo.roomTypes.set(existing.code, updated);
    return updated;
  }

  deleteRoomType(code: string): { deleted: true; code: string } {
    const existing = this.getRoomType(code);
    for (const room of this.repo.rooms.values()) {
      if (room.roomTypeCode === existing.code) {
        throw new CrudConflictError(
          `Cannot delete room type ${existing.code}: assigned to room ${room.roomNumber}`,
        );
      }
    }
    this.repo.roomTypes.delete(existing.code);
    return { deleted: true, code: existing.code };
  }

  // ---------------------------------------------------------------------------
  // Rooms CRUD
  // ---------------------------------------------------------------------------

  listRooms(): RoomRecord[] {
    return Array.from(this.repo.rooms.values()).sort((a, b) =>
      a.roomNumber.localeCompare(b.roomNumber),
    );
  }

  getRoom(id: string): RoomRecord {
    const key = requireNonEmptyString(id, 'id');
    const found = this.repo.rooms.get(key);
    if (!found) {
      throw new CrudNotFoundError(`Room ${key} not found`);
    }
    return found;
  }

  createRoom(input: {
    id?: string;
    roomNumber: string;
    roomTypeCode: string;
    floorNumber: number;
    housekeepingState?: HousekeepingState;
  }): RoomRecord {
    const roomNumber = requireNonEmptyString(input.roomNumber, 'roomNumber');
    const roomTypeCode = requireNonEmptyString(input.roomTypeCode, 'roomTypeCode').toUpperCase();
    const floorNumber = requireNonNegativeInt(input.floorNumber, 'floorNumber');
    const housekeepingState = input.housekeepingState ?? 'CLEAN';

    if (!VALID_HOUSEKEEPING_STATES.has(housekeepingState)) {
      throw new CrudValidationError(`Invalid housekeepingState: ${housekeepingState}`);
    }
    if (!this.repo.roomTypes.has(roomTypeCode)) {
      throw new CrudValidationError(`Unknown roomTypeCode: ${roomTypeCode}`);
    }
    for (const r of this.repo.rooms.values()) {
      if (r.roomNumber === roomNumber) {
        throw new CrudConflictError(`Room number ${roomNumber} already exists`);
      }
    }

    const id = input.id?.trim() || `rm_${randomUUID().slice(0, 8)}`;
    if (this.repo.rooms.has(id)) {
      throw new CrudConflictError(`Room id ${id} already exists`);
    }

    const record: RoomRecord = {
      id,
      roomNumber,
      roomTypeCode,
      floorNumber,
      housekeepingState,
    };
    this.repo.rooms.set(id, record);
    return record;
  }

  updateRoom(
    id: string,
    patch: Partial<Omit<RoomRecord, 'id'>>,
  ): RoomRecord {
    const existing = this.getRoom(id);
    const roomNumber =
      patch.roomNumber !== undefined
        ? requireNonEmptyString(patch.roomNumber, 'roomNumber')
        : existing.roomNumber;
    const roomTypeCode =
      patch.roomTypeCode !== undefined
        ? requireNonEmptyString(patch.roomTypeCode, 'roomTypeCode').toUpperCase()
        : existing.roomTypeCode;
    const floorNumber =
      patch.floorNumber !== undefined
        ? requireNonNegativeInt(patch.floorNumber, 'floorNumber')
        : existing.floorNumber;
    const housekeepingState =
      patch.housekeepingState !== undefined
        ? patch.housekeepingState
        : existing.housekeepingState;

    if (!VALID_HOUSEKEEPING_STATES.has(housekeepingState)) {
      throw new CrudValidationError(`Invalid housekeepingState: ${housekeepingState}`);
    }
    if (!this.repo.roomTypes.has(roomTypeCode)) {
      throw new CrudValidationError(`Unknown roomTypeCode: ${roomTypeCode}`);
    }
    for (const r of this.repo.rooms.values()) {
      if (r.id !== existing.id && r.roomNumber === roomNumber) {
        throw new CrudConflictError(`Room number ${roomNumber} already exists`);
      }
    }

    const updated: RoomRecord = {
      id: existing.id,
      roomNumber,
      roomTypeCode,
      floorNumber,
      housekeepingState,
    };
    this.repo.rooms.set(existing.id, updated);
    return updated;
  }

  deleteRoom(id: string): { deleted: true; id: string } {
    const existing = this.getRoom(id);
    this.repo.rooms.delete(existing.id);
    return { deleted: true, id: existing.id };
  }

  // ---------------------------------------------------------------------------
  // Guest Profiles CRUD
  // ---------------------------------------------------------------------------

  listGuests(search?: string): GuestProfileRecord[] {
    const q = search?.trim().toLowerCase() ?? '';
    const all = Array.from(this.guests.values());
    const filtered = q
      ? all.filter(
          (g) =>
            g.fullName.toLowerCase().includes(q) ||
            g.email.toLowerCase().includes(q) ||
            g.loyaltyTier.toLowerCase().includes(q),
        )
      : all;
    return filtered.sort((a, b) => a.fullName.localeCompare(b.fullName));
  }

  getGuest(id: string): GuestProfileRecord {
    const key = requireNonEmptyString(id, 'id');
    const found = this.guests.get(key);
    if (!found) {
      throw new CrudNotFoundError(`Guest profile ${key} not found`);
    }
    return found;
  }

  createGuest(input: {
    id?: string;
    fullName: string;
    email: string;
    phone?: string;
    loyaltyTier?: LoyaltyTier;
    vipFlag?: boolean;
    nationality?: string;
    notes?: string;
  }): GuestProfileRecord {
    const fullName = requireNonEmptyString(input.fullName, 'fullName');
    const email = requireNonEmptyString(input.email, 'email').toLowerCase();
    const loyaltyTier = input.loyaltyTier ?? 'STANDARD';

    if (!VALID_LOYALTY_TIERS.has(loyaltyTier)) {
      throw new CrudValidationError(`Invalid loyaltyTier: ${loyaltyTier}`);
    }
    for (const g of this.guests.values()) {
      if (g.email === email) {
        throw new CrudConflictError(`Guest email ${email} already exists`);
      }
    }

    const now = new Date().toISOString();
    const id = input.id?.trim() || `gst_${randomUUID().slice(0, 8)}`;
    const record: GuestProfileRecord = {
      id,
      fullName,
      email,
      phone: input.phone?.trim() ?? '',
      loyaltyTier,
      vipFlag: Boolean(input.vipFlag),
      nationality: input.nationality?.trim() ?? '',
      notes: input.notes?.trim() ?? '',
      createdAt: now,
      updatedAt: now,
    };
    this.guests.set(id, record);
    return record;
  }

  updateGuest(
    id: string,
    patch: Partial<Omit<GuestProfileRecord, 'id' | 'createdAt' | 'updatedAt'>>,
  ): GuestProfileRecord {
    const existing = this.getGuest(id);
    const fullName =
      patch.fullName !== undefined
        ? requireNonEmptyString(patch.fullName, 'fullName')
        : existing.fullName;
    const email =
      patch.email !== undefined
        ? requireNonEmptyString(patch.email, 'email').toLowerCase()
        : existing.email;
    const loyaltyTier =
      patch.loyaltyTier !== undefined ? patch.loyaltyTier : existing.loyaltyTier;

    if (!VALID_LOYALTY_TIERS.has(loyaltyTier)) {
      throw new CrudValidationError(`Invalid loyaltyTier: ${loyaltyTier}`);
    }
    for (const g of this.guests.values()) {
      if (g.id !== existing.id && g.email === email) {
        throw new CrudConflictError(`Guest email ${email} already exists`);
      }
    }

    const updated: GuestProfileRecord = {
      ...existing,
      fullName,
      email,
      phone: patch.phone !== undefined ? patch.phone.trim() : existing.phone,
      loyaltyTier,
      vipFlag: patch.vipFlag !== undefined ? Boolean(patch.vipFlag) : existing.vipFlag,
      nationality:
        patch.nationality !== undefined ? patch.nationality.trim() : existing.nationality,
      notes: patch.notes !== undefined ? patch.notes.trim() : existing.notes,
      updatedAt: new Date().toISOString(),
    };
    this.guests.set(existing.id, updated);
    return updated;
  }

  deleteGuest(id: string): { deleted: true; id: string } {
    const existing = this.getGuest(id);
    this.guests.delete(existing.id);
    return { deleted: true, id: existing.id };
  }

  // ---------------------------------------------------------------------------
  // Rate Plans CRUD
  // ---------------------------------------------------------------------------

  listRatePlans(): RatePlanRecord[] {
    return Array.from(this.ratePlans.values()).sort((a, b) =>
      a.code.localeCompare(b.code),
    );
  }

  getRatePlan(code: string): RatePlanRecord {
    const normalized = requireNonEmptyString(code, 'code').toUpperCase();
    const found = this.ratePlans.get(normalized);
    if (!found) {
      throw new CrudNotFoundError(`Rate plan ${normalized} not found`);
    }
    return found;
  }

  createRatePlan(input: {
    code: string;
    name: string;
    roomTypeCode: string;
    baseRateMinor: number;
    mealPlan?: MealPlan;
    cancellationPolicy?: CancellationPolicy;
    minStayNights?: number;
    active?: boolean;
  }): RatePlanRecord {
    const code = requireNonEmptyString(input.code, 'code').toUpperCase();
    const name = requireNonEmptyString(input.name, 'name');
    const roomTypeCode = requireNonEmptyString(input.roomTypeCode, 'roomTypeCode').toUpperCase();
    const baseRateMinor = requirePositiveInt(input.baseRateMinor, 'baseRateMinor');
    const mealPlan = input.mealPlan ?? 'ROOM_ONLY';
    const cancellationPolicy = input.cancellationPolicy ?? 'FLEXIBLE';
    const minStayNights =
      input.minStayNights !== undefined
        ? requirePositiveInt(input.minStayNights, 'minStayNights')
        : 1;

    if (!this.repo.roomTypes.has(roomTypeCode)) {
      throw new CrudValidationError(`Unknown roomTypeCode: ${roomTypeCode}`);
    }
    if (!VALID_MEAL_PLANS.has(mealPlan)) {
      throw new CrudValidationError(`Invalid mealPlan: ${mealPlan}`);
    }
    if (!VALID_CANCELLATION_POLICIES.has(cancellationPolicy)) {
      throw new CrudValidationError(`Invalid cancellationPolicy: ${cancellationPolicy}`);
    }
    if (this.ratePlans.has(code)) {
      throw new CrudConflictError(`Rate plan ${code} already exists`);
    }

    const now = new Date().toISOString();
    const record: RatePlanRecord = {
      code,
      name,
      roomTypeCode,
      baseRateMinor,
      mealPlan,
      cancellationPolicy,
      minStayNights,
      active: input.active ?? true,
      createdAt: now,
      updatedAt: now,
    };
    this.ratePlans.set(code, record);
    return record;
  }

  updateRatePlan(
    code: string,
    patch: Partial<Omit<RatePlanRecord, 'code' | 'createdAt' | 'updatedAt'>>,
  ): RatePlanRecord {
    const existing = this.getRatePlan(code);
    const name =
      patch.name !== undefined ? requireNonEmptyString(patch.name, 'name') : existing.name;
    const roomTypeCode =
      patch.roomTypeCode !== undefined
        ? requireNonEmptyString(patch.roomTypeCode, 'roomTypeCode').toUpperCase()
        : existing.roomTypeCode;
    const baseRateMinor =
      patch.baseRateMinor !== undefined
        ? requirePositiveInt(patch.baseRateMinor, 'baseRateMinor')
        : existing.baseRateMinor;
    const mealPlan = patch.mealPlan ?? existing.mealPlan;
    const cancellationPolicy = patch.cancellationPolicy ?? existing.cancellationPolicy;
    const minStayNights =
      patch.minStayNights !== undefined
        ? requirePositiveInt(patch.minStayNights, 'minStayNights')
        : existing.minStayNights;

    if (!this.repo.roomTypes.has(roomTypeCode)) {
      throw new CrudValidationError(`Unknown roomTypeCode: ${roomTypeCode}`);
    }
    if (!VALID_MEAL_PLANS.has(mealPlan)) {
      throw new CrudValidationError(`Invalid mealPlan: ${mealPlan}`);
    }
    if (!VALID_CANCELLATION_POLICIES.has(cancellationPolicy)) {
      throw new CrudValidationError(`Invalid cancellationPolicy: ${cancellationPolicy}`);
    }

    const updated: RatePlanRecord = {
      ...existing,
      name,
      roomTypeCode,
      baseRateMinor,
      mealPlan,
      cancellationPolicy,
      minStayNights,
      active: patch.active !== undefined ? Boolean(patch.active) : existing.active,
      updatedAt: new Date().toISOString(),
    };
    this.ratePlans.set(existing.code, updated);
    return updated;
  }

  deleteRatePlan(code: string): { deleted: true; code: string } {
    const existing = this.getRatePlan(code);
    this.ratePlans.delete(existing.code);
    return { deleted: true, code: existing.code };
  }
}
