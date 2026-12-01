/**
 * Browser ES module client for the StayGrid PMS HTTP REST API.
 */
async function requestJson(path, options = {}) {
  const response = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });

  const text = await response.text();
  let data = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }

  if (!response.ok) {
    const err = new Error(data.error || `Request failed (${response.status})`);
    err.status = response.status;
    err.code = data.code;
    throw err;
  }
  return data;
}

export const pmsApi = {
  getHealth: () => requestJson('/api/health'),
  getDashboard: (businessDate) =>
    requestJson(`/api/dashboard${businessDate ? `?businessDate=${encodeURIComponent(businessDate)}` : ''}`),
  getRooms: () => requestJson('/api/rooms'),
  getTapeChart: (startDate, days = 10) =>
    requestJson(`/api/tape-chart?startDate=${encodeURIComponent(startDate)}&days=${encodeURIComponent(String(days))}`),
  getReservations: (status = '') =>
    requestJson(`/api/reservations${status ? `?status=${encodeURIComponent(status)}` : ''}`),
  createReservation: (payload) =>
    requestJson('/api/reservations', { method: 'POST', body: JSON.stringify(payload) }),
  checkIn: (id) =>
    requestJson(`/api/reservations/${encodeURIComponent(id)}/check-in`, { method: 'POST', body: '{}' }),
  checkOut: (id) =>
    requestJson(`/api/reservations/${encodeURIComponent(id)}/check-out`, { method: 'POST', body: '{}' }),
  cancelReservation: (id) =>
    requestJson(`/api/reservations/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: '{}' }),
  quotePricing: (payload) =>
    requestJson('/api/pricing/quote', { method: 'POST', body: JSON.stringify(payload) }),
  getFolio: (reservationId) =>
    requestJson(`/api/folios/${encodeURIComponent(reservationId)}`),
  postFolioCharge: (reservationId, payload) =>
    requestJson(`/api/folios/${encodeURIComponent(reservationId)}`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getNightAuditRuns: () => requestJson('/api/night-audit/runs'),
  runNightAudit: (businessDate) =>
    requestJson('/api/night-audit/run', { method: 'POST', body: JSON.stringify({ businessDate }) }),
  getHousekeeping: (includeCompleted = false) =>
    requestJson(`/api/housekeeping?includeCompleted=${includeCompleted ? 'true' : 'false'}`),
  postHousekeeping: (payload) =>
    requestJson('/api/housekeeping', { method: 'POST', body: JSON.stringify(payload) }),
  getBlocks: () => requestJson('/api/blocks'),
  createBlock: (payload) =>
    requestJson('/api/blocks', { method: 'POST', body: JSON.stringify(payload) }),
  pickupBlock: (blockId, payload) =>
    requestJson(`/api/blocks/${encodeURIComponent(blockId)}/pickup`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  releaseExpiredBlocks: (businessDate) =>
    requestJson('/api/blocks/release', { method: 'POST', body: JSON.stringify({ businessDate }) }),
  getEvents: (limit = 40) => requestJson(`/api/events?limit=${limit}`),
  getPromos: () => requestJson('/api/promos'),
  getCorporates: () => requestJson('/api/corporates'),
  deliverOtaWebhook: (payload) =>
    requestJson('/api/webhooks/ota', { method: 'POST', body: JSON.stringify(payload) }),
};

export function formatInr(minorAmount) {
  const inr = Number(minorAmount || 0) / 100;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(inr);
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
