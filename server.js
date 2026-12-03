// Virtual Office: a local, read-only view of your Claude Code and Codex sessions.
// It reads the session logs both tools write on this computer and serves a
// pixel-art office at http://127.0.0.1:PORT. Nothing is sent anywhere else.
'use strict';

const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');

const PORT = Number(process.env.PORT || 4317);
const HOST = '127.0.0.1'; // localhost only: the logs contain your conversations
const HOME = os.homedir();
const CLAUDE_DIR = process.env.CLAUDE_PROJECTS_DIR || path.join(HOME, '.claude', 'projects');
const CODEX_DIR = process.env.CODEX_HOME || path.join(HOME, '.codex');
const ACTIVE_HOURS = Number(process.env.ACTIVE_HOURS || 8); // sessions touched within this window get a desk
const IDLE_MINUTES = Number(process.env.IDLE_MINUTES || 20); // after this, a finished agent goes to the lounge
const MAX_PER_TEAM = 6;
const TAIL_BYTES = 256 * 1024;
const PUBLIC_DIR = path.join(__dirname, 'public');

// ---------- helpers ----------

async function readTail(file, bytes = TAIL_BYTES) {
  const fh = await fsp.open(file, 'r');
  try {
    const { size } = await fh.stat();
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    await fh.read(buf, 0, buf.length, start);
    let text = buf.toString('utf8');
    if (start > 0) text = text.slice(text.indexOf('\n') + 1); // drop partial first line
    return text;
  } finally {
    await fh.close();
  }
}

async function readHead(file, bytes = 64 * 1024) {
  const fh = await fsp.open(file, 'r');
  try {
    const buf = Buffer.alloc(bytes);
    const { bytesRead } = await fh.read(buf, 0, bytes, 0);
    return buf.slice(0, bytesRead).toString('utf8');
  } finally {
    await fh.close();
  }
}

function parseLines(text) {
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { /* partial or odd line */ }
  }
  return out;
}

function clip(s, n = 140) {
  if (s == null) return '';
  s = String(s).replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

function baseName(p) {
  if (!p) return '';
  return String(p).replace(/[\\/]+$/, '').split(/[\\/]/).pop();
}

function toolDetail(input) {
  if (!input || typeof input !== 'object') return '';
  const v = input.description || input.title || input.command || input.file_path || input.path ||
    input.pattern || input.url || input.query || input.prompt || input.skill || '';
  if (typeof v !== 'string') return '';
  if (v === input.file_path || v === input.path) return baseName(v);
  return clip(v, 60);
}

async function walk(dir, depth, filter, out = []) {
  let entries;
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory() && depth > 0) await walk(full, depth - 1, filter, out);
    else if (e.isFile() && filter(e.name)) out.push(full);
  }
  return out;
}

async function recentFiles(files, sinceMs) {
  const stats = await Promise.all(files.map(async f => {
    try { const s = await fsp.stat(f); return { file: f, mtime: s.mtimeMs }; } catch { return null; }
  }));
  return stats.filter(s => s && s.mtime >= sinceMs).sort((a, b) => b.mtime - a.mtime);
}

function finishStatus(agent, now) {
  const ageMin = (now - agent.lastActivity) / 60000;
  if (agent.status === 'working' && ageMin > 30) agent.status = 'idle'; // stale log, probably closed
  if (agent.status === 'done' && ageMin > IDLE_MINUTES) agent.status = 'idle';
  return agent;
}

// ---------- Claude Code ----------

async function scanClaude(now) {
  let dirs;
  try { dirs = await fsp.readdir(CLAUDE_DIR, { withFileTypes: true }); } catch { return []; }
  const files = [];
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const pdir = path.join(CLAUDE_DIR, d.name);
    try {
      for (const f of await fsp.readdir(pdir)) if (f.endsWith('.jsonl')) files.push(path.join(pdir, f));
    } catch { /* ignore */ }
  }
  const recent = (await recentFiles(files, now - ACTIVE_HOURS * 3600e3)).slice(0, MAX_PER_TEAM * 2);
  const agents = await Promise.all(recent.map(r => parseClaude(r.file, r.mtime, now).catch(() => null)));
  return agents.filter(a => a && a.hasConversation).slice(0, MAX_PER_TEAM);
}

const claudeHeads = new Map(); // file -> starting cwd
async function claudeStartCwd(file) {
  if (claudeHeads.has(file)) return claudeHeads.get(file);
  const first = parseLines(await readHead(file)).find(e => e.cwd);
  const cwd = first ? first.cwd : '';
  if (cwd) claudeHeads.set(file, cwd);
  return cwd;
}

function projectLabel(cwd) {
  if (!cwd) return '';
  const norm = p => String(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  if (norm(cwd) === norm(HOME)) return '~ (home)';
  return baseName(cwd);
}

// Your own agents (~/.claude/agents/*.md) get a dedicated desk each, in pipeline order when the
// description says "stage N".
const AGENTS_DIR = process.env.CLAUDE_AGENTS_DIR || path.join(HOME, '.claude', 'agents');
const TEAM_MAX = 8;
let teamCache = { at: 0, list: [] };
function customAgents(now) {
  if (now - teamCache.at < 10000) return teamCache.list;
  const list = [];
  let names = [];
  try { names = fs.readdirSync(AGENTS_DIR).filter(n => n.endsWith('.md')); } catch { /* no agents folder */ }
  for (const n of names) {
    let head = '';
    try { head = readFileHead(path.join(AGENTS_DIR, n), 4096); } catch { continue; }
    const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(head);
    const field = k => { const m = fm && new RegExp('^' + k + ':\\s*(.*)$', 'm').exec(fm[1]); if (!m) return ''; let v = m[1].trim(); try { if (v.startsWith('"')) v = JSON.parse(v); } catch {} return v; };
    const name = field('name') || n.replace(/\.md$/, '');
    const description = field('description');
    const stage = /stage (\d+)/i.exec(description);
    list.push({ name, description: clip(description.replace(/\s*Use ONLY[\s\S]*$/, ''), 120), order: stage ? +stage[1] : 99 });
  }
  list.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
  teamCache = { at: now, list: list.slice(0, TEAM_MAX).map(({ name, description }) => ({ name, description })) };
  return teamCache.list;
}
function readFileHead(file, bytes) {
  const fd = fs.openSync(file, 'r');
  try { const b = Buffer.alloc(bytes); const n = fs.readSync(fd, b, 0, bytes, 0); return b.subarray(0, n).toString('utf8'); }
  finally { fs.closeSync(fd); }
}

const INTERNS_PER_PARENT = 6;          // most recent helpers kept per session (working ones first)
const INTERN_STALE_MS = 5 * 60 * 1000; // an unfinished helper with no log writes for this long is treated as gone

// Claude Code helpers (Agent tool): <project>/<session>/subagents/agent-*.jsonl + agent-*.meta.json
async function claudeInterns(file, now) {
  const dir = path.join(file.replace(/\.jsonl$/, ''), 'subagents');
  let names;
  try { names = await fsp.readdir(dir); } catch { return []; }
  const out = [];
  for (const n of names) {
    if (!n.endsWith('.meta.json')) continue;
    const log = path.join(dir, n.replace(/\.meta\.json$/, '.jsonl'));
    let mtime;
    try { mtime = (await fsp.stat(log)).mtimeMs; } catch { continue; }
    let meta = {};
    try { meta = JSON.parse(await fsp.readFile(path.join(dir, n), 'utf8')); } catch { /* half-written */ }
    const age = now - mtime;
    if (age > ACTIVE_HOURS * 3600e3) continue;
    // finished, or no log writes for a while (stopped without saying so)
    const finished = meta.finished === true || age > INTERN_STALE_MS;
    let tool = '', detail = '';
    if (!finished) {
      for (const e of parseLines(await readTail(log, 64 * 1024))) {
        if (e.type !== 'assistant' || !e.message || !Array.isArray(e.message.content)) continue;
        for (const c of e.message.content) if (c.type === 'tool_use') { tool = c.name; detail = toolDetail(c.input); }
      }
    }
    out.push({
      id: 'claude-sub:' + n.replace(/\.meta\.json$/, ''),
      role: meta.agentType || 'helper', label: clip(meta.description || '', 60),
      status: finished ? 'done' : 'working', tool, toolDetail: detail, lastActivity: mtime,
    });
  }
  out.sort((a, b) => (a.status === 'working' ? 0 : 1) - (b.status === 'working' ? 0 : 1) || b.lastActivity - a.lastActivity);
  // runs of your own agents are always kept (latest per agent); other helpers are capped
  const team = new Set(customAgents(now).map(t => t.name)), seen = new Set();
  const mine = out.filter(h => team.has(h.role) && !seen.has(h.role) && seen.add(h.role));
  return [...out.filter(h => !team.has(h.role)).slice(0, INTERNS_PER_PARENT), ...mine];
}

// Reads the useful entries at the end of a log. Some single lines are over 1 MB (saved request
// data), so when the last TAIL_BYTES hold no conversation entry we read further back, up to
// MAX_TAIL_BYTES. Results are cached until the file changes, so an unchanged log is not re-read.
const MAX_TAIL_BYTES = 8 * 1024 * 1024;
const entryCache = new Map(); // file -> { size, mtime, entries }
async function readEntries(file, keep, isConversation) {
  const st = await fsp.stat(file);
  const hit = entryCache.get(file);
  if (hit && hit.size === st.size && hit.mtime === st.mtimeMs) return hit.entries;
  let bytes = TAIL_BYTES, entries;
  for (;;) {
    entries = parseLines(await readTail(file, bytes)).filter(keep);
    if (entries.some(isConversation) || bytes >= st.size || bytes >= MAX_TAIL_BYTES) break;
    bytes *= 4;
  }
  entryCache.set(file, { size: st.size, mtime: st.mtimeMs, entries });
  return entries;
}

const CLAUDE_KEEP = new Set(['user', 'assistant', 'ai-title', 'custom-title', 'last-prompt']);
const claudeKeep = e => CLAUDE_KEEP.has(e.type) || (e.type === 'system' && e.subtype === 'turn_duration');
const claudeIsConversation = e => (e.type === 'user' || e.type === 'assistant') && !e.isSidechain;

// Claude Code writes a turn_duration entry when a turn ends. Once any session on this computer
// has shown one, this Claude Code install writes them, so every session is judged by them; an
// install without them falls back to "quiet for a while".
const turnMarkerFiles = { has: () => turnMarkersSeen, add: () => { turnMarkersSeen = true; } };
let turnMarkersSeen = false;
const TEXT_DONE_SEC = 90; // with turn markers: only an unmarked, interrupted turn needs this
const TEXT_DONE_SEC_NO_MARKERS = 20;

async function parseClaude(file, mtime, now) {
  const entries = await readEntries(file, claudeKeep, claudeIsConversation);
  const a = {
    id: 'claude:' + path.basename(file, '.jsonl'),
    team: 'claude',
    title: '', project: '', cwd: '',
    status: 'idle', tool: '', toolDetail: '',
    lastPrompt: '', lastMessage: '',
    lastActivity: mtime, hasConversation: false, model: '',
  };
  // The project is the folder the session started in; later cwd values follow the shell around.
  a.cwd = await claudeStartCwd(file);
  let last = null; // last user/assistant/turn-end entry
  for (const e of entries) {
    if (e.cwd && !a.cwd) a.cwd = e.cwd;
    if (e.type === 'ai-title' && e.aiTitle) a.title = e.aiTitle;
    if (e.type === 'custom-title' && e.customTitle) a.title = e.customTitle;
    if (e.type === 'last-prompt' && e.lastPrompt) a.lastPrompt = clip(e.lastPrompt);
    if (e.isSidechain) continue;
    if (e.type === 'system' && e.subtype === 'turn_duration') { turnMarkerFiles.add(file); last = { kind: 'turnEnd', ts: e.timestamp }; continue; }
    if (e.type !== 'user' && e.type !== 'assistant') continue;
    const msg = e.message || {};
    const content = typeof msg.content === 'string' ? [{ type: 'text', text: msg.content }] : (msg.content || []);
    a.hasConversation = true;
    if (e.type === 'assistant') {
      if (msg.model && !msg.model.startsWith('<')) a.model = msg.model;
      for (const c of content) {
        if (c.type === 'text' && c.text && c.text.trim()) { a.lastMessage = clip(c.text, 220); last = { kind: 'text', ts: e.timestamp }; }
        if (c.type === 'tool_use') { a.tool = c.name; a.toolDetail = toolDetail(c.input); last = { kind: 'tool', ts: e.timestamp }; }
      }
    } else {
      for (const c of content) {
        if (c.type === 'tool_result') { last = { kind: 'toolResult', ts: e.timestamp }; }
        else if (c.type === 'text' && c.text) {
          const t = c.text.trim();
          if (/^\[Request interrupted/.test(t)) { last = { kind: 'turnEnd', ts: e.timestamp }; continue; }
          if (e.isMeta || t.startsWith('<')) continue; // injected context, not something you typed
          a.lastPrompt = clip(t); a.promptAt = e.timestamp || ''; last = { kind: 'prompt', ts: e.timestamp };
        }
      }
    }
  }
  if (last && last.ts) a.lastActivity = Math.max(Date.parse(last.ts) || 0, mtime);
  const quietSec = (now - mtime) / 1000;
  if (!last || last.kind === 'turnEnd') a.status = 'done';
  else if (last.kind === 'tool') a.status = 'working';
  else if (last.kind === 'prompt' || last.kind === 'toolResult') { a.status = 'working'; a.tool = ''; a.toolDetail = ''; }
  // Text with no turn-end marker after it: Claude often writes a line, then thinks for a while
  // before its next step, so a short pause does not mean the turn is over.
  else if (last.kind === 'text') {
    const limit = turnMarkerFiles.has(file) ? TEXT_DONE_SEC : TEXT_DONE_SEC_NO_MARKERS;
    a.status = quietSec > limit ? 'done' : 'working';
  }
  if (a.status !== 'working') { a.tool = ''; a.toolDetail = ''; }
  if (a.status === 'working' && a.tool && quietSec > 60) a.note = `${a.tool} has run ${Math.round(quietSec)}s: it may be waiting for your approval`;
  a.project = projectLabel(a.cwd) || path.basename(path.dirname(file));
  a.interns = await claudeInterns(file, now).catch(() => []);
  if (!a.title) a.title = a.lastPrompt || a.project;
  return finishStatus(a, now);
}

// ---------- Codex ----------

let codexTitles = { mtime: 0, map: new Map() };
async function loadCodexTitles() {
  const f = path.join(CODEX_DIR, 'session_index.jsonl');
  try {
    const s = await fsp.stat(f);
    if (s.mtimeMs === codexTitles.mtime) return codexTitles.map;
    const map = new Map();
    for (const e of parseLines(await fsp.readFile(f, 'utf8'))) if (e.id && e.thread_name) map.set(e.id, e.thread_name);
    codexTitles = { mtime: s.mtimeMs, map };
  } catch { /* no index */ }
  return codexTitles.map;
}

const codexHeads = new Map(); // file -> { cwd, id }
async function codexMeta(file) {
  if (codexHeads.has(file)) return codexHeads.get(file);
  const meta = { cwd: '', id: '', parent: '', role: '' };
  const head = await readHead(file);
  // session_meta can be longer than the head we read, so pull the key fields out by pattern too
  const m = head.match(/"parent_thread_id":"([^"]+)"/); if (m) meta.parent = m[1];
  const r = head.match(/"subagent":{"(?:other)":"([^"]+)"/) || head.match(/"agent_role":"([^"]+)"/) || head.match(/"agent_nickname":"([^"]+)"/);
  if (r) meta.role = r[1];
  const i = head.match(/"type":"session_meta","payload":{[^]*?"id":"([^"]+)"/); if (i) meta.id = i[1];
  const c = head.match(/"cwd":"((?:[^"\\]|\\.)*)"/); if (c) { try { meta.cwd = JSON.parse('"' + c[1] + '"'); } catch { /* keep */ } }
  for (const e of parseLines(head)) {
    if (e.type === 'session_meta' && e.payload) { meta.cwd = e.payload.cwd || meta.cwd; meta.id = e.payload.id || meta.id || e.payload.session_id; meta.parent = e.payload.parent_thread_id || meta.parent; }
    if (e.type === 'turn_context' && e.payload && e.payload.cwd) { meta.cwd = e.payload.cwd; break; }
  }
  codexHeads.set(file, meta);
  return meta;
}

async function scanCodex(now) {
  const files = await walk(path.join(CODEX_DIR, 'sessions'), 3, n => n.endsWith('.jsonl'));
  const recent = await recentFiles(files, now - ACTIVE_HOURS * 3600e3);
  const titles = await loadCodexTitles();
  const metas = await Promise.all(recent.map(r => codexMeta(r.file).catch(() => ({}))));
  const mains = [], helpers = [];
  recent.forEach((r, i) => (metas[i].parent ? helpers : mains).push({ ...r, meta: metas[i] }));
  const agents = (await Promise.all(mains.slice(0, MAX_PER_TEAM * 2).map(r => parseCodex(r.file, r.mtime, now, titles).catch(() => null))))
    .filter(a => a && a.hasConversation).slice(0, MAX_PER_TEAM);
  // helper sessions (guardian reviews, spawned agents) become interns of their parent
  const byId = new Map(agents.map(a => [a.id.slice('codex:'.length), a]));
  for (const a of agents) a.interns = [];
  for (const h of helpers) {
    const parent = byId.get(h.meta.parent);
    if (!parent) continue;
    const c = await parseCodex(h.file, h.mtime, now, titles).catch(() => null);
    if (!c) continue;
    const working = (c.status === 'working' || c.status === 'waiting') && now - h.mtime < INTERN_STALE_MS;
    const role = h.meta.role || 'helper';
    parent.interns.push({
      id: 'codex-sub:' + (h.meta.id || path.basename(h.file)), role,
      label: role === 'guardian' ? 'Safety review of an action' : clip(c.title, 60),
      status: working ? 'working' : 'done', tool: c.tool, toolDetail: c.toolDetail, lastActivity: c.lastActivity,
    });
  }
  for (const a of agents) {
    a.interns.sort((x, y) => (x.status === 'working' ? 0 : 1) - (y.status === 'working' ? 0 : 1) || y.lastActivity - x.lastActivity);
    a.interns = a.interns.slice(0, INTERNS_PER_PARENT);
  }
  return agents;
}

const codexKeep = e => e.type === 'event_msg' || e.type === 'response_item' || e.type === 'turn_context';
const codexIsConversation = e => (e.type === 'event_msg' && /^task_(started|complete)$/.test((e.payload || {}).type || '')) ||
  (e.type === 'response_item' && (e.payload || {}).type === 'message');

function codexText(content) {
  if (!Array.isArray(content)) return '';
  return content.map(c => c.text || '').join(' ').trim();
}

async function parseCodex(file, mtime, now, titles) {
  const meta = await codexMeta(file);
  const entries = await readEntries(file, codexKeep, codexIsConversation);
  const idFromName = (path.basename(file).match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/) || [])[1];
  const id = meta.id || idFromName || path.basename(file);
  const a = {
    id: 'codex:' + id, team: 'codex',
    title: titles.get(id) || '', project: '', cwd: meta.cwd,
    status: 'done', tool: '', toolDetail: '',
    lastPrompt: '', lastMessage: '',
    lastActivity: mtime, hasConversation: false, model: '',
  };
  let working = false, waitingApproval = false, lastTs = null;
  for (const e of entries) {
    const p = e.payload || {};
    if (e.timestamp) lastTs = e.timestamp;
    if (e.type === 'turn_context' && p.cwd) a.cwd = p.cwd;
    if (e.type === 'event_msg') {
      if (p.type === 'thread_settings_applied' && p.thread_settings && p.thread_settings.model) a.model = p.thread_settings.model;
      if (p.type === 'task_started') { working = true; waitingApproval = false; a.tool = ''; a.toolDetail = ''; a.hasConversation = true; }
      if (p.type === 'task_complete' || p.type === 'turn_aborted') {
        working = false; waitingApproval = false;
        if (p.last_agent_message) a.lastMessage = clip(p.last_agent_message, 220);
      }
      if (/approval_request/.test(p.type || '')) waitingApproval = true;
    }
    if (e.type === 'response_item') {
      if (p.type === 'message') {
        const t = codexText(p.content);
        if (p.role === 'assistant' && t) { a.lastMessage = clip(t, 220); a.hasConversation = true; }
        if (p.role === 'user' && t && !t.startsWith('<')) { a.lastPrompt = clip(t); a.promptAt = e.timestamp || ''; a.hasConversation = true; }
      }
      if (p.type === 'function_call' || p.type === 'custom_tool_call' || p.type === 'local_shell_call') {
        a.tool = p.name || p.type;
        let args = p.arguments;
        try { if (typeof args === 'string') args = JSON.parse(args); } catch { args = null; }
        a.toolDetail = toolDetail(args) || (typeof p.input === 'string' ? clip(p.input.split('\n')[0], 60) : '');
      }
      if (/_output$/.test(p.type || '')) { a.tool = ''; a.toolDetail = ''; waitingApproval = false; }
    }
  }
  if (lastTs) a.lastActivity = Math.max(Date.parse(lastTs) || 0, mtime);
  a.status = waitingApproval ? 'waiting' : working ? 'working' : 'done';
  if (waitingApproval) a.note = 'Waiting for your approval';
  a.project = projectLabel(a.cwd) || 'codex';
  if (!a.title) a.title = a.lastPrompt || a.project;
  return finishStatus(a, now);
}

// ---------- who is the boss, and what is on this computer ----------

// The boss is whoever runs the office: BOSS_NAME if set, else the first part of the login name
// ("xai.bandala" -> "xai").
function bossName() {
  if (process.env.BOSS_NAME) return process.env.BOSS_NAME.trim().slice(0, 12);
  try {
    const user = os.userInfo().username || '';
    return (user.split(/[.\s_@-]/)[0] || user).slice(0, 12) || 'boss';
  } catch { return 'boss'; }
}
const BOSS = bossName();

// Where AI coding tools keep their data on Windows, macOS and Linux.
const APPDATA = process.env.APPDATA || (process.platform === 'darwin'
  ? path.join(HOME, 'Library', 'Application Support') : path.join(HOME, '.config'));
const VSCODE_STORAGE = path.join(APPDATA, 'Code', 'User', 'globalStorage');
const TOOLS = [
  { name: 'Claude Code', supported: true, paths: [CLAUDE_DIR] },
  { name: 'Codex', supported: true, paths: [path.join(CODEX_DIR, 'sessions')] },
  { name: 'GitHub Copilot CLI', paths: [path.join(HOME, '.copilot')] },
  { name: 'GitHub Copilot Chat (VS Code)', paths: [path.join(VSCODE_STORAGE, 'github.copilot-chat')] },
  { name: 'Gemini CLI', paths: [path.join(HOME, '.gemini')] },
  { name: 'Cursor', paths: [path.join(HOME, '.cursor'), path.join(APPDATA, 'Cursor')] },
  { name: 'Windsurf', paths: [path.join(HOME, '.codeium', 'windsurf'), path.join(APPDATA, 'Windsurf')] },
  { name: 'Cline', paths: [path.join(VSCODE_STORAGE, 'saoudrizwan.claude-dev')] },
  { name: 'Roo Code', paths: [path.join(VSCODE_STORAGE, 'rooveterinaryinc.roo-cline')] },
  { name: 'Continue', paths: [path.join(HOME, '.continue')] },
  { name: 'OpenCode', paths: [path.join(HOME, '.local', 'share', 'opencode'), path.join(HOME, '.config', 'opencode')] },
  { name: 'Aider', paths: [path.join(HOME, '.aider.conf.yml'), path.join(HOME, '.aider')] },
  { name: 'Amazon Q', paths: [path.join(HOME, '.aws', 'amazonq')] },
];

let toolCache = { at: 0, list: [] };
function detectTools() {
  if (Date.now() - toolCache.at < 5 * 60 * 1000 && toolCache.list.length) return toolCache.list;
  const list = TOOLS.map(t => ({ name: t.name, supported: !!t.supported, found: t.paths.some(p => fs.existsSync(p)) }));
  toolCache = { at: Date.now(), list };
  return list;
}

// ---------- snapshot + HTTP ----------

let cache = { at: 0, data: null };
async function snapshot() {
  const now = Date.now();
  if (cache.data && now - cache.at < 1500) return cache.data;
  const [claude, codex] = await Promise.all([scanClaude(now), scanCodex(now)]);
  const data = {
    now, idleMinutes: IDLE_MINUTES, activeHours: ACTIVE_HOURS, boss: BOSS, team: customAgents(now), tools: detectTools(), platform: process.platform,
    sources: { claude: fs.existsSync(CLAUDE_DIR), codex: fs.existsSync(path.join(CODEX_DIR, 'sessions')) },
    agents: [...claude, ...codex],
  };
  cache = { at: now, data };
  return data;
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  // Refuse requests whose Host is not this machine (blocks DNS-rebinding reads of your logs).
  const host = (req.headers.host || '').split(':')[0];
  if (!['127.0.0.1', 'localhost'].includes(host)) { res.writeHead(403); return res.end('Forbidden'); }
  try {
    if (url.pathname === '/api/agents') {
      const data = await snapshot();
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify(data));
    }
    const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
    const file = path.resolve(PUBLIC_DIR, rel);
    if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(404); return res.end('Not found'); }
    const body = await fsp.readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(body);
  } catch (err) {
    res.writeHead(err.code === 'ENOENT' ? 404 : 500);
    res.end(err.code === 'ENOENT' ? 'Not found' : 'Server error');
  }
});

server.on('error', err => {
  if (err.code === 'EADDRINUSE') {
    console.log(`Port ${PORT} is already in use: the office is probably already running at http://${HOST}:${PORT}`);
    console.log('To run a second copy, pick another port, e.g. PORT=4400.');
    process.exit(0);
  }
  throw err;
});

server.listen(PORT, HOST, () => {
  console.log(`Virtual Office is open at http://${HOST}:${PORT}`);
  console.log(`  Boss: ${BOSS}${process.env.BOSS_NAME ? '' : ' (from your login name; set BOSS_NAME to change it)'}`);
  console.log('  AI tools on this computer:');
  for (const t of detectTools()) {
    if (!t.found) continue;
    console.log(`    ${t.supported ? '[shown]   ' : '[not yet] '}${t.name}`);
  }
  if (!detectTools().some(t => t.found && t.supported)) console.log('    No Claude Code or Codex sessions found yet: desks stay empty until you use one.');
});
