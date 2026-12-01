import { escapeHtml, formatInr, pmsApi } from './api.js';
import { renderFolioView } from './folio_view.js';
import { renderTapeChart } from './tape_chart.js';
import { initCrudViews } from './crud_views.js';

const TAB_META = {
  'tape-chart': { title: 'Room Timeline & Tape Chart', subtitle: 'Half-open [check-in, check-out) inventory & split-stay stitching' },
  'front-desk': { title: 'Front Desk & Guest Stays', subtitle: 'Check-ins, departures, cancellations & idempotent OTA webhooks' },
  'yield-sim': { title: 'Yield Rule Pipeline Simulator', subtitle: 'Seasonality, weekend, occupancy band, LOS, promos & floor protection' },
  folios: { title: 'Corporate vs. Guest Dual Folios', subtitle: 'Automated charge routing & split ledger settlement' },
  housekeeping: { title: 'Housekeeping Dispatch Queue', subtitle: 'Auto-dispatched turns, priority scoring & inspector sign-off' },
  'night-audit': { title: 'Night Audit, Group Blocks & Event Bus', subtitle: 'Idempotent nightly posting, ADR / RevPAR KPIs & cutoff releases' },
  'crud-manager': { title: 'Master Data & CRUD Manager', subtitle: 'Create, read, update, and delete Room Types, Rooms, Guests, and Rate Plans' },
};

const state = {
  activeTab: 'tape-chart',
  businessDate: '2026-12-10',
  dashboard: null,
  rooms: [],
  roomTypes: [],
  reservations: [],
  corporates: [],
  promos: [],
  selectedReservationId: null,
};

function showToast(message, isError = false) {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const el = document.createElement('div');
  el.className = `toast${isError ? ' error' : ''}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

function switchTab(tabId) {
  state.activeTab = tabId;
  document.querySelectorAll('.nav-item').forEach((btn) => btn.classList.toggle('active', btn.getAttribute('data-tab') === tabId));
  document.querySelectorAll('.tab-panel').forEach((panel) => panel.classList.toggle('active', panel.id === `tab-${tabId}`));
  const meta = TAB_META[tabId];
  if (meta) {
    document.getElementById('view-title').textContent = meta.title;
    document.getElementById('view-subtitle').textContent = meta.subtitle;
  }
  document.getElementById('sidebar')?.classList.remove('open');
}

function setOptions(selectId, html, fallbackValue = null) {
  const sel = document.getElementById(selectId);
  if (!sel) return;
  const prev = sel.value;
  sel.innerHTML = html;
  if (fallbackValue) sel.value = fallbackValue;
  else if (prev) sel.value = prev;
}

function populateSelects() {
  const rtOptions = state.roomTypes
    .map((rt) => `<option value="${escapeHtml(rt.code)}">${escapeHtml(rt.code)} — ${escapeHtml(rt.name)} (${escapeHtml(formatInr(rt.baseRateMinor))})</option>`)
    .join('');
  for (const id of ['booking-room-type', 'ota-room-type', 'sim-room-type', 'block-room-type']) {
    setOptions(id, rtOptions);
  }

  const corpOptions = '<option value="">None (Personal Folio)</option>' +
    state.corporates.map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)} (${c.discountBps / 100}% off)</option>`).join('');
  setOptions('booking-corporate', corpOptions);
  setOptions('sim-corporate', corpOptions);

  setOptions(
    'sim-promo',
    '<option value="">None</option>' + state.promos.map((p) => `<option value="${escapeHtml(p.code)}">${escapeHtml(p.code)} — ${p.discountBps / 100}% (${escapeHtml(p.description)})</option>`).join(''),
  );
  setOptions(
    'hk-room-select',
    state.rooms.map((r) => `<option value="${escapeHtml(r.id)}">Rm ${escapeHtml(r.roomNumber)} (${escapeHtml(r.roomTypeCode)} · ${escapeHtml(r.housekeepingState)})</option>`).join(''),
  );

  if (!state.selectedReservationId && state.reservations.length > 0) {
    state.selectedReservationId = state.reservations[0].reservation.id;
  }
  setOptions(
    'folio-reservation-select',
    state.reservations.map((d) => `<option value="${escapeHtml(d.reservation.id)}">${escapeHtml(d.reservation.confirmationCode)} — ${escapeHtml(d.reservation.guestName)} (${escapeHtml(d.reservation.status)})</option>`).join(''),
    state.selectedReservationId,
  );
}

function renderDashboardKpis() {
  const dash = state.dashboard;
  if (!dash) return;
  state.businessDate = dash.businessDate;
  const occPct = Math.round((dash.occupancy.ratio || 0) * 100);
  document.getElementById('sidebar-business-date').textContent = dash.businessDate;
  document.getElementById('topbar-bdate-chip').textContent = dash.businessDate;
  document.getElementById('sidebar-occupancy').textContent = `${occPct}% (${dash.occupancy.occupiedRooms}/${dash.occupancy.operationalRooms})`;
  document.getElementById('topbar-occ-chip').textContent = `Occ: ${occPct}%`;
  document.getElementById('nav-hk-count').textContent = String(dash.pendingHousekeepingCount);

  const container = document.getElementById('dashboard-kpis');
  if (!container) return;
  const latestRun = dash.latestNightAudit;
  const adrLabel = latestRun ? formatInr(latestRun.adrMinor) : 'Pending Audit';
  const revparLabel = latestRun ? formatInr(latestRun.revparMinor) : 'Pending Audit';

  container.innerHTML = `
    <div class="kpi-card"><div class="kpi-label">Live Occupancy</div><div class="kpi-value">${occPct}%</div><div class="kpi-note">${dash.occupancy.occupiedRooms} of ${dash.occupancy.operationalRooms} operational rooms</div></div>
    <div class="kpi-card"><div class="kpi-label">In-House / Arrivals</div><div class="kpi-value">${dash.reservationCounts.checkedIn} / ${dash.reservationCounts.confirmed}</div><div class="kpi-note">${dash.reservationCounts.checkedOut} checked out</div></div>
    <div class="kpi-card"><div class="kpi-label">Rooms Ready (Inspected)</div><div class="kpi-value">${dash.housekeepingStates.INSPECTED}</div><div class="kpi-note">${dash.housekeepingStates.DIRTY} dirty · ${dash.pendingHousekeepingCount} open turns</div></div>
    <div class="kpi-card"><div class="kpi-label">Night Audit ADR / RevPAR</div><div class="kpi-value" style="font-size:1.15rem;">${escapeHtml(adrLabel)} / ${escapeHtml(revparLabel)}</div><div class="kpi-note">${dash.activeBlocksCount} active group blocks</div></div>
  `;
}

function renderReservationsTable() {
  const tbody = document.getElementById('reservations-tbody');
  if (!tbody) return;
  const statusFilter = document.getElementById('res-status-filter')?.value || '';
  const query = (document.getElementById('res-search')?.value || '').trim().toLowerCase();

  const filtered = state.reservations.filter((d) => {
    if (statusFilter && d.reservation.status !== statusFilter) return false;
    if (query) {
      const hay = `${d.reservation.guestName} ${d.reservation.confirmationCode} ${d.reservation.otaChannel}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  if (filtered.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" class="muted">No matching reservations.</td></tr>';
    return;
  }

  tbody.innerHTML = filtered
    .map((d) => {
      const r = d.reservation;
      const roomsStr = d.segments.map((s) => `Rm ${s.roomNumber}`).join(' → ');
      const splitBadge = d.isSplitStay ? '<span class="status-badge badge-HIGH">SPLIT</span> ' : '';
      const actions = [];
      if (r.status === 'CONFIRMED') {
        actions.push(`<button class="btn btn-sm btn-sage" data-action="check-in" data-id="${escapeHtml(r.id)}">Check In</button>`);
        actions.push(`<button class="btn btn-sm btn-danger" data-action="cancel" data-id="${escapeHtml(r.id)}">Cancel</button>`);
      } else if (r.status === 'CHECKED_IN') {
        actions.push(`<button class="btn btn-sm btn-gold" data-action="check-out" data-id="${escapeHtml(r.id)}">Check Out</button>`);
      }
      actions.push(`<button class="btn btn-sm btn-secondary" data-action="open-folio" data-id="${escapeHtml(r.id)}">Folio</button>`);

      return `<tr>
        <td><strong>${escapeHtml(r.confirmationCode)}</strong><div class="muted">${escapeHtml(r.roomTypeCode)}</div></td>
        <td><strong>${escapeHtml(r.guestName)}</strong><div class="muted">${escapeHtml(r.otaChannel)}${d.corporateName ? ` · ${escapeHtml(d.corporateName)}` : ''}</div></td>
        <td>${splitBadge}<strong>${escapeHtml(roomsStr || 'Unassigned')}</strong><div class="muted">${escapeHtml(r.checkInDate)} → ${escapeHtml(r.checkOutDate)}</div></td>
        <td><div>Corp: <strong>${escapeHtml(formatInr(d.folioSummary.corporateBalanceMinor))}</strong></div><div>Guest: <strong>${escapeHtml(formatInr(d.folioSummary.guestBalanceMinor))}</strong></div></td>
        <td><span class="status-badge badge-${escapeHtml(r.status)}">${escapeHtml(r.status)}</span></td>
        <td><div class="action-group">${actions.join('')}</div></td>
      </tr>`;
    })
    .join('');
}

async function refreshHousekeeping() {
  const includeCompleted = Boolean(document.getElementById('hk-show-completed')?.checked);
  const data = await pmsApi.getHousekeeping(includeCompleted);
  const strip = document.getElementById('hk-summary-strip');
  if (strip) {
    strip.innerHTML = Object.entries(data.roomStates)
      .map(([k, v]) => `<span class="status-badge badge-${escapeHtml(k)}">${escapeHtml(k)}: ${v}</span>`)
      .join('');
  }
  const tbody = document.getElementById('hk-tbody');
  if (!tbody) return;
  if (data.queue.length === 0) {
    tbody.innerHTML = '<tr><td colspan="5" class="muted">All rooms are inspected and ready.</td></tr>';
    return;
  }
  tbody.innerHTML = data.queue
    .map((task) => {
      const buttons = [];
      if (task.status === 'PENDING' || task.status === 'REWORK') {
        buttons.push(`<button class="btn btn-sm btn-secondary" data-hk="start" data-id="${escapeHtml(task.id)}">Start</button>`);
        buttons.push(`<button class="btn btn-sm btn-primary" data-hk="clean" data-id="${escapeHtml(task.id)}">Mark Clean</button>`);
      } else if (task.status === 'IN_PROGRESS') {
        buttons.push(`<button class="btn btn-sm btn-primary" data-hk="clean" data-id="${escapeHtml(task.id)}">Mark Clean</button>`);
      } else if (task.status === 'CLEAN') {
        buttons.push(`<button class="btn btn-sm btn-sage" data-hk="inspect-pass" data-id="${escapeHtml(task.id)}">Inspect Pass</button>`);
        buttons.push(`<button class="btn btn-sm btn-danger" data-hk="inspect-fail" data-id="${escapeHtml(task.id)}">Rework</button>`);
      }
      return `<tr>
        <td><strong>Rm ${escapeHtml(task.roomNumber)}</strong><div class="muted">${escapeHtml(task.roomTypeCode)} · Fl ${task.floorNumber}</div></td>
        <td><span class="status-badge badge-${escapeHtml(task.priorityTier)}">${escapeHtml(task.priorityTier)} (${task.priorityScore})</span></td>
        <td><strong>${escapeHtml(task.taskType)}</strong><div class="muted">${escapeHtml(task.notes || 'Standard turn')}${task.assignedTo ? ` · ${escapeHtml(task.assignedTo)}` : ''}</div></td>
        <td><span class="status-badge badge-${escapeHtml(task.status)}">${escapeHtml(task.status)}</span></td>
        <td><div class="action-group">${buttons.join('')}</div></td>
      </tr>`;
    })
    .join('');
}

async function refreshNightAuditAndBlocks() {
  const [runsData, blocksData, eventsData] = await Promise.all([
    pmsApi.getNightAuditRuns(),
    pmsApi.getBlocks(),
    pmsApi.getEvents(35),
  ]);
  document.getElementById('sidebar-events-count').textContent = String(eventsData.stats.totalPublished || eventsData.events.length);

  const latest = runsData.runs[0];
  const kpiGrid = document.getElementById('na-kpi-grid');
  if (kpiGrid) {
    kpiGrid.innerHTML = latest
      ? `<div class="kpi-card"><div class="kpi-label">Latest Audit</div><div class="kpi-value">${escapeHtml(latest.businessDate)}</div><div class="kpi-note">${latest.postingsCount} stays posted</div></div>
         <div class="kpi-card"><div class="kpi-label">Occupancy</div><div class="kpi-value">${latest.occupancyPct}%</div><div class="kpi-note">${latest.occupiedRooms}/${latest.totalOperationalRooms} rooms</div></div>
         <div class="kpi-card"><div class="kpi-label">ADR</div><div class="kpi-value">${escapeHtml(formatInr(latest.adrMinor))}</div><div class="kpi-note">Average Daily Rate</div></div>
         <div class="kpi-card"><div class="kpi-label">RevPAR</div><div class="kpi-value">${escapeHtml(formatInr(latest.revparMinor))}</div><div class="kpi-note">Room + Tax: ${escapeHtml(formatInr(latest.roomRevenueMinor + latest.taxRevenueMinor))}</div></div>`
      : '<div class="kpi-card"><div class="kpi-label">Night Audit</div><div class="kpi-value">Not Run Yet</div><div class="kpi-note">Click Run Night Audit to post nightly charges</div></div>';
  }

  const runsTbody = document.getElementById('na-runs-tbody');
  if (runsTbody) {
    runsTbody.innerHTML = runsData.runs.length === 0
      ? '<tr><td colspan="6" class="muted">No night audit batches executed yet.</td></tr>'
      : runsData.runs.map((run) => `<tr><td><strong>${escapeHtml(run.businessDate)}</strong></td><td>${run.occupancyPct}%</td><td>${escapeHtml(formatInr(run.adrMinor))}</td><td>${escapeHtml(formatInr(run.revparMinor))}</td><td>${escapeHtml(formatInr(run.roomRevenueMinor + run.taxRevenueMinor))}</td><td>${run.postingsCount}</td></tr>`).join('');
  }

  const blocksContainer = document.getElementById('blocks-list');
  if (blocksContainer) {
    blocksContainer.innerHTML = blocksData.blocks.map((b) => {
      const remaining = b.allocatedRooms - b.pickedUpRooms - b.releasedRooms;
      const pickupBtn = b.status === 'ACTIVE' && remaining > 0 ? `<button class="btn btn-sm btn-secondary" data-block-pickup="${escapeHtml(b.id)}">Pickup Guest</button>` : '';
      return `<div class="block-card">
        <div class="block-head"><div><strong>${escapeHtml(b.blockCode)}</strong> · ${escapeHtml(b.name)}</div><span class="status-badge badge-${escapeHtml(b.status)}">${escapeHtml(b.status)}</span></div>
        <div class="muted">${escapeHtml(b.roomTypeCode)} · ${escapeHtml(b.startDate)} → ${escapeHtml(b.endDate)} · Cutoff ${escapeHtml(b.cutoffDate)} · Rate ${escapeHtml(formatInr(b.negotiatedRateMinor))}</div>
        <div style="display:flex;justify-content:space-between;align-items:center;margin-top:0.45rem;">
          <span style="font-size:0.82rem;">Allocated: <strong>${b.allocatedRooms}</strong> · Picked Up: <strong>${b.pickedUpRooms}</strong> · Released: <strong>${b.releasedRooms}</strong> · Left: <strong>${remaining}</strong></span>
          ${pickupBtn}
        </div>
      </div>`;
    }).join('');
  }

  const eventFeed = document.getElementById('event-bus-feed');
  if (eventFeed) {
    eventFeed.innerHTML = eventsData.events.map((ev) => `<div class="event-row"><div><strong>${escapeHtml(ev.eventType)}</strong> · <span class="muted">${escapeHtml(ev.aggregateType)} ${escapeHtml(ev.aggregateId.slice(0, 8))}</span></div><div class="muted">${escapeHtml(ev.actorId)} · ${escapeHtml(ev.occurredAt.slice(11, 19))}Z</div></div>`).join('');
  }
}

async function refreshSelectedFolio() {
  const container = document.getElementById('folio-detail-container');
  if (!container) return;
  if (!state.selectedReservationId) {
    renderFolioView(container, null);
    return;
  }
  const folioData = await pmsApi.getFolio(state.selectedReservationId);
  renderFolioView(container, folioData, async (resId, payload) => {
    await pmsApi.postFolioCharge(resId, payload);
    showToast(`Posted ${payload.category} to folio`);
    await refreshAll();
  });
}

async function refreshTapeChart() {
  const start = document.getElementById('tape-start-date')?.value || '2026-12-09';
  const days = Number(document.getElementById('tape-days')?.value || '10');
  const tape = await pmsApi.getTapeChart(start, days);
  renderTapeChart(document.getElementById('tape-chart-container'), tape, async (resId) => {
    state.selectedReservationId = resId;
    switchTab('folios');
    populateSelects();
    await refreshSelectedFolio();
  });
}

async function refreshAll() {
  try {
    const [dash, roomsData, resData, promosData, corpsData] = await Promise.all([
      pmsApi.getDashboard(state.businessDate),
      pmsApi.getRooms(),
      pmsApi.getReservations(),
      pmsApi.getPromos(),
      pmsApi.getCorporates(),
    ]);
    state.dashboard = dash;
    state.rooms = roomsData.rooms;
    state.roomTypes = roomsData.roomTypes;
    state.reservations = resData.reservations;
    state.promos = promosData.promos;
    state.corporates = corpsData.corporates;

    populateSelects();
    renderDashboardKpis();
    renderReservationsTable();
    await Promise.all([refreshTapeChart(), refreshHousekeeping(), refreshNightAuditAndBlocks(), refreshSelectedFolio()]);
  } catch (err) {
    showToast(err.message || 'Failed to sync PMS data', true);
  }
}

function bindEvents() {
  document.querySelectorAll('.nav-item').forEach((btn) => btn.addEventListener('click', () => switchTab(btn.getAttribute('data-tab'))));
  document.getElementById('mobile-menu-btn')?.addEventListener('click', () => document.getElementById('sidebar')?.classList.toggle('open'));
  document.getElementById('refresh-all-btn')?.addEventListener('click', () => void refreshAll());
  document.getElementById('tape-reload-btn')?.addEventListener('click', () => void refreshTapeChart());
  document.getElementById('res-status-filter')?.addEventListener('change', renderReservationsTable);
  document.getElementById('res-search')?.addEventListener('input', renderReservationsTable);
  document.getElementById('hk-show-completed')?.addEventListener('change', refreshHousekeeping);

  const occSlider = document.getElementById('sim-occ-range');
  occSlider?.addEventListener('input', () => { document.getElementById('sim-occ-label').textContent = `${occSlider.value}%`; });

  document.getElementById('folio-reservation-select')?.addEventListener('change', async (ev) => {
    state.selectedReservationId = ev.currentTarget.value;
    await refreshSelectedFolio();
  });

  document.getElementById('booking-form')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const form = ev.currentTarget;
    const fd = new FormData(form);
    try {
      const created = await pmsApi.createReservation({
        guestName: String(fd.get('guestName')),
        roomTypeCode: String(fd.get('roomTypeCode')),
        otaChannel: String(fd.get('otaChannel')),
        checkInDate: String(fd.get('checkInDate')),
        checkOutDate: String(fd.get('checkOutDate')),
        corporateAccountId: String(fd.get('corporateAccountId') || ''),
        promoCode: String(fd.get('promoCode') || ''),
        allowSplitStay: fd.get('allowSplitStay') === 'on',
      });
      state.selectedReservationId = created.reservation.id;
      showToast(`Confirmed ${created.reservation.confirmationCode}${created.isSplitStay ? ' (Split-Stay)' : ''}`);
      form.reset();
      await refreshAll();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.getElementById('reservations-tbody')?.addEventListener('click', async (ev) => {
    const btn = ev.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.getAttribute('data-action');
    const id = btn.getAttribute('data-id');
    try {
      if (action === 'open-folio') {
        state.selectedReservationId = id;
        switchTab('folios');
        populateSelects();
        await refreshSelectedFolio();
        return;
      }
      if (action === 'check-in') { await pmsApi.checkIn(id); showToast('Guest checked in'); }
      else if (action === 'check-out') { await pmsApi.checkOut(id); showToast('Checked out — room turn auto-dispatched to Housekeeping'); }
      else if (action === 'cancel') { await pmsApi.cancelReservation(id); showToast('Reservation cancelled & inventory released'); }
      await refreshAll();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.getElementById('ota-webhook-form')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.currentTarget);
    try {
      const res = await pmsApi.deliverOtaWebhook({
        eventId: String(fd.get('eventId')), channel: String(fd.get('channel')), externalBookingRef: String(fd.get('externalBookingRef')),
        guestName: String(fd.get('guestName')), roomTypeCode: String(fd.get('roomTypeCode')),
        checkInDate: String(fd.get('checkInDate')), checkOutDate: String(fd.get('checkOutDate')),
      });
      document.getElementById('ota-webhook-output').textContent = JSON.stringify(res, null, 2);
      showToast(res.deduplicated ? 'Idempotent replay deduplicated' : `OTA outcome: ${res.outcome}`);
      await refreshAll();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.getElementById('yield-sim-form')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.currentTarget);
    try {
      const quote = await pmsApi.quotePricing({
        roomTypeCode: String(fd.get('roomTypeCode')), checkInDate: String(fd.get('checkInDate')), checkOutDate: String(fd.get('checkOutDate')),
        occupancyRatio: Number(fd.get('occupancyPct')) / 100, corporateAccountId: String(fd.get('corporateAccountId') || ''), promoCode: String(fd.get('promoCode') || ''),
      });
      const nightsHtml = quote.nightlyQuotes.map((n) => `<tr><td><strong>${escapeHtml(n.stayDate)}</strong></td><td>${escapeHtml(formatInr(n.baseRateMinor))}</td><td>${escapeHtml(n.appliedModifiers.join(', ') || 'BASE')}</td><td><strong>${escapeHtml(formatInr(n.finalRateMinor))}</strong></td><td>${escapeHtml(formatInr(n.taxMinor))}</td></tr>`).join('');
      document.getElementById('yield-quote-result').innerHTML = `
        <div class="kpi-strip">
          <div class="kpi-card"><div class="kpi-label">Room Subtotal (${quote.nights}n)</div><div class="kpi-value">${escapeHtml(formatInr(quote.finalSubtotalMinor))}</div></div>
          <div class="kpi-card"><div class="kpi-label">GST Total</div><div class="kpi-value">${escapeHtml(formatInr(quote.totalTaxMinor))}</div></div>
          <div class="kpi-card"><div class="kpi-label">Grand Total</div><div class="kpi-value">${escapeHtml(formatInr(quote.grandTotalMinor))}</div></div>
        </div>
        <div class="table-wrap"><table class="pms-table"><thead><tr><th>Stay Night</th><th>Base</th><th>Applied Pipeline Rules</th><th>Final</th><th>GST</th></tr></thead><tbody>${nightsHtml}</tbody></table></div>
      `;
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.getElementById('hk-tbody')?.addEventListener('click', async (ev) => {
    const btn = ev.target.closest('[data-hk]');
    if (!btn) return;
    const mode = btn.getAttribute('data-hk');
    const taskId = btn.getAttribute('data-id');
    try {
      if (mode === 'start') await pmsApi.postHousekeeping({ action: 'start', taskId, attendantId: 'Attendant-Desk' });
      else if (mode === 'clean') await pmsApi.postHousekeeping({ action: 'clean', taskId, attendantId: 'Attendant-Desk' });
      else if (mode === 'inspect-pass') await pmsApi.postHousekeeping({ action: 'inspect', taskId, approved: true, inspectorId: 'Sup-01' });
      else if (mode === 'inspect-fail') await pmsApi.postHousekeeping({ action: 'inspect', taskId, approved: false, inspectorId: 'Sup-01', notes: 'Rework requested' });
      showToast('Housekeeping workflow updated');
      await refreshAll();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.getElementById('hk-create-form')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.currentTarget);
    try {
      await pmsApi.postHousekeeping({
        action: 'create', roomId: String(fd.get('roomId')), taskType: String(fd.get('taskType')),
        assignedTo: String(fd.get('assignedTo') || '') || null, notes: String(fd.get('notes') || ''),
        isVip: fd.get('isVip') === 'on', earlyArrival: fd.get('earlyArrival') === 'on',
      });
      showToast('Housekeeping task dispatched');
      ev.currentTarget.reset();
      await refreshAll();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.getElementById('run-night-audit-btn')?.addEventListener('click', async () => {
    const bdate = document.getElementById('na-business-date')?.value || state.businessDate;
    try {
      const res = await pmsApi.runNightAudit(bdate);
      showToast(res.idempotentReplay ? `Night Audit for ${bdate} already completed (idempotent replay)` : `Night Audit ${bdate} posted ${res.run.postingsCount} stays`);
      await refreshAll();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.getElementById('release-blocks-btn')?.addEventListener('click', async () => {
    const bdate = document.getElementById('na-business-date')?.value || state.businessDate;
    try {
      const res = await pmsApi.releaseExpiredBlocks(bdate);
      showToast(`Released ${res.released.length} expired group block(s)`);
      await refreshAll();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.getElementById('blocks-list')?.addEventListener('click', async (ev) => {
    const btn = ev.target.closest('[data-block-pickup]');
    if (!btn) return;
    const guestName = window.prompt('Enter guest full name for group block pickup:', 'Siddharth Joshi');
    if (!guestName) return;
    try {
      await pmsApi.pickupBlock(btn.getAttribute('data-block-pickup'), { guestName });
      showToast(`Picked up room from group block for ${guestName}`);
      await refreshAll();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.getElementById('block-create-form')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.currentTarget);
    try {
      await pmsApi.createBlock({
        blockCode: String(fd.get('blockCode')), name: String(fd.get('name')), blockType: String(fd.get('blockType')),
        roomTypeCode: String(fd.get('roomTypeCode')), allocatedRooms: Number(fd.get('allocatedRooms')),
        negotiatedRateMinor: Math.round(Number(fd.get('rateInr')) * 100),
        startDate: String(fd.get('startDate')), endDate: String(fd.get('endDate')), cutoffDate: String(fd.get('cutoffDate')),
      });
      showToast('Group block allocated');
      ev.currentTarget.reset();
      await refreshAll();
    } catch (err) {
      showToast(err.message, true);
    }
  });
}

bindEvents();
void refreshAll();

const crudApi = async (path, options = {}) => {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
};

const crudViews = initCrudViews({
  api: crudApi,
  toast: (msg, type) => showToast(msg, type === 'error'),
});
void crudViews.reload();
document.querySelector('[data-tab="crud-manager"]')?.addEventListener('click', () => {
  void crudViews.reload();
});
