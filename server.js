// College football playoff confidence pick pool.
// Zero-dependency Node server: serves the static pages in /public and a small JSON API.
// Data lives in a single JSON file (DATA_DIR/db.json).

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
// On Railway, a volume attached to the service sets RAILWAY_VOLUME_MOUNT_PATH; store data there.
const DATA_DIR = process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'changeme';
const PUBLIC_DIR = path.join(__dirname, 'public');
const ON_RAILWAY = Boolean(process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_ENVIRONMENT);

if (!process.env.ADMIN_PASSWORD) {
  if (ON_RAILWAY) {
    // Don't run a public site where anyone can log in as commissioner with the default password.
    console.error('ERROR: Set the ADMIN_PASSWORD variable on this Railway service, then redeploy.');
    process.exit(1);
  }
  console.warn('WARNING: ADMIN_PASSWORD is not set; using the default "changeme".');
}
// On Railway, data only survives a deploy if it lives on an attached volume.
const PERSISTENT = !ON_RAILWAY || Boolean(process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH);
if (!PERSISTENT) {
  console.warn('WARNING: No volume is attached. Picks will be lost on every redeploy. Attach a volume to this service.');
}
console.log(`Storing data in ${DB_FILE}`);

// ---------- storage ----------

function loadDb() {
  try {
    return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    return { players: [], rounds: [], entries: [] };
  }
}

function saveDb(db) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE);
}

let db = loadDb();
db.players = db.players || [];
db.settings = { signupsOpen: true, ...db.settings };
// A line drawn on the leaderboard above the bottom few players.
const DEFAULT_CUT_LINE = { label: 'Relegation Zone', count: 3 };
db.settings.cutLine = { ...DEFAULT_CUT_LINE, ...db.settings.cutLine };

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
  let bestWin = null, worstLoss = null;
  const outcomes = {};
  const describe = (game, kind, side, conf) => ({
    round: round.name, kind, side, conf,
    game: { teamA: game.teamA, teamB: game.teamB, spreadA: game.spreadA, total: game.total },
  });
  for (const game of round.games) {
    const pick = entry.picks[game.id];
    if (!pick) continue;
    const res = gameResult(game);
    const o = {};
    for (const [kind, side, conf] of [['spread', pick.spread, pick.spreadConf], ['total', pick.total, pick.totalConf]]) {
      if (!res) { o[kind] = 'pending'; pending += conf; continue; }
      if (res[kind] === 'push') { o[kind] = 'push'; pushes++; }
      else if (res[kind] === side) {
        o[kind] = 'win'; wins++; points += conf;
        if (!bestWin || conf > bestWin.conf) bestWin = describe(game, kind, side, conf);
      } else {
        o[kind] = 'loss'; losses++;
        if (!worstLoss || conf > worstLoss.conf) worstLoss = describe(game, kind, side, conf);
      }
    }
    outcomes[game.id] = o;
  }
  return { points, wins, losses, pushes, pendingPoints: pending, outcomes, bestWin, worstLoss };
}

function standings() {
  const players = new Map();
  for (const round of db.rounds) {
    for (const entry of db.entries.filter((e) => e.roundId === round.id)) {
      const key = nameKey(entry.name);
      if (!players.has(key)) {
        players.set(key, { name: entry.name, points: 0, wins: 0, losses: 0, pushes: 0, pendingPoints: 0, rounds: {}, bestWin: null, worstLoss: null });
      }
      const p = players.get(key);
      const s = scoreEntry(round, entry);
      p.points += s.points;
      p.wins += s.wins;
      p.losses += s.losses;
      p.pushes += s.pushes;
      p.pendingPoints += s.pendingPoints;
      p.rounds[round.id] = s.points;
      // Season-long highlights; on a tie the later round's pick wins.
      if (s.bestWin && (!p.bestWin || s.bestWin.conf >= p.bestWin.conf)) p.bestWin = s.bestWin;
      if (s.worstLoss && (!p.worstLoss || s.worstLoss.conf >= p.worstLoss.conf)) p.worstLoss = s.worstLoss;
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
      lockAt: round.lockAt || null,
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
  return { rounds, standings: standings(), cutLine: db.settings.cutLine };
}

// Lock any open round whose "picks close" time has passed. Runs before every request and every 15 seconds.
function applyAutoLocks() {
  let changed = false;
  for (const round of db.rounds) {
    if (round.status === 'open' && round.lockAt && Date.parse(round.lockAt) <= Date.now()) {
      round.status = 'locked';
      changed = true;
      console.log(`Auto-locked "${round.name}" (picks closed at ${round.lockAt})`);
    }
  }
  if (changed) saveDb(db);
}
setInterval(applyAutoLocks, 15 * 1000).unref();

function parseLockAt(v) {
  if (v === null || v === undefined || v === '') return null;
  const t = Date.parse(v);
  if (Number.isNaN(t)) throw new HttpError(400, 'Bad "picks close" time.');
  return new Date(t).toISOString();
}

// ---------- live scores ----------
// Scores come from the open-source NCAA API (github.com/henrygd/ncaa-api), which serves ncaa.com's scoreboard.
// It is only fetched when someone opens the Live page or taps refresh, and one result is shared for 30 seconds.
const LIVE_URL = process.env.LIVE_SCORES_URL || 'https://ncaa-api.henrygd.me/scoreboard/football/fbs';
const LIVE_CACHE_MS = 30 * 1000;
let liveCache = { at: 0, games: null, pending: null };

async function fetchScoreboard() {
  if (liveCache.games && Date.now() - liveCache.at < LIVE_CACHE_MS) return liveCache;
  if (!liveCache.pending) {
    liveCache.pending = (async () => {
      try {
        const res = await fetch(LIVE_URL, { signal: AbortSignal.timeout(8000), headers: { Accept: 'application/json' } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        liveCache = { at: Date.now(), games: (data.games || []).map((x) => x.game), pending: null };
      } catch (e) {
        console.error('Live scores unavailable:', e.message);
        liveCache.pending = null;
        throw new HttpError(502, 'Live scores are unavailable right now. Try again in a minute.');
      }
    })();
  }
  await liveCache.pending;
  return liveCache;
}

// "Boise State" ~ "Boise St.", "Miami" ~ "Miami (FL)".
const normTeam = (s) => String(s || '').toLowerCase().replace(/&/g, 'and').replace(/\bstate\b/g, 'st').replace(/[^a-z0-9() ]/g, '').replace(/\s+/g, ' ').trim();
function teamMatches(poolName, side) {
  const p = normTeam(poolName);
  const short = normTeam(side.names.short);
  return p === short || p === short.replace(/\s*\(.*\)$/, '') || p === normTeam(side.names.seo.replace(/-/g, ' '));
}

// A pool game matches a feed game when both teams match, in either order.
function liveFor(game, feed) {
  for (const f of feed) {
    let aSide, bSide;
    if (teamMatches(game.teamA, f.away) && teamMatches(game.teamB, f.home)) [aSide, bSide] = [f.away, f.home];
    else if (teamMatches(game.teamA, f.home) && teamMatches(game.teamB, f.away)) [aSide, bSide] = [f.home, f.away];
    else continue;
    return {
      state: f.gameState, // pre | live | final
      period: f.currentPeriod,
      clock: f.contestClock,
      scoreA: aSide.score === '' ? null : Number(aSide.score),
      scoreB: bSide.score === '' ? null : Number(bSide.score),
      kickoff: f.startTimeEpoch ? new Date(Number(f.startTimeEpoch) * 1000).toISOString() : null,
    };
  }
  return null;
}

function findRound(id) {
  const round = db.rounds.find((r) => r.id === id);
  if (!round) throw new HttpError(404, 'Round not found.');
  return round;
}

function findPlayer(name) {
  return db.players.find((p) => nameKey(p.name) === nameKey(name || ''));
}

const newPin = () => String(crypto.randomInt(0, 10000)).padStart(4, '0');

function setPin(player) {
  const pin = newPin();
  player.salt = newId();
  player.pinHash = hashPin(pin, player.salt);
  return pin;
}

// Slow down PIN guessing: 10 wrong PINs for a player locks them out for 15 minutes.
const failures = new Map();
const MAX_FAILURES = 10;
const LOCKOUT_MS = 15 * 60 * 1000;

// Returns the signed-up player for this name and PIN, or throws.
function authPlayer(name, pin) {
  const player = findPlayer(name);
  if (!player) throw new HttpError(404, "That name isn't signed up yet. Sign up first to get your PIN.");
  const key = nameKey(player.name);
  const f = failures.get(key);
  if (f && f.count >= MAX_FAILURES && Date.now() - f.last < LOCKOUT_MS) {
    throw new HttpError(429, 'Too many wrong PINs. Try again in 15 minutes, or ask the commissioner to reset your PIN.');
  }
  if (hashPin(String(pin || ''), player.salt) !== player.pinHash) {
    const count = f && Date.now() - f.last < LOCKOUT_MS ? f.count + 1 : 1;
    failures.set(key, { count, last: Date.now() });
    throw new HttpError(403, 'Wrong PIN.');
  }
  failures.delete(key);
  return player;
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

  // Live score, quarter and clock for the games of every round that still has unscored games.
  'GET /api/live': async () => {
    const { at, games: feed } = await fetchScoreboard();
    const rounds = db.rounds
      .filter((r) => r.games.some((g) => g.scoreA === null || g.scoreB === null))
      .map((r) => ({ name: r.name, games: r.games.map((g) => ({ teamA: g.teamA, teamB: g.teamB, live: liveFor(g, feed) })) }));
    return { updatedAt: new Date(at).toISOString(), rounds };
  },

  'GET /api/players': () => ({
    players: db.players.map((p) => p.name).sort((a, b) => a.localeCompare(b)),
    signupsOpen: db.settings.signupsOpen,
  }),

  'POST /api/signup': (body) => {
    if (!db.settings.signupsOpen) throw new HttpError(403, 'Sign-ups are closed. Ask the commissioner if you want in.');
    const name = String(body.name || '').trim().replace(/\s+/g, ' ');
    if (!name || name.length > 40) throw new HttpError(400, 'Enter your name (40 characters max).');
    const existing = findPlayer(name);
    if (existing) {
      throw new HttpError(409, `"${existing.name}" is already signed up. If that's you and you lost your PIN, ask the commissioner to reset it.`);
    }
    const player = { name, createdAt: new Date().toISOString() };
    const pin = setPin(player);
    db.players.push(player);
    saveDb(db);
    return { name, pin };
  },

  // Load an existing entry so a player can edit their picks.
  'POST /api/my-picks': (body) => {
    const round = findRound(body.roundId);
    const player = authPlayer(body.name, body.pin);
    const entry = db.entries.find((e) => e.roundId === round.id && nameKey(e.name) === nameKey(player.name));
    return { name: player.name, picks: entry ? entry.picks : null };
  },

  'POST /api/picks': (body) => {
    const round = findRound(body.roundId);
    if (round.status !== 'open') throw new HttpError(400, 'This round is locked. No more picks.');
    const player = authPlayer(body.name, body.pin);
    const picks = validatePicks(round, body.picks);
    let entry = db.entries.find((e) => e.roundId === round.id && nameKey(e.name) === nameKey(player.name));
    if (entry) {
      entry.picks = picks;
      entry.submittedAt = new Date().toISOString();
    } else {
      entry = { roundId: round.id, name: player.name, picks, submittedAt: new Date().toISOString() };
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
    if (body.lockAt !== undefined) round.lockAt = parseLockAt(body.lockAt);
    if (body.status !== undefined) {
      if (!['open', 'locked'].includes(body.status)) throw new HttpError(400, 'Bad status.');
      round.status = body.status;
      // Reopening by hand after the close time has passed would relock at once, so drop the old time.
      if (round.status === 'open' && round.lockAt && Date.parse(round.lockAt) <= Date.now()) round.lockAt = null;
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

  'POST /api/admin/cut-line': (body, req) => {
    requireAdmin(req);
    const label = String(body.label || '').trim().slice(0, 60);
    const count = Number(body.count);
    if (!Number.isInteger(count) || count < 0 || count > 50) throw new HttpError(400, 'Number of players must be 0-50.');
    if (count > 0 && !label) throw new HttpError(400, 'Give the line a name.');
    db.settings.cutLine = { label, count };
    saveDb(db);
    return db.settings.cutLine;
  },

  'POST /api/admin/signups': (body, req) => {
    requireAdmin(req);
    db.settings.signupsOpen = Boolean(body.open);
    saveDb(db);
    return { signupsOpen: db.settings.signupsOpen };
  },

  // Start fresh. Always clears rounds and picks; players too when keepPlayers is false.
  // A backup of the old data is written next to db.json first.
  'POST /api/admin/reset': (body, req) => {
    requireAdmin(req);
    if (body.confirm !== 'RESET') throw new HttpError(400, 'Type RESET to confirm.');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backup = path.join(DATA_DIR, `db.backup-${stamp}.json`);
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(backup, JSON.stringify(db, null, 2));
    db.rounds = [];
    db.entries = [];
    if (!body.keepPlayers) {
      db.players = [];
      failures.clear();
    }
    saveDb(db);
    console.log(`Pool reset (keepPlayers=${Boolean(body.keepPlayers)}). Backup saved to ${backup}`);
    return { ok: true, backup: path.basename(backup) };
  },

  // Full copy of the data for the commissioner to keep.
  'POST /api/admin/backup': (body, req) => {
    requireAdmin(req);
    return db;
  },

  // Replace all data with a backup file downloaded earlier. The current data is backed up first.
  'POST /api/admin/restore': (body, req) => {
    requireAdmin(req);
    const d = body.data;
    if (!d || !Array.isArray(d.rounds) || !Array.isArray(d.entries)) {
      throw new HttpError(400, "That doesn't look like a pick pool backup file.");
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(path.join(DATA_DIR, `db.backup-${stamp}.json`), JSON.stringify(db, null, 2));
    db = { players: [], ...d };
    db.settings = { signupsOpen: true, ...db.settings };
    db.settings.cutLine = { ...DEFAULT_CUT_LINE, ...db.settings.cutLine };
    failures.clear();
    saveDb(db);
    return { ok: true, players: db.players.length, rounds: db.rounds.length, entries: db.entries.length };
  },

  'POST /api/admin/reset-pin': (body, req) => {
    requireAdmin(req);
    const player = findPlayer(body.name);
    if (!player) throw new HttpError(404, 'Player not found.');
    const pin = setPin(player);
    failures.delete(nameKey(player.name));
    saveDb(db);
    return { name: player.name, pin };
  },

  // Removes a player and all of their picks.
  'POST /api/admin/delete-player': (body, req) => {
    requireAdmin(req);
    const player = findPlayer(body.name);
    if (!player) throw new HttpError(404, 'Player not found.');
    db.players = db.players.filter((p) => p !== player);
    db.entries = db.entries.filter((e) => nameKey(e.name) !== nameKey(player.name));
    saveDb(db);
    return { ok: true };
  },

  // Admin view of a round, including who has submitted (picks of open rounds stay private).
  'POST /api/admin/state': (body, req) => {
    requireAdmin(req);
    return {
      signupsOpen: db.settings.signupsOpen,
      cutLine: db.settings.cutLine,
      storage: { file: DB_FILE, onRailway: ON_RAILWAY, persistent: PERSISTENT },
      players: db.players.map((p) => ({ name: p.name, createdAt: p.createdAt })),
      rounds: db.rounds,
      // The commissioner sees every pick, even while a round is open.
      entries: db.entries.map((e) => {
        const round = db.rounds.find((r) => r.id === e.roundId);
        const s = round ? scoreEntry(round, e) : { points: 0, outcomes: {} };
        return { roundId: e.roundId, name: e.name, submittedAt: e.submittedAt, picks: e.picks, points: s.points, outcomes: s.outcomes };
      }),
    };
  },
};

// ---------- static files ----------

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const PAGES = { '/': 'index.html', '/signup': 'signup.html', '/picks': 'picks.html', '/live': 'live.html', '/admin': 'admin.html' };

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
      if (data.length > 10e6) { reject(new HttpError(413, 'Too large')); req.destroy(); }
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
    applyAutoLocks();
    const result = await handler(body, req);
    send(res, 200, JSON.stringify(result), 'application/json');
  } catch (e) {
    const status = e.status || 500;
    if (status === 500) console.error(e);
    send(res, status, JSON.stringify({ error: status === 500 ? 'Server error' : e.message }), 'application/json');
  }
});

server.listen(PORT, () => console.log(`Pick pool running at http://localhost:${PORT}`));
