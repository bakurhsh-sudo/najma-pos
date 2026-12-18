// خادم محلي لنظام الكاشير: بدون إنترنت وبدون مكتبات خارجية (يحتاج Node.js فقط)
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto'), os = require('os');

const ROOT = path.join(__dirname, '..');
const DATA = path.join(__dirname, 'data');
const LOG = path.join(DATA, 'db.ndjson');
const USERS = path.join(DATA, 'users.json');
const BACKUPS = path.join(DATA, 'backups');
const PORT = +process.env.PORT || 3000;
fs.mkdirSync(BACKUPS, { recursive: true });

// ---------- المستخدمون ----------
const hash = (pw, salt = crypto.randomBytes(16).toString('hex')) =>
  salt + ':' + crypto.scryptSync(pw, salt, 32).toString('hex');
const check = (pw, h) => {
  const [salt, k] = h.split(':');
  const a = Buffer.from(k, 'hex'), b = crypto.scryptSync(pw, salt, 32);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
const loadUsers = () => (fs.existsSync(USERS) ? JSON.parse(fs.readFileSync(USERS, 'utf8')) : {});
const saveUsers = u => fs.writeFileSync(USERS, JSON.stringify(u, null, 2));

if (process.argv[2] === 'adduser') {
  const [, , , email, pw] = process.argv;
  if (!email || !pw) { console.log('الاستخدام: node server.js adduser البريد كلمة_المرور'); process.exit(1); }
  const u = loadUsers(), k = email.toLowerCase();
  u[k] = { uid: (u[k] || {}).uid || crypto.randomBytes(12).toString('hex'), pw: hash(pw) };
  saveUsers(u);
  console.log('تم حفظ المستخدم:', email);
  process.exit(0);
}
if (!Object.keys(loadUsers()).length) {
  saveUsers({ 'bakur.hsh@gmail.com': { uid: crypto.randomBytes(12).toString('hex'), pw: hash('admin1234') } });
  console.log('تم إنشاء المدير bakur.hsh@gmail.com بكلمة المرور admin1234 - غيّرها فوراً بالأمر:\n  node server.js adduser bakur.hsh@gmail.com كلمة_جديدة');
}

// ---------- قاعدة البيانات: سجل إضافي + ذاكرة ----------
const docs = new Map(); // المسار -> { v: البيانات, ver: رقم الإصدار }
let seq = 0;
if (fs.existsSync(LOG)) {
  for (const line of fs.readFileSync(LOG, 'utf8').split('\n')) {
    if (!line) continue;
    try {
      const { p, d } = JSON.parse(line);
      if (d === null) docs.delete(p); else docs.set(p, { v: d, ver: ++seq });
    } catch (e) { /* سطر ناقص من انقطاع الكهرباء */ }
  }
}
// ضغط السجل عند التشغيل
const tmp = LOG + '.tmp';
fs.writeFileSync(tmp, [...docs].map(([p, x]) => JSON.stringify({ p, d: x.v })).join('\n') + (docs.size ? '\n' : ''));
fs.renameSync(tmp, LOG);
const logFd = fs.openSync(LOG, 'a');

const clone = x => JSON.parse(JSON.stringify(x));
const apply = (p, d) => {
  if (d === null) docs.delete(p); else docs.set(p, { v: clone(d), ver: ++seq });
  fs.writeSync(logFd, JSON.stringify({ p, d }) + '\n');
  broadcast(p);
};

// نسخة احتياطية يومية (آخر 30 يوماً)
const backup = () => {
  const f = path.join(BACKUPS, new Date().toISOString().slice(0, 10) + '.ndjson');
  if (!fs.existsSync(f)) {
    fs.copyFileSync(LOG, f);
    fs.readdirSync(BACKUPS).sort().slice(0, -30).forEach(n => fs.unlinkSync(path.join(BACKUPS, n)));
  }
};
backup();
setInterval(backup, 3600e3);

// ---------- الجلسات والبث ----------
const SESS = path.join(DATA, 'sessions.json');
const sessions = new Map(); // token -> { email, uid }، محفوظة على القرص لتبقى بعد إعادة التشغيل
try { for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(SESS, 'utf8')))) sessions.set(k, v); } catch (e) { /* لا جلسات */ }
const saveSessions = () => { try { fs.writeFileSync(SESS, JSON.stringify(Object.fromEntries(sessions))); } catch (e) { /* تجاهل */ } };
const clients = new Set();
function broadcast(p) {
  const col = p.split('/')[0];
  for (const c of clients) c.write(`data: ${JSON.stringify({ col })}\n\n`);
}
const getByPath = (o, k) => k.split('.').reduce((a, x) => (a == null ? undefined : a[x]), o);
const snap = (p, x) => ({ id: p.split('/').pop(), path: p, data: x.v, ver: x.ver });

// ---------- HTTP ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const send = (res, code, body, type = 'application/json') => {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};
const readBody = req => new Promise((ok, no) => {
  let b = '';
  req.on('data', c => { b += c; if (b.length > 20e6) req.destroy(); });
  req.on('end', () => { try { ok(b ? JSON.parse(b) : {}); } catch (e) { no(e); } });
});

// نقدّم نفس index.html مع استبدال مكتبات Firebase بالبديل المحلي
function page() {
  let h = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  h = h.replace(/<script src="\.\/vendor\/firebase\/[^"]+"><\/script>/g, '');
  h = h.split('☁ سحابي').join('🖥 محلي').split('⚠ غير سحابي').join('⚠ غير متصل');
  return h.replace('<style>', '<script src="/local-shim.js"></script><style>');
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (!url.pathname.startsWith('/api/')) {
      if (url.pathname === '/' || url.pathname === '/index.html') return send(res, 200, page(), MIME['.html']);
      if (url.pathname === '/local-shim.js') return send(res, 200, fs.readFileSync(path.join(__dirname, 'shim.js')), MIME['.js']);
      const f = path.normalize(path.join(ROOT, decodeURIComponent(url.pathname)));
      if ((f.startsWith(path.join(ROOT, 'icons') + path.sep) || f === path.join(ROOT, 'manifest.webmanifest')) && fs.existsSync(f))
        return send(res, 200, fs.readFileSync(f), MIME[path.extname(f)] || 'application/octet-stream');
      return send(res, 404, 'not found', 'text/plain');
    }

    if (url.pathname === '/api/login') {
      const { email = '', password = '' } = await readBody(req);
      const k = String(email).trim().toLowerCase(), u = loadUsers()[k];
      if (!u || !check(String(password), u.pw)) return send(res, 401, { error: 'bad' });
      const token = crypto.randomBytes(24).toString('hex');
      sessions.set(token, { email: k, uid: u.uid });
      saveSessions();
      return send(res, 200, { token, email: k, uid: u.uid });
    }

    const token = (req.headers.authorization || '').replace('Bearer ', '') || url.searchParams.get('token');
    const sess = sessions.get(token);
    if (!sess) return send(res, 401, { error: 'auth' });

    if (url.pathname === '/api/me') return send(res, 200, sess);
    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write('retry: 2000\n\n');
      clients.add(res);
      const ka = setInterval(() => res.write(': ka\n\n'), 20e3);
      req.on('close', () => { clients.delete(res); clearInterval(ka); });
      return;
    }
    if (url.pathname === '/api/get') {
      const p = url.searchParams.get('path'), x = docs.get(p);
      return send(res, 200, x ? snap(p, x) : { path: p, id: p.split('/').pop(), data: null, ver: 0 });
    }
    if (url.pathname === '/api/query') {
      const col = url.searchParams.get('col'), where = JSON.parse(url.searchParams.get('where') || '[]');
      const out = [];
      for (const [p, x] of docs) {
        const parts = p.split('/');
        if (parts.length !== 2 || parts[0] !== col) continue;
        if (where.every(([f, v]) => getByPath(x.v, f) === v)) out.push(snap(p, x));
      }
      return send(res, 200, out);
    }
    if (url.pathname === '/api/commit') {
      // reads: {path: ver}، writes: [{path, data|null}] - تُرفض الكتابة إذا تغيّرت القراءات
      const { reads = {}, writes = [] } = await readBody(req);
      for (const [p, ver] of Object.entries(reads))
        if ((docs.get(p) || { ver: 0 }).ver !== ver) return send(res, 409, { error: 'conflict' });
      for (const w of writes) apply(w.path, w.data);
      return send(res, 200, { ok: true });
    }
    send(res, 404, { error: 'no' });
  } catch (e) {
    console.error(e);
    send(res, 500, { error: String(e.message || e) });
  }
}).listen(PORT, '0.0.0.0', () => {
  console.log('\nالخادم يعمل. افتح من أي جهاز على نفس الواي فاي:');
  try {
    for (const L of Object.values(os.networkInterfaces()))
      for (const a of L) if (a.family === 'IPv4' && !a.internal) console.log(`   http://${a.address}:${PORT}`);
  } catch (e) { console.log(`   (تعذر عرض العنوان، اعرفه من إعدادات الواي فاي) المنفذ ${PORT}`); }
  console.log('\nلا تغلق هذه النافذة.');
});
