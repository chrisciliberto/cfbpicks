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
