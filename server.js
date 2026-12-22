'use strict';
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const E = require('./engine');

const SOURCE_URL = process.env.SOURCE_URL || 'https://bcrsexy.onrender.com/api/baccarat';
const POLL_MS = +process.env.POLL_MS || 1000;
const STALE_MS = +process.env.STALE_MS || 210000;
const RATE_LIMIT = +process.env.RATE_LIMIT || 300;
const FILE = path.join(__dirname, 'data', 'data.json');
const NOTE = 'Chỉ để thử nghiệm: thuật toán chưa chứng minh được lợi thế, kết quả mỗi ván là ngẫu nhiên.';

let db = { token: '', tables: {} };
try { db = JSON.parse(fs.readFileSync(FILE, 'utf8')); }
catch (e) { if (e.code !== 'ENOENT') { console.error('Không đọc được data.json:', e.message); process.exit(1); } }
for (const t of Object.values(db.tables)) t.model = E.cleanModel(t.model);

let timer = null;
function write() {
  timer = null;
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE + '.tmp', JSON.stringify(db));
  fs.renameSync(FILE + '.tmp', FILE);
}
const save = () => { if (!timer) timer = setTimeout(write, 6000); };

const newToken = () => 'bcr_' + crypto.randomBytes(24).toString('base64url');
if (!db.key) { db.key = { v: process.env.API_TOKEN || db.token || newToken(), exp: 0 }; write(); }
if (!process.env.API_TOKEN) console.log('[+] API TOKEN: ' + db.key.v);

const enough = (s) => s.length >= 8 && s.replace(/T/g, '').length >= 6;
const newTable = () => ({ seq: '', shoe: 1, n: 0, at: Date.now(), model: E.newModel(), pending: null, history: [], stats: { win: 0, lose: 0, hoa: 0, pnl: 0 } });

function update(ban, seq) {
  const t = db.tables[ban] || (db.tables[ban] = newTable());
  if (seq === t.seq) return;
  const start = t.seq ? E.align(t.seq, seq) : -1;
  if (t.seq && start < 0) { t.shoe++; t.pending = null; delete t.model.tails[ban]; }
  if (start >= 0 && start < seq.length && t.pending) {
    const r = seq[start], p = t.pending.p, o = E.judge(p, r);
    t.stats[o]++;
    if (o === 'win') t.stats.pnl += p === 'B' ? 0.95 : 1;
    if (o === 'lose') t.stats.pnl -= 1;
    t.history.push({ n: ++t.n, sh: t.shoe, p, k: t.pending.k, r, o, t: Date.now() });
    if (t.history.length > 500) t.history.shift();
    t.pending = null;
  }
  E.learnTable(t.model, ban, seq);
  t.seq = seq;
  t.at = Date.now();
  if (enough(seq)) { const x = E.predictNext(t.model, seq); t.pending = { p: x.code, k: x.tile }; }
  else t.pending = null;
  save();
}

let sourceOk = false, busy = false;
async function poll() {
  if (busy) return;
  busy = true;
  try {
    const res = await fetch(SOURCE_URL, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const { data } = await res.json();
    if (!Array.isArray(data)) throw new Error('Sai định dạng');
    for (const row of data) {
      const ban = String((row && row.table) || '').toUpperCase();
      const seq = String((row && row.result) || '').toUpperCase();
      if (/^[A-Z0-9_-]{1,12}$/.test(ban) && /^[PBT]{1,200}$/.test(seq)) update(ban, seq);
    }
    sourceOk = true;
  } catch (e) {
    if (sourceOk) console.error('Nguồn lỗi:', e.message);
    sourceOk = false;
  } finally { busy = false; }
}

function analyse(seq) {
  const bp = seq.replace(/T/g, '');
  const count = (c) => seq.split(c).length - 1;
  const runs = bp.match(/B+|P+/g) || [];
  const lens = runs.map((r) => r.length), last = lens.slice(-6);
  const after = (a) => {
    let n = 0, b = 0;
    for (let i = 1; i < bp.length; i++) if (bp[i - 1] === a) { n++; if (bp[i] === 'B') b++; }
    return n ? +(b / n).toFixed(3) : null;
  };
  const entropy = (w) => {
    const s = bp.slice(-w), p = s ? s.split('B').length - 1 : 0, q = p / (s.length || 1);
    return q > 0 && q < 1 ? +(-q * Math.log2(q) - (1 - q) * Math.log2(1 - q)).toFixed(3) : 0;
  };
  let cau = 'Cầu lẫn';
  if (!enough(seq)) cau = 'Chưa đủ dữ liệu';
  else if (lens[lens.length - 1] >= 6) cau = 'Rồng bệt dài';
  else if (last.slice(-5).every((x) => x === 1)) cau = 'Cầu 1-1';
  else if (last.slice(-3).every((x) => x === 2)) cau = 'Cầu 2-2';
  else if (lens[lens.length - 1] >= 3) cau = 'Cầu bệt';
  else if (last.filter((x) => x === 1).length >= 4) cau = 'Cầu nhảy';
  // Road dẫn xuất: k = 1 Big Eye, 2 Small, 3 Cockroach
  const road = (k) => {
    let out = '';
    for (let c = k; c < lens.length; c++) for (let row = 0; row < lens[c]; row++) {
      if (row === 0) { if (c > k) out += lens[c - 1] === lens[c - 1 - k] ? 'R' : 'B'; }
      else out += lens[c - k] === row ? 'B' : 'R';
    }
    return out.slice(-12);
  };
  const lastT = seq.lastIndexOf('T');
  return {
    dem: { P: count('P'), B: count('B'), T: count('T') },
    streak: { side: bp.slice(-1) || null, len: lens[lens.length - 1] || 0 },
    markov: { B_sau_B: after('B'), B_sau_P: after('P') },
    entropy: { w5: entropy(5), w10: entropy(10), w20: entropy(20) },
    cach_hoa: lastT < 0 ? null : seq.length - 1 - lastT,
    dang_cau: cau,
    road: { bigEye: road(1), small: road(2), cockroach: road(3) },
  };
}

function view(ban, full) {
  const t = db.tables[ban], a = analyse(t.seq), s = t.stats;
  const x = enough(t.seq) ? E.predictNext(t.model, t.seq) : null;
  const decided = s.win + s.lose;
  return {
    ban, dudoan: x ? x.name : 'cho', tile: x ? x.tile : 0,
    xacsuat: x ? { player: +(x.pP * 100).toFixed(1), banker: +(x.pB * 100).toFixed(1), tie: +(x.pT * 100).toFixed(1) } : null,
    trangthai: Date.now() - t.at > STALE_MS ? 'nghi' : 'chay',
    phantich: a,
    why: x ? ['Dạng cầu: ' + a.dang_cau, 'Cách Hòa: ' + (a.cach_hoa ?? 'chưa có'), 'Shoe ' + t.shoe + ', lệch B-P: ' + (a.dem.B - a.dem.P), ...x.why] : ['Chưa đủ dữ liệu'],
    cau: full ? t.seq : t.seq.slice(-30),
    stats: { win: s.win, lose: s.lose, hoa: s.hoa, total: decided + s.hoa, rate: decided ? +(s.win / decided * 100).toFixed(1) : 0, pnl_gia_lap: +s.pnl.toFixed(2) },
    kiem_chung: E.scoreOf(t.model).verdict,
  };
}

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, X-Token, X-Session, Content-Type', 'Cache-Control': 'no-store' });
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.get('/health', (req, res) => res.json({ ok: true, tables: Object.keys(db.tables).length, source: sourceOk }));
app.get(process.env.ADMIN_PATH || '/admin', (req, res) => res.sendFile(path.join(__dirname, 'admin.html')));

const hash = (s) => crypto.createHash('sha256').update(String(s)).digest();
const PASS = (process.env.ADMIN_PASSWORD || '').trim();
console.log('[+] ADMIN_PASSWORD dài ' + PASS.length + ' ký tự');
const sessions = new Map(), fails = new Map();
app.set('trust proxy', 1);
app.post('/admin/api/login', express.json({ limit: '2kb' }), (req, res) => {
  if (!PASS) return res.status(503).json({ error: 'Chưa đặt ADMIN_PASSWORD trên Render' });
  const f = fails.get(req.ip) || { n: 0, until: 0 };
  if (Date.now() < f.until) return res.status(429).json({ error: 'Sai quá nhiều, thử lại sau 5 phút' });
  if (!crypto.timingSafeEqual(hash(String((req.body && req.body.password) || '').trim()), hash(PASS))) {
    if (++f.n >= 6) { f.n = 0; f.until = Date.now() + 300000; }
    fails.set(req.ip, f);
    return res.status(401).json({ error: 'Sai mật khẩu' });
  }
  fails.delete(req.ip);
  const session = crypto.randomBytes(24).toString('base64url');
  sessions.set(session, Date.now() + 12 * 3600000);
  res.json({ ok: true, session });
});
const needAdmin = (req, res, next) => sessions.get(req.get('x-session')) > Date.now() ? next() : res.status(401).json({ error: 'Cần đăng nhập' });
app.get('/admin/api/key', needAdmin, (req, res) => res.json(db.key));
app.post('/admin/api/key', needAdmin, express.json({ limit: '2kb' }), (req, res) => {
  const hours = Math.max(0, Number(req.body && req.body.hours) || 0);
  db.key = { v: newToken(), exp: hours ? Date.now() + Math.min(hours, 87600) * 3600000 : 0 };
  write();
  res.json(db.key);
});

const bad = new Map();
let windowAt = 0, hits = 0;
app.use('/bcr', (req, res, next) => {
  if (req.get('x-session')) return needAdmin(req, res, next);
  const b = bad.get(req.ip) || { n: 0, until: 0 };
  if (Date.now() < b.until) return res.status(429).json({ error: 'IP bị chặn 15 phút do sai token 5 lần' });
  const given = req.query.token || req.get('x-token') || (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!crypto.timingSafeEqual(hash(given), hash(db.key.v))) {
    if (++b.n >= 5) { b.n = 0; b.until = Date.now() + 900000; }
    if (bad.size > 10000) bad.clear();
    bad.set(req.ip, b);
    return res.status(401).json({ error: 'Sai token. API này sẽ bị chặn sau 5 lần sai token' });
  }
  bad.delete(req.ip);
  if (db.key.exp && Date.now() > db.key.exp) return res.status(403).json({ error: 'Token hết hạn' });
  if (Date.now() - windowAt > 60000) { windowAt = Date.now(); hits = 0; }
  if (++hits > RATE_LIMIT) return res.status(429).json({ error: 'Vượt giới hạn request' });
  next();
});

const names = () => Object.keys(db.tables).sort();
const find = (req) => { const b = req.params.ban.toUpperCase(); return Object.hasOwn(db.tables, b) ? b : null; };
app.get('/bcr', (req, res) => res.json({ tables: names() }));
const out = (b, full) => {
  const v = view(b, full);
  return full ? v : { ban: v.ban, dudoan: v.dudoan, tile: v.tile, trangthai: v.trangthai, cau: v.cau };
};
app.get('/bcr/all', (req, res) => res.json({ note: NOTE, data: names().map((b) => out(b, req.query.full === '1')) }));
app.get('/bcr/history/:ban', (req, res) => {
  const b = find(req);
  if (!b) return res.status(404).json({ error: 'Không có bàn' });
  const limit = Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 150));
  res.json(db.tables[b].history.slice(-limit));
});
app.get('/bcr/:ban', (req, res) => {
  const b = find(req);
  if (!b) return res.status(404).json({ error: 'Không có bàn' });
  res.json({ note: NOTE, ...out(b, req.query.full === '1') });
});

app.use((req, res) => res.status(404).json({ error: 'Sai đường dẫn' }));

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { write(); process.exit(0); });
app.listen(process.env.PORT || 3000, () => { console.log('BCR API đang chạy'); poll(); setInterval(poll, POLL_MS); });
