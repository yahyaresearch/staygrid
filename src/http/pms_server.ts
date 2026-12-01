import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { AvailabilityEngine, OverbookingError } from '../availability.ts';
import { PmsEventBus } from '../engine/events/event_bus.ts';
import { GroupBlockEngine } from '../engine/operations/group_blocks.ts';
import { HousekeepingEngine } from '../engine/operations/housekeeping.ts';
import { NightAuditProcessor } from '../engine/operations/night_audit.ts';
import { YieldRulePipeline } from '../engine/pricing_pipeline/rule_pipeline.ts';
import { FolioAndChannelService } from '../folio.ts';
import { StayGridStorage } from '../storage.ts';
import { CrudEntityService } from '../engine/crud_entities.ts';
import { LeadsPipelineEngine } from '../engine/crm/leads_pipeline.ts';
import { ProposalsBillingEngine } from '../engine/crm/proposals_billing.ts';
import { TicketsTasksEngine } from '../engine/crm/tickets_tasks.ts';
import { handleCrudRoute } from './crud_routes.ts';
import { handleCrmRoute, type CrmContext } from './crm_routes.ts';
import type {
  DomainEventType,
  FolioCategory,
  FolioTarget,
  GroupBlockType,
  HousekeepingTaskStatus,
  HousekeepingTaskType,
  OtaWebhookPayload,
  ReservationStatus,
} from '../types.ts';
import { ExtendedPmsRepository } from './extended_repo.ts';
import { seedDemoHotel } from './seed_demo.ts';

export interface PmsRuntimeContext {
  storage: StayGridStorage;
  eventBus: PmsEventBus;
  availability: AvailabilityEngine;
  folioService: FolioAndChannelService;
  pricingPipeline: YieldRulePipeline;
  housekeeping: HousekeepingEngine;
  groupBlocks: GroupBlockEngine;
  nightAudit: NightAuditProcessor;
  repo: ExtendedPmsRepository;
  crud: CrudEntityService;
  crm: CrmContext;
  businessDate: string;
}

export interface CreatePmsContextOptions {
  dbPath?: string;
  businessDate?: string;
  seedDemo?: boolean;
}

export function createPmsContext(options: CreatePmsContextOptions = {}): PmsRuntimeContext {
  const rootDir = resolve(import.meta.dirname, '..', '..');
  const storage = new StayGridStorage(options.dbPath ?? ':memory:');
  storage.runMigration(join(rootDir, 'migrations', '001_init.sql'));
  storage.runMigration(join(rootDir, 'migrations', '002_night_audit_groups.sql'));
  storage.runMigration(join(rootDir, 'migrations', '003_crud_amenities.sql'));
  storage.runMigration(join(rootDir, 'migrations', '004_crm_erp.sql'));

  const eventBus = new PmsEventBus(storage.getDatabase());
  const availability = new AvailabilityEngine(storage, eventBus);
  const folioService = new FolioAndChannelService(storage, availability, eventBus);
  const pricingPipeline = new YieldRulePipeline();
  const housekeeping = new HousekeepingEngine(storage, eventBus);
  housekeeping.attachToEventBus();

  const groupBlocks = new GroupBlockEngine(storage, availability, eventBus);
  const nightAudit = new NightAuditProcessor(storage, folioService, pricingPipeline, groupBlocks, eventBus);
  const repo = new ExtendedPmsRepository(storage);
  const businessDate = options.businessDate ?? '2026-12-10';

  if (options.seedDemo !== false) {
    seedDemoHotel({ storage, repo, availability, folioService, housekeeping, groupBlocks }, businessDate);
  }

  const crudRepo = { roomTypes: new Map(), rooms: new Map() };
  for (const rt of storage.listRoomTypes()) {
    crudRepo.roomTypes.set(rt.code, { ...rt });
  }
  for (const rm of storage.listAllRooms()) {
    crudRepo.rooms.set(rm.id, { ...rm });
  }
  const crud = new CrudEntityService(crudRepo);
  if (options.seedDemo !== false && crud.listRoomTypes().length > 0) {
    const firstType = crud.listRoomTypes()[0]!;
    crud.createGuest({
      id: 'gst_demo_1',
      fullName: 'Elena Vance',
      email: 'elena.vance@example.com',
      phone: '+1-555-0142',
      loyaltyTier: 'PLATINUM',
      vipFlag: true,
      nationality: 'US',
      notes: 'Prefers high floor away from elevator',
    });
    crud.createRatePlan({
      code: 'BAR_FLEX',
      name: 'Best Available Flexible',
      roomTypeCode: firstType.code,
      baseRateMinor: firstType.baseRateMinor,
      mealPlan: 'BREAKFAST',
      cancellationPolicy: 'FLEXIBLE',
      minStayNights: 1,
    });
  }

  const leads = new LeadsPipelineEngine(storage.getDatabase());
  const proposals = new ProposalsBillingEngine(storage.getDatabase(), storage, availability, leads);
  const ticketsTasks = new TicketsTasksEngine(storage.getDatabase());
  const crm: CrmContext = { leads, proposals, ticketsTasks };

  if (options.seedDemo !== false) {
    const corpLead = leads.createLead({
      companyName: 'Apex Cloud Summit',
      contactName: 'Marcus Sterling',
      contactEmail: 'm.sterling@apexcloud.io',
      contactPhone: '+1-555-0199',
      leadType: 'CONFERENCE',
      stage: 'PROPOSAL_SENT',
      estimatedValueMinor: 485000,
      expectedCheckIn: '2026-12-18',
      expectedCheckOut: '2026-12-21',
      roomNights: 18,
      guestCount: 24,
      priority: 'HIGH',
      notes: 'Needs AV setup in Grand Ballroom + 6 executive suites.',
    });
    leads.createLead({
      companyName: 'Vance-Keller Wedding',
      contactName: 'Clara Vance',
      contactEmail: 'clara.vance@example.com',
      leadType: 'WEDDING',
      stage: 'QUALIFIED',
      estimatedValueMinor: 720000,
      expectedCheckIn: '2026-12-26',
      expectedCheckOut: '2026-12-28',
      roomNights: 25,
      guestCount: 80,
      priority: 'URGENT',
    });
    proposals.createProposal({
      leadId: corpLead.id,
      title: 'Apex Cloud Leadership Retreat',
      clientName: 'Marcus Sterling',
      clientEmail: 'm.sterling@apexcloud.io',
      eventType: 'CONFERENCE',
      checkIn: '2026-12-18',
      checkOut: '2026-12-21',
      roomTypeCode: 'STE',
      roomsRequested: 6,
      attendees: 24,
      items: [
        { itemType: 'ROOM', description: 'Executive Suite Block (3 nights)', quantity: 6, unitPriceMinor: 45000, taxRateBps: 1000 },
        { itemType: 'VENUE', description: 'Grand Ballroom Full-Day Rental', quantity: 2, unitPriceMinor: 85000, taxRateBps: 1000 },
        { itemType: 'CATERING', description: 'Executive Lunch & Coffee Service', quantity: 24, unitPriceMinor: 6500, taxRateBps: 800 },
      ],
    });
    ticketsTasks.createTicket({
      guestName: 'Elena Vance',
      roomNumber: '301',
      category: 'VIP_REQUEST',
      priority: 'HIGH',
      subject: 'Late checkout & airport limo',
      description: 'Guest requested 2:00 PM late checkout and sedan to SFO.',
      assignedTo: 'Concierge Desk',
    });
    ticketsTasks.createTask({
      title: 'Prepare welcome amenity for Room 301',
      department: 'CONCIERGE',
      priority: 'HIGH',
      assignedTo: 'Sofia Chen',
    });
  }

  return { storage, eventBus, availability, folioService, pricingPipeline, housekeeping, groupBlocks, nightAudit, repo, crud, crm, businessDate };
}

class HttpError extends Error {
  public readonly statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > 1_048_576) {
      throw new HttpError(413, 'Request body exceeds 1 MB limit');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'Invalid JSON request payload');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, 'JSON body must be an object');
  }
  return parsed as Record<string, unknown>;
}

function sendJson(res: ServerResponse, statusCode: number, data: unknown): void {
  res.writeHead(statusCode, { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

function requireString(body: Record<string, unknown>, field: string): string {
  const val = body[field];
  if (typeof val !== 'string' || val.trim().length === 0) {
    throw new HttpError(400, `Missing or invalid string field '${field}'`);
  }
  return val.trim();
}

function optionalString(body: Record<string, unknown>, field: string, fallback: string): string;
function optionalString(body: Record<string, unknown>, field: string, fallback: null): string | null;
function optionalString(body: Record<string, unknown>, field: string, fallback: string | null): string | null {
  const val = body[field];
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : fallback;
}

function serveStaticFile(res: ServerResponse, frontendDir: string, pathname: string): boolean {
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const safePath = normalize(join(frontendDir, relative));
  if (!safePath.startsWith(resolve(frontendDir))) {
    throw new HttpError(403, 'Forbidden path');
  }
  if (!existsSync(safePath) || !statSync(safePath).isFile()) {
    return false;
  }
  const ext = extname(safePath).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
  res.end(readFileSync(safePath));
  return true;
}

export function createPmsServer(ctx: PmsRuntimeContext, options: { frontendDir?: string } = {}): Server {
  const frontendDir = options.frontendDir ?? resolve(import.meta.dirname, '..', '..', 'frontend');

  return createServer(async (req, res) => {
    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, CORS_HEADERS);
        res.end();
        return;
      }
      const method = req.method ?? 'GET';
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (method === 'GET' && !url.pathname.startsWith('/api/')) {
        if (!serveStaticFile(res, frontendDir, url.pathname)) {
          sendJson(res, 404, { error: `Static asset not found: ${url.pathname}` });
        }
        return;
      }
      await handleApiRoute(ctx, req, res, method, url.pathname, url);
    } catch (err) {
      if (err instanceof HttpError) {
        sendJson(res, err.statusCode, { error: err.message });
      } else if (err instanceof OverbookingError) {
        sendJson(res, 409, { error: err.message, code: 'OVERBOOKING_CONFLICT' });
      } else {
        const message = err instanceof Error ? err.message : 'Internal server error';
        sendJson(res, message.startsWith('Unknown ') ? 404 : 422, { error: message });
      }
    }
  });
}

async function handleApiRoute(
  ctx: PmsRuntimeContext,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
  url: URL,
): Promise<void> {
  if (await handleCrudRoute(req, res, pathname, method, url, ctx.crud, readJsonBody, sendJson)) {
    return;
  }
  if (await handleCrmRoute(req, res, pathname, method, url, ctx.crm, readJsonBody, sendJson)) {
    return;
  }

  if (method === 'GET' && pathname === '/api/health') {
    sendJson(res, 200, {
      status: 'ok',
      service: 'staygrid-pms',
      businessDate: ctx.businessDate,
      roomsCount: ctx.storage.listAllRooms().length,
      eventBus: ctx.eventBus.getStats(),
      timestamp: new Date().toISOString(),
    });
    return;
  }

  if (method === 'GET' && pathname === '/api/dashboard') {
    const businessDate = url.searchParams.get('businessDate') ?? ctx.businessDate;
    const reservations = ctx.storage.listReservations();
    const runs = ctx.nightAudit.listRuns(5);
    sendJson(res, 200, {
      businessDate,
      occupancy: ctx.repo.getOccupancyForDate(businessDate),
      roomTypes: ctx.storage.listRoomTypes(),
      housekeepingStates: ctx.housekeeping.getRoomStateCounts(),
      pendingHousekeepingCount: ctx.housekeeping.listQueue().length,
      reservationCounts: {
        confirmed: reservations.filter((r) => r.status === 'CONFIRMED').length,
        checkedIn: reservations.filter((r) => r.status === 'CHECKED_IN').length,
        checkedOut: reservations.filter((r) => r.status === 'CHECKED_OUT').length,
        cancelled: reservations.filter((r) => r.status === 'CANCELLED').length,
      },
      latestNightAudit: runs[0] ?? null,
      activeBlocksCount: ctx.groupBlocks.listBlocks('ACTIVE').length,
      recentEvents: ctx.eventBus.listEvents({ limit: 25 }),
    });
    return;
  }

  if (method === 'GET' && pathname === '/api/rooms') {
    sendJson(res, 200, { roomTypes: ctx.storage.listRoomTypes(), rooms: ctx.storage.listAllRooms() });
    return;
  }

  if (method === 'GET' && pathname === '/api/tape-chart') {
    const startDate = url.searchParams.get('startDate') ?? ctx.businessDate;
    const daysRaw = Number(url.searchParams.get('days') ?? '10');
    sendJson(res, 200, ctx.repo.getTapeChartData(startDate, Number.isFinite(daysRaw) ? daysRaw : 10));
    return;
  }

  if (method === 'GET' && pathname === '/api/reservations') {
    const statusParam = url.searchParams.get('status') as ReservationStatus | null;
    sendJson(res, 200, { reservations: ctx.repo.listReservationDetails(ctx.folioService, statusParam ?? undefined) });
    return;
  }

  const resDetailMatch = pathname.match(/^\/api\/reservations\/([^/]+)$/);
  if (method === 'GET' && resDetailMatch) {
    const detail = ctx.repo.getReservationDetail(resDetailMatch[1], ctx.folioService);
    if (!detail) {
      throw new HttpError(404, `Reservation ${resDetailMatch[1]} not found`);
    }
    sendJson(res, 200, detail);
    return;
  }

  if (method === 'POST' && pathname === '/api/reservations') {
    const body = await readJsonBody(req);
    const booked = ctx.availability.bookReservation({
      guestName: requireString(body, 'guestName'),
      corporateAccountId: optionalString(body, 'corporateAccountId', null),
      roomTypeCode: requireString(body, 'roomTypeCode'),
      checkInDate: requireString(body, 'checkInDate'),
      checkOutDate: requireString(body, 'checkOutDate'),
      otaChannel: optionalString(body, 'otaChannel', 'DIRECT'),
      allowSplitStay: Boolean(body.allowSplitStay),
      actorId: optionalString(body, 'actorId', 'frontdesk-ui'),
    });
    const promoCode = optionalString(body, 'promoCode', null);
    if (promoCode) {
      const promo = ctx.repo.getPromoCode(promoCode);
      if (promo && promo.active && promo.usedCount < promo.maxUses) {
        ctx.repo.incrementPromoUsage(promo.code);
      }
    }
    sendJson(res, 201, ctx.repo.getReservationDetail(booked.reservation.id, ctx.folioService));
    return;
  }

  const resActionMatch = pathname.match(/^\/api\/reservations\/([^/]+)\/(check-in|check-out|cancel)$/);
  if (method === 'POST' && resActionMatch) {
    const [, resId, action] = resActionMatch;
    const actorId = optionalString(await readJsonBody(req), 'actorId', 'frontdesk-ui');
    if (action === 'check-in') ctx.availability.checkIn(resId, actorId);
    else if (action === 'check-out') ctx.availability.checkOut(resId, actorId);
    else ctx.availability.cancelReservation(resId, actorId);
    sendJson(res, 200, ctx.repo.getReservationDetail(resId, ctx.folioService));
    return;
  }

  if (method === 'POST' && pathname === '/api/pricing/quote') {
    const body = await readJsonBody(req);
    const roomTypeCode = requireString(body, 'roomTypeCode');
    const checkInDate = requireString(body, 'checkInDate');
    const checkOutDate = requireString(body, 'checkOutDate');
    const roomType = ctx.storage.getRoomType(roomTypeCode);
    if (!roomType) {
      throw new HttpError(404, `Unknown room type ${roomTypeCode}`);
    }
    const occupancyRatio =
      typeof body.occupancyRatio === 'number'
        ? Math.max(0, Math.min(1, body.occupancyRatio))
        : ctx.repo.getOccupancyForDate(checkInDate).ratio;
    const promoCodeStr = optionalString(body, 'promoCode', null)?.toUpperCase() ?? null;
    const promo = promoCodeStr ? ctx.repo.getPromoCode(promoCodeStr) : null;
    const corporateId = optionalString(body, 'corporateAccountId', null);
    const corporate = corporateId ? ctx.repo.getCorporateAccount(corporateId) : null;

    const quote = ctx.pricingPipeline.quoteStay({
      roomType,
      checkInDate,
      checkOutDate,
      bookingDate: optionalString(body, 'bookingDate', ctx.businessDate),
      occupancyRatio,
      promoCode: promo,
      promoDiscountBps: typeof body.promoDiscountBps === 'number' ? body.promoDiscountBps : undefined,
      corporateDiscountBps: typeof body.corporateDiscountBps === 'number' ? body.corporateDiscountBps : corporate?.discountBps,
      corporateAccountId: corporateId,
    });
    sendJson(res, 200, { ...quote, occupancyRatio, promoFound: promoCodeStr ? Boolean(promo) : null });
    return;
  }

  const folioMatch = pathname.match(/^\/api\/folios\/([^/]+)$/);
  if (folioMatch && method === 'GET') {
    const detail = ctx.repo.getReservationDetail(folioMatch[1], ctx.folioService);
    if (!detail) {
      throw new HttpError(404, `Reservation ${folioMatch[1]} not found`);
    }
    sendJson(res, 200, {
      reservationId: folioMatch[1],
      confirmationCode: detail.reservation.confirmationCode,
      guestName: detail.reservation.guestName,
      corporateAccountId: detail.reservation.corporateAccountId,
      corporateName: detail.corporateName,
      summary: detail.folioSummary,
      corporateCharges: detail.charges.filter((c) => c.folioTarget === 'CORPORATE'),
      guestCharges: detail.charges.filter((c) => c.folioTarget === 'GUEST'),
      charges: detail.charges,
    });
    return;
  }

  if (folioMatch && method === 'POST') {
    const body = await readJsonBody(req);
    if (typeof body.amountMinor !== 'number' || !Number.isFinite(body.amountMinor)) {
      throw new HttpError(400, "Field 'amountMinor' must be a finite number");
    }
    const target = ctx.folioService.postCharge({
      reservationId: folioMatch[1],
      category: requireString(body, 'category') as FolioCategory,
      description: requireString(body, 'description'),
      amountMinor: Math.round(body.amountMinor),
      postedAtIso: optionalString(body, 'postedAtIso', new Date().toISOString()),
      actorId: optionalString(body, 'actorId', 'frontdesk-ui'),
      explicitTarget: body.explicitTarget === 'CORPORATE' || body.explicitTarget === 'GUEST' ? (body.explicitTarget as FolioTarget) : undefined,
    });
    sendJson(res, 201, {
      postedTarget: target,
      summary: ctx.folioService.getFolioSummary(folioMatch[1]),
      charges: ctx.storage.listFolioCharges(folioMatch[1]),
    });
    return;
  }

  if (method === 'POST' && pathname === '/api/night-audit/run') {
    const body = await readJsonBody(req);
    const result = ctx.nightAudit.runNightAudit({
      businessDate: optionalString(body, 'businessDate', ctx.businessDate),
      actorId: optionalString(body, 'actorId', 'night-auditor'),
    });
    sendJson(res, 200, result);
    return;
  }

  if (method === 'GET' && pathname === '/api/night-audit/runs') {
    sendJson(res, 200, { runs: ctx.nightAudit.listRuns(30) });
    return;
  }

  if (method === 'GET' && pathname === '/api/housekeeping') {
    const statusParam = url.searchParams.get('status') as HousekeepingTaskStatus | null;
    sendJson(res, 200, {
      queue: ctx.housekeeping.listQueue({
        status: statusParam ?? undefined,
        includeCompleted: url.searchParams.get('includeCompleted') === 'true',
      }),
      roomStates: ctx.housekeeping.getRoomStateCounts(),
    });
    return;
  }

  if (method === 'POST' && pathname === '/api/housekeeping') {
    const body = await readJsonBody(req);
    const actorId = optionalString(body, 'actorId', 'hk-supervisor');
    const action = optionalString(body, 'action', null);
    const taskId = optionalString(body, 'taskId', null);

    if (action === 'out_of_order') {
      const roomId = requireString(body, 'roomId');
      ctx.housekeeping.setRoomOutOfOrder(roomId, optionalString(body, 'reason', 'Scheduled maintenance'), actorId);
      sendJson(res, 200, { ok: true, room: ctx.storage.getRoom(roomId) });
      return;
    }
    if (action === 'return_to_service') {
      const roomId = requireString(body, 'roomId');
      sendJson(res, 200, { task: ctx.housekeeping.returnRoomToService(roomId, actorId), room: ctx.storage.getRoom(roomId) });
      return;
    }
    if (!taskId || action === 'create') {
      const task = ctx.housekeeping.createTask({
        roomId: requireString(body, 'roomId'),
        taskType: optionalString(body, 'taskType', 'CHECKOUT_TURN') as HousekeepingTaskType,
        businessDate: optionalString(body, 'businessDate', ctx.businessDate),
        isVip: Boolean(body.isVip),
        earlyArrival: Boolean(body.earlyArrival),
        assignedTo: optionalString(body, 'assignedTo', null),
        notes: optionalString(body, 'notes', ''),
        actorId,
      });
      sendJson(res, 201, { task });
      return;
    }

    const desiredStatus = optionalString(body, 'status', null);
    const notes = optionalString(body, 'notes', null) ?? undefined;
    if (action === 'start' || desiredStatus === 'IN_PROGRESS') {
      sendJson(res, 200, { task: ctx.housekeeping.startTask(taskId, optionalString(body, 'attendantId', actorId)) });
      return;
    }
    if (action === 'clean' || desiredStatus === 'CLEAN') {
      sendJson(res, 200, { task: ctx.housekeeping.markClean(taskId, optionalString(body, 'attendantId', actorId), notes) });
      return;
    }
    if (action === 'inspect' || desiredStatus === 'INSPECTED' || desiredStatus === 'REWORK') {
      const approved = desiredStatus === 'REWORK' ? false : body.approved === undefined ? true : Boolean(body.approved);
      sendJson(res, 200, { task: ctx.housekeeping.inspectTask(taskId, optionalString(body, 'inspectorId', actorId), approved, notes) });
      return;
    }
    throw new HttpError(400, 'Unsupported housekeeping action');
  }

  if (method === 'GET' && pathname === '/api/blocks') {
    sendJson(res, 200, { blocks: ctx.groupBlocks.listBlocks() });
    return;
  }

  if (method === 'POST' && pathname === '/api/blocks') {
    const body = await readJsonBody(req);
    if (typeof body.allocatedRooms !== 'number' || typeof body.negotiatedRateMinor !== 'number') {
      throw new HttpError(400, 'allocatedRooms and negotiatedRateMinor must be numbers');
    }
    const block = ctx.groupBlocks.createBlock({
      blockCode: requireString(body, 'blockCode'),
      name: requireString(body, 'name'),
      blockType: optionalString(body, 'blockType', 'CORPORATE') as GroupBlockType,
      corporateAccountId: optionalString(body, 'corporateAccountId', null),
      roomTypeCode: requireString(body, 'roomTypeCode'),
      allocatedRooms: Math.round(body.allocatedRooms),
      negotiatedRateMinor: Math.round(body.negotiatedRateMinor),
      startDate: requireString(body, 'startDate'),
      endDate: requireString(body, 'endDate'),
      cutoffDate: requireString(body, 'cutoffDate'),
      actorId: optionalString(body, 'actorId', 'sales-desk'),
    });
    sendJson(res, 201, { block });
    return;
  }

  const blockPickupMatch = pathname.match(/^\/api\/blocks\/([^/]+)\/pickup$/);
  if (method === 'POST' && blockPickupMatch) {
    const body = await readJsonBody(req);
    const result = ctx.groupBlocks.pickupReservation({
      blockId: blockPickupMatch[1],
      guestName: requireString(body, 'guestName'),
      checkInDate: optionalString(body, 'checkInDate', null) ?? undefined,
      checkOutDate: optionalString(body, 'checkOutDate', null) ?? undefined,
      allowSplitStay: Boolean(body.allowSplitStay),
      actorId: optionalString(body, 'actorId', 'frontdesk-ui'),
    });
    sendJson(res, 201, result);
    return;
  }

  if (method === 'POST' && pathname === '/api/blocks/release') {
    const body = await readJsonBody(req);
    const businessDate = optionalString(body, 'businessDate', ctx.businessDate);
    sendJson(res, 200, {
      businessDate,
      released: ctx.groupBlocks.releaseExpiredBlocks(businessDate, optionalString(body, 'actorId', 'revenue-mgr')),
    });
    return;
  }

  if (method === 'GET' && pathname === '/api/events') {
    const eventType = url.searchParams.get('eventType') as DomainEventType | null;
    const limit = Number(url.searchParams.get('limit') ?? '50');
    sendJson(res, 200, {
      events: ctx.eventBus.listEvents({ eventType: eventType ?? undefined, limit: Number.isFinite(limit) ? limit : 50 }),
      stats: ctx.eventBus.getStats(),
    });
    return;
  }

  if (method === 'GET' && pathname === '/api/promos') {
    sendJson(res, 200, { promos: ctx.repo.listPromoCodes() });
    return;
  }

  if (method === 'GET' && pathname === '/api/corporates') {
    sendJson(res, 200, { corporates: ctx.repo.listCorporateAccounts() });
    return;
  }

  if (method === 'POST' && pathname === '/api/webhooks/ota') {
    const body = await readJsonBody(req);
    const payload: OtaWebhookPayload = {
      eventId: requireString(body, 'eventId'),
      channel: requireString(body, 'channel'),
      externalBookingRef: requireString(body, 'externalBookingRef'),
      guestName: requireString(body, 'guestName'),
      roomTypeCode: requireString(body, 'roomTypeCode'),
      checkInDate: requireString(body, 'checkInDate'),
      checkOutDate: requireString(body, 'checkOutDate'),
    };
    sendJson(res, 200, ctx.folioService.processOtaBookingWebhook(payload, optionalString(body, 'actorId', 'ota-gateway')));
    return;
  }

  throw new HttpError(404, `Unknown API route ${method} ${pathname}`);
}

export async function startPmsServer(options: {
  port?: number;
  host?: string;
  dbPath?: string;
  businessDate?: string;
  seedDemo?: boolean;
  frontendDir?: string;
} = {}): Promise<{ server: Server; context: PmsRuntimeContext; url: string; close: () => Promise<void> }> {
  const context = createPmsContext({
    dbPath: options.dbPath,
    businessDate: options.businessDate,
    seedDemo: options.seedDemo,
  });
  const server = createPmsServer(context, { frontendDir: options.frontendDir });
  const port = options.port ?? 3000;
  const host = options.host ?? '127.0.0.1';

  await new Promise<void>((resolveReady) => server.listen(port, host, () => resolveReady()));
  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;

  return {
    server,
    context,
    url: `http://${host}:${actualPort}`,
    close: async () => {
      await new Promise<void>((resolveClose, rejectClose) => server.close((err) => (err ? rejectClose(err) : resolveClose())));
      context.storage.close();
    },
  };
}
