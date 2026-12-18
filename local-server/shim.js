// بديل محلي لواجهة Firebase (auth + firestore) يتصل بـ server.js
(function () {
  Object.defineProperty(navigator, 'onLine', { get: () => true });
  const KEY = 'najma-local-session';
  const authCbs = [], listeners = new Set();
  let user = null, es = null;
  try { user = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { /* تجاهل */ }

  async function api(p, body) {
    const ac = new AbortController(), to = setTimeout(() => ac.abort(), 10000);
    let r;
    try { r = await fetch(p, {
      signal: ac.signal,
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (user ? user.token : '') },
      body: body ? JSON.stringify(body) : undefined
    }); } catch (e) { throw Object.assign(new Error('timeout'), { code: 'unavailable' }); } finally { clearTimeout(to); }
    if (r.status === 401) { setUser(null); throw Object.assign(new Error('auth'), { code: 'unauthenticated' }); }
    if (r.status === 409) throw Object.assign(new Error('conflict'), { code: 'aborted' });
    if (!r.ok) throw Object.assign(new Error('server ' + r.status), { code: 'unavailable' });
    return r.json();
  }

  const pub = () => user && { uid: user.uid, email: user.email };

  function connect() {
    if (es) es.close();
    es = new EventSource('/api/events?token=' + user.token);
    es.onmessage = e => { const { col } = JSON.parse(e.data); listeners.forEach(l => l.col === col && l.run()); };
    es.onopen = () => listeners.forEach(l => l.run());
  }

  function setUser(u) {
    user = u;
    if (u) localStorage.setItem(KEY, JSON.stringify(u)); else localStorage.removeItem(KEY);
    if (es) { es.close(); es = null; }
    if (u) connect();
    authCbs.forEach(cb => cb(pub()));
  }

  const mkDoc = (path, s) => ({
    id: path.split('/').pop(), ref: docRef(path), exists: !!(s && s.data !== null),
    data: () => (s && s.data !== null ? JSON.parse(JSON.stringify(s.data)) : undefined)
  });
  const mkQuery = list => {
    const ds = list.map(s => mkDoc(s.path, s));
    return { docs: ds, size: ds.length, empty: !ds.length, forEach: f => ds.forEach(f) };
  };
  const rid = () => Array.from(crypto.getRandomValues(new Uint8Array(20)), b => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');

  function docRef(path) {
    return {
      id: path.split('/').pop(), path,
      get: async () => mkDoc(path, await api('/api/get?path=' + encodeURIComponent(path))),
      set: async d => { await api('/api/commit', { writes: [{ path, data: d }] }); },
      delete: async () => { await api('/api/commit', { writes: [{ path, data: null }] }); }
    };
  }

  function query(col, where) {
    const q = {
      where: (f, op, v) => { if (op !== '==') throw new Error('unsupported'); return query(col, where.concat([[f, v]])); },
      get: async () => mkQuery(await api('/api/query?col=' + col + '&where=' + encodeURIComponent(JSON.stringify(where)))),
      onSnapshot: (ok, err) => {
        const l = { col, run: () => q.get().then(ok, e => err && err(e)) };
        listeners.add(l); l.run();
        return () => listeners.delete(l);
      }
    };
    return q;
  }

  async function runTransaction(fn) {
    for (let i = 0; i < 8; i++) {
      const reads = {}, writes = [];
      const tx = {
        get: async ref => { const s = await api('/api/get?path=' + encodeURIComponent(ref.path)); reads[ref.path] = s.ver; return mkDoc(ref.path, s); },
        set: (ref, d) => { writes.push({ path: ref.path, data: JSON.parse(JSON.stringify(d)) }); return tx; }
      };
      const out = await fn(tx);
      try { await api('/api/commit', { reads, writes }); return out; }
      catch (e) { if (e.code !== 'aborted') throw e; }
    }
    throw Object.assign(new Error('تعارض متكرر'), { code: 'aborted' });
  }

  const firestore = {
    doc: docRef,
    collection: c => ({ ...query(c, []), doc: id => docRef(c + '/' + (id || rid())) }),
    runTransaction,
    clearPersistence: async () => {}
  };
  const authObj = {
    get currentUser() { return pub(); },
    onAuthStateChanged: cb => {
      authCbs.push(cb);
      if (user) connect();
      setTimeout(() => cb(pub()), 0);
    },
    signInWithEmailAndPassword: async (email, password) => {
      const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
      if (!r.ok) throw Object.assign(new Error('bad'), { code: 'auth/invalid-credential' });
      setUser(await r.json());
    },
    signOut: async () => setUser(null),
    sendPasswordResetEmail: async () => { throw new Error('غير متاح محلياً'); }
  };

  window.firebase = { initializeApp: () => {}, auth: () => authObj, firestore: () => firestore };
})();
