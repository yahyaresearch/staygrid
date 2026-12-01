import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { startPmsServer } from '../src/http/pms_server.ts';

describe('StayGrid HTTP PMS REST API & Frontend Delivery E2E', () => {
  let baseUrl = '';
  let closeServer: () => Promise<void>;

  beforeEach(async () => {
    const runtime = await startPmsServer({
      port: 0,
      host: '127.0.0.1',
      dbPath: ':memory:',
      businessDate: '2026-12-10',
      seedDemo: true,
    });
    baseUrl = runtime.url;
    closeServer = runtime.close;
  });

  afterEach(async () => {
    await closeServer();
  });

  it('serves static Warm Concierge frontend assets and health check', async () => {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as { status: string; roomsCount: number };
    assert.equal(health.status, 'ok');
    assert.equal(health.roomsCount, 14);

    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('StayGrid'));
    assert.ok(html.includes('/modules/app.js'));

    const cssRes = await fetch(`${baseUrl}/pms.css`);
    assert.equal(cssRes.status, 200);
    assert.ok((await cssRes.text()).includes('--ivory-bg'));

    const jsRes = await fetch(`${baseUrl}/modules/tape_chart.js`);
    assert.equal(jsRes.status, 200);
    assert.ok((await jsRes.text()).includes('renderTapeChart'));
  });

  it('executes reservation -> check-in -> folio charge -> night audit -> check-out -> housekeeping inspection over HTTP', async () => {
    const roomsRes = await fetch(`${baseUrl}/api/rooms`);
    assert.equal(roomsRes.status, 200);
    const roomsBody = (await roomsRes.json()) as { rooms: Array<{ id: string }>; roomTypes: Array<{ code: string }> };
    assert.equal(roomsBody.roomTypes.length, 4);

    // 1. Quote pricing via Yield Pipeline endpoint
    const quoteRes = await fetch(`${baseUrl}/api/pricing/quote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        roomTypeCode: 'DLX',
        checkInDate: '2026-12-10',
        checkOutDate: '2026-12-13',
        corporateAccountId: 'CORP-INFOSYS',
        promoCode: 'EARLY15',
        occupancyRatio: 0.85,
      }),
    });
    assert.equal(quoteRes.status, 200);
    const quote = (await quoteRes.json()) as { nights: number; grandTotalMinor: number; appliedPromoCode: string };
    assert.equal(quote.nights, 3);
    assert.equal(quote.appliedPromoCode, 'EARLY15');
    assert.ok(quote.grandTotalMinor > 0);

    // 2. Book corporate reservation
    const createRes = await fetch(`${baseUrl}/api/reservations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        guestName: 'Nisha Menon',
        roomTypeCode: 'DLX',
        checkInDate: '2026-12-10',
        checkOutDate: '2026-12-12',
        corporateAccountId: 'CORP-INFOSYS',
        otaChannel: 'CORPORATE_PORTAL',
        allowSplitStay: false,
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as {
      reservation: { id: string; status: string };
      segments: Array<{ roomId: string }>;
    };
    const resId = created.reservation.id;
    const assignedRoomId = created.segments[0].roomId;
    assert.equal(created.reservation.status, 'CONFIRMED');

    // 3. Check in guest
    const ciRes = await fetch(`${baseUrl}/api/reservations/${resId}/check-in`, { method: 'POST', body: '{}' });
    assert.equal(ciRes.status, 200);
    assert.equal(((await ciRes.json()) as { reservation: { status: string } }).reservation.status, 'CHECKED_IN');

    // 4. Post dining charge to folio -> auto-routed to GUEST
    const postFolioRes = await fetch(`${baseUrl}/api/folios/${resId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        category: 'DINING',
        description: 'Room Service Breakfast',
        amountMinor: 18_500,
      }),
    });
    assert.equal(postFolioRes.status, 201);
    const folioAfterDining = (await postFolioRes.json()) as {
      postedTarget: string;
      summary: { guestBalanceMinor: number };
    };
    assert.equal(folioAfterDining.postedTarget, 'GUEST');
    assert.equal(folioAfterDining.summary.guestBalanceMinor, 18_500);

    // 5. Run Night Audit -> posts nightly ROOM + TAX to CORPORATE folio
    const auditRes = await fetch(`${baseUrl}/api/night-audit/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ businessDate: '2026-12-10' }),
    });
    assert.equal(auditRes.status, 200);
    const auditBody = (await auditRes.json()) as {
      idempotentReplay: boolean;
      run: { postingsCount: number; adrMinor: number; revparMinor: number };
    };
    assert.equal(auditBody.idempotentReplay, false);
    assert.ok(auditBody.run.postingsCount >= 5);
    assert.ok(auditBody.run.adrMinor > 0);
    assert.ok(auditBody.run.revparMinor > 0);

    const folioGetRes = await fetch(`${baseUrl}/api/folios/${resId}`);
    const folioGet = (await folioGetRes.json()) as {
      summary: { corporateBalanceMinor: number; guestBalanceMinor: number };
    };
    assert.ok(folioGet.summary.corporateBalanceMinor > 0);
    assert.equal(folioGet.summary.guestBalanceMinor, 18_500);

    // 6. Check out -> auto-dispatches Housekeeping task for assignedRoomId
    const coRes = await fetch(`${baseUrl}/api/reservations/${resId}/check-out`, { method: 'POST', body: '{}' });
    assert.equal(coRes.status, 200);

    const hkRes = await fetch(`${baseUrl}/api/housekeeping`);
    const hkBody = (await hkRes.json()) as { queue: Array<{ id: string; roomId: string; status: string }> };
    const turnTask = hkBody.queue.find((t) => t.roomId === assignedRoomId);
    assert.ok(turnTask);
    assert.equal(turnTask.status, 'PENDING');

    // Clean & Inspect the room over HTTP
    const cleanRes = await fetch(`${baseUrl}/api/housekeeping`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'clean', taskId: turnTask.id, attendantId: 'hk-1' }),
    });
    assert.equal(cleanRes.status, 200);

    const inspectRes = await fetch(`${baseUrl}/api/housekeeping`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'inspect', taskId: turnTask.id, approved: true, inspectorId: 'sup-1' }),
    });
    assert.equal(inspectRes.status, 200);
    assert.equal(((await inspectRes.json()) as { task: { status: string } }).task.status, 'INSPECTED');
  });

  it('handles group blocks, OTA webhook idempotency, and cancellation over HTTP', async () => {
    const blockRes = await fetch(`${baseUrl}/api/blocks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        blockCode: 'APEX-2026',
        name: 'Apex Fintech Conclave',
        blockType: 'CONFERENCE',
        roomTypeCode: 'EXEC',
        allocatedRooms: 2,
        negotiatedRateMinor: 780_000,
        startDate: '2026-12-20',
        endDate: '2026-12-23',
        cutoffDate: '2026-12-17',
      }),
    });
    assert.equal(blockRes.status, 201);
    const createdBlock = (await blockRes.json()) as { block: { id: string; blockCode: string } };

    const pickupRes = await fetch(`${baseUrl}/api/blocks/${createdBlock.block.id}/pickup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ guestName: 'Ritu Sen' }),
    });
    assert.equal(pickupRes.status, 201);
    const picked = (await pickupRes.json()) as {
      block: { pickedUpRooms: number };
      reservation: { id: string };
    };
    assert.equal(picked.block.pickedUpRooms, 1);

    // Cancel picked reservation cleanly
    const cancelRes = await fetch(`${baseUrl}/api/reservations/${picked.reservation.id}/cancel`, {
      method: 'POST',
      body: '{}',
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(((await cancelRes.json()) as { reservation: { status: string } }).reservation.status, 'CANCELLED');

    // OTA webhook deduplication
    const otaPayload = {
      eventId: 'expedia-evt-4412',
      channel: 'EXPEDIA',
      externalBookingRef: 'EXP-8890',
      guestName: 'Liam OConnor',
      roomTypeCode: 'STD',
      checkInDate: '2026-12-22',
      checkOutDate: '2026-12-25',
    };
    const firstOta = await fetch(`${baseUrl}/api/webhooks/ota`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(otaPayload),
    });
    assert.equal(firstOta.status, 200);
    const firstBody = (await firstOta.json()) as { deduplicated: boolean; outcome: string };
    assert.equal(firstBody.deduplicated, false);
    assert.ok(firstBody.outcome.startsWith('CONFIRMED:'));

    const secondOta = await fetch(`${baseUrl}/api/webhooks/ota`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(otaPayload),
    });
    const secondBody = (await secondOta.json()) as { deduplicated: boolean; outcome: string };
    assert.equal(secondBody.deduplicated, true);
    assert.equal(secondBody.outcome, firstBody.outcome);
  });
});
