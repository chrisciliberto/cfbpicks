// College football playoff confidence pick pool.
// Zero-dependency Node server: serves the static pages in /public and a small JSON API.
// Data lives in a single JSON file (DATA_DIR/db.json).

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'changeme';
const PUBLIC_DIR = path.join(__dirname, 'public');

if (ADMIN_PASSWORD === 'changeme') {
  console.warn('WARNING: ADMIN_PASSWORD is not set; using the default "changeme".');
}

// ---------- storage ----------

function loadDb() {
  try {
    return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    return { rounds: [], entries: [] };
  }
}

function saveDb(db) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE);
}

let db = loadDb();

// ---------- helpers ----------

const newId = () => crypto.randomBytes(5).toString('hex');
const nameKey = (name) => String(name).trim().toLowerCase().replace(/\s+/g, ' ');
const hashPin = (pin, salt) => crypto.createHash('sha256').update(salt + ':' + pin).digest('hex');

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function num(v) {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// Result of a game for the spread and the total, or null while it has no final score.
// spreadA is Team A's line (e.g. -6.5 means Team A is favored by 6.5).
function gameResult(game) {
  if (game.scoreA === null || game.scoreB === null || game.scoreA === undefined || game.scoreB === undefined) {
    return null;
  }
  const margin = game.scoreA + game.spreadA - game.scoreB;
  const total = game.scoreA + game.scoreB;
  return {
    spread: margin > 0 ? 'a' : margin < 0 ? 'b' : 'push',
    total: total > game.total ? 'over' : total < game.total ? 'under' : 'push',
  };
}

// Score one entry. Returns per-pick outcomes and totals.
function scoreEntry(round, entry) {
  let points = 0, wins = 0, losses = 0, pushes = 0, pending = 0;
  const outcomes = {};
  for (const game of round.games) {
    const pick = entry.picks[game.id];
    if (!pick) continue;
    const res = gameResult(game);
    const o = {};
    for (const [kind, side, conf] of [['spread', pick.spread, pick.spreadConf], ['total', pick.total, pick.totalConf]]) {
      if (!res) { o[kind] = 'pending'; pending += conf; continue; }
      if (res[kind] === 'push') { o[kind] = 'push'; pushes++; }
      else if (res[kind] === side) { o[kind] = 'win'; wins++; points += conf; }
      else { o[kind] = 'loss'; losses++; }
    }
    outcomes[game.id] = o;
  }
  return { points, wins, losses, pushes, pendingPoints: pending, outcomes };
}

function standings() {
  const players = new Map();
  for (const round of db.rounds) {
    for (const entry of db.entries.filter((e) => e.roundId === round.id)) {
      const key = nameKey(entry.name);
      if (!players.has(key)) {
        players.set(key, { name: entry.name, points: 0, wins: 0, losses: 0, pushes: 0, pendingPoints: 0, rounds: {} });
      }
      const p = players.get(key);
      const s = scoreEntry(round, entry);
      p.points += s.points;
      p.wins += s.wins;
      p.losses += s.losses;
      p.pushes += s.pushes;
      p.pendingPoints += s.pendingPoints;
      p.rounds[round.id] = s.points;
    }
  }
  return [...players.values()].sort((a, b) => b.points - a.points || b.wins - a.wins || a.name.localeCompare(b.name));
}

// Public view of everything. Picks for a round stay hidden until the commissioner locks it.
function publicState() {
  const rounds = db.rounds.map((round) => {
    const entries = db.entries.filter((e) => e.roundId === round.id);
    const showPicks = round.status !== 'open';
    return {
      id: round.id,
      name: round.name,
      status: round.status,
      games: round.games.map((g) => ({ ...g, result: gameResult(g) })),
      entries: entries.map((e) => {
        const out = { name: e.name, submittedAt: e.submittedAt };
        if (showPicks) {
          const s = scoreEntry(round, e);
          out.picks = e.picks;
          out.points = s.points;
          out.outcomes = s.outcomes;
        }
        return out;
      }),
    };
  });
  return { rounds, standings: standings() };
}

function findRound(id) {
  const round = db.rounds.find((r) => r.id === id);
  if (!round) throw new HttpError(404, 'Round not found.');
  return round;
}

function checkPin(entry, pin) {
  if (!entry) return;
  if (hashPin(String(pin), entry.salt) !== entry.pinHash) {
    throw new HttpError(403, 'That name already has picks for this round and the PIN does not match.');
  }
}

function validatePicks(round, picks) {
  if (!picks || typeof picks !== 'object') throw new HttpError(400, 'Missing picks.');
  const n = round.games.length * 2;
  const used = new Set();
  const clean = {};
  for (const game of round.games) {
    const p = picks[game.id];
    const label = `${game.teamA} vs ${game.teamB}`;
    if (!p) throw new HttpError(400, `Missing picks for ${label}.`);
    if (p.spread !== 'a' && p.spread !== 'b') throw new HttpError(400, `Pick a side against the spread for ${label}.`);
    if (p.total !== 'over' && p.total !== 'under') throw new HttpError(400, `Pick over or under for ${label}.`);
    for (const c of [p.spreadConf, p.totalConf]) {
      if (!Number.isInteger(c) || c < 1 || c > n) throw new HttpError(400, `Confidence values must be whole numbers from 1 to ${n}.`);
      if (used.has(c)) throw new HttpError(400, `Confidence ${c} is used more than once. Each value 1-${n} must be used exactly once.`);
      used.add(c);
    }
    clean[game.id] = { spread: p.spread, spreadConf: p.spreadConf, total: p.total, totalConf: p.totalConf };
  }
  return clean;
}

function cleanGames(games) {
  if (!Array.isArray(games)) throw new HttpError(400, 'Games must be a list.');
  return games.map((g) => {
    const teamA = String(g.teamA || '').trim();
    const teamB = String(g.teamB || '').trim();
    const spreadA = num(g.spreadA);
    const total = num(g.total);
    if (!teamA || !teamB) throw new HttpError(400, 'Every game needs two teams.');
    if (spreadA === null) throw new HttpError(400, `Enter a spread for ${teamA} vs ${teamB}.`);
    if (total === null) throw new HttpError(400, `Enter an over/under for ${teamA} vs ${teamB}.`);
    return {
      id: g.id || newId(),
      teamA,
      teamB,
      spreadA,
      total,
      info: String(g.info || '').trim(),
      scoreA: num(g.scoreA),
      scoreB: num(g.scoreB),
    };
  });
}

// ---------- routes ----------

function requireAdmin(req) {
  if (!safeEqual(req.headers['x-admin-password'] || '', ADMIN_PASSWORD)) {
    throw new HttpError(401, 'Wrong commissioner password.');
  }
}

const routes = {
  'GET /api/state': () => publicState(),

  // Load an existing entry so a player can edit their picks.
  'POST /api/my-picks': (body) => {
    const round = findRound(body.roundId);
    const entry = db.entries.find((e) => e.roundId === round.id && nameKey(e.name) === nameKey(body.name || ''));
    if (!entry) return { picks: null };
    checkPin(entry, body.pin);
    return { picks: entry.picks, name: entry.name };
  },

  'POST /api/picks': (body) => {
    const round = findRound(body.roundId);
    if (round.status !== 'open') throw new HttpError(400, 'This round is locked. No more picks.');
    const name = String(body.name || '').trim().replace(/\s+/g, ' ');
    const pin = String(body.pin || '');
    if (!name || name.length > 40) throw new HttpError(400, 'Enter your name (40 characters max).');
    if (!/^\d{4,8}$/.test(pin)) throw new HttpError(400, 'PIN must be 4-8 digits.');
    const picks = validatePicks(round, body.picks);
    let entry = db.entries.find((e) => e.roundId === round.id && nameKey(e.name) === nameKey(name));
    if (entry) {
      checkPin(entry, pin);
      entry.picks = picks;
      entry.submittedAt = new Date().toISOString();
    } else {
      const salt = newId();
      entry = { roundId: round.id, name, salt, pinHash: hashPin(pin, salt), picks, submittedAt: new Date().toISOString() };
      db.entries.push(entry);
    }
    saveDb(db);
    return { ok: true };
  },

  'POST /api/admin/login': (body, req) => { requireAdmin(req); return { ok: true }; },

  'POST /api/admin/rounds': (body, req) => {
    requireAdmin(req);
    const name = String(body.name || '').trim();
    if (!name) throw new HttpError(400, 'Give the round a name.');
    const round = { id: newId(), name, status: 'open', games: [] };
    db.rounds.push(round);
    saveDb(db);
    return round;
  },

  'POST /api/admin/round': (body, req) => {
    requireAdmin(req);
    const round = findRound(body.id);
    if (body.name !== undefined) round.name = String(body.name).trim() || round.name;
    if (body.status !== undefined) {
      if (!['open', 'locked'].includes(body.status)) throw new HttpError(400, 'Bad status.');
      round.status = body.status;
    }
    if (body.games !== undefined) round.games = cleanGames(body.games);
    saveDb(db);
    return round;
  },

  'POST /api/admin/delete-round': (body, req) => {
    requireAdmin(req);
    findRound(body.id);
    db.rounds = db.rounds.filter((r) => r.id !== body.id);
    db.entries = db.entries.filter((e) => e.roundId !== body.id);
    saveDb(db);
    return { ok: true };
  },

  'POST /api/admin/delete-entry': (body, req) => {
    requireAdmin(req);
    const before = db.entries.length;
    db.entries = db.entries.filter((e) => !(e.roundId === body.roundId && nameKey(e.name) === nameKey(body.name || '')));
    if (db.entries.length === before) throw new HttpError(404, 'Entry not found.');
    saveDb(db);
    return { ok: true };
  },

  // Admin view of a round, including who has submitted (picks of open rounds stay private).
  'POST /api/admin/state': (body, req) => {
    requireAdmin(req);
    return { rounds: db.rounds, entries: db.entries.map((e) => ({ roundId: e.roundId, name: e.name, submittedAt: e.submittedAt })) };
  },
};

// ---------- static files ----------

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const PAGES = { '/': 'index.html', '/picks': 'picks.html', '/admin': 'admin.html' };

function serveStatic(req, res, pathname) {
  const file = PAGES[pathname] || pathname.slice(1);
  const full = path.join(PUBLIC_DIR, file);
  if (!full.startsWith(PUBLIC_DIR + path.sep)) return send(res, 404, 'Not found', 'text/plain');
  fs.readFile(full, (err, data) => {
    if (err) return send(res, 404, 'Not found', 'text/plain');
    send(res, 200, data, MIME[path.extname(full)] || 'application/octet-stream');
  });
}

function send(res, status, body, type) {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 1e6) { reject(new HttpError(413, 'Too large')); req.destroy(); }
    });
    req.on('end', () => {
      if (!data) return resolve({});
      try { resolve(JSON.parse(data)); } catch { reject(new HttpError(400, 'Bad JSON')); }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  const handler = routes[`${req.method} ${pathname}`];
  if (!handler) {
    if (req.method === 'GET' && !pathname.startsWith('/api/')) return serveStatic(req, res, pathname);
    return send(res, 404, JSON.stringify({ error: 'Not found' }), 'application/json');
  }
  try {
    const body = req.method === 'POST' ? await readBody(req) : {};
    const result = handler(body, req);
    send(res, 200, JSON.stringify(result), 'application/json');
  } catch (e) {
    const status = e.status || 500;
    if (status === 500) console.error(e);
    send(res, status, JSON.stringify({ error: status === 500 ? 'Server error' : e.message }), 'application/json');
  }
});

server.listen(PORT, () => console.log(`Pick pool running at http://localhost:${PORT}`));
