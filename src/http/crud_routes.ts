import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  CrudConflictError,
  CrudEntityService,
  CrudNotFoundError,
  CrudValidationError,
} from '../engine/crud_entities.ts';

export type ReadJsonFn = (req: IncomingMessage) => Promise<Record<string, unknown>>;
export type SendJsonFn = (res: ServerResponse, statusCode: number, payload: unknown) => void;

function handleCrudError(err: unknown, res: ServerResponse, sendJson: SendJsonFn): void {
  if (
    err instanceof CrudValidationError ||
    err instanceof CrudNotFoundError ||
    err instanceof CrudConflictError
  ) {
    sendJson(res, err.statusCode, { error: err.message });
    return;
  }
  const message = err instanceof Error ? err.message : 'Internal CRUD error';
  sendJson(res, 500, { error: message });
}

export async function handleCrudRoute(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  method: string,
  url: URL,
  crud: CrudEntityService,
  readJsonBody: ReadJsonFn,
  sendJson: SendJsonFn,
): Promise<boolean> {
  if (!pathname.startsWith('/api/crud/')) {
    return false;
  }

  try {
    // -------------------------------------------------------------------------
    // Room Types: /api/crud/room-types
    // -------------------------------------------------------------------------
    if (method === 'GET' && pathname === '/api/crud/room-types') {
      sendJson(res, 200, { items: crud.listRoomTypes() });
      return true;
    }
    if (method === 'POST' && pathname === '/api/crud/room-types') {
      const body = await readJsonBody(req);
      const created = crud.createRoomType({
        code: String(body.code ?? ''),
        name: String(body.name ?? ''),
        baseRateMinor: Number(body.baseRateMinor),
        floorRateMinor: Number(body.floorRateMinor),
        maxOccupancy: Number(body.maxOccupancy),
      });
      sendJson(res, 201, { item: created });
      return true;
    }
    const roomTypeMatch = pathname.match(/^\/api\/crud\/room-types\/([^/]+)$/);
    if (roomTypeMatch) {
      const code = decodeURIComponent(roomTypeMatch[1]!);
      if (method === 'GET') {
        sendJson(res, 200, { item: crud.getRoomType(code) });
        return true;
      }
      if (method === 'PUT') {
        const body = await readJsonBody(req);
        const updated = crud.updateRoomType(code, {
          name: body.name !== undefined ? String(body.name) : undefined,
          baseRateMinor:
            body.baseRateMinor !== undefined ? Number(body.baseRateMinor) : undefined,
          floorRateMinor:
            body.floorRateMinor !== undefined ? Number(body.floorRateMinor) : undefined,
          maxOccupancy:
            body.maxOccupancy !== undefined ? Number(body.maxOccupancy) : undefined,
        });
        sendJson(res, 200, { item: updated });
        return true;
      }
      if (method === 'DELETE') {
        sendJson(res, 200, crud.deleteRoomType(code));
        return true;
      }
    }

    // -------------------------------------------------------------------------
    // Rooms: /api/crud/rooms
    // -------------------------------------------------------------------------
    if (method === 'GET' && pathname === '/api/crud/rooms') {
      sendJson(res, 200, { items: crud.listRooms() });
      return true;
    }
    if (method === 'POST' && pathname === '/api/crud/rooms') {
      const body = await readJsonBody(req);
      const created = crud.createRoom({
        id: body.id !== undefined ? String(body.id) : undefined,
        roomNumber: String(body.roomNumber ?? ''),
        roomTypeCode: String(body.roomTypeCode ?? ''),
        floorNumber: Number(body.floorNumber),
        housekeepingState: body.housekeepingState as
          | 'CLEAN'
          | 'DIRTY'
          | 'INSPECTED'
          | 'OUT_OF_ORDER'
          | undefined,
      });
      sendJson(res, 201, { item: created });
      return true;
    }
    const roomMatch = pathname.match(/^\/api\/crud\/rooms\/([^/]+)$/);
    if (roomMatch) {
      const id = decodeURIComponent(roomMatch[1]!);
      if (method === 'GET') {
        sendJson(res, 200, { item: crud.getRoom(id) });
        return true;
      }
      if (method === 'PUT') {
        const body = await readJsonBody(req);
        const updated = crud.updateRoom(id, {
          roomNumber: body.roomNumber !== undefined ? String(body.roomNumber) : undefined,
          roomTypeCode:
            body.roomTypeCode !== undefined ? String(body.roomTypeCode) : undefined,
          floorNumber:
            body.floorNumber !== undefined ? Number(body.floorNumber) : undefined,
          housekeepingState: body.housekeepingState as
            | 'CLEAN'
            | 'DIRTY'
            | 'INSPECTED'
            | 'OUT_OF_ORDER'
            | undefined,
        });
        sendJson(res, 200, { item: updated });
        return true;
      }
      if (method === 'DELETE') {
        sendJson(res, 200, crud.deleteRoom(id));
        return true;
      }
    }

    // -------------------------------------------------------------------------
    // Guest Profiles: /api/crud/guests
    // -------------------------------------------------------------------------
    if (method === 'GET' && pathname === '/api/crud/guests') {
      const q = url.searchParams.get('q') ?? undefined;
      sendJson(res, 200, { items: crud.listGuests(q) });
      return true;
    }
    if (method === 'POST' && pathname === '/api/crud/guests') {
      const body = await readJsonBody(req);
      const created = crud.createGuest({
        id: body.id !== undefined ? String(body.id) : undefined,
        fullName: String(body.fullName ?? ''),
        email: String(body.email ?? ''),
        phone: body.phone !== undefined ? String(body.phone) : undefined,
        loyaltyTier: body.loyaltyTier as
          | 'STANDARD'
          | 'SILVER'
          | 'GOLD'
          | 'PLATINUM'
          | undefined,
        vipFlag: body.vipFlag !== undefined ? Boolean(body.vipFlag) : undefined,
        nationality: body.nationality !== undefined ? String(body.nationality) : undefined,
        notes: body.notes !== undefined ? String(body.notes) : undefined,
      });
      sendJson(res, 201, { item: created });
      return true;
    }
    const guestMatch = pathname.match(/^\/api\/crud\/guests\/([^/]+)$/);
    if (guestMatch) {
      const id = decodeURIComponent(guestMatch[1]!);
      if (method === 'GET') {
        sendJson(res, 200, { item: crud.getGuest(id) });
        return true;
      }
      if (method === 'PUT') {
        const body = await readJsonBody(req);
        const updated = crud.updateGuest(id, {
          fullName: body.fullName !== undefined ? String(body.fullName) : undefined,
          email: body.email !== undefined ? String(body.email) : undefined,
          phone: body.phone !== undefined ? String(body.phone) : undefined,
          loyaltyTier: body.loyaltyTier as
            | 'STANDARD'
            | 'SILVER'
            | 'GOLD'
            | 'PLATINUM'
            | undefined,
          vipFlag: body.vipFlag !== undefined ? Boolean(body.vipFlag) : undefined,
          nationality:
            body.nationality !== undefined ? String(body.nationality) : undefined,
          notes: body.notes !== undefined ? String(body.notes) : undefined,
        });
        sendJson(res, 200, { item: updated });
        return true;
      }
      if (method === 'DELETE') {
        sendJson(res, 200, crud.deleteGuest(id));
        return true;
      }
    }

    // -------------------------------------------------------------------------
    // Rate Plans: /api/crud/rate-plans
    // -------------------------------------------------------------------------
    if (method === 'GET' && pathname === '/api/crud/rate-plans') {
      sendJson(res, 200, { items: crud.listRatePlans() });
      return true;
    }
    if (method === 'POST' && pathname === '/api/crud/rate-plans') {
      const body = await readJsonBody(req);
      const created = crud.createRatePlan({
        code: String(body.code ?? ''),
        name: String(body.name ?? ''),
        roomTypeCode: String(body.roomTypeCode ?? ''),
        baseRateMinor: Number(body.baseRateMinor),
        mealPlan: body.mealPlan as
          | 'ROOM_ONLY'
          | 'BREAKFAST'
          | 'HALF_BOARD'
          | 'ALL_INCLUSIVE'
          | undefined,
        cancellationPolicy: body.cancellationPolicy as
          | 'FLEXIBLE'
          | 'MODERATE'
          | 'NON_REFUNDABLE'
          | undefined,
        minStayNights:
          body.minStayNights !== undefined ? Number(body.minStayNights) : undefined,
        active: body.active !== undefined ? Boolean(body.active) : undefined,
      });
      sendJson(res, 201, { item: created });
      return true;
    }
    const ratePlanMatch = pathname.match(/^\/api\/crud\/rate-plans\/([^/]+)$/);
    if (ratePlanMatch) {
      const code = decodeURIComponent(ratePlanMatch[1]!);
      if (method === 'GET') {
        sendJson(res, 200, { item: crud.getRatePlan(code) });
        return true;
      }
      if (method === 'PUT') {
        const body = await readJsonBody(req);
        const updated = crud.updateRatePlan(code, {
          name: body.name !== undefined ? String(body.name) : undefined,
          roomTypeCode:
            body.roomTypeCode !== undefined ? String(body.roomTypeCode) : undefined,
          baseRateMinor:
            body.baseRateMinor !== undefined ? Number(body.baseRateMinor) : undefined,
          mealPlan: body.mealPlan as
            | 'ROOM_ONLY'
            | 'BREAKFAST'
            | 'HALF_BOARD'
            | 'ALL_INCLUSIVE'
            | undefined,
          cancellationPolicy: body.cancellationPolicy as
            | 'FLEXIBLE'
            | 'MODERATE'
            | 'NON_REFUNDABLE'
            | undefined,
          minStayNights:
            body.minStayNights !== undefined ? Number(body.minStayNights) : undefined,
          active: body.active !== undefined ? Boolean(body.active) : undefined,
        });
        sendJson(res, 200, { item: updated });
        return true;
      }
      if (method === 'DELETE') {
        sendJson(res, 200, crud.deleteRatePlan(code));
        return true;
      }
    }

    sendJson(res, 404, { error: `Unknown CRUD route: ${method} ${pathname}` });
    return true;
  } catch (err) {
    handleCrudError(err, res, sendJson);
    return true;
  }
}
