import { escapeHtml } from './api.js';

function formatShortDate(isoDate) {
  const dt = new Date(`${isoDate}T00:00:00Z`);
  return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

function addDays(isoDate, delta) {
  const ms = Date.parse(`${isoDate}T00:00:00Z`) + delta * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Renders the interactive room-timeline tape chart supporting half-open
 * [check-in, check-out) segments, split-stay indicators, and housekeeping dots.
 */
export function renderTapeChart(container, tapeData, onSelectReservation) {
  if (!tapeData || !tapeData.rooms || tapeData.rooms.length === 0) {
    container.innerHTML = '<p class="muted" style="padding:1rem;">No rooms available.</p>';
    return;
  }

  const dates = tapeData.dates;
  const windowStart = dates[0];
  const windowEnd = addDays(dates[dates.length - 1], 1);
  const typeMap = new Map(tapeData.roomTypes.map((rt) => [rt.code, rt]));

  const barsByRoom = new Map();
  for (const bar of tapeData.bars) {
    const list = barsByRoom.get(bar.roomId) || [];
    list.push(bar);
    barsByRoom.set(bar.roomId, list);
  }

  const headerCells = dates
    .map((d) => {
      const dow = new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
      return `<th><div>${escapeHtml(dow)}</div><div class="tape-room-sub">${escapeHtml(formatShortDate(d))}</div></th>`;
    })
    .join('');

  const bodyRows = tapeData.rooms
    .map((room) => {
      const rt = typeMap.get(room.roomTypeCode);
      const roomBars = (barsByRoom.get(room.id) || []).sort((a, b) => a.startDate.localeCompare(b.startDate));
      const cells = [];
      let idx = 0;

      while (idx < dates.length) {
        const cellDate = dates[idx];
        const bar = roomBars.find((b) => {
          const effStart = b.startDate < windowStart ? windowStart : b.startDate;
          return effStart === cellDate;
        });

        if (bar) {
          const effStart = bar.startDate < windowStart ? windowStart : bar.startDate;
          const effEnd = bar.endDate > windowEnd ? windowEnd : bar.endDate;
          const startIdx = dates.indexOf(effStart);
          let span = 0;
          for (let j = startIdx; j < dates.length; j += 1) {
            if (dates[j] < effEnd) {
              span += 1;
            }
          }
          span = Math.max(1, span);
          const splitNote = bar.isSplitSegment
            ? ` <span class="bar-split-tag">[Split ${bar.segmentIndex}/${bar.totalSegments}]</span>`
            : '';

          cells.push(
            `<td colspan="${span}">
              <button
                type="button"
                class="tape-bar-btn bar-${escapeHtml(bar.status)}"
                data-reservation-id="${escapeHtml(bar.reservationId)}"
                title="${escapeHtml(bar.guestName)} (${escapeHtml(bar.confirmationCode)}) · ${escapeHtml(bar.startDate)} → ${escapeHtml(bar.endDate)}"
              >
                <span>${escapeHtml(bar.guestName)}${splitNote}</span>
              </button>
            </td>`,
          );
          idx += span;
        } else {
          cells.push('<td></td>');
          idx += 1;
        }
      }

      return `<tr>
        <th class="tape-room-col">
          <div class="tape-room-title">
            <span>Rm ${escapeHtml(room.roomNumber)}</span>
            <span class="hk-dot hk-${escapeHtml(room.housekeepingState)}" title="${escapeHtml(room.housekeepingState)}"></span>
          </div>
          <div class="tape-room-sub">${escapeHtml(room.roomTypeCode)} · ${escapeHtml(rt ? rt.name.split(' ')[0] : '')}</div>
        </th>
        ${cells.join('')}
      </tr>`;
    })
    .join('');

  container.innerHTML = `
    <table class="tape-grid">
      <thead>
        <tr>
          <th class="tape-room-col">Room</th>
          ${headerCells}
        </tr>
      </thead>
      <tbody>
        ${bodyRows}
      </tbody>
    </table>
  `;

  container.querySelectorAll('[data-reservation-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-reservation-id');
      if (id && onSelectReservation) {
        onSelectReservation(id);
      }
    });
  });
}
