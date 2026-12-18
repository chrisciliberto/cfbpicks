async function api(path, body, headers = {}) {
  const res = await fetch(path, body === undefined ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtLine = (n) => (n === 0 ? 'PK' : n > 0 ? `+${n}` : `${n}`);

// Labels for a game's picks, e.g. "Ohio State -6.5" / "O 52.5".
function spreadLabel(g, side) {
  return side === 'a' ? `${g.teamA} ${fmtLine(g.spreadA)}` : `${g.teamB} ${fmtLine(-g.spreadA)}`;
}
function totalLabel(g, side) {
  return `${side === 'over' ? 'Over' : 'Under'} ${g.total}`;
}

function showMsg(el, text, kind = 'err') {
  el.className = `msg ${kind}`;
  el.textContent = text;
  el.classList.remove('hidden');
}

// One player's picks for a game, colored by result once the game is final.
function pickCell(g, pick, outcome) {
  if (!pick) return '<span class="muted">—</span>';
  const o = outcome || {};
  const cls = (k) => (o[k] && o[k] !== 'pending' ? o[k] : '');
  return `<span class="cell ${cls('spread')}">${esc(spreadLabel(g, pick.spread))} <b>(${pick.spreadConf})</b></span><br>` +
         `<span class="cell ${cls('total')}">${esc(totalLabel(g, pick.total))} <b>(${pick.totalConf})</b></span>`;
}

// "Fri, Dec 18, 7:30 PM" in the viewer's own time zone.
const fmtTime = (iso) => new Date(iso).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });

// ISO time -> value for an <input type="datetime-local"> in the viewer's time zone.
function toLocalInput(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
