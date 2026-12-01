const SVG_PLUS =
  '<svg class="svg-icon" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>';
const SVG_EDIT =
  '<svg class="svg-icon" viewBox="0 0 24 24"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>';
const SVG_TRASH =
  '<svg class="svg-icon" viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/></svg>';

const ENTITIES = [
  { key: 'room-types', label: 'Room Types' },
  { key: 'rooms', label: 'Rooms' },
  { key: 'guests', label: 'Guest Profiles' },
  { key: 'rate-plans', label: 'Rate Plans' },
];

export function initCrudViews({ api, toast }) {
  const root = document.getElementById('crud-views-root');
  if (!root) return { reload: async () => {} };

  const state = {
    activeEntity: 'room-types',
    items: [],
    editingItem: null,
    search: '',
  };

  async function loadItems() {
    const query =
      state.activeEntity === 'guests' && state.search
        ? `?q=${encodeURIComponent(state.search)}`
        : '';
    const res = await api(`/api/crud/${state.activeEntity}${query}`);
    state.items = res.items || [];
    render();
  }

  function renderFormFields() {
    const item = state.editingItem || {};
    const isEdit = Boolean(state.editingItem);

    if (state.activeEntity === 'room-types') {
      return `
        <label><span>Code</span><input name="code" required ${isEdit ? 'readonly' : ''} value="${item.code || ''}" placeholder="e.g. SUITE" /></label>
        <label><span>Name</span><input name="name" required value="${item.name || ''}" placeholder="Executive Suite" /></label>
        <div class="form-row-2">
          <label><span>Base Rate (minor)</span><input type="number" name="baseRateMinor" required min="1" value="${item.baseRateMinor || 25000}" /></label>
          <label><span>Floor Rate (minor)</span><input type="number" name="floorRateMinor" required min="1" value="${item.floorRateMinor || 18000}" /></label>
        </div>
        <label><span>Max Occupancy</span><input type="number" name="maxOccupancy" required min="1" value="${item.maxOccupancy || 2}" /></label>
      `;
    }
    if (state.activeEntity === 'rooms') {
      return `
        <label><span>Room Number</span><input name="roomNumber" required value="${item.roomNumber || ''}" placeholder="e.g. 401" /></label>
        <div class="form-row-2">
          <label><span>Room Type Code</span><input name="roomTypeCode" required value="${item.roomTypeCode || 'DELUXE'}" /></label>
          <label><span>Floor Number</span><input type="number" name="floorNumber" required min="0" value="${item.floorNumber ?? 4}" /></label>
        </div>
        <label><span>Housekeeping State</span>
          <select name="housekeepingState">
            ${['CLEAN', 'DIRTY', 'INSPECTED', 'OUT_OF_ORDER']
              .map((s) => `<option value="${s}" ${item.housekeepingState === s ? 'selected' : ''}>${s}</option>`)
              .join('')}
          </select>
        </label>
      `;
    }
    if (state.activeEntity === 'guests') {
      return `
        <label><span>Full Name</span><input name="fullName" required value="${item.fullName || ''}" placeholder="e.g. Marcus Sterling" /></label>
        <div class="form-row-2">
          <label><span>Email</span><input type="email" name="email" required value="${item.email || ''}" placeholder="guest@example.com" /></label>
          <label><span>Phone</span><input name="phone" value="${item.phone || ''}" placeholder="+1-555-0100" /></label>
        </div>
        <div class="form-row-2">
          <label><span>Loyalty Tier</span>
            <select name="loyaltyTier">
              ${['STANDARD', 'SILVER', 'GOLD', 'PLATINUM']
                .map((t) => `<option value="${t}" ${item.loyaltyTier === t ? 'selected' : ''}>${t}</option>`)
                .join('')}
            </select>
          </label>
          <label><span>Nationality</span><input name="nationality" value="${item.nationality || ''}" placeholder="US" /></label>
        </div>
        <label class="checkbox-row"><input type="checkbox" name="vipFlag" ${item.vipFlag ? 'checked' : ''} /><span>VIP Guest</span></label>
        <label><span>Notes</span><input name="notes" value="${item.notes || ''}" placeholder="Preferences or special requests" /></label>
      `;
    }
    return `
      <label><span>Rate Plan Code</span><input name="code" required ${isEdit ? 'readonly' : ''} value="${item.code || ''}" placeholder="e.g. CORP_BB" /></label>
      <label><span>Name</span><input name="name" required value="${item.name || ''}" placeholder="Corporate Bed &amp; Breakfast" /></label>
      <div class="form-row-2">
        <label><span>Room Type Code</span><input name="roomTypeCode" required value="${item.roomTypeCode || 'DELUXE'}" /></label>
        <label><span>Base Rate (minor)</span><input type="number" name="baseRateMinor" required min="1" value="${item.baseRateMinor || 20000}" /></label>
      </div>
      <div class="form-row-2">
        <label><span>Meal Plan</span>
          <select name="mealPlan">
            ${['ROOM_ONLY', 'BREAKFAST', 'HALF_BOARD', 'ALL_INCLUSIVE']
              .map((m) => `<option value="${m}" ${item.mealPlan === m ? 'selected' : ''}>${m}</option>`)
              .join('')}
          </select>
        </label>
        <label><span>Cancellation</span>
          <select name="cancellationPolicy">
            ${['FLEXIBLE', 'MODERATE', 'NON_REFUNDABLE']
              .map((c) => `<option value="${c}" ${item.cancellationPolicy === c ? 'selected' : ''}>${c}</option>`)
              .join('')}
          </select>
        </label>
      </div>
    `;
  }

  function getItemId(item) {
    return state.activeEntity === 'room-types' || state.activeEntity === 'rate-plans'
      ? item.code
      : item.id;
  }

  function renderTableRows() {
    if (state.items.length === 0) {
      return '<tr><td colspan="6" class="muted">No records found. Use the form on the right to create one.</td></tr>';
    }
    return state.items
      .map((item) => {
        const id = getItemId(item);
        let cols = '';
        if (state.activeEntity === 'room-types') {
          cols = `<td><strong>${item.code}</strong></td><td>${item.name}</td><td>${item.baseRateMinor}</td><td>${item.floorRateMinor}</td><td>${item.maxOccupancy}</td>`;
        } else if (state.activeEntity === 'rooms') {
          cols = `<td><strong>${item.roomNumber}</strong></td><td>${item.roomTypeCode}</td><td>Floor ${item.floorNumber}</td><td>${item.housekeepingState}</td><td>${item.id}</td>`;
        } else if (state.activeEntity === 'guests') {
          cols = `<td><strong>${item.fullName}</strong></td><td>${item.email}</td><td>${item.loyaltyTier}</td><td>${item.vipFlag ? 'VIP' : 'Standard'}</td><td>${item.phone || '-'}</td>`;
        } else {
          cols = `<td><strong>${item.code}</strong></td><td>${item.name}</td><td>${item.roomTypeCode}</td><td>${item.baseRateMinor}</td><td>${item.mealPlan}</td>`;
        }
        return `
          <tr>
            ${cols}
            <td>
              <div class="crud-actions">
                <button type="button" class="btn btn-secondary btn-sm" data-crud-edit="${id}">${SVG_EDIT} Edit</button>
                <button type="button" class="btn btn-danger btn-sm" data-crud-delete="${id}">${SVG_TRASH} Delete</button>
              </div>
            </td>
          </tr>
        `;
      })
      .join('');
  }

  function renderTableHeaders() {
    if (state.activeEntity === 'room-types') {
      return '<th>Code</th><th>Name</th><th>Base Rate</th><th>Floor Rate</th><th>Max Occ</th><th>Actions</th>';
    }
    if (state.activeEntity === 'rooms') {
      return '<th>Room #</th><th>Type</th><th>Floor</th><th>State</th><th>ID</th><th>Actions</th>';
    }
    if (state.activeEntity === 'guests') {
      return '<th>Name</th><th>Email</th><th>Loyalty</th><th>VIP</th><th>Phone</th><th>Actions</th>';
    }
    return '<th>Code</th><th>Name</th><th>Room Type</th><th>Base Rate</th><th>Meal Plan</th><th>Actions</th>';
  }

  function render() {
    const activeLabel = ENTITIES.find((e) => e.key === state.activeEntity)?.label || 'Records';
    root.innerHTML = `
      <div class="crud-subnav">
        ${ENTITIES.map(
          (e) => `<button type="button" class="crud-subtab ${e.key === state.activeEntity ? 'active' : ''}" data-crud-tab="${e.key}">${e.label}</button>`,
        ).join('')}
      </div>
      <div class="grid-two-wide">
        <article class="card card-accent">
          <div class="crud-toolbar">
            <div>
              <h3>${activeLabel}</h3>
              <p class="muted">Create, inspect, update, and delete ${activeLabel.toLowerCase()}.</p>
            </div>
            <div class="inline-controls">
              ${
                state.activeEntity === 'guests'
                  ? `<input type="search" id="crud-guest-search" class="crud-search" placeholder="Search guests..." value="${state.search}" />`
                  : ''
              }
              <button type="button" class="btn btn-secondary" id="crud-new-btn">${SVG_PLUS} New ${activeLabel.slice(0, -1)}</button>
            </div>
          </div>
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr>${renderTableHeaders()}</tr></thead>
              <tbody>${renderTableRows()}</tbody>
            </table>
          </div>
        </article>

        <article class="card card-accent">
          <div class="card-header">
            <div>
              <h3>${state.editingItem ? 'Edit Record' : 'Create Record'}</h3>
              <p class="muted">${state.editingItem ? `Updating ${getItemId(state.editingItem)}` : `Add a new entry to ${activeLabel}`}</p>
            </div>
          </div>
          <form id="crud-entity-form" class="stack-form">
            ${renderFormFields()}
            <div class="inline-controls">
              <button type="submit" class="btn btn-primary">${state.editingItem ? 'Save Changes' : 'Create Record'}</button>
              ${state.editingItem ? '<button type="button" class="btn btn-secondary" id="crud-cancel-edit">Cancel</button>' : ''}
            </div>
          </form>
        </article>
      </div>
    `;

    root.querySelectorAll('[data-crud-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.activeEntity = btn.getAttribute('data-crud-tab');
        state.editingItem = null;
        state.search = '';
        loadItems();
      });
    });

    const searchInput = document.getElementById('crud-guest-search');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        state.search = e.target.value;
        loadItems();
      });
    }

    document.getElementById('crud-new-btn')?.addEventListener('click', () => {
      state.editingItem = null;
      render();
    });

    document.getElementById('crud-cancel-edit')?.addEventListener('click', () => {
      state.editingItem = null;
      render();
    });

    root.querySelectorAll('[data-crud-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-crud-edit');
        state.editingItem = state.items.find((item) => getItemId(item) === id) || null;
        render();
      });
    });

    root.querySelectorAll('[data-crud-delete]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-crud-delete');
        try {
          await api(`/api/crud/${state.activeEntity}/${encodeURIComponent(id)}`, {
            method: 'DELETE',
          });
          if (state.editingItem && getItemId(state.editingItem) === id) {
            state.editingItem = null;
          }
          toast(`Deleted ${id}`, 'success');
          await loadItems();
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });

    document.getElementById('crud-entity-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const payload = Object.fromEntries(fd.entries());
      if (payload.baseRateMinor !== undefined) payload.baseRateMinor = Number(payload.baseRateMinor);
      if (payload.floorRateMinor !== undefined) payload.floorRateMinor = Number(payload.floorRateMinor);
      if (payload.maxOccupancy !== undefined) payload.maxOccupancy = Number(payload.maxOccupancy);
      if (payload.floorNumber !== undefined) payload.floorNumber = Number(payload.floorNumber);
      if (state.activeEntity === 'guests') {
        payload.vipFlag = fd.get('vipFlag') === 'on';
      }

      try {
        if (state.editingItem) {
          const id = getItemId(state.editingItem);
          await api(`/api/crud/${state.activeEntity}/${encodeURIComponent(id)}`, {
            method: 'PUT',
            body: JSON.stringify(payload),
          });
          toast(`Updated ${id}`, 'success');
        } else {
          await api(`/api/crud/${state.activeEntity}`, {
            method: 'POST',
            body: JSON.stringify(payload),
          });
          toast('Created record', 'success');
        }
        state.editingItem = null;
        await loadItems();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  }

  return { reload: loadItems };
}
