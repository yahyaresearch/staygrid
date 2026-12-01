import { escapeHtml, formatInr } from './api.js';

function renderChargeRows(charges) {
  if (!charges || charges.length === 0) {
    return '<tr><td colspan="4" class="muted">No postings on this folio yet.</td></tr>';
  }
  return charges
    .map(
      (c) => `<tr>
        <td>${escapeHtml(c.postedAt.slice(0, 10))}</td>
        <td><span class="status-badge badge-CLEAN">${escapeHtml(c.category)}</span></td>
        <td>${escapeHtml(c.description)}</td>
        <td style="text-align:right;font-weight:600;">${escapeHtml(formatInr(c.amountMinor))}</td>
      </tr>`,
    )
    .join('');
}

/**
 * Renders the Corporate Master vs. Guest Personal split-folio console with
 * an interactive charge/payment posting form.
 */
export function renderFolioView(container, folioData, onPostCharge) {
  if (!folioData) {
    container.innerHTML = '<p class="muted">Select a reservation to inspect its Corporate and Guest folios.</p>';
    return;
  }

  const corpLabel = folioData.corporateAccountId
    ? `${folioData.corporateName || folioData.corporateAccountId} (${folioData.corporateAccountId})`
    : 'No Corporate Account Linked';

  container.innerHTML = `
    <div class="kpi-strip">
      <div class="kpi-card">
        <div class="kpi-label">Guest / Confirmation</div>
        <div class="kpi-value" style="font-size:1.1rem;">${escapeHtml(folioData.guestName)}</div>
        <div class="kpi-note">${escapeHtml(folioData.confirmationCode)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Corporate Master Balance</div>
        <div class="kpi-value">${escapeHtml(formatInr(folioData.summary.corporateBalanceMinor))}</div>
        <div class="kpi-note">${escapeHtml(corpLabel)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Guest Personal Balance</div>
        <div class="kpi-value">${escapeHtml(formatInr(folioData.summary.guestBalanceMinor))}</div>
        <div class="kpi-note">Incidentals &amp; personal settlements</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Combined Net Balance</div>
        <div class="kpi-value">${escapeHtml(formatInr(folioData.summary.totalBalanceMinor))}</div>
        <div class="kpi-note">Auto-routed by charge category</div>
      </div>
    </div>

    <div class="folio-split-grid">
      <section class="folio-pane folio-pane-corp">
        <h4>Corporate Master Folio</h4>
        <div class="folio-balance">${escapeHtml(formatInr(folioData.summary.corporateBalanceMinor))}</div>
        <div class="table-wrap">
          <table class="pms-table">
            <thead><tr><th>Date</th><th>Category</th><th>Description</th><th style="text-align:right;">Amount</th></tr></thead>
            <tbody>${renderChargeRows(folioData.corporateCharges)}</tbody>
          </table>
        </div>
      </section>

      <section class="folio-pane folio-pane-guest">
        <h4>Guest Personal Folio</h4>
        <div class="folio-balance">${escapeHtml(formatInr(folioData.summary.guestBalanceMinor))}</div>
        <div class="table-wrap">
          <table class="pms-table">
            <thead><tr><th>Date</th><th>Category</th><th>Description</th><th style="text-align:right;">Amount</th></tr></thead>
            <tbody>${renderChargeRows(folioData.guestCharges)}</tbody>
          </table>
        </div>
      </section>
    </div>

    <form id="folio-post-form" class="card" style="background:#faf7f2;">
      <div class="card-header" style="margin-bottom:0.7rem;">
        <div>
          <h4>Post Folio Charge or Payment</h4>
          <p class="muted">Use negative amount or category PAYMENT to record settlement.</p>
        </div>
      </div>
      <div class="form-row-3">
        <label>
          <span>Category</span>
          <select name="category">
            <option value="MINIBAR">MINIBAR</option>
            <option value="DINING">DINING</option>
            <option value="LATE_CHECKOUT">LATE_CHECKOUT</option>
            <option value="ROOM">ROOM</option>
            <option value="TAX">TAX</option>
            <option value="PAYMENT">PAYMENT</option>
          </select>
        </label>
        <label>
          <span>Amount (INR)</span>
          <input type="number" name="amountInr" step="10" value="850" required />
        </label>
        <label>
          <span>Target Routing</span>
          <select name="explicitTarget">
            <option value="">Auto-Route by Policy</option>
            <option value="GUEST">Force GUEST</option>
            <option value="CORPORATE">Force CORPORATE</option>
          </select>
        </label>
      </div>
      <div class="form-row-2" style="margin-top:0.65rem;align-items:end;">
        <label>
          <span>Line Description</span>
          <input type="text" name="description" required value="Courtyard Lounge Refreshments" />
        </label>
        <button class="btn btn-primary" type="submit">Post to Folio</button>
      </div>
    </form>
  `;

  const form = container.querySelector('#folio-post-form');
  form?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const fd = new FormData(form);
    const category = String(fd.get('category'));
    const rawInr = Number(fd.get('amountInr'));
    const signedMinor =
      category === 'PAYMENT' && rawInr > 0
        ? -Math.round(rawInr * 100)
        : Math.round(rawInr * 100);
    const explicitTarget = String(fd.get('explicitTarget') || '');

    await onPostCharge(folioData.reservationId, {
      category,
      description: String(fd.get('description')),
      amountMinor: signedMinor,
      explicitTarget: explicitTarget || undefined,
    });
  });
}
