'use strict';
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const E = process.env;
const PORT = +E.PORT || 3000;
const SOURCE_URL = E.SOURCE_URL || 'https://bcrsexy.onrender.com/api/baccarat';
const POLL_MS = +E.POLL_MS || 1000;
const STALE_MS = +E.STALE_MS || 210000;
const RATE_LIMIT = +E.RATE_LIMIT || 120;
const TIE_PREDICT = E.TIE_PREDICT === '1';
const ADMIN_PATH = '/' + (E.ADMIN_PATH || 'admin').replace(/^\/+|\/+$/g, '');
const ADMIN_PASSWORD = E.ADMIN_PASSWORD || '';
const KEY = E.SECRET ? crypto.createHash('sha256').update(E.SECRET).digest() : null;
const DIR = E.DATA_DIR || path.join(__dirname, 'data');
const FILE = path.join(DIR, 'data.json');
const DAY = 864e5;
const NOTE = 'Baccarat là ngẫu nhiên: dự đoán chỉ để tham khảo, không tạo lợi thế thắng.';

/* ---------- Lưu trữ ---------- */
function seal(s) {
  if (!KEY) return s;
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const d = Buffer.concat([c.update(s, 'utf8'), c.final()]);
  return ['enc', iv.toString('base64'), c.getAuthTag().toString('base64'), d.toString('base64')].join(':');
}
function unseal(s) {
  if (!s.startsWith('enc:')) return s;
  if (!KEY) throw new Error('data.json đã mã hoá nhưng thiếu SECRET');
  const [, iv, tag, d] = s.split(':');
  const c = crypto.createDecipheriv('aes-256-gcm', KEY, Buffer.from(iv, 'base64'));
  c.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([c.update(Buffer.from(d, 'base64')), c.final()]).toString('utf8');
}

let tokens = [];
const tables = new Map();
let timer = null;
function save() {
  if (!timer) timer = setTimeout(flush, 6000);
}
function flush() {
  clearTimeout(timer); timer = null;
  try {
    fs.mkdirSync(DIR, { recursive: true });
    const body = { tokens: tokens.map(t => ({ ...t, token: seal(t.token) })), tables: Object.fromEntries(tables) };
    fs.writeFileSync(FILE + '.tmp', JSON.stringify(body));
    fs.renameSync(FILE + '.tmp', FILE);
  } catch (e) { console.error('[!] Lỗi ghi file:', e.message); }
}

const newWeights = () => ({ bet: .5, dao: .5, markov1: .5, markov2: .5, banker: .5 });
function newTable(ban) {
  return { ban, full: '', sh: 1, w: newWeights(), pred: null, history: [], changedAt: Date.now(),
    stats: { win: 0, lose: 0, hoa: 0 } };
}
const cleanResult = s => String(s || '').toUpperCase().replace(/[^PBT]/g, '').slice(-500);
function loadTable(ban, o) {
  const t = newTable(ban);
  if (!o || typeof o !== 'object') return t;
  t.full = cleanResult(o.full);
  t.sh = +o.sh || 1;
  t.changedAt = +o.changedAt || Date.now();
  for (const k in t.w) if (Number.isFinite(o.w?.[k])) t.w[k] = o.w[k];
  for (const k in t.stats) t.stats[k] = +o.stats?.[k] || 0;
  if (Array.isArray(o.history)) t.history = o.history.filter(h => h && typeof h === 'object').slice(-500);
  return t;
}
function loadToken(t) {
  const token = unseal(String(t.token));
  return { id: String(t.id || crypto.randomUUID()), name: String(t.name || 'Khách').slice(0, 60), token,
    master: !!t.master, unlimited: !!(t.unlimited || t.master), days: +t.days || 0,
    createdAt: +t.createdAt || Date.now(), firstUsedAt: +t.firstUsedAt || null,
    expiresAt: +t.expiresAt || null, disabled: !!t.disabled && !t.master };
}
const makeToken = () => 'bcr_' + crypto.randomBytes(24).toString('base64url');

function ensureMaster() {
  if (tokens.some(t => t.master)) return;
  const m = loadToken({ name: 'master', token: makeToken(), master: true });
  tokens.unshift(m);
  console.log('[+] MASTER TOKEN: ' + m.token);
  flush();
}
// File hỏng hoặc sai SECRET: dừng hẳn, không ghi đè dữ liệu cũ.
if (fs.existsSync(FILE)) {
  const d = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  tokens = (d.tokens || []).map(loadToken);
  for (const [k, v] of Object.entries(d.tables || {})) tables.set(k, loadTable(k, v));
}
ensureMaster();

/* ---------- Phân tích ---------- */
const other = s => (s === 'B' ? 'P' : 'B');
function markov(pb, order) {
  if (pb.length <= order) return 'B';
  const ctx = pb.slice(-order);
  let b = 0, p = 0;
  for (let i = 0; i + order < pb.length; i++)
    if (pb.substr(i, order) === ctx) pb[i + order] === 'B' ? b++ : p++;
  return p > b ? 'P' : 'B';
}
function experts(pb) {
  const last = pb.slice(-1) || 'B';
  return { bet: last, dao: other(last), markov1: markov(pb, 1), markov2: markov(pb, 2), banker: 'B' };
}
function learn(w, prefix, actual) {
  if (actual === 'T') return;
  const pb = prefix.replace(/T/g, '');
  if (pb.length < 3) return;
  const x = experts(pb);
  for (const k in w) w[k] = w[k] * .9 + (x[k] === actual ? .1 : 0);
}
function runsOf(pb) { return pb.match(/B+|P+/g) || []; }
function shape(pb) {
  if (pb.length < 6) return 'Chưa đủ dữ liệu';
  const r = runsOf(pb).map(x => x.length), last = r[r.length - 1];
  if (last >= 5) return 'Rồng bệt dài';
  if (r.length >= 5 && r.slice(-5).every(n => n === 1)) return 'Cầu 1-1';
  if (r.length >= 3 && last <= 2 && r.slice(-3, -1).every(n => n === 2)) return 'Cầu 2-2';
  if (last >= 3) return 'Cầu bệt';
  const tail = r.slice(-6);
  return tail.reduce((a, b) => a + b, 0) / tail.length <= 1.5 ? 'Cầu nhảy' : 'Cầu lẫn';
}
function road(pb, d) {
  const len = runsOf(pb).map(x => x.length);
  let out = '';
  for (let c = d; c < len.length; c++)
    for (let r = 0; r < len[c]; r++) {
      if (r === 0) { if (c > d) out += len[c - 1] === len[c - 1 - d] ? 'R' : 'B'; }
      else out += r === len[c - d] ? 'B' : 'R';
    }
  return out; // R = đỏ, B = xanh
}
function entropy(s) {
  if (!s) return 0;
  let h = 0;
  for (const c of 'PBT') {
    const p = (s.split(c).length - 1) / s.length;
    if (p) h -= p * Math.log2(p);
  }
  return +h.toFixed(3);
}
function analyze(full, w) {
  const count = c => full.split(c).length - 1;
  const n = full.length, B = count('B'), P = count('P'), T = count('T');
  const pb = full.replace(/T/g, ''), runs = runsOf(pb);
  const streak = runs.length ? { side: pb.slice(-1), len: runs[runs.length - 1].length } : { side: '', len: 0 };
  const after = from => {
    let b = 0, all = 0;
    for (let i = 0; i + 1 < pb.length; i++) if (pb[i] === from) { all++; if (pb[i + 1] === 'B') b++; }
    return +((b + 1) / (all + 2)).toFixed(3);
  };
  const tieGap = full.includes('T') ? n - 1 - full.lastIndexOf('T') : n;
  const phantich = {
    dem: { P, B, T }, streak, markov: { B_sau_B: after('B'), B_sau_P: after('P') },
    entropy: { w5: entropy(full.slice(-5)), w10: entropy(full.slice(-10)), w20: entropy(full.slice(-20)) },
    khoangCachHoa: tieGap, dangCau: shape(pb),
    road: { bigEye: road(pb, 1).slice(-12), small: road(pb, 2).slice(-12), cockroach: road(pb, 3).slice(-12) }
  };
  if (n < 8 || pb.length < 6)
    return { dudoan: 'cho', side: null, tile: 0, xacsuat: { player: 0, banker: 0, tie: 0 }, phantich,
      why: ['Chưa đủ dữ liệu (cần ≥8 ván và ≥6 ván P/B)'] };

  const x = experts(pb);
  let sum = 0, vb = 0;
  for (const k in x) {
    const s = Math.max(.05, w[k] - .35);
    sum += s; if (x[k] === 'B') vb += s;
  }
  // Kéo về tỷ lệ nền của baccarat để không thổi phồng độ tin cậy.
  const condB = .5068 + (vb / sum - .5) * .1;
  const pt = (T + 9.5) / (n + 100);
  const side = condB >= .5 ? 'B' : 'P';
  const name = side === 'B' ? 'banker' : 'player';
  const xacsuat = {
    player: +((1 - condB) * (1 - pt) * 100).toFixed(1),
    banker: +(condB * (1 - pt) * 100).toFixed(1),
    tie: +(pt * 100).toFixed(1)
  };
  let dudoan = name;
  if (TIE_PREDICT && tieGap >= 25) dudoan = 'tie';
  else if (TIE_PREDICT && tieGap >= 12) dudoan = name + ' tie';
  const driver = Object.keys(x).filter(k => x[k] === side).sort((a, b) => w[b] - w[a])[0] || 'tỷ lệ nền';
  const why = [
    'Dạng cầu: ' + phantich.dangCau,
    `Road (đỏ/xanh cuối): BigEye ${road(pb, 1).slice(-1) || '-'}, Small ${road(pb, 2).slice(-1) || '-'}, Cockroach ${road(pb, 3).slice(-1) || '-'}`,
    `Entropy 5/10/20: ${Object.values(phantich.entropy).join(' / ')}`,
    `Cách Hòa gần nhất: ${tieGap} ván`,
    `Lệch shoe: B−P = ${B - P}`,
    `Động lực chính: ${driver}`
  ];
  return { dudoan, side, tile: dudoan === 'tie' ? xacsuat.tie : xacsuat[name], xacsuat, phantich, why };
}

/* ---------- Cập nhật bàn ---------- */
function score(p, r) {
  if (p === 'tie') return r === 'T' ? 'win' : 'lose';
  const [side, tie] = p.split(' ');
  if (r === 'T') return tie ? 'win' : 'hoa';
  return (side === 'banker' ? 'B' : 'P') === r ? 'win' : 'lose';
}
// Trả về phần ván mới, hoặc null nếu là shoe mới. Chịu được nguồn chỉ giữ N ván cuối.
function delta(old, next) {
  if (next.startsWith(old)) return next.slice(old.length);
  for (let k = 1; k <= 5; k++) {
    const keep = old.slice(k);
    if (keep.length >= 10 && next.startsWith(keep)) return next.slice(keep.length);
  }
  return null;
}
function update(ban, result) {
  let t = tables.get(ban);
  if (!t) tables.set(ban, t = newTable(ban));
  if (t.full === result) {
    if (!t.pred && result) t.pred = analyze(result, t.w);
    return;
  }
  let add = t.full ? delta(t.full, result) : null;
  if (add === null) {
    if (t.full) t.sh++;
    t.pred = null; t.w = newWeights();
    for (let i = 0; i < result.length; i++) learn(t.w, result.slice(0, i), result[i]);
  } else {
    // Chỉ chấm dự đoán đã công bố, cho đúng ván kế tiếp.
    if (add && t.pred && t.pred.dudoan !== 'cho') {
      const o = score(t.pred.dudoan, add[0]);
      t.stats[o]++;
      t.history.push({ n: result.length - add.length + 1, sh: t.sh, p: t.pred.dudoan, k: t.pred.tile, r: add[0], o, t: Date.now() });
      if (t.history.length > 500) t.history.shift();
    }
    let prefix = t.full;
    for (const c of add) { learn(t.w, prefix, c); prefix += c; }
  }
  t.full = result;
  t.changedAt = Date.now();
  t.pred = analyze(result, t.w);
  save();
}

let lastOk = 0, lastError = '';
async function poll() {
  try {
    const res = await fetch(SOURCE_URL, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const j = await res.json();
    if (!Array.isArray(j.data)) throw new Error('JSON thiếu mảng data');
    for (const row of j.data) {
      const ban = String(row?.table || '').trim().slice(0, 20);
      if (ban && typeof row.result === 'string') update(ban, cleanResult(row.result));
    }
    lastOk = Date.now(); lastError = '';
  } catch (e) { lastError = e.message; }
  setTimeout(poll, POLL_MS);
}
const sourceOk = () => Date.now() - lastOk < Math.max(15000, POLL_MS * 5);

function view(t, full) {
  const a = t.pred || analyze(t.full, t.w);
  const { win, lose, hoa } = t.stats;
  return { ban: t.ban, dudoan: a.dudoan, tile: a.tile, xacsuat: a.xacsuat,
    trangthai: Date.now() - t.changedAt > STALE_MS ? 'nghi' : 'chay',
    phantich: a.phantich, why: a.why, cau: full ? t.full : t.full.slice(-30),
    stats: { win, lose, hoa, total: win + lose + hoa, rate: win + lose ? +(win / (win + lose) * 100).toFixed(1) : 0 } };
}
const allViews = full => [...tables.values()].sort((a, b) => a.ban.localeCompare(b.ban)).map(t => view(t, full));

/* ---------- API khách ---------- */
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (!req.path.startsWith(ADMIN_PATH)) {
    res.set({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, X-Token, Content-Type' });
    if (req.method === 'OPTIONS') return res.sendStatus(204);
  }
  next();
});
app.get('/health', (req, res) => res.json({ ok: true, tables: tables.size, source: sourceOk() }));

const hits = new Map();
setInterval(() => hits.clear(), 60000);
const bearer = req => (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
function auth(req, res, next) {
  const fail = (c, error) => res.status(c).json({ ok: false, error });
  const raw = String(req.query.token || bearer(req) || req.get('x-token') || '');
  const t = tokens.find(x => x.token === raw);
  if (!t) return fail(401, 'Token không hợp lệ');
  if (t.disabled) return fail(403, 'Token bị khoá');
  if (t.expiresAt && !t.unlimited && Date.now() > t.expiresAt) return fail(403, 'Token hết hạn');
  const n = (hits.get(t.id) || 0) + 1;
  hits.set(t.id, n);
  if (n > RATE_LIMIT) return fail(429, 'Vượt giới hạn request/phút');
  if (!t.firstUsedAt) {
    t.firstUsedAt = Date.now();
    if (!t.unlimited) t.expiresAt = Date.now() + t.days * DAY;
    save();
  }
  next();
}
app.get('/bcr', auth, (req, res) => res.json({ ok: true, ban: [...tables.keys()].sort() }));
app.get('/bcr/all', auth, (req, res) => res.json({ ok: true, luuy: NOTE, data: allViews(req.query.full === '1') }));
app.get('/bcr/:ban', auth, (req, res) => {
  const t = tables.get(req.params.ban) || tables.get(req.params.ban.toUpperCase());
  if (!t) return res.status(404).json({ ok: false, error: 'Không có bàn này' });
  res.json({ ok: true, luuy: NOTE, data: view(t, req.query.full === '1') });
});

/* ---------- Admin ---------- */
const admin = express.Router();
admin.use(express.json({ limit: '25mb' }));
const sessions = new Map(), fails = new Map();
const sha = s => crypto.createHash('sha256').update(String(s)).digest();
admin.get('/', (req, res) => res.sendFile(path.join(__dirname, 'admin.html')));
admin.post('/api/login', (req, res) => {
  if (!ADMIN_PASSWORD) return res.status(503).json({ ok: false, error: 'Chưa đặt ADMIN_PASSWORD' });
  const f = fails.get(req.ip) || { n: 0, until: 0 };
  if (Date.now() < f.until) return res.status(429).json({ ok: false, error: 'Bị khoá 5 phút, thử lại sau' });
  if (!crypto.timingSafeEqual(sha(req.body?.password || ''), sha(ADMIN_PASSWORD))) {
    if (++f.n >= 6) { f.n = 0; f.until = Date.now() + 300000; }
    fails.set(req.ip, f);
    return res.status(401).json({ ok: false, error: 'Sai mật khẩu' });
  }
  fails.delete(req.ip);
  const session = crypto.randomBytes(32).toString('hex');
  sessions.set(session, Date.now() + 12 * 36e5);
  res.json({ ok: true, session });
});
admin.use('/api', (req, res, next) => {
  if ((sessions.get(bearer(req)) || 0) > Date.now()) return next();
  res.status(401).json({ ok: false, error: 'Phiên hết hạn' });
});
admin.get('/api/overview', (req, res) => res.json({
  ok: true, source: { url: SOURCE_URL, ok: sourceOk(), lastOk, error: lastError },
  uptime: Math.floor(process.uptime()), tokens: tokens.length,
  tables: allViews(false).map(v => ({ ...v, live: v.trangthai === 'chay' ? 'live' : 'idle' }))
}));
admin.get('/api/history/:ban', (req, res) => {
  const limit = Math.min(Math.max(parseInt(req.query.limit) || 150, 1), 500);
  res.json({ ok: true, history: (tables.get(req.params.ban)?.history || []).slice(-limit).reverse() });
});
admin.get('/api/tokens', (req, res) => res.json({ ok: true, tokens }));
admin.post('/api/tokens', (req, res) => {
  const { name, days, unlimited } = req.body || {};
  if (!unlimited && !(+days > 0 && +days <= 36500)) return res.status(400).json({ ok: false, error: 'Số ngày không hợp lệ' });
  const t = loadToken({ name, days, unlimited, token: makeToken() });
  tokens.push(t); save();
  const base = `${req.protocol}://${req.get('host')}`;
  const link = `${base}/?token=${t.token}`;
  const message = `Xin chào ${t.name}!\nToken: ${t.token}\nTrang xem: ${link}\nAPI: ${base}/bcr/all?token=${t.token}\nHạn: ${t.unlimited ? 'không giới hạn' : t.days + ' ngày (tính từ lần gọi đầu)'}\nLưu ý: ${NOTE}`;
  res.json({ ok: true, token: t.token, link, message });
});
admin.patch('/api/tokens/:id', (req, res) => {
  const t = tokens.find(x => x.id === req.params.id);
  if (!t) return res.sendStatus(404);
  const { name, disabled, addDays } = req.body || {};
  if (name) t.name = String(name).slice(0, 60);
  if (typeof disabled === 'boolean' && !t.master) t.disabled = disabled;
  const add = Number(addDays);
  if (Number.isFinite(add) && add && Math.abs(add) <= 36500 && !t.unlimited) {
    if (t.expiresAt) t.expiresAt = (add > 0 ? Math.max(t.expiresAt, Date.now()) : t.expiresAt) + add * DAY;
    else t.days = Math.max(0, t.days + add);
  }
  save(); res.json({ ok: true });
});
admin.delete('/api/tokens/:id', (req, res) => {
  const t = tokens.find(x => x.id === req.params.id);
  if (!t) return res.sendStatus(404);
  if (t.master) return res.status(400).json({ ok: false, error: 'Không xoá được token master' });
  tokens = tokens.filter(x => x !== t);
  save(); res.json({ ok: true });
});
admin.get('/api/backup', (req, res) => {
  res.attachment('bcr-backup.json').json({ version: 1, at: Date.now(), tokens, tables: Object.fromEntries(tables) });
});
admin.post('/api/restore', (req, res) => {
  const { mode, data } = req.body || {};
  if (!['merge', 'replace'].includes(mode) || !Array.isArray(data?.tokens) || typeof data.tables !== 'object' || !data.tables)
    return res.status(400).json({ ok: false, error: 'File backup không hợp lệ' });
  let inToks, inTabs;
  try {
    inToks = data.tokens.filter(t => /^bcr_/.test(t?.token) || /^enc:/.test(t?.token)).map(loadToken);
    inTabs = Object.entries(data.tables).map(([k, v]) => loadTable(k, v));
  } catch (e) { return res.status(400).json({ ok: false, error: 'Không đọc được backup: ' + e.message }); }
  if (mode === 'replace') {
    const master = tokens.find(t => t.master);
    tokens = inToks.some(t => t.master) ? inToks : [master, ...inToks];
    tables.clear();
  } else {
    for (const t of inToks)
      if (!tokens.some(x => x.token === t.token || x.id === t.id)) tokens.push({ ...t, master: false });
  }
  for (const t of inTabs) {
    const cur = tables.get(t.ban);
    if (!cur) { tables.set(t.ban, t); continue; }
    const map = new Map([...t.history, ...cur.history].map(h => [`${h.sh}|${h.n}|${h.t}`, h]));
    cur.history = [...map.values()].sort((a, b) => a.t - b.t).slice(-500);
    for (const k in cur.stats) cur.stats[k] = Math.max(cur.stats[k], t.stats[k]);
  }
  flush();
  res.json({ ok: true, tokens: tokens.length, tables: tables.size });
});
app.use(ADMIN_PATH, admin);
app.use(express.static(path.join(__dirname, 'public')));
app.use((err, req, res, next) => res.status(err.status || 500).json({ ok: false, error: 'Yêu cầu không hợp lệ' }));

for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { flush(); process.exit(0); });
app.listen(PORT, () => {
  console.log(`[+] Cổng ${PORT}, admin tại ${ADMIN_PATH}`);
  if (!ADMIN_PASSWORD) console.log('[!] Chưa đặt ADMIN_PASSWORD');
  poll();
});
