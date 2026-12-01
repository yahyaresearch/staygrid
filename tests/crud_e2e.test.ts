import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createPmsContext, createPmsServer } from '../src/http/pms_server.ts';
import type { AddressInfo } from 'node:net';

describe('StayGrid CRUD REST API E2E', () => {
  const servers: Array<{ close: () => void }> = [];

  afterEach(() => {
    while (servers.length > 0) {
      servers.pop()?.close();
    }
  });

  async function startTestServer(): Promise<string> {
    const ctx = createPmsContext({ seedDemo: true });
    const server = createPmsServer(ctx);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    servers.push(server);
    const addr = server.address() as AddressInfo;
    return `http://127.0.0.1:${addr.port}`;
  }

  it('performs full CRUD lifecycle on /api/crud/room-types and /api/crud/rooms', async () => {
    const baseUrl = await startTestServer();

    // Create Room Type
    const createRt = await fetch(`${baseUrl}/api/crud/room-types`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: 'PENTHOUSE',
        name: 'Skyline Penthouse',
        baseRateMinor: 65000,
        floorRateMinor: 45000,
        maxOccupancy: 4,
      }),
    });
    assert.equal(createRt.status, 201);
    const rtData = (await createRt.json()) as { item: { code: string; name: string } };
    assert.equal(rtData.item.code, 'PENTHOUSE');

    // Update Room Type
    const updateRt = await fetch(`${baseUrl}/api/crud/room-types/PENTHOUSE`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Grand Skyline Penthouse', baseRateMinor: 70000 }),
    });
    assert.equal(updateRt.status, 200);
    const updatedRt = (await updateRt.json()) as { item: { name: string; baseRateMinor: number } };
    assert.equal(updatedRt.item.name, 'Grand Skyline Penthouse');
    assert.equal(updatedRt.item.baseRateMinor, 70000);

    // Create Room under PENTHOUSE
    const createRoom = await fetch(`${baseUrl}/api/crud/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        roomNumber: '901',
        roomTypeCode: 'PENTHOUSE',
        floorNumber: 9,
        housekeepingState: 'CLEAN',
      }),
    });
    assert.equal(createRoom.status, 201);
    const roomData = (await createRoom.json()) as { item: { id: string; roomNumber: string } };
    assert.equal(roomData.item.roomNumber, '901');

    // Update Room
    const updateRoom = await fetch(`${baseUrl}/api/crud/rooms/${roomData.item.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ housekeepingState: 'INSPECTED' }),
    });
    assert.equal(updateRoom.status, 200);

    // Delete Room, then Delete Room Type
    const delRoom = await fetch(`${baseUrl}/api/crud/rooms/${roomData.item.id}`, {
      method: 'DELETE',
    });
    assert.equal(delRoom.status, 200);

    const delRt = await fetch(`${baseUrl}/api/crud/room-types/PENTHOUSE`, {
      method: 'DELETE',
    });
    assert.equal(delRt.status, 200);
  });

  it('performs full CRUD lifecycle on /api/crud/guests and /api/crud/rate-plans', async () => {
    const baseUrl = await startTestServer();

    // Create Guest
    const createGuest = await fetch(`${baseUrl}/api/crud/guests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Aarav Mehta',
        email: 'aarav.mehta@example.com',
        phone: '+91-9876543210',
        loyaltyTier: 'GOLD',
        vipFlag: true,
        nationality: 'IN',
      }),
    });
    assert.equal(createGuest.status, 201);
    const guestData = (await createGuest.json()) as { item: { id: string; fullName: string } };

    // Search Guest
    const searchGuests = await fetch(`${baseUrl}/api/crud/guests?q=aarav`);
    assert.equal(searchGuests.status, 200);
    const searchData = (await searchGuests.json()) as { items: Array<{ id: string }> };
    assert.equal(searchData.items.length, 1);

    // Update Guest
    const updateGuest = await fetch(`${baseUrl}/api/crud/guests/${guestData.item.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loyaltyTier: 'PLATINUM' }),
    });
    assert.equal(updateGuest.status, 200);

    // Delete Guest
    const delGuest = await fetch(`${baseUrl}/api/crud/guests/${guestData.item.id}`, {
      method: 'DELETE',
    });
    assert.equal(delGuest.status, 200);

    // Rate Plan CRUD
    const roomTypesRes = await fetch(`${baseUrl}/api/crud/room-types`);
    const roomTypesData = (await roomTypesRes.json()) as { items: Array<{ code: string }> };
    const rtCode = roomTypesData.items[0]!.code;

    const createRp = await fetch(`${baseUrl}/api/crud/rate-plans`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: 'WEEKEND_BB',
        name: 'Weekend Bed & Breakfast',
        roomTypeCode: rtCode,
        baseRateMinor: 22000,
        mealPlan: 'BREAKFAST',
        cancellationPolicy: 'MODERATE',
      }),
    });
    assert.equal(createRp.status, 201);

    const delRp = await fetch(`${baseUrl}/api/crud/rate-plans/WEEKEND_BB`, {
      method: 'DELETE',
    });
    assert.equal(delRp.status, 200);
  });
});
