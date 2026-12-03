'use strict';
// Pixel office renderer. Polls /api/agents and moves one character per session.
// Status decides where a character belongs (desk, beside desk, couch); a behaviour
// layer on top sends them on coffee runs, gossip, desk visits and stretches.

const W = 960, H = 840;
const LOUNGE_BOTTOM = 600; // below it: the AI agents intern room
const canvas = document.getElementById('office');
const ctx = canvas.getContext('2d');
ctx.imageSmoothingEnabled = false;

// The layout is 960 wide; the canvas is widened to the window's shape (VW) and the layout is
// centred in it (OX), with floors and walls continuing into the sides.
let VW = W, OX = 0;
function fitCanvas() {
  const r = canvas.getBoundingClientRect();
  if (!r.width || !r.height) return;
  const vw = Math.max(W, Math.round(H * r.width / r.height));
  if (vw === VW && canvas.width === vw) return;
  VW = vw; OX = Math.floor((VW - W) / 2);
  canvas.width = VW; canvas.height = H;
  ctx.imageSmoothingEnabled = false;
  roomCanvas = null;
  spreadSeats();
}

// Intern and team desks spread over the full width; people sitting at them move along.
function spreadSeats() {
  const spread = (list, L, R) => list.forEach((st, i) => { st.x = Math.round(L + (R - L) * (i + 0.5) / list.length); });
  spread(INTERN_SEATS.claude, 15 - OX, 459);
  spread(INTERN_SEATS.codex, 501, 945 + OX);
  for (const ip of interns.values()) {
    const st = INTERN_SEATS[ip.team][ip.seat];
    if (st && !ip.path.length && ip.pose === 'sit' && ip.y === st.y) ip.x = st.x;
  }
  for (const st of teamSeats()) { const m = teamMembers.get(st.name); if (m) Object.assign(m, { x: st.x, y: st.y, goal: st }); }
}

const COLORS = {
  claude: { shirt: '#d97757', shirtDark: '#b25d40', collar: '#f3e3d3', accent: '#d97757' },
  codex: { shirt: '#263040', shirtDark: '#1a212d', collar: '#3fb59a', accent: '#3fb59a' },
  boss: { shirt: '#1f2436', shirtDark: '#151927', collar: '#f4f4f4', accent: '#e8b84a' },
  working: '#5aa9ff', waiting: '#f5c542', done: '#7ad38a', idle: '#7c8196',
};
const SKIN = ['#f1c7a5', '#e0a880', '#c68a5f', '#9c6644', '#6f4a33', '#f6d8c0'];
const HAIR = ['#2b1d14', '#5a3a22', '#a0622d', '#d9b26a', '#1c1c24', '#8c8c99', '#7a2e2e', '#3d2a52'];

let BOSS_NAME = 'boss'; // replaced by the server's answer (login name or BOSS_NAME)

// Christmas season: Dec 1 - Jan 6. Force it with ?theme=xmas or switch it off with ?theme=none.
const XMAS = (() => {
  const q = new URLSearchParams(location.search).get('theme');
  if (q === 'xmas') return true;
  if (q === 'none') return false;
  const d = new Date();
  return d.getMonth() === 11 || (d.getMonth() === 0 && d.getDate() <= 6);
})();
const XMAS_TREES = []; // { x, base, h } filled in by buildRoom; lights are drawn live
let WINDOW_XS = [];

const SAY = {
  gossip: ['lunch?', 'did u see that PR?', 'lol', 'standup in 5', 'coffee later?', 'who broke prod?', 'TGIF!',
    'new ticket again', 'so true', 'haha', 'merge conflict :(', 'ship it', 'nice!', 'meeting again?', 'ikr',
    'deploy on friday?', 'weekend plans?', 'boss is coming', 'tests are green', 'refactor time'],
  visit: ['got a sec?', 'quick q', 'review pls?', 'pair on this?', 'seen this bug?', 'which branch?'],
  coffee: ['long run...', 'refill', 'waiting on it', 'coffee #3', 'build is slow'],
  free: ['free refill!', 'unlimited coffee ftw', 'cup #4', 'its free!', 'one more cup', 'bottomless'],
  yawn: ['*yawn*', 'coffee...', 'so sleepy'],
  bossWorking: ['ETA?', 'looks good', 'keep going!', 'status?', 'ship it!', 'need help?'],
  bossDone: ['nice work!', 'great job', 'next task?', 'well done', 'review time'],
  bossIdle: ['wake up!', 'break over?', 'really?', 'back to work'],
  bossCoffee: ['espresso', 'black, no sugar', 'big day'],
};
const pick = arr => arr[Math.floor(Math.random() * arr.length)];

// ---------- layout ----------
const WALL = 100;
const LOUNGE_Y = 420;
const CORRIDOR_Y = 398;
const DESK_ROWS = [172, 300];
const DESK_COLS = { claude: [95, 250, 405], codex: [555, 710, 865] };
const COUCH = {
  claude: { x: 30, w: 220, seats: [70, 118, 166, 214] },
  codex: { x: 630, w: 250, seats: [668, 716, 764, 812, 856] },
};
const COUCH_SEAT_Y = 520;
const COFFEE_SPOTS = [{ x: 272, y: 496 }, { x: 298, y: 496 }, { x: 324, y: 496 }];
const COOLER_SPOTS = [{ x: 356, y: 500 }, { x: 384, y: 500 }];
const BOSS_DESK = { x: 500, y: 505 };
const BOSS_SEAT = { x: 500, y: 519, pose: 'sit' };

function deskSlots(team) {
  const out = [];
  for (const y of DESK_ROWS) for (const x of DESK_COLS[team]) out.push({ x, y });
  return out;
}
const SLOTS = { claude: deskSlots('claude'), codex: deskSlots('codex') };

// ---------- state ----------
const people = new Map(); // id -> person (one per session)
let data = null;
let selectedId = null;
let hoverId = null;
let lastFetchOk = true;

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

function lookFor(id, team) {
  const h = hash(id);
  return {
    team,
    skin: SKIN[h % SKIN.length],
    hair: HAIR[(h >>> 4) % HAIR.length],
    style: (h >>> 9) % 3,
    ...COLORS[team],
  };
}

const boss = {
  id: 'boss', team: 'boss', isBoss: true,
  look: { team: 'boss', skin: SKIN[1], hair: '#1c1c24', style: 0, ...COLORS.boss },
  agent: { status: 'boss', title: BOSS_NAME, project: 'Boss' },
  path: [], t0: 0, x: BOSS_SEAT.x, y: BOSS_SEAT.y, pose: 'sit', goal: BOSS_SEAT,
  act: null, cooldown: performance.now() + 60000,
};

const interns = new Map(); // id -> small helper character standing at its parent's desk
function everyone() { return [...people.values(), boss, ...interns.values(), ...teamMembers.values()]; }

const INTERN_LOOK = {
  claude: { shirt: '#f2a383', shirtDark: '#d4846a', collar: '#ffffff', accent: '#d97757' },
  codex: { shirt: '#3d5068', shirtDark: '#2c3a4e', collar: '#3fb59a', accent: '#3fb59a' },
};
const exitX = team => (team === 'claude' ? -OX - 24 : W + OX + 24); // just off the visible edge

// The "AI AGENTS INTERN" room along the bottom: every recent helper has a seat here.
const INTERN_ROOM_Y = LOUNGE_BOTTOM;  // wall between the lounge and the intern room
const INTERN_BOTTOM = 720;            // below it: the AI agent team room
const INTERN_WALK_Y = INTERN_ROOM_Y + 18; // aisle just inside the room
const INTERN_DOOR_X = 609;            // doorway between the boss office and the Codex couch
const INTERN_DESK_Y = INTERN_ROOM_Y + 50;
const INTERN_SEATS = {
  claude: [0, 1, 2, 3, 4, 5].map(i => ({ x: 52 + i * 74, y: INTERN_DESK_Y + 6, pose: 'sit' })),
  codex: [0, 1, 2, 3, 4, 5].map(i => ({ x: 538 + i * 74, y: INTERN_DESK_Y + 6, pose: 'sit' })),
};

// Where a working helper stands: a row in front of its parent's desk.
function internSpot(parent, i) {
  const d = SLOTS[parent.team][parent.slot];
  const xs = [-36, -8, 20, -50, 34, 6];
  return { x: d.x + xs[i % xs.length], y: d.y + 80 + (i >= 3 ? 8 : 0), pose: 'stand' };
}

// Walks between the intern room and the office go through the doorway next to the boss office.
function routeIntern(ip, t) {
  const inRoom = y => y > INTERN_ROOM_Y;
  if (inRoom(ip.y) && inRoom(t.y)) ip.path = [{ x: ip.x, y: INTERN_WALK_Y }, { x: t.x, y: INTERN_WALK_Y }, t];
  else if (inRoom(ip.y)) ip.path = [{ x: ip.x, y: INTERN_WALK_Y }, { x: INTERN_DOOR_X, y: INTERN_WALK_Y }, { x: INTERN_DOOR_X, y: CORRIDOR_Y }, { x: t.x, y: CORRIDOR_Y }, t];
  else if (inRoom(t.y)) ip.path = [{ x: ip.x, y: CORRIDOR_Y }, { x: INTERN_DOOR_X, y: CORRIDOR_Y }, { x: INTERN_DOOR_X, y: INTERN_WALK_Y }, { x: t.x, y: INTERN_WALK_Y }, t];
  else return routeTo(ip, t);
  ip.goal = t;
}

function freeSeat(team) {
  const used = new Set([...interns.values()].filter(ip => ip.team === team && !ip.leaving).map(ip => ip.seat));
  return INTERN_SEATS[team].findIndex((_, i) => !used.has(i));
}

// A helper that drops off the list (older than the window, or pushed out by newer ones) walks out.
function internLeave(ip) {
  if (ip.leaving) return;
  ip.leaving = true;
  routeIntern(ip, { x: exitX(ip.team), y: INTERN_WALK_Y, pose: 'stand' });
}

// ---------- AI agent team: your own agents (~/.claude/agents), each at a dedicated desk ----------
const TEAM_ROOM_Y = INTERN_BOTTOM;
const TEAM_DESK_Y = TEAM_ROOM_Y + 56;
const TEAM_LOOK = { shirt: '#6b5bd6', shirtDark: '#4f42a8', collar: '#ffffff', accent: '#ffd84a' };
const teamMembers = new Map(); // agent name -> person
let teamNames = [];
function teamSeats() {
  const n = teamNames.length;
  return teamNames.map((name, i) => ({ name, x: Math.round(-OX + VW / n * (i + 0.5)), y: TEAM_DESK_Y + 6, pose: 'sit' }));
}
const isTeamRole = role => teamMembers.has(role);

function syncTeam(team, list) {
  const names = (team || []).map(t => t.name);
  if (names.join('|') !== teamNames.join('|')) {
    teamNames = names;
    roomCanvas = null; // redraw the chairs
    for (const k of [...teamMembers.keys()]) if (!names.includes(k)) teamMembers.delete(k);
    teamSeats().forEach((st, i) => {
      let m = teamMembers.get(st.name);
      if (!m) {
        m = { id: 'team:' + st.name, isIntern: true, isTeam: true, team: 'claude', path: [], act: null, t0: Math.random() * 1000,
          look: { ...lookFor('team:' + st.name, 'claude'), ...TEAM_LOOK, team: 'claude' } };
        teamMembers.set(st.name, m);
      }
      Object.assign(m, { x: st.x, y: st.y, pose: 'sit', goal: st, seat: i, slotIndex: 0,
        desc: (team.find(t => t.name === st.name) || {}).description || '' });
    });
  }
  // latest run of each agent across all sessions (a running one wins)
  for (const [name, m] of teamMembers) {
    let best = null;
    for (const a of list) for (const h of a.interns || []) {
      if (h.role !== name) continue;
      const better = !best || (h.status === 'working') > (best.h.status === 'working') ||
        ((h.status === 'working') === (best.h.status === 'working') && h.lastActivity > best.h.lastActivity);
      if (better) best = { h, a };
    }
    const prev = m.info ? m.info.status : null;
    m.info = best ? best.h : { role: name, status: 'free' };
    m.parentId = best ? best.a.id : null;
    m.parentTitle = best ? best.a.title : '';
    m.agent = { status: m.info.status === 'working' ? 'working' : 'done', project: best ? best.a.project : '' };
    if (prev === 'working' && m.info.status !== 'working') say(m, 'done!', 2000);
    else if (prev && prev !== 'working' && m.info.status === 'working') say(m, 'on it!', 1600);
  }
}

function drawTeamDesk(st, m, t) {
  const x = st.x, y = TEAM_DESK_Y;
  const working = m && m.info && m.info.status === 'working';
  rect(x - 44, y, 88, 14, '#e9ebef'); rect(x - 44, y, 88, 2, '#ffffff');
  rect(x - 44, y + 14, 88, 10, '#a3a9b5');
  rect(x - 42, y + 24, 3, 8, '#5b6170'); rect(x + 39, y + 24, 3, 8, '#5b6170');
  // monitor
  rect(x + 10, y - 22, 30, 20, '#22252e'); rect(x + 12, y - 20, 26, 15, working ? '#1d3b63' : '#2e323d'); rect(x + 23, y - 2, 4, 2, '#22252e');
  if (working) {
    ctx.globalAlpha = 0.55 + 0.25 * Math.sin(t / 8 + x);
    rect(x + 14, y - 18, 16, 2, COLORS.working); rect(x + 14, y - 14, 20, 2, '#9cc7ff'); rect(x + 14, y - 10, 12, 2, COLORS.working);
    ctx.globalAlpha = 1;
  }
  rect(x - 36, y + 3, 10, 7, '#ffd84a'); // sticky notes
  // nameplate + status
  roundRect(x - 62, y + 33, 124, 13, 3, '#1b1e2a', '#6b5bd6');
  text(shorten(st.name, 21), x, y + 39.5, { size: 9, color: '#e7e2ff' });
  let line = 'free', col = '#ffffff77';
  if (m && m.info && m.info.status === 'working') { line = `working for ${deskNameFor(m.parentId)}`; col = COLORS.working; }
  else if (m && m.info && m.info.status === 'done') { line = `done ${ago(m.info.lastActivity)} · ${deskNameFor(m.parentId)}`; col = COLORS.done; }
  text(shorten(line, 27), x, y + 54, { size: 8, color: col, bold: false });
}
function ago(ms) {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)}m ago` : `${Math.floor(s / 3600)}h ago`;
}

let internsFirstSync = true;
function syncInterns(list) {
  const pool = { claude: [], codex: [] };
  for (const a of list) {
    const parent = people.get(a.id);
    if (!parent) continue;
    for (const h of a.interns || []) if (!(a.team === 'claude' && isTeamRole(h.role))) pool[a.team].push({ h, a, parent });
  }
  const shown = new Set();
  for (const team of ['claude', 'codex']) {
    // working helpers first, then the most recent: one seat each
    pool[team].sort((x, y) => (x.h.status === 'working' ? 0 : 1) - (y.h.status === 'working' ? 0 : 1) || y.h.lastActivity - x.h.lastActivity);
    for (const { h } of pool[team].slice(0, INTERN_SEATS[team].length)) shown.add(h.id);
  }
  for (const ip of interns.values()) if (!shown.has(ip.id)) internLeave(ip);

  for (const team of ['claude', 'codex']) {
    const atDesk = new Map(); // parent id -> how many of its helpers are already placed at its desk
    for (const { h, a, parent } of pool[team]) {
      if (!shown.has(h.id)) continue;
      let ip = interns.get(h.id);
      if (!ip) {
        const seat = freeSeat(team);
        if (seat < 0) continue;
        const s = INTERN_SEATS[team][seat];
        const look = { ...lookFor(h.id, team), ...INTERN_LOOK[team], team };
        ip = { id: h.id, isIntern: true, scale: 2, team, look, path: [], act: null, t0: Math.random() * 1000,
          x: s.x, y: s.y, pose: 'sit', goal: s, seat, deskIndex: -1 };
        interns.set(h.id, ip);
      }
      const prev = ip.info ? ip.info.status : null;
      ip.info = h;
      ip.parentId = a.id;
      ip.parentTitle = a.title;
      ip.agent = { status: h.status === 'working' ? 'working' : 'done', project: a.project };
      if (ip.leaving) continue;
      if (h.status === 'working') {
        const i = atDesk.get(a.id) || 0;
        atDesk.set(a.id, i + 1);
        if (ip.deskIndex !== i || prev !== 'working') {
          ip.deskIndex = i; ip.slotIndex = i;
          const spot = internSpot(parent, i);
          if (internsFirstSync) Object.assign(ip, { x: spot.x, y: spot.y, pose: spot.pose, goal: spot, path: [] });
          else routeIntern(ip, spot); // gets up from the intern room and goes to the parent's desk
        }
      } else if (prev === 'working') {
        ip.deskIndex = -1;
        say(ip, 'done!', 1400);
        setTimeout(() => { if (!ip.leaving && ip.info.status !== 'working') routeIntern(ip, INTERN_SEATS[team][ip.seat]); }, 1300);
      }
    }
  }
  internsFirstSync = false;
}

// Small desk in the intern room; the laptop lights up while its helper is out working.
function drawInternDesk(seat, team, owner, t) {
  const x = seat.x, y = INTERN_DESK_Y;
  rect(x - 30, y, 60, 12, '#dfe2e7');
  rect(x - 30, y, 60, 2, '#f3f4f6');
  rect(x - 30, y + 12, 60, 10, '#9aa1ad');
  rect(x - 28, y + 22, 3, 8, '#5b6170'); rect(x + 25, y + 22, 3, 8, '#5b6170');
  rect(x + 8, y - 12, 18, 12, '#c3c7cf'); rect(x + 10, y - 10, 14, 8, '#aeb3bd'); rect(x + 6, y, 22, 2, '#9aa0aa');
  const out = owner && owner.info && owner.info.status === 'working';
  if (out) { ctx.globalAlpha = 0.4 + 0.2 * Math.sin(t / 10 + x); rect(x + 6, y - 14, 22, 2, COLORS.working); ctx.globalAlpha = 1; }
  if (owner && owner.info) {
    const colour = team === 'claude' ? '#ffc9b3' : '#b8f0e2';
    text(shorten(owner.info.role, 12), x, y + 36, { size: 9, color: colour });
    text(`for ${deskNameFor(owner.parentId)}`, x, y + 47, { size: 8, color: '#ffffff88', bold: false });
  }
}

function deskName(p) {
  if (!p) return '';
  return (p.team === 'claude' ? 'Claude' : 'Codex') + ' #' + (p.slot + 1);
}
function deskNameFor(id) { return deskName(people.get(id)); }

function freeSlot(team) {
  const used = new Set([...people.values()].filter(p => p.team === team).map(p => p.slot));
  for (let i = 0; i < SLOTS[team].length; i++) if (!used.has(i)) return i;
  return 0;
}

function couchSeat(p) {
  const idle = [...people.values()].filter(q => q.team === p.team && q.agent.status === 'idle')
    .sort((a, b) => a.slot - b.slot);
  const i = Math.max(0, idle.indexOf(p));
  const seats = COUCH[p.team].seats;
  if (i < seats.length) return { x: seats[i], y: COUCH_SEAT_Y, pose: 'couch' };
  return { x: 60 + (i - seats.length) * 26 + (p.team === 'codex' ? 600 : 0), y: 580, pose: 'stand' };
}

function homeSpot(p) {
  if (p.isBoss) return BOSS_SEAT;
  const d = SLOTS[p.team][p.slot];
  switch (p.agent.status) {
    case 'working':
    case 'waiting': return { x: d.x, y: d.y + 14, pose: 'sit' };
    case 'done': return { x: d.x, y: d.y + 14, pose: 'sit' }; // back in the chair, on the phone
    default: return couchSeat(p);
  }
}

function routeTo(p, t) {
  const near = Math.abs(p.x - t.x) < 110 && Math.abs(p.y - t.y) < 70;
  p.path = near ? [t] : [{ x: p.x, y: CORRIDOR_Y }, { x: t.x, y: CORRIDOR_Y }, t];
  p.goal = t;
}

// ---------- behaviours ----------
function say(p, line, ms = 2200, gold = false) { p.say = line; p.sayUntil = performance.now() + ms; p.sayGold = gold; }

// Unlimited coffee: every cup anyone takes today is counted on the bar.
const today = () => new Date().toISOString().slice(0, 10);
let cups = (() => { try { const c = JSON.parse(localStorage.getItem('vo-coffee')); return c && c.day === today() ? c.n : 0; } catch { return 0; } })();
function pourCup() {
  if (localStorage.getItem('vo-coffee') && !localStorage.getItem('vo-coffee').includes(today())) cups = 0;
  cups++;
  try { localStorage.setItem('vo-coffee', JSON.stringify({ day: today(), n: cups })); } catch {}
}

function startAct(p, kind, spot, dur, extra = {}) {
  if (kind === 'coffee' || kind === 'break') pourCup();
  p.act = { kind, phase: 'going', dur, until: 0, started: performance.now(), ...extra };
  routeTo(p, spot);
}

function endAct(p, cooldownMs = 8000 + Math.random() * 12000) {
  const act = p.act;
  if (reportingId === p.id) reportingId = null;
  p.act = null;
  p.cooldown = performance.now() + cooldownMs;
  if (act && act.kind === 'gossip') {
    const q = act.partnerId === 'boss' ? boss : people.get(act.partnerId);
    if (q && q.act && q.act.partnerId === p.id) endAct(q, cooldownMs);
  }
  routeTo(p, homeSpot(p));
}

function spotTaken(s, except) {
  return everyone().some(q => q !== except && q.goal && Math.abs(q.goal.x - s.x) < 4 && Math.abs(q.goal.y - s.y) < 4);
}
function freeSpot(list, p) { return list.find(s => !spotTaken(s, p)) || list[0]; }

function beside(q) {
  if (q.isBoss) return { x: BOSS_DESK.x - 84, y: BOSS_DESK.y + 52, pose: 'stand' };
  const st = q.agent.status;
  if ((st === 'working' || st === 'waiting') && q.pose === 'sit') {
    const d = SLOTS[q.team][q.slot];
    return { x: d.x - 70, y: d.y + 52, pose: 'stand' };
  }
  if (q.pose === 'couch') return { x: q.x, y: q.y + 34, pose: 'stand' };
  return { x: q.x - 30, y: q.y, pose: 'stand' };
}

function available(q, now) {
  return !q.isBoss && !q.act && !q.pendingReport && !q.path.length && now >= (q.cooldown || 0) &&
    (q.agent.status === 'done' || q.agent.status === 'idle');
}

function startGossip(p, now) {
  const others = [...people.values()].filter(q => q !== p && available(q, now));
  if (!others.length) return false;
  const same = others.filter(q => q.team === p.team);
  const q = pick(same.length && Math.random() < 0.7 ? same : others);
  let spots;
  if (q.team === p.team && p.agent.status === 'done' && q.agent.status === 'done') {
    const mx = (SLOTS[p.team][p.slot].x + SLOTS[q.team][q.slot].x) / 2;
    spots = [{ x: mx - 15, y: CORRIDOR_Y + 6, pose: 'stand' }, { x: mx + 15, y: CORRIDOR_Y + 6, pose: 'stand' }];
  } else {
    spots = COOLER_SPOTS.map(s => ({ ...s, pose: 'stand' }));
  }
  const dur = 9000 + Math.random() * 6000;
  startAct(p, 'gossip', spots[0], dur, { partnerId: q.id, leader: true, turn: 0, nextTalk: 0 });
  startAct(q, 'gossip', spots[1], Infinity, { partnerId: p.id, leader: false });
  return true;
}

// ---------- reporting to the boss ----------
// In front of the boss's desk, then a waiting line outside the glass door.
const REPORT_SPOTS = [{ x: 470, y: 592 }, { x: 500, y: 592 }, { x: 530, y: 592 }, { x: 446, y: 410 }, { x: 556, y: 410 }, { x: 420, y: 410 }];
const BOSS_REPLIES = ['good work', 'nice, thanks', 'noted', 'great job', 'ship it', 'well done'];
let reportingId = null; // only one report at a time
const reports = loadReports();

function loadReports() {
  try { return JSON.parse(localStorage.getItem('vo-reports') || '[]').slice(0, 20); } catch { return []; }
}
function saveReports() { try { localStorage.setItem('vo-reports', JSON.stringify(reports.slice(0, 20))); } catch { /* private mode */ } }

// Plain text from an agent's markdown reply.
function cleanText(msg) {
  return String(msg || '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // links -> their text
    .replace(/\*\*|__|`|^#+ /gm, '')
    .replace(/\s+/g, ' ').trim();
}

// One-line report: the first sentence that says something (skips "Done.", "Yes,", ...).
function summarize(msg) {
  const t = cleanText(msg);
  const sentences = t.match(/[^.!?]+[.!?]*/g) || [];
  let out = '';
  for (const part of sentences) {
    out = (out + ' ' + part.trim()).trim();
    if (out.length >= 24) break;
  }
  return out || 'Task finished.';
}

function bossAtDesk() { return !boss.act && !boss.path.length && boss.pose === 'sit'; }

function thinkReport(p, act, now) {
  if (act.phase !== 'there' || act.reported) return;
  if (reportingId && reportingId !== p.id) return; // someone else is talking to the boss
  const bossHere = bossAtDesk();
  if (!bossHere && now - act.arrived < 30000) return; // wait for the boss to get back
  reportingId = p.id;
  act.reported = true;
  say(p, bossHere ? shorten(act.summary, 24) : 'left a note', 3600);
  if (bossHere) setTimeout(() => say(boss, pick(BOSS_REPLIES), 1800), 2000);
  reports.unshift({ at: Date.now(), who: deskName(p), team: p.team, title: p.agent.title, text: shorten(cleanText(act.full), 200), note: !bossHere });
  reports.length = Math.min(reports.length, 20);
  saveReports();
  renderInbox();
  act.until = now + 4200;
}

function thinkAgent(p, now, wall) {
  const a = p.agent;
  const act = p.act;
  if (act) {
    if (act.phase === 'going' && now - act.started > 25000) return endAct(p); // got stuck
    if (act.kind === 'coffee' && (a.lastActivity !== act.key || a.note)) return endAct(p); // tool finished: back to the desk
    if (act.kind === 'report') thinkReport(p, act, now);
    if (act.kind === 'gossip') {
      const q = people.get(act.partnerId);
      if (!q || !q.act || q.act.partnerId !== p.id) return endAct(p);
      if (act.leader && act.phase === 'there' && q.act.phase === 'there' && now >= act.nextTalk) {
        say(act.turn % 2 ? q : p, pick(SAY.gossip), 1800);
        act.turn++;
        act.nextTalk = now + 2000 + Math.random() * 900;
      }
    }
    if (act.phase === 'there' && now > act.until) endAct(p);
    return;
  }
  if (p.pendingReport && a.status === 'done') {
    const r = p.pendingReport;
    p.pendingReport = null;
    startAct(p, 'report', { ...freeSpot(REPORT_SPOTS, p), pose: 'stand' }, Infinity, { summary: summarize(r), full: r });
    return;
  }
  if (p.path.length || now < (p.cooldown || 0)) return;

  const quiet = (wall - a.lastActivity) / 1000;
  if (a.status === 'working') {
    if (a.tool && !a.note && quiet > 20 && p.coffeeKey !== a.lastActivity) {
      p.coffeeKey = a.lastActivity;
      startAct(p, 'coffee', { ...freeSpot(COFFEE_SPOTS, p), pose: 'coffee' }, 120000, { key: a.lastActivity, line: pick(SAY.coffee) });
    } else if (Math.random() < 0.006) {
      const mates = [...people.values()].filter(q => q !== p && q.team === p.team && q.agent.status === 'working' && q.pose === 'sit' && !q.path.length);
      if (mates.length && Math.random() < 0.5) startAct(p, 'visit', beside(pick(mates)), 5000, { line: pick(SAY.visit) });
      else startAct(p, 'stretch', { x: p.x, y: p.y, pose: 'stretch' }, 2600);
    }
  } else if (a.status === 'done') {
    if (Math.random() < 0.05) {
      const r = Math.random();
      if (r < 0.5 && startGossip(p, now)) return;
      if (r < 0.7) startAct(p, 'break', { ...freeSpot(COFFEE_SPOTS, p), pose: 'coffee' }, 8000, { line: pick(SAY.free) });
      else if (r < 0.85) startAct(p, 'cooler', { ...freeSpot(COOLER_SPOTS, p), pose: 'coffee' }, 7000, { line: 'water break' });
      else p.cooldown = now + 10000;
    }
  } else if (a.status === 'idle') {
    if (Math.random() < 0.008) startAct(p, 'break', { ...freeSpot(COFFEE_SPOTS, p), pose: 'coffee' }, 8000, { line: pick(Math.random() < 0.5 ? SAY.yawn : SAY.free) });
  }
}

if (XMAS) {
  SAY.gossip.push('merry xmas!', 'secret santa?', 'noche buena plans?', 'simbang gabi?', 'xmas party!', 'got my gift?',
    'bonus when?', 'jingle bells', 'puto bumbong!', 'code freeze soon');
  SAY.free.push('peppermint latte', 'hot choco!', 'eggnog?');
  SAY.bossWorking.push('ho ho ho!', 'before xmas ok?', 'merry xmas!');
  SAY.bossDone.push('ho ho ho!', '13th month soon', 'merry xmas!', 'xmas bonus!');
  SAY.bossIdle.push('santa is watching', 'ho ho... wake up');
  SAY.bossCoffee.push('hot choco', 'eggnog');
}

// Your prompts, waiting for the boss to deliver them: [{ id, text }]
const bossQueue = [];
const ROUND_MS = () => 180000 + Math.random() * 120000; // random floor rounds every 3-5 minutes

function queueDelivery(id, text) {
  const job = bossQueue.find(j => j.id === id);
  if (job) job.text = text; else bossQueue.push({ id, text });
}

function deliverNext(b) {
  while (bossQueue.length) {
    const job = bossQueue.shift();
    const q = people.get(job.id);
    if (!q) continue;
    const d = SLOTS[q.team][q.slot];
    b.act = null;
    const line = '"' + shorten(job.text, 18) + '"';
    startAct(b, 'deliver', { x: d.x - 70, y: d.y + 52, pose: 'stand' }, 3600, { line, targetId: q.id, gold: true });
    return true;
  }
  return false;
}

function thinkBoss(now) {
  const b = boss;
  // a new prompt always wins: drop coffee or small talk and go deliver it
  if (bossQueue.length && !(b.act && b.act.kind === 'deliver')) { deliverNext(b); return; }
  if (b.act) {
    if (b.act.phase === 'going' && now - b.act.started > 25000) { if (!deliverNext(b)) endAct(b, ROUND_MS()); return; }
    if (b.act.phase === 'there' && now > b.act.until) {
      if (b.act.kind === 'deliver' && deliverNext(b)) return; // straight on to the next order
      endAct(b, ROUND_MS());
    }
    return;
  }
  if (b.path.length || now < b.cooldown) return;
  if ([...people.values()].some(q => q.pendingReport || (q.act && q.act.kind === 'report'))) return;
  const team = [...people.values()].filter(q => !q.path.length && !q.act);
  if (team.length && Math.random() < 0.75) {
    const q = pick(team);
    const st = q.agent.status;
    const line = st === 'idle' ? pick(SAY.bossIdle) : st === 'done' ? pick(SAY.bossDone) : pick(SAY.bossWorking);
    startAct(b, 'inspect', beside(q), 4500, { line, targetId: q.id });
  } else {
    startAct(b, 'coffee', { ...freeSpot(COFFEE_SPOTS, b), pose: 'coffee' }, 6000, { line: pick(SAY.bossCoffee) });
  }
}

function think() {
  const now = performance.now(), wall = Date.now();
  for (const p of people.values()) thinkAgent(p, now, wall);
  thinkBoss(now);
  for (const ip of interns.values()) thinkInternCoffee(ip, now);
}
setInterval(think, 500);

function thinkInternCoffee(ip, now) {
  if (ip.leaving || !ip.info) return;
  if (ip.info.status === 'working') { ip.coffee = null; return; } // sync already sent it to its parent's desk
  if (ip.coffee) {
    if (ip.coffee.phase === 'going' && !ip.path.length) { ip.coffee = { phase: 'there', until: now + 5000 + Math.random() * 4000 }; say(ip, pick(SAY.free), 2200); }
    else if (ip.coffee.phase === 'there' && now > ip.coffee.until) { ip.coffee = null; routeIntern(ip, INTERN_SEATS[ip.team][ip.seat]); }
    return;
  }
  if (!ip.path.length && ip.pose === 'sit' && Math.random() < 0.002) {
    ip.coffee = { phase: 'going' };
    pourCup();
    routeIntern(ip, { ...freeSpot(COFFEE_SPOTS, ip), pose: 'coffee' });
  }
}

function onArrive(p) {
  p.pose = p.goal.pose;
  if (p.isIntern) { if (p.leaving) interns.delete(p.id); return; }
  const act = p.act;
  if (!act || act.phase !== 'going') return;
  const now = performance.now();
  act.phase = 'there';
  act.until = now + act.dur;
  act.arrived = now;
  if (act.line) say(p, act.line, act.gold ? act.dur : Math.min(act.dur, 2600), !!act.gold);
  if (act.kind === 'deliver') {
    const q = people.get(act.targetId);
    if (q) setTimeout(() => say(q, pick(['on it!', 'yes boss', 'will do', 'right away', 'got it'])), 1700);
  }
  if (act.kind === 'inspect') {
    const q = people.get(act.targetId);
    if (q) setTimeout(() => say(q, q.agent.status === 'idle' ? 'oh! hi boss' : pick(['on it!', 'yes boss', 'almost done', 'thanks!'])), 1500);
  }
  if (act.kind === 'visit') {
    const mates = [...people.values()].filter(q => q.pose === 'sit' && Math.hypot(q.x - p.x, q.y - p.y) < 110 && q !== p);
    if (mates[0]) setTimeout(() => say(mates[0], pick(['sure', 'one sec', 'lgtm', 'try again?'])), 1600);
  }
}

let firstSync = true;
function sync(list) {
  const seen = new Set();
  const wall = Date.now();
  for (const a of list) {
    seen.add(a.id);
    let p = people.get(a.id);
    if (!p) {
      p = { id: a.id, team: a.team, look: lookFor(a.id, a.team), agent: a, path: [], t0: Math.random() * 1000, act: null, cooldown: performance.now() + Math.random() * 15000 };
      p.slot = freeSlot(a.team);
      people.set(a.id, p);
      const s = homeSpot(p);
      Object.assign(p, { x: s.x, y: s.y, pose: s.pose, goal: s });
      // a brand-new session that just got its first prompt
      if (!firstSync && a.promptAt && wall - Date.parse(a.promptAt) < 60000) queueDelivery(a.id, a.lastPrompt);
      continue;
    }
    const prev = p.agent.status;
    const prevPromptAt = p.agent.promptAt;
    p.agent = a;
    if (a.promptAt && a.promptAt !== prevPromptAt && a.lastPrompt) queueDelivery(a.id, a.lastPrompt);
    if (prev !== a.status) {
      if (p.act) endAct(p, 4000); else routeTo(p, homeSpot(p));
      if (prev === 'working' && a.status === 'done') { say(p, 'done!', 2500); p.pendingReport = a.lastMessage || 'Task finished.'; }
      if (a.status !== 'done') p.pendingReport = null;
      if (prev === 'working' && a.status === 'done') alertUser('done', p);
      if (a.status === 'waiting') alertUser('waiting', p);
    }
  }
  for (const id of [...people.keys()]) {
    if (seen.has(id)) continue;
    const p = people.get(id);
    if (p.act) endAct(p);
    people.delete(id);
  }
  firstSync = false;
  // couch seating can shift when someone else arrives or leaves
  for (const p of people.values()) {
    if (p.agent.status !== 'idle' || p.path.length || p.act) continue;
    const s = homeSpot(p);
    if (Math.abs(s.x - p.goal.x) > 1 || Math.abs(s.y - p.goal.y) > 1) routeTo(p, s);
  }
}

// ---------- drawing primitives ----------
function rect(x, y, w, h, c) { ctx.fillStyle = c; ctx.fillRect(Math.round(x), Math.round(y), w, h); }

function roundRect(x, y, w, h, r, fill, stroke) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 2; ctx.stroke(); }
}

function text(str, x, y, { size = 11, color = '#fff', align = 'center', bold = true } = {}) {
  ctx.font = `${bold ? 'bold ' : ''}${size}px Consolas, "Courier New", monospace`;
  ctx.textAlign = align; ctx.textBaseline = 'middle'; ctx.fillStyle = color;
  ctx.fillText(str, x, y);
}

function shorten(s, n) { s = String(s || ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; }

// ---------- static room (cached) ----------
let roomCanvas = null, roomHour = -1;

function skyFor(hour) {
  if (hour >= 7 && hour < 16) return ['#8fd3ff', '#cdeeff'];
  if (hour >= 16 && hour < 19) return ['#f4a261', '#ffd6a5'];
  if (hour >= 5 && hour < 7) return ['#f7b2a1', '#ffe3c2'];
  return ['#16213e', '#2a3a6b'];
}

function buildRoom(hour) {
  const c = document.createElement('canvas');
  c.width = VW; c.height = H;
  const g = c.getContext('2d');
  g.translate(OX, 0);
  const X0 = -Math.ceil(OX / 120) * 120, XW = W - 2 * X0; // floors and walls run past the layout
  const R = (x, y, w, h, col) => { g.fillStyle = col; g.fillRect(x, y, w, h); };
  const label = (str, x, y, size, col, align = 'center') => {
    g.font = `bold ${size}px Consolas, monospace`; g.textAlign = align; g.textBaseline = 'middle'; g.fillStyle = col; g.fillText(str, x, y);
  };

  // wall: dark panels with an accent strip
  R(X0, 0, XW, WALL, '#353a4c');
  for (let x = X0; x < X0 + XW; x += 60) R(x, 0, 1, WALL - 10, '#3d4357');
  R(X0, WALL - 14, XW, 4, '#2b3040');
  R(X0, WALL - 10, XW, 10, '#262a38');

  // two windows
  const [sky1, sky2] = skyFor(hour);
  const night = hour < 5 || hour >= 19;
  const extra = [];
  for (let wx = W + 40; wx + 94 <= W + OX; wx += 200) extra.push(wx);
  for (let wx = -134; wx >= -OX + 4; wx -= 200) extra.push(wx);
  WINDOW_XS = [336, 534, ...extra];
  for (const wx of WINDOW_XS) {
    R(wx - 4, 16, 98, 58, '#20242f');
    const grd = g.createLinearGradient(0, 20, 0, 70);
    grd.addColorStop(0, sky1); grd.addColorStop(1, sky2);
    g.fillStyle = grd; g.fillRect(wx, 20, 90, 50);
    if (night) for (let i = 0; i < 6; i++) R(wx + ((i * 37 + wx) % 84) + 3, 24 + ((i * 23 + wx) % 40), 2, 2, '#fff8');
    else { R(wx + 14, 38, 26, 6, '#ffffffcc'); R(wx + 20, 33, 14, 6, '#ffffffcc'); }
    R(wx + 43, 20, 4, 50, '#20242f'); R(wx, 43, 90, 4, '#20242f');
    if (XMAS) { R(wx, 66, 90, 4, '#f4f8ff'); R(wx + 6, 64, 30, 2, '#f4f8ff'); R(wx + 56, 64, 24, 2, '#f4f8ff'); R(wx, 43, 90, 2, '#f4f8ff'); }
  }

  // team plaques
  const plaque = (x, str, col) => {
    R(x - 74, 30, 148, 30, '#1b1e2a');
    R(x - 70, 34, 140, 22, col);
    label(str, x, 45, 13, '#fff');
  };
  plaque(250, 'CLAUDE CODE', '#c4664a');
  plaque(710, 'CODEX', '#2d8f78');

  // sprint board frame (stickies are drawn live)
  R(12, 12, 156, 76, '#8a8f9c');
  R(15, 15, 150, 70, '#f4f4f0');
  label('SPRINT BOARD', 90, 21, 8, '#5a6070');
  ['TO DO', 'DOING', 'DONE'].forEach((h, i) => {
    label(h, 40 + i * 50, 31, 8, '#2b2f3a');
    if (i) R(15 + i * 50, 27, 1, 56, '#cfd2d8');
  });
  R(20, 36, 140, 1, '#cfd2d8');
  R(60, 86, 60, 3, '#6d7280'); // marker tray

  // wall TV (dashboard drawn live)
  R(790, 10, 160, 82, '#0c0d12');
  R(794, 14, 152, 74, '#0f1d2c');

  // floor: office carpet tiles, warm on the Claude side, cool on the Codex side
  for (let y = WALL; y < LOUNGE_Y; y += 40) {
    for (let x = X0; x < X0 + XW; x += 40) {
      const left = x < 480;
      const a = left ? ['#5c5966', '#615e6b'] : ['#525c69', '#57616e'];
      R(x, y, 40, 40, a[(((x / 40 + (y - WALL) / 40) % 2) + 2) % 2]);
      R(x, y, 40, 1, left ? '#54525e' : '#4b5461');
      R(x, y, 1, 40, left ? '#54525e' : '#4b5461');
      if ((x / 40 * 7 + (y - WALL) / 40 * 3) % 5 === 0) R(x + 12, y + 18, 3, 3, left ? '#67646f' : '#5d6774'); // carpet fleck
    }
  }
  // floor cable trunking along the corridor, in team colours
  R(X0, CORRIDOR_Y + 10, 470 - X0, 4, '#3f3d47'); R(X0, CORRIDOR_Y + 11, 470 - X0, 1, '#c4664a66');
  R(490, CORRIDOR_Y + 10, 470 - X0, 4, '#3a424e'); R(490, CORRIDOR_Y + 11, 470 - X0, 1, '#2d8f7866');

  // lounge carpet
  R(X0, LOUNGE_Y, XW, LOUNGE_BOTTOM - LOUNGE_Y, '#3e4766');
  for (let y = LOUNGE_Y; y < LOUNGE_BOTTOM; y += 8) for (let x = X0 + (y / 8) % 2 * 8; x < X0 + XW; x += 16) R(x, y, 2, 2, '#46507355');
  R(X0, LOUNGE_Y, XW, 4, '#323a55');
  label('LOUNGE', 140, LOUNGE_BOTTOM - 12, 11, '#ffffff55');
  label('LOUNGE', 755, LOUNGE_BOTTOM - 12, 11, '#ffffff55');

  // AI agents intern room: light vinyl floor, a wall with a doorway next to the boss office
  for (let y = INTERN_ROOM_Y; y < INTERN_BOTTOM; y += 24) for (let x = X0; x < X0 + XW; x += 24) {
    R(x, y, 24, 24, ((x + y - INTERN_ROOM_Y) / 24) % 2 ? '#737b8b' : '#6c7484');
  }
  R(X0, INTERN_ROOM_Y, INTERN_DOOR_X - 12 - X0, 8, '#2b3040'); R(INTERN_DOOR_X + 12, INTERN_ROOM_Y, X0 + XW - INTERN_DOOR_X - 12, 8, '#2b3040');
  R(INTERN_DOOR_X - 12, INTERN_ROOM_Y + 8, 24, 6, '#3a3f52'); // door mat
  R(150, INTERN_ROOM_Y - 6, 220, 20, '#1b1e2a'); R(153, INTERN_ROOM_Y - 3, 214, 14, '#6b5bd6');
  label('AI AGENTS INTERN', 260, INTERN_ROOM_Y + 4, 11, '#ffffff');
  label('CLAUDE INTERNS', 440, INTERN_ROOM_Y + 22, 9, '#ffc9b388');
  label('CODEX INTERNS', 900, INTERN_ROOM_Y + 22, 9, '#b8f0e288');
  R(479, INTERN_ROOM_Y + 8, 2, INTERN_BOTTOM - INTERN_ROOM_Y - 8, '#5f6676'); // team divider

  // AI agent team room: wood floor, one desk per agent of yours
  for (let y = TEAM_ROOM_Y; y < H; y += 12) {
    R(X0, y, XW, 12, (y / 12) % 2 ? '#6b5442' : '#634d3c');
    for (let x = X0 + ((y / 12) % 3) * 40; x < X0 + XW; x += 120) R(x, y, 2, 12, '#574333');
  }
  R(X0, TEAM_ROOM_Y, XW, 8, '#2b3040');
  R(INTERN_DOOR_X - 12, TEAM_ROOM_Y, 24, 8, '#3a3f52'); // doorway from the intern room
  R(560, TEAM_ROOM_Y - 6, 240, 20, '#1b1e2a'); R(563, TEAM_ROOM_Y - 3, 234, 14, '#2f7d6d');
  label('AI AGENT TEAM', 680, TEAM_ROOM_Y + 4, 11, '#ffffff');
  if (!teamSeats().length) label('Add agents to ~/.claude/agents to give them a desk here', W / 2, TEAM_ROOM_Y + 66, 10, '#ffffff77');
  for (const st of teamSeats()) { R(st.x - 13, TEAM_DESK_Y - 28, 26, 26, '#1d1f27'); R(st.x - 11, TEAM_DESK_Y - 26, 22, 22, '#3b2f5c'); }
  for (const team of ['claude', 'codex']) for (const st of INTERN_SEATS[team]) { // small chairs
    R(st.x - 10, INTERN_DESK_Y - 22, 20, 20, '#1d1f27'); R(st.x - 8, INTERN_DESK_Y - 20, 16, 16, '#2b2e39');
  }

  // glass partition between teams
  R(476, WALL, 8, CORRIDOR_Y - WALL - 30, '#8fb3c288');
  R(474, WALL, 2, CORRIDOR_Y - WALL - 30, '#5d7380'); R(484, WALL, 2, CORRIDOR_Y - WALL - 30, '#5d7380');

  // rugs + couch backs (cushions are drawn per frame so sitters overlap correctly)
  for (const team of ['claude', 'codex']) {
    const { x, w } = COUCH[team];
    R(x - 10, 470, w + 20, 86, team === 'claude' ? '#7a4b3a' : '#2f5f58');
    R(x - 4, 476, w + 8, 74, team === 'claude' ? '#8a5844' : '#376c64');
    R(x, 470, w, 34, team === 'claude' ? '#9b4f38' : '#2c4f6b');
    R(x + 4, 474, w - 8, 26, team === 'claude' ? '#b8664c' : '#3b6787');
  }

  // coffee bar + water cooler
  R(258, 440, 140, 34, '#5b4636'); R(258, 440, 140, 6, '#7a604b');
  R(266, 412, 34, 30, '#2b2b33'); R(270, 416, 26, 12, '#44444f'); R(278, 432, 10, 8, '#fff');
  R(312, 424, 14, 16, '#e9e3d8'); R(328, 428, 4, 8, '#e9e3d8');
  R(358, 404, 26, 36, '#cfe6f3'); R(362, 396, 18, 10, '#7fc4e8'); R(360, 420, 22, 2, '#9ab');
  R(214, 418, 40, 26, '#1b1e2a'); R(216, 420, 36, 22, '#2e3b2f'); // chalkboard for the cup counter
  R(240, 444, 16, 16, '#2b2b33'); R(243, 447, 10, 6, '#44444f');  // second espresso machine
  label('UNLIMITED COFFEE', 328, 466, 9, '#ffd98a');

  // server racks (status lights are drawn live)
  for (const rx of [898, 928]) {
    R(rx, 436, 28, 150, '#15171f');
    R(rx + 2, 438, 24, 146, '#23262f');
    for (let y = 442; y < 580; y += 9) { R(rx + 4, y, 20, 7, '#2e323d'); R(rx + 5, y + 3, 10, 1, '#1a1c24'); }
  }
  R(894, 586, 66, 6, '#101218');
  label('SERVERS', 928, 430, 8, '#ffffff77');

  // boss office: rug, glass walls, high-back chair
  R(410, 428, 182, 168, '#4a2c3a');
  R(416, 434, 170, 156, '#5a3446');
  g.strokeStyle = '#c9a24a'; g.lineWidth = 2; g.strokeRect(422, 440, 158, 144);
  g.fillStyle = '#bfe3f055';
  g.fillRect(406, 424, 64, 5); g.fillRect(532, 424, 64, 5); // front glass with a door gap
  g.fillRect(406, 424, 5, 172); g.fillRect(591, 424, 5, 172);
  g.fillStyle = '#8fb3c2'; g.fillRect(406, 424, 2, 172); g.fillRect(594, 424, 2, 172);
  R(452, 412, 96, 14, '#2a1f17');
  label(`${BOSS_NAME.toUpperCase()} · BOSS`, 500, 419, 10, '#e8b84a');
  R(BOSS_DESK.x - 22, BOSS_DESK.y - 50, 44, 48, '#3a1d1d'); R(BOSS_DESK.x - 18, BOSS_DESK.y - 46, 36, 40, '#5a2a2a');
  R(BOSS_DESK.x - 18, BOSS_DESK.y - 46, 36, 4, '#6e3636');

  // plants
  const plant = (x, y) => {
    R(x - 10, y, 20, 18, '#8c5a3c'); R(x - 12, y - 2, 24, 4, '#a66d49');
    g.fillStyle = '#3f8f4f';
    for (const [dx, dy, s] of [[-10, -14, 12], [2, -18, 12], [-4, -26, 10], [-14, -6, 9], [6, -8, 10]]) g.fillRect(x + dx, y + dy, s, s);
    g.fillStyle = '#56a866'; g.fillRect(x - 2, y - 22, 6, 6); g.fillRect(x - 10, y - 10, 5, 5);
  };
  XMAS_TREES.length = 0;
  const tree = (x, base, h) => {
    XMAS_TREES.push({ x, base, h });
    R(x - 4, base - 8, 8, 8, '#5a3a22');
    const tiers = 3, th = (h - 14) / tiers;
    for (let i = 0; i < tiers; i++) {
      const top = base - 8 - (i + 1) * th + (i ? 4 : 0), rows = th + (i ? 4 : 2), maxW = h * 0.62 * (1 - i * 0.24);
      for (let r = 0; r < rows; r += 2) { const w = Math.max(2, maxW * (r + 2) / rows); R(x - w / 2, top + r, w, 2, r % 4 ? '#2a7038' : '#2f7d3e'); }
    }
    const ty = base - 8 - h + 14;
    R(x - 1, ty - 8, 2, 8, '#e8b84a'); R(x - 4, ty - 5, 8, 2, '#e8b84a'); R(x - 2, ty - 7, 4, 6, '#ffd84a'); // star
    // presents
    R(x - 22, base - 8, 12, 9, '#d42a2a'); R(x - 17, base - 8, 2, 9, '#f4d03f'); R(x - 22, base - 5, 12, 2, '#f4d03f');
    R(x + 9, base - 10, 13, 11, '#2f6fd4'); R(x + 14, base - 10, 3, 11, '#ffffff'); R(x + 9, base - 6, 13, 2, '#ffffff');
    R(x - 7, base - 4, 10, 6, '#e8b84a'); R(x - 3, base - 4, 2, 6, '#d42a2a');
  };
  if (XMAS) {
    tree(470, CORRIDOR_Y + 4, 64); // in place of the corridor plant
    tree(560, 480, 34);            // boss office
    if (OX >= 70) { tree(-OX / 2, 590, 110); tree(W + OX / 2, 590, 110); } // big trees in the side lounges
    // garland along the wall
    for (let x = X0; x < X0 + XW; x += 16) { R(x, WALL - 17, 16, 4, '#2f7d3e'); R(x + 3, WALL - 14, 10, 3, '#2a7038'); R(x + 6, WALL - 12, 4, 2, '#2a7038'); }
    plant(20, WALL + 6); plant(940, WALL + 6); plant(12, 440);
  } else {
    plant(20, WALL + 6); plant(940, WALL + 6); plant(470, CORRIDOR_Y - 18); plant(12, 440); plant(572, 470);
  }

  // mesh office chairs
  for (const team of ['claude', 'codex']) for (const d of SLOTS[team]) drawChair(g, d.x, d.y);
  return c;
}

const BULBS = ['#ff4d4d', '#ffd84a', '#4dd2ff', '#7dff7a', '#ff7af0'];
function drawXmasLive(t) {
  for (const wx of WINDOW_XS) for (let i = 0; i < 9; i++) { // snow outside
    const fx = wx + 2 + ((((i * 29 + wx * 7) % 86) + 86) % 86), fy = 20 + ((((t * (0.25 + (i % 3) * 0.1) + i * 13 + wx) % 44) + 44) % 44);
    rect(fx + Math.sin((t + i * 20) / 30) * 2, fy, 2, 2, '#ffffffdd');
  }
  for (let x = -OX - (OX % 24), i = 0; x < W + OX; x += 24, i++) { // garland bulbs
    const on = (i + Math.floor(t / 25)) % 3 !== 0;
    rect(x + 7, WALL - 11, 3, 3, on ? BULBS[i % BULBS.length] : '#3a3f52');
  }
  for (const tr of XMAS_TREES) {
    const n = Math.round(tr.h / 5);
    for (let i = 0; i < n; i++) {
      const fy = (i * 0.618) % 1 * 0.85 + 0.08, ry = tr.base - 8 - (tr.h - 14) * (1 - fy);
      const half = tr.h * 0.62 * 0.5 * fy * 0.9, rx = tr.x + (((i * 0.37) % 1) * 2 - 1) * half;
      const on = (i + Math.floor(t / 18)) % 4 !== 0;
      rect(rx - 1, ry - 1, 2, 2, on ? BULBS[i % BULBS.length] : '#1d4a28');
    }
  }
}

// Live wall: sprint board stickies, CI dashboard and rack lights follow the real sessions.
function drawLiveWall(t) {
  if (XMAS) drawXmasLive(t);
  text('CUPS', 234, 426, { size: 7, color: '#ffffffaa' });
  text(String(cups), 234, 436, { size: 10, color: '#ffd98a' });
  const agents = data ? data.agents : [];
  // sprint board: one sticky per session (top stripe = team colour)
  const cols = { idle: 0, working: 1, waiting: 2, done: 2 };
  const colour = ['#f7d55c', '#7cc4ff', '#8fe39b'];
  const filled = [0, 0, 0];
  for (const a of agents) {
    const c = cols[a.status] ?? 0;
    const i = filled[c]++;
    if (i >= 8) continue;
    const x = 20 + c * 50 + (i % 4) * 11, y = 40 + Math.floor(i / 4) * 12;
    rect(x, y, 9, 9, a.status === 'waiting' ? '#ffb347' : colour[c]);
    rect(x, y, 9, 2, a.team === 'claude' ? '#d97757' : '#2d8f78');
  }
  // CI / monitoring dashboard
  const working = agents.filter(a => a.status === 'working').length;
  const needs = agents.filter(a => a.status === 'waiting' || a.status === 'done').length;
  text('CI · main', 800, 22, { size: 9, color: '#8fb3d9', align: 'left' });
  const ok = !agents.some(a => a.status === 'waiting');
  text(ok ? '● PASSING' : '● NEEDS YOU', 940, 22, { size: 9, color: ok ? '#4ade80' : '#facc15', align: 'right' });
  ctx.strokeStyle = '#38bdf8'; ctx.lineWidth = 1.5; ctx.beginPath();
  for (let i = 0; i <= 26; i++) {
    const x = 800 + i * 5, y = 52 - 10 * Math.abs(Math.sin((i + t / 20) / 3)) - 4 * Math.sin((i * 7 + t / 9) / 5);
    if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
  }
  ctx.stroke();
  for (let i = 0; i < 6; i++) {
    const h = 6 + ((i * 37 + Math.floor(t / 90)) % 14);
    rect(938 - i * 6, 66 - h, 4, h, i === 0 ? '#4ade80' : '#1e6f4a');
  }
  text(`AGENTS ${working}/${agents.length} BUSY`, 800, 74, { size: 8, color: '#cbd5e1', align: 'left' });
  text(`${needs} AWAITING YOU`, 800, 83, { size: 8, color: needs ? '#facc15' : '#64748b', align: 'left' });
  // rack lights: the busier the office, the more they blink
  const busy = Math.min(1, 0.25 + working * 0.25);
  for (const rx of [898, 928]) {
    for (let y = 442, k = 0; y < 580; y += 9, k++) {
      const lit = (Math.sin(t / (4 + (k % 5)) + k * 1.7 + rx) + 1) / 2 < busy;
      rect(rx + 18, y + 2, 2, 2, lit ? '#4ade80' : '#14532d');
      rect(rx + 21, y + 2, 2, 2, (k + Math.floor(t / 30)) % 7 === 0 ? '#f59e0b' : '#3b3f4a');
    }
  }
}

function drawChair(g, x, y) {
  g.fillStyle = '#1d1f27'; g.fillRect(x - 15, y - 34, 30, 30);
  g.fillStyle = '#2b2e39'; g.fillRect(x - 12, y - 31, 24, 24);
  g.fillStyle = '#343846';
  for (let i = 0; i < 4; i++) g.fillRect(x - 12, y - 29 + i * 6, 24, 1); // mesh
}

function drawDesk(d, person, t) {
  const { x, y } = d;
  const team = d.team;
  // white desk, grey modesty panel, metal legs
  rect(x - 57, y, 114, 28, '#dfe2e7');
  rect(x - 57, y, 114, 3, '#f3f4f6');
  rect(x - 57, y + 28, 114, 22, '#9aa1ad');
  rect(x - 57, y + 28, 114, 2, '#848b97');
  rect(x - 55, y + 50, 4, 10, '#5b6170'); rect(x + 51, y + 50, 4, 10, '#5b6170');
  const status = person ? person.agent.status : null;
  const on = status === 'working' || status === 'waiting';
  const glow = status === 'waiting' ? COLORS.waiting : COLORS.working;
  // dual monitors (seen from behind), glowing while the session works
  for (const mx of [x - 54, x + 22]) {
    rect(mx, y - 24, 32, 22, '#22252e');
    rect(mx + 13, y - 2, 6, 6, '#22252e');
    rect(mx + 9, y + 3, 14, 2, '#3a3e4a');
    if (on) {
      ctx.globalAlpha = 0.35 + 0.15 * Math.sin(t / 12 + mx);
      rect(mx - 3, y - 27, 38, 3, glow); rect(mx - 3, y - 27, 3, 25, glow); rect(mx + 32, y - 27, 3, 25, glow);
      ctx.globalAlpha = 1;
    }
  }
  // mechanical keyboard (RGB while typing) + mouse
  rect(x - 15, y + 8, 30, 9, '#2a2d36');
  for (let r = 0; r < 2; r++) for (let k = 0; k < 6; k++) {
    const col = on && status === 'working' ? `hsl(${(k * 50 + r * 30 + t * 4) % 360} 80% 60%)` : '#4a4e5a';
    rect(x - 13 + k * 5, y + 10 + r * 3, 4, 2, col);
  }
  rect(x + 20, y + 10, 5, 7, '#2a2d36');
  // mug (leaves with its owner on a coffee run)
  const away = person && person.act && (person.act.kind === 'coffee' || person.act.kind === 'break');
  if (!away) {
    rect(x - 34, y + 6, 8, 10, team === 'claude' ? '#d97757' : '#2d8f78');
    rect(x - 26, y + 8, 2, 5, team === 'claude' ? '#d97757' : '#2d8f78');
  }
  if (on && status === 'working' && !away) {
    ctx.globalAlpha = 0.5;
    const s = (t / 6) % 12;
    rect(x - 32, y + 2 - s, 2, 4, '#fff'); rect(x - 29, y + 2 - ((s + 6) % 12), 2, 4, '#fff');
    ctx.globalAlpha = 1;
  }
  // PC tower under the desk with a status light
  rect(x + 30, y + 31, 16, 19, '#2b2e38');
  rect(x + 32, y + 33, 12, 1, '#3d414d'); rect(x + 32, y + 36, 12, 1, '#3d414d');
  rect(x + 40, y + 44, 3, 3, !person ? '#3b3f4a' : on ? (Math.floor(t / 10) % 2 ? glow : '#1e3a5f') : '#4ade80');
  // name plate
  if (person) {
    rect(x - 50, y + 33, 76, 13, '#2a2d38');
    text(deskName(person), x - 12, y + 39.5, { size: 10, color: team === 'claude' ? '#ffc9b3' : '#b8f0e2' });
  }
}

function drawBossDesk(t) {
  const { x, y } = BOSS_DESK;
  rect(x - 70, y, 140, 30, '#4a2a1a');
  rect(x - 70, y, 140, 4, '#6b4029');
  rect(x - 70, y + 30, 140, 24, '#33190f');
  rect(x - 64, y + 54, 8, 10, '#26120a'); rect(x + 56, y + 54, 8, 10, '#26120a');
  // the boss's setup: a big monitor with a KPI dashboard and an open laptop; screens light up while the boss is in
  const on = boss.pose === 'sit' && !boss.path.length;
  const glow = on ? 0.85 + 0.15 * Math.sin(t / 14) : 1;
  // monitor (left)
  rect(x - 70, y - 34, 46, 30, '#15171f');
  rect(x - 67, y - 31, 40, 23, on ? '#0f2236' : '#23262f');
  rect(x - 49, y - 4, 4, 5, '#2a2d36'); rect(x - 56, y + 1, 18, 3, '#2a2d36');
  if (on) {
    ctx.globalAlpha = glow;
    [9, 14, 7, 17, 12].forEach((h, i) => rect(x - 64 + i * 5, y - 10 - h, 3, h, i === 3 ? '#e8b84a' : '#5aa9ff')); // bar chart
    rect(x - 38, y - 28, 9, 2, '#7ad38a'); rect(x - 38, y - 24, 7, 2, '#7ad38a'); rect(x - 38, y - 20, 9, 2, '#f5c542');
    ctx.globalAlpha = 1;
    rect(x - 31, y - 7, 2, 1, '#7ad38a'); // power LED
  }
  // laptop (right): open lid facing out, keyboard base on the desk
  rect(x + 22, y - 22, 36, 22, '#2b2e38');
  rect(x + 24, y - 20, 32, 18, on ? '#16324f' : '#23262f');
  if (on) {
    ctx.globalAlpha = glow;
    rect(x + 27, y - 17, 14, 2, '#9fd0ff'); rect(x + 27, y - 13, 22, 2, '#5aa9ff'); rect(x + 27, y - 9, 18, 2, '#5aa9ff');
    rect(x + 27, y - 5, 10, 2, '#7ad38a');
    ctx.globalAlpha = 1;
  }
  rect(x + 18, y, 44, 5, '#9aa0aa'); rect(x + 20, y + 1, 40, 2, '#7d838e'); rect(x + 35, y + 3, 10, 1, '#5f6570');
  if (!(boss.act && boss.act.kind === 'coffee')) { rect(x - 68, y + 7, 10, 12, '#e8b84a'); rect(x - 58, y + 10, 3, 5, '#e8b84a'); }
  rect(x - 30, y + 6, 20, 14, '#f4f1ea'); rect(x - 28, y + 9, 14, 1, '#c9c4b8'); rect(x - 28, y + 12, 12, 1, '#c9c4b8');
  rect(x - 4, y - 10, 10, 4, '#e8b84a'); rect(x - 1, y - 6, 4, 8, '#e8b84a'); rect(x - 4, y + 2, 10, 3, '#c9a24a');
  // name plate
  rect(x - 44, y + 35, 88, 14, '#1a0d07');
  text(`${BOSS_NAME.toUpperCase()} · BOSS`, x, y + 42.5, { size: 10, color: '#e8b84a' });
}

// ---------- people ----------
function drawPerson(p, t) {
  const S = p.scale || 3, L = p.look;
  const pose = p.path.length ? 'walk' : p.pose;
  const frame = Math.floor((t + p.t0) / 8) % 4;
  const bob = pose === 'walk' && frame % 2 ? -1 : 0;
  const ox = Math.round(p.x - 5 * S);
  const oy = Math.round(p.y - (pose === 'couch' ? 14 : 16) * S + bob);
  const px = (ux, uy, w, h, c) => rect(ox + ux * S, oy + uy * S, w * S, h * S, c);
  const status = p.agent.status;
  const asleep = status === 'idle' && pose === 'couch';
  const headShift = asleep ? (Math.floor((t + p.t0) / 90) % 2 ? 1 : 0) : 0;

  // shadow / selection ring
  if (p.id === selectedId || p.id === hoverId) {
    ctx.globalAlpha = p.id === selectedId ? 0.55 + 0.25 * Math.sin(t / 10) : 0.35;
    ctx.fillStyle = L.accent;
    ctx.beginPath(); ctx.ellipse(p.x, p.y + 1, 7 * S, 2 * S, 0, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = 1;
  } else if (pose !== 'sit') {
    ctx.fillStyle = 'rgba(0,0,0,.22)';
    ctx.beginPath(); ctx.ellipse(p.x, p.y + 1, 5 * S, 1.4 * S, 0, 0, Math.PI * 2); ctx.fill();
  }

  // legs
  const pants = p.isBoss ? '#1a1e2c' : '#3a3f55';
  if (pose === 'couch') {
    px(2, 11, 6, 2, pants); px(2, 13, 2, 1, '#22242e'); px(6, 13, 2, 1, '#22242e');
  } else if (pose !== 'sit') {
    const a = pose === 'walk' ? [0, 1, 0, -1][frame] : 0;
    px(2, 11, 3, 4 + a, pants); px(5, 11, 3, 4 - a, pants);
    px(2, 15 + a, 3, 1, '#22242e'); px(5, 15 - a, 3, 1, '#22242e');
  }
  // body
  px(1, 6, 8, 5, L.shirt);
  px(3, 6, 4, 1, L.collar);
  if (L.team === 'codex') px(1, 8, 8, 1, L.collar);
  if (XMAS && !p.isBoss) { px(1, 9, 8, 0.6, '#ffffffaa'); px(2, 7.6, 0.6, 0.6, '#ffffffcc'); px(7, 7.6, 0.6, 0.6, '#ffffffcc'); } // xmas sweater
  if (p.isIntern) { px(5, 6, 0.5, 2, '#ffd84a'); px(5, 8, 1.5, 1.5, '#ffd84a'); } // lanyard + visitor badge
  if (p.isBoss) { px(4.5, 6, 1, 4, '#c0392b'); px(2, 7, 1, 3, '#2c3350'); px(7, 7, 1, 3, '#2c3350'); }
  // arms
  const typing = pose === 'sit' && (status === 'working' || (p.isBoss && Math.floor((t + 300) / 240) % 2 === 0));
  const up = frame % 2;
  // not working and not busy: sitting with the phone, scrolling TikTok
  const onPhone = pose === 'sit' && !typing && !p.isBoss && status === 'done' && !p.act;
  if (typing) {
    px(0, 6, 1, 3, L.shirtDark); px(9, 6, 1, 3, L.shirtDark);
    px(1, 9 - up, 2, 1, L.skin); px(7, 9 - (1 - up), 2, 1, L.skin);
  } else if (onPhone) {
    px(0, 6, 1, 3, L.shirtDark); px(9, 6, 1, 3, L.shirtDark);
    px(1, 8.5, 2, 1, L.skin); px(7, 8.5, 2, 1, L.skin);   // forearms in
    px(3.3, 5.8, 3.4, 4.4, '#111318');                    // phone
    const clip = Math.floor((t + p.t0) / 70) % 4;          // swipe to the next video now and then
    const scr = ['#ff2d6f', '#25f4ee', '#ffcf4a', '#9b7bff'][clip];
    const swipe = ((t + p.t0) % 70) < 6 ? ((t + p.t0) % 70) / 6 : 1;
    px(3.6, 6.1, 2.8, 3.8 * swipe, scr);
    px(3.6, 6.1 + 3.8 * swipe, 2.8, 3.8 * (1 - swipe), '#1d1f27');
    px(5.6, 7, 0.5, 0.5, '#ffffff'); px(5.6, 7.8, 0.5, 0.5, '#ffffff'); // like / comment icons
    px(2, 9, 1.4, 1.2, L.skin); px(6.6, 9, 1.4, 1.2, L.skin);           // hands holding it
  } else if (pose === 'stretch') {
    px(0, 1, 1, 5, L.shirtDark); px(9, 1, 1, 5, L.shirtDark);
    px(0, 0, 1, 1, L.skin); px(9, 0, 1, 1, L.skin);
  } else if (pose === 'coffee') {
    const sip = Math.floor((t + p.t0) / 60) % 3 === 0;
    px(0, 6, 1, 4, L.shirtDark); px(0, 10, 1, 1, L.skin);
    px(9, 6, 1, sip ? 2 : 3, L.shirtDark);
    const my = sip ? 5 : 8;
    px(8, my, 2, 2, p.isBoss ? '#e8b84a' : '#f4f1ea'); px(10, my + 0.3, 0.6, 1, p.isBoss ? '#e8b84a' : '#f4f1ea');
    ctx.globalAlpha = 0.6;
    const s = ((t + p.t0) / 5) % 9;
    rect(ox + 8.5 * S, oy + (my - 1) * S - s, 2, 3, '#ffffff');
    ctx.globalAlpha = 1;
  } else if (((status === 'done' && pose === 'stand' && !p.act) || (p.say && performance.now() < p.sayUntil)) &&
    Math.floor((t + p.t0) / 30) % 3 === 0) {
    px(0, 6, 1, 4, L.shirtDark); px(0, 10, 1, 1, L.skin);
    px(9, 3, 1, 4, L.shirtDark); px(9, 2, 1, 1, L.skin); // wave / gesture
  } else {
    const sw = pose === 'walk' ? [0, 1, 0, -1][frame] : 0;
    px(0, 6 + Math.max(0, sw), 1, 4, L.shirtDark); px(9, 6 + Math.max(0, -sw), 1, 4, L.shirtDark);
    px(0, 10 + Math.max(0, sw), 1, 1, L.skin); px(9, 10 + Math.max(0, -sw), 1, 1, L.skin);
  }
  // head
  const hx = headShift;
  px(2 + hx, 1, 6, 5, L.skin);
  px(2 + hx, 0, 6, 1, L.hair); px(1 + hx, 1, 8, 1, L.hair);
  if (L.style === 0) { px(1 + hx, 2, 1, 1, L.hair); px(8 + hx, 2, 1, 1, L.hair); }
  if (L.style === 1) { px(1 + hx, 2, 1, 4, L.hair); px(8 + hx, 2, 1, 4, L.hair); }
  if (L.style === 2) { px(4 + hx, -1, 2, 1, L.hair); px(1 + hx, 2, 1, 2, L.hair); }
  if (XMAS) {
    const [cone, trim, pom] = p.isTeam ? ['#1f8a4c', '#d42a2a', '#ffd84a'] : ['#d42a2a', '#f4f4f4', p.isBoss ? '#e8b84a' : '#ffffff'];
    px(2.4 + hx, -2.2, 5.2, 1.4, cone); px(3.4 + hx, -3.3, 3.6, 1.2, cone); px(5 + hx, -4.2, 2.6, 1, cone); px(7.2 + hx, -4, 1.3, 1.8, cone);
    px(7.4 + hx, -2.6, 1.6, 1.6, pom);
    px(1.6 + hx, -1, 6.8, 1.4, trim);
  } else if (p.isBoss) { // gold crown
    px(3, -1, 4, 1, '#e8b84a'); px(3, -2, 1, 1, '#e8b84a'); px(4.5, -2, 1, 1, '#e8b84a'); px(6, -2, 1, 1, '#e8b84a');
  }
  // face
  const blink = Math.floor((t + p.t0) / 4) % 50 === 0;
  if (p.isBoss) { px(2.6, 2.8, 2, 1, '#111'); px(5.4, 2.8, 2, 1, '#111'); px(4.6, 3, 0.8, 0.4, '#111'); } // shades
  else if (asleep || blink) { px(3 + hx, 3.5, 1, 0.34, '#2a1b14'); px(6 + hx, 3.5, 1, 0.34, '#2a1b14'); }
  else if (onPhone) {
    px(3, 3.4, 1, 0.7, '#2a1b14'); px(6, 3.4, 1, 0.7, '#2a1b14');
    ctx.globalAlpha = 0.12; px(2, 3, 6, 3, ['#ff2d6f', '#25f4ee', '#ffcf4a', '#9b7bff'][Math.floor((t + p.t0) / 70) % 4]); ctx.globalAlpha = 1;
  }
  else { px(3 + hx, 3, 1, 1, '#2a1b14'); px(6 + hx, 3, 1, 1, '#2a1b14'); }
  if (status === 'done' || p.isBoss) { px(4 + hx, 4.6, 2, 0.4, '#8a4a3a'); px(3.6 + hx, 4.3, 0.4, 0.4, '#8a4a3a'); px(6 + hx, 4.3, 0.4, 0.4, '#8a4a3a'); }
  else px(4 + hx, 4.6, 2, 0.34, '#8a4a3a');

  p.hit = { x: ox - 4, y: oy - 4, w: 10 * S + 8, h: (pose === 'sit' ? 13 : 18) * S };
}

function bubble(p, top, label, border, bounce = 0, fill = '#ffffff', color = '#222') {
  ctx.font = 'bold 11px Consolas, monospace';
  const w = Math.max(28, ctx.measureText(label).width + 12);
  const bx = Math.max(2, Math.min(W - w - 2, p.x - w / 2)), by = top - 20 + bounce;
  roundRect(bx, by, w, 18, 5, fill, border);
  rect(p.x - 3, by + 18, 6, 3, fill);
  text(label, bx + w / 2, by + 9.5, { size: 11, color });
}

function drawBubble(p, t) {
  const pose = p.path.length ? 'walk' : p.pose;
  const S = p.scale || 3;
  const top = p.y - (pose === 'couch' ? 14 : 16) * S - (p.isBoss ? 14 : 10) - (XMAS ? 3 * S : 0);
  if (p.say && performance.now() < p.sayUntil) {
    const len = p.sayGold ? 22 : 18;
    return bubble(p, top, shorten(p.say, len), p.sayGold ? '#e8b84a' : '#9aa0b5', 0, p.sayGold ? '#fff6dd' : '#ffffff');
  }
  if (p.isBoss || pose === 'walk') return;
  if (p.isIntern) {
    if (p.info && p.info.status === 'working' && p.info.tool) {
      // small bubbles, staggered so neighbours don't cover each other
      const label = shorten(p.info.tool, 9);
      ctx.font = 'bold 9px Consolas, monospace';
      const w = ctx.measureText(label).width + 8, h = 13;
      const by = top + 6 - h - ((p.slotIndex || 0) % 2) * 15;
      const bx = Math.max(2, Math.min(W - w - 2, p.x - w / 2));
      roundRect(bx, by, w, h, 4, '#ffffff', COLORS.working);
      rect(p.x - 2, by + h, 4, 2, '#ffffff');
      text(label, bx + w / 2, by + h / 2 + 0.5, { size: 9, color: '#222' });
    }
    return;
  }
  const a = p.agent;
  if (a.status === 'idle') {
    if (pose !== 'couch') return;
    const k = ((t + p.t0) / 40) % 3;
    ctx.globalAlpha = 0.85;
    text('z', p.x + 12 + k * 4, top - k * 6, { size: 10 + k * 2, color: '#cfd6ff' });
    ctx.globalAlpha = 1;
    return;
  }
  let label, col;
  if (a.status === 'working') {
    if (a.note) { label = '? ' + (a.tool || 'busy'); col = COLORS.waiting; }
    else if (a.tool) { label = a.tool; col = COLORS.working; }
    else { label = '.'.repeat(1 + Math.floor(t / 15) % 3).padEnd(3, ' '); col = COLORS.working; }
  } else if (a.status === 'waiting') { label = '? needs you'; col = COLORS.waiting; }
  else { label = p.pose === 'sit' && !p.path.length ? ['♪', '♪ ♫', '♫ ♪ ♫'][Math.floor(t / 20) % 3] : '! done'; col = COLORS.done; }
  bubble(p, top, shorten(label, 14), col, a.status !== 'working' ? Math.round(Math.sin(t / 8) * 2) : 0);
}

function drawCouchCushions(team) {
  const c = COUCH[team];
  const base = team === 'claude' ? '#a95a41' : '#335a79';
  const arm = team === 'claude' ? '#8a4632' : '#264660';
  rect(c.x, 504, c.w, 22, base);
  rect(c.x - 8, 480, 14, 46, arm); rect(c.x + c.w - 6, 480, 14, 46, arm);
}

// ---------- loop ----------
let tick = 0;
function step() {
  for (const p of everyone()) {
    if (!p.path.length) continue;
    const n = p.path[0];
    const dx = n.x - p.x, dy = n.y - p.y, dist = Math.hypot(dx, dy);
    const sp = p.isBoss ? 1.5 : 1.8;
    if (dist <= sp) { p.x = n.x; p.y = n.y; p.path.shift(); if (!p.path.length) onArrive(p); }
    else { p.x += dx / dist * sp; p.y += dy / dist * sp; }
  }
}

function render() {
  tick++;
  step();
  fitCanvas();
  const hour = new Date().getHours();
  if (!roomCanvas || hour !== roomHour) { roomCanvas = buildRoom(hour); roomHour = hour; }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(roomCanvas, 0, 0);
  ctx.setTransform(1, 0, 0, 1, OX, 0);
  drawLiveWall(tick);

  // wall clock
  const now = new Date();
  const cx = 480, cy = 50;
  ctx.fillStyle = '#f4f1ea'; ctx.beginPath(); ctx.arc(cx, cy, 20, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = '#2a2d3d'; ctx.lineWidth = 3; ctx.stroke();
  const hand = (ang, len, w) => { ctx.lineWidth = w; ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.sin(ang) * len, cy - Math.cos(ang) * len); ctx.stroke(); };
  hand(((now.getHours() % 12) + now.getMinutes() / 60) / 12 * Math.PI * 2, 10, 3);
  hand(now.getMinutes() / 60 * Math.PI * 2, 15, 2);

  // depth-sorted scene
  const items = [];
  for (const team of ['claude', 'codex']) {
    SLOTS[team].forEach((d, i) => {
      const owner = [...people.values()].find(p => p.team === team && p.slot === i);
      items.push({ y: d.y + 40, draw: () => drawDesk({ ...d, team }, owner, tick) });
    });
    items.push({ y: 506, draw: () => drawCouchCushions(team) });
  }
  items.push({ y: BOSS_DESK.y + 40, draw: () => drawBossDesk(tick) });
  for (const st of teamSeats()) items.push({ y: TEAM_DESK_Y + 20, draw: () => drawTeamDesk(st, teamMembers.get(st.name), tick) });
  for (const team of ['claude', 'codex']) {
    INTERN_SEATS[team].forEach((st, i) => {
      const owner = [...interns.values()].find(ip => ip.team === team && ip.seat === i && !ip.leaving);
      items.push({ y: INTERN_DESK_Y + 20, draw: () => drawInternDesk(st, team, owner, tick) });
    });
  }
  for (const p of everyone()) {
    const pose = p.path.length ? 'walk' : p.pose;
    const y = pose === 'couch' ? 530 : pose === 'sit' ? p.y - 30 : p.y;
    items.push({ y, draw: () => drawPerson(p, tick) });
  }
  items.sort((a, b) => a.y - b.y).forEach(i => i.draw());
  for (const p of everyone()) drawBubble(p, tick);

  // night dimming
  if (hour < 6 || hour >= 19) { ctx.fillStyle = 'rgba(12,14,40,.18)'; ctx.fillRect(0, 0, W, H); }

  if (!lastFetchOk) {
    roundRect(W / 2 - 170, H / 2 - 22, 340, 44, 8, 'rgba(20,20,28,.92)', '#f5c542');
    text('Lost contact with the office server', W / 2, H / 2, { size: 13, color: '#f5c542' });
  } else if (data && !data.agents.length) {
    roundRect(W / 2 - 200, 230, 400, 50, 8, 'rgba(20,20,28,.85)');
    text('Nobody is in yet.', W / 2, 246, { size: 13 });
    text(`Start Claude Code or Codex and they'll take a desk.`, W / 2, 265, { size: 11, color: '#b9bdcc', bold: false });
  }
  requestAnimationFrame(render);
}

// ---------- side panel ----------
const listEl = document.getElementById('list');
const summaryEl = document.getElementById('summary');
const footEl = document.getElementById('foot');
const tipEl = document.getElementById('tip');

const STATUS_LABEL = { working: 'Working', waiting: 'Needs you', done: 'Finished', idle: 'Idle' };
const ORDER = { waiting: 0, working: 1, done: 2, idle: 3 };
const ACT_LABEL = { report: 'Reporting to the boss', coffee: 'On a coffee run while the tool runs', gossip: 'Chatting with a teammate', visit: "At a teammate's desk",
  stretch: 'Stretching', cooler: 'At the water cooler', break: 'Getting a coffee' };

function ago(ms) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return s < 10 ? 'just now' : `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  return `${Math.round(m / 60)}h ago`;
}

function el(tag, cls, txt) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (txt != null) e.textContent = txt;
  return e;
}

// ---------- alerts ----------
const prefs = (() => { try { return { notify: false, sound: false, ...JSON.parse(localStorage.getItem('vo-prefs') || '{}') }; } catch { return { notify: false, sound: false }; } })();
const savePrefs = () => { try { localStorage.setItem('vo-prefs', JSON.stringify(prefs)); } catch { /* private mode */ } };
const optNotify = document.getElementById('opt-notify');
const optSound = document.getElementById('opt-sound');
const alertMsg = document.getElementById('alert-msg');
let audio = null;

function canNotify() { return 'Notification' in window && Notification.permission === 'granted'; }
optNotify.checked = prefs.notify && canNotify();
optSound.checked = prefs.sound;

optNotify.addEventListener('change', async () => {
  alertMsg.textContent = '';
  if (optNotify.checked && 'Notification' in window && Notification.permission !== 'granted') {
    const answer = await Notification.requestPermission();
    if (answer !== 'granted') {
      optNotify.checked = false;
      alertMsg.textContent = 'Notifications are blocked for this page in your browser settings.';
    }
  }
  if (optNotify.checked && !('Notification' in window)) { optNotify.checked = false; alertMsg.textContent = 'This browser has no notifications.'; }
  prefs.notify = optNotify.checked; savePrefs();
});
optSound.addEventListener('change', () => {
  prefs.sound = optSound.checked; savePrefs();
  if (prefs.sound) chime('done'); // also unlocks audio, which browsers only allow after a click
});

// Short synthesized chime: rising for "finished", two beeps for "needs you".
function chime(kind) {
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();
    const notes = kind === 'waiting' ? [[880, 0], [880, 0.22]] : [[660, 0], [880, 0.14]];
    for (const [freq, at] of notes) {
      const o = audio.createOscillator(), g = audio.createGain();
      o.type = 'sine'; o.frequency.value = freq;
      const t = audio.currentTime + at;
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.18, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.25);
      o.connect(g).connect(audio.destination); o.start(t); o.stop(t + 0.3);
    }
  } catch { /* no audio */ }
}

function alertUser(kind, p) {
  const a = p.agent;
  if (prefs.sound) chime(kind);
  if (!prefs.notify || !canNotify() || (!document.hidden && document.hasFocus())) return;
  const title = kind === 'waiting' ? `${deskName(p)} needs your approval` : `${deskName(p)} finished`;
  const body = kind === 'waiting' ? (a.note || a.title) : `${a.title}: ${summarize(a.lastMessage)}`;
  try {
    const n = new Notification(title, { body: shorten(body, 180), tag: p.id });
    n.onclick = () => { window.focus(); selectedId = p.id; renderPanel(); n.close(); };
  } catch { /* some browsers only allow notifications from a service worker */ }
}

// ---------- resume command ----------
function resumeCommand(a) {
  const id = a.id.slice(a.id.indexOf(':') + 1);
  const cmd = a.team === 'claude' ? `claude --resume ${id}` : `codex resume ${id}`;
  if (!a.cwd) return cmd;
  if (data && data.platform === 'win32') return `cd "${a.cwd}"; ${cmd}`; // PowerShell / Windows Terminal
  return `cd '${a.cwd.replace(/'/g, `'\\''`)}' && ${cmd}`;
}
let copied = { id: null, until: 0 };
async function copyResume(a) {
  const text = resumeCommand(a);
  try { await navigator.clipboard.writeText(text); }
  catch { window.prompt('Copy this command:', text); return; }
  copied = { id: a.id, until: Date.now() + 1800 };
  renderPanel();
  setTimeout(renderPanel, 1900);
}

const inboxEl = document.getElementById('inbox');
function renderInbox() {
  inboxEl.replaceChildren();
  const head = el('div', 'inbox-head', "Boss's inbox");
  if (reports.length) {
    const clear = el('button', 'inbox-clear', 'clear');
    clear.addEventListener('click', () => { reports.length = 0; saveReports(); renderInbox(); });
    head.append(clear);
  }
  inboxEl.append(head);
  if (!reports.length) { inboxEl.append(el('div', 'empty', 'No reports yet. Agents report here when they finish a task.')); return; }
  for (const r of reports.slice(0, 5)) {
    const row = el('div', 'report ' + r.team);
    const when = new Date(r.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    row.append(el('div', 'report-top', `${when} · ${r.who}${r.note ? ' (left a note)' : ''}`), el('div', 'report-text', r.text));
    row.title = r.title || '';
    inboxEl.append(row);
  }
}

function renderPanel() {
  if (!data) return;
  const agents = data.agents;
  const count = s => agents.filter(a => a.status === s).length;
  const needYou = count('waiting') + count('done');
  summaryEl.textContent = agents.length
    ? `${count('working')} working · ${needYou} waiting on you · ${count('idle')} idle`
    : 'No sessions in the last ' + data.activeHours + ' hours';
  document.title = needYou ? `(${needYou}) Virtual Office` : 'Virtual Office';

  const scroll = listEl.scrollTop;
  listEl.replaceChildren();
  for (const team of ['claude', 'codex']) {
    const name = team === 'claude' ? 'Claude Code' : 'Codex';
    const members = agents.filter(a => a.team === team)
      .sort((a, b) => ORDER[a.status] - ORDER[b.status] || b.lastActivity - a.lastActivity);
    listEl.append(el('div', 'team-head ' + team, `${name} · ${members.length}`));
    if (!members.length) {
      listEl.append(el('div', 'empty', data.sources[team] ? `No ${name} sessions in the last ${data.activeHours} hours.` : `${name} logs not found on this computer.`));
      continue;
    }
    for (const a of members) {
      const card = el('div', `card ${a.status}${a.id === selectedId ? ' sel' : ''}`);
      card.dataset.id = a.id;
      const top = el('div', 'top');
      top.append(el('div', 'title', a.title), el('div', 'ago', ago(a.lastActivity)));
      card.append(top);
      const meta = el('div', 'meta');
      meta.append(el('span', 'badge ' + a.status, STATUS_LABEL[a.status]), document.createTextNode(`  ${deskNameFor(a.id)} · ${a.project}${a.model ? ' · ' + a.model : ''}`));
      card.append(meta);
      if (a.status === 'working') card.append(el('div', 'doing', a.tool ? `Using ${a.tool}${a.toolDetail ? ': ' + a.toolDetail : ''}` : 'Thinking…'));
      if (a.note) card.append(el('div', 'note', a.note));
      const helpers = (a.interns || []).filter(h => h.status === 'working');
      if (helpers.length) {
        const box = el('div', 'helpers');
        box.append(el('div', 'who', `Helpers working (${helpers.length})`));
        for (const h of helpers) box.append(el('div', 'helper', `${h.role}${h.label ? ': ' + h.label : ''}${h.tool ? ' · ' + h.tool : ''}`));
        card.append(box);
      }
      if (a.lastPrompt) { const l = el('div', 'line'); l.append(el('span', 'who', 'You: '), document.createTextNode(a.lastPrompt)); card.append(l); }
      if (a.lastMessage) { const l = el('div', 'line'); l.append(el('span', 'who', (team === 'claude' ? 'Claude' : 'Codex') + ': '), document.createTextNode(cleanText(a.lastMessage))); card.append(l); }
      const resting = (a.interns || []).filter(h => h.status !== 'working').length;
      if (resting) card.append(el('div', 'helper-done', `${resting} finished helper${resting > 1 ? 's' : ''} in the intern room`));
      const btn = el('button', 'resume', copied.id === a.id && Date.now() < copied.until ? 'Copied!' : 'Copy resume command');
      btn.title = resumeCommand(a);
      btn.addEventListener('click', ev => { ev.stopPropagation(); copyResume(a); });
      card.append(btn);
      card.addEventListener('click', () => { selectedId = selectedId === a.id ? null : a.id; renderPanel(); });
      listEl.append(card);
    }
  }
  listEl.scrollTop = scroll;
  const found = (data.tools || []).filter(t => t.found);
  const shown = found.filter(t => t.supported).map(t => t.name);
  const other = found.filter(t => !t.supported).map(t => t.name);
  const toolsLine = el('div', 'tools');
  toolsLine.textContent = `On this computer: ${shown.length ? shown.join(', ') + ' (shown)' : 'no Claude Code or Codex yet'}${other.length ? '. Also found, not shown yet: ' + other.join(', ') : ''}.`;
  footEl.replaceChildren(
    document.createTextNode('Reads '), el('code', null, '~/.claude/projects'), document.createTextNode(' and '),
    el('code', null, '~/.codex/sessions'), document.createTextNode(` on this computer only. Sessions from the last ${data.activeHours}h; idle after ${data.idleMinutes} min.`), toolsLine);
}

// ---------- interaction ----------
function canvasPoint(ev) {
  const r = canvas.getBoundingClientRect();
  const s = Math.min(r.width / VW, r.height / H); // object-fit: contain
  const ox = (r.width - VW * s) / 2, oy = (r.height - H * s) / 2;
  return { x: (ev.clientX - r.left - ox) / s - OX, y: (ev.clientY - r.top - oy) / s };
}
function personAt(pt) {
  let best = null;
  for (const p of everyone()) {
    const h = p.hit;
    if (h && pt.x >= h.x && pt.x <= h.x + h.w && pt.y >= h.y && pt.y <= h.y + h.h) if (!best || p.y > best.y) best = p;
  }
  return best;
}
canvas.addEventListener('mousemove', ev => {
  const p = personAt(canvasPoint(ev));
  hoverId = p ? p.id : null;
  canvas.style.cursor = p ? 'pointer' : 'default';
  if (!p) { tipEl.hidden = true; return; }
  if (p.isBoss) {
    tipEl.replaceChildren(el('b', null, BOSS_NAME), el('div', 'muted', 'The Boss'));
  } else if (p.isTeam) {
    const h = p.info || {};
    const state = h.status === 'working' ? 'working' : h.status === 'done' ? 'finished' : 'free';
    tipEl.replaceChildren(el('b', null, `${h.role} (your agent, ${state})`));
    if (p.desc) tipEl.append(el('div', 'muted', p.desc));
    if (p.parentId) tipEl.append(el('div', 'muted', `Last run for ${deskNameFor(p.parentId)}: ${p.parentTitle || ''}`));
    if (h.label) tipEl.append(el('div', null, h.label));
    if (h.tool) tipEl.append(el('div', 'muted', `${h.tool}${h.toolDetail ? ': ' + h.toolDetail : ''}`));
  } else if (p.isIntern) {
    const h = p.info || {};
    tipEl.replaceChildren(el('b', null, `${h.role || 'helper'} (helper, ${h.status === 'working' ? 'working' : 'finished'})`), el('div', 'muted', `Working for ${deskNameFor(p.parentId)}: ${p.parentTitle || ''}`));
    if (h.label) tipEl.append(el('div', null, h.label));
    if (h.tool) tipEl.append(el('div', 'muted', `${h.tool}${h.toolDetail ? ': ' + h.toolDetail : ''}`));
  } else {
    const a = p.agent;
    tipEl.replaceChildren(el('b', null, a.title), el('div', 'muted', `${deskName(p)} · ${a.project} · ${STATUS_LABEL[a.status]}`));
    if (a.status === 'working') tipEl.append(el('div', null, a.tool ? `${a.tool}${a.toolDetail ? ': ' + a.toolDetail : ''}` : 'Thinking…'));
    if (p.act && ACT_LABEL[p.act.kind]) tipEl.append(el('div', 'muted', ACT_LABEL[p.act.kind]));
    else if (a.status === 'done' && p.pose === 'sit' && !p.path.length) tipEl.append(el('div', 'muted', 'Done, scrolling TikTok until the next task'));
  }
  const stage = document.getElementById('stage').getBoundingClientRect();
  tipEl.style.left = (ev.clientX - stage.left + 14) + 'px';
  tipEl.style.top = (ev.clientY - stage.top + 14) + 'px';
  tipEl.hidden = false;
});
canvas.addEventListener('mouseleave', () => { hoverId = null; tipEl.hidden = true; });
canvas.addEventListener('click', ev => {
  const p = personAt(canvasPoint(ev));
  selectedId = p ? p.id : null;
  renderPanel();
  if (p && !p.isBoss) { const c = listEl.querySelector(`[data-id="${CSS.escape(p.id)}"]`); if (c) c.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
});

if (XMAS) { const h1 = document.querySelector('h1'); if (h1) h1.textContent = 'Virtual Office 🎄'; }

// ---------- polling ----------
async function poll() {
  try {
    const r = await fetch('/api/agents', { cache: 'no-store' });
    if (!r.ok) throw new Error(r.status);
    data = await r.json();
    lastFetchOk = true;
    if (data.boss && data.boss !== BOSS_NAME) {
      BOSS_NAME = data.boss;
      boss.agent.title = BOSS_NAME;
      roomCanvas = null; // redraw the office sign with the new name
      document.getElementById('boss-name').textContent = BOSS_NAME;
    }
    sync(data.agents);
    syncTeam(data.team, data.agents);
    syncInterns(data.agents);
    renderPanel();
  } catch {
    lastFetchOk = false;
  }
  setTimeout(poll, 2000);
}

renderInbox();
poll();
requestAnimationFrame(render);
