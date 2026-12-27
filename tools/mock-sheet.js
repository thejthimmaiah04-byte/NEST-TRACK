// A strict stand-in for Google Sheets and Apps Script, so the real Code.gs can be tested without touching real data.
// It converts typed text like a Sheet does, refuses to write outside the grid, and counts reads and writes.
const fs = require('fs'), vm = require('vm'), cr = require('crypto'), path = require('path');
const GS = path.join(__dirname, '../apps-script/Code.gs');
const conv = v => { // what a cell turns a value into
  if (typeof v !== 'string') return v == null ? '' : v;
  if (v[0] === "'") return v.slice(1);
  if (/^[=+]/.test(v)) throw Error('A FORMULA was written: ' + v);
  if (/^\d{4}-\d\d-\d\d$/.test(v)) return new Date(+v.slice(0, 4), v.slice(5, 7) - 1, +v.slice(8));
  if (/^\d{1,2}-\d{1,2}$/.test(v)) return new Date(2026, v.split('-')[1] - 1, v.split('-')[0]);
  return v !== '' && isFinite(v) ? Number(v) : v;
};
class Sheet {
  constructor(n) { this.n = n; this.a = []; this.max = 1000; this.prot = []; }
}
function server(o = {}) {
  const S = { cnt: { r: 0, w: 0 }, mails: [], files: {}, props: { API_KEY: 'k', BACKUP_FOLDER_ID: 'f' }, cache: {}, trig: [], busy: false, crash: null, logs: [], uiAnswers: [] };
  const wrap = s => {
    const chain = new Proxy({}, { get: (t, k) => k === 'getEditors' ? () => [] : k === 'canDomainEdit' ? () => false : () => chain });
    const m = {
      getName: () => s.n, setName: n => { s.n = n; }, getMaxRows: () => s.max, insertRowsAfter: (r, n) => { s.max += n; },
      getLastRow: () => { let r = s.a.length; while (r && !(s.a[r - 1] || []).some(v => v !== '' && v != null)) r--; return r; },
      getLastColumn: () => Math.max(0, ...s.a.map(r => { let c = (r || []).length; while (c && (r[c - 1] === '' || r[c - 1] == null)) c--; return c; })),
      appendRow: v => { S.cnt.w++; s.a[m.getLastRow()] = v.map(conv); }, deleteRow: r => s.a.splice(r - 1, 1), clearContents: () => { s.a = []; },
      getProtections: () => s.prot, protect: () => { s.prot.push(1); return chain; },
      getRange: (r, c, nr = 1, nc = 1) => {
        if (!(r > 0 && c > 0 && nr > 0 && nc > 0)) throw Error(`bad range ${s.n} ${r},${c},${nr},${nc}`);
        if (r + nr - 1 > s.max) throw Error(`outside the grid: ${s.n} row ${r + nr - 1} of ${s.max}`);
        const h = {
          getValues: () => { S.cnt.r++; return Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => s.a[r - 1 + i]?.[c - 1 + j] ?? '')); }, getValue: () => s.a[r - 1]?.[c - 1] ?? '',
          setValues: v => { S.cnt.w++; if (S.crash && S.crash(s.n)) throw Error('CRASH'); if (v.length !== nr || v.some(q => q.length !== nc)) throw Error(`size mismatch in ${s.n}`); v.forEach((w, i) => w.forEach((x, j) => { (s.a[r - 1 + i] ??= [])[c - 1 + j] = conv(x); })); return p; },
          setValue: x => { S.cnt.w++; (s.a[r - 1] ??= [])[c - 1] = conv(x); return p; }, getSheet: () => sh
        };
        const p = new Proxy(h, { get: (t, k) => t[k] || (() => p) }); return p;
      }
    };
    const sh = new Proxy(m, { get: (t, k) => k === '_s' ? s : t[k] || (() => {}) }); return sh;
  };
  const book = id => { const l = []; return { l, getId: () => id, getSheetByName: n => l.find(s => s.getName() === n) || null, insertSheet: n => { if (l.some(s => s.getName() === n)) throw Error('duplicate ' + n); const s = wrap(new Sheet(n)); l.push(s); return s; }, getSheets: () => l, deleteSheet: s => l.splice(l.indexOf(s), 1) }; };
  const main = S.book = book('main'), books = { main };
  const file = (n, c) => ({ getName: () => n, getId: () => 'id-' + n, setContent: t => { S.files[n].c = t; }, getDateCreated: () => new Date(S.files[n].at), setTrashed: () => { delete S.files[n]; }, getBlob: () => ({ getDataAsString: () => S.files[n].c }) });
  const iter = l => { let i = 0; return { hasNext: () => i < l.length, next: () => l[i++] }; };
  const folder = { getName: () => 'Backups', getId: () => 'f', getFilesByName: n => iter(S.files[n] ? [file(n)] : []), createFile: (n, c) => { S.files[n] = { c, at: Date.now() }; return file(n); }, getFiles: () => iter(Object.keys(S.files).map(n => file(n))), createFolder: d => ({ createFile: (n, c) => { S.files[d + '/' + n] = { c, at: Date.now() }; } }) };
  const day = (d, f) => { const l = new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString(); return f === 'yyyy-MM' ? l.slice(0, 7) : f && f.includes('HH:mm:ss') ? l.slice(0, 19).replace('T', ' ') : f && f.includes('HH') ? l.slice(0, 16).replace('T', ' ').replace(':', '-') : l.slice(0, 10); };
  const sb = v => [...v].map(b => b > 127 ? b - 256 : b);
  const any = new Proxy({}, { get: (t, k) => k === 'create' ? () => {} : () => any });
  const G = {
    console, Logger: { log: m => S.logs.push(String(m)) },
    SpreadsheetApp: { getActiveSpreadsheet: () => main, getActive: () => main, flush() { }, create: n => { const b = book('tmp' + Object.keys(books).length); books[b.getId()] = b; return b; }, openById: id => books[id] || main, ProtectionType: {}, getUi: () => ({ alert: m => S.logs.push(m), ButtonSet: {}, Button: { OK: 1 }, prompt: () => ({ getSelectedButton: () => S.uiAnswers.length ? 1 : 0, getResponseText: () => S.uiAnswers.shift() }) }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => S.props[k] ?? null, setProperty: (k, v) => { S.props[k] = String(v); }, deleteProperty: k => { delete S.props[k]; } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => !S.busy, waitLock: () => { if (S.busy) throw Error('Lock timeout'); }, releaseLock() { } }) },
    Session: { getScriptTimeZone: () => 'local', getEffectiveUser: () => ({ getEmail: () => 'owner@example.org' }) },
    Utilities: { formatDate: (d, z, f) => day(d, f), Charset: {}, DigestAlgorithm: {}, getUuid: () => cr.randomUUID(), computeDigest: (a, v) => sb(cr.createHash('sha256').update(v).digest()), computeHmacSha256Signature: (v, k) => sb(cr.createHmac('sha256', k).update(v).digest()) },
    ContentService: { MimeType: {}, createTextOutput: t => ({ t, setMimeType() { return this; } }) }, CacheService: { getScriptCache: () => ({ get: k => S.cache[k], put: (k, v) => { S.cache[k] = v; } }) },
    DriveApp: { getFoldersByName: () => iter([folder]), getFolderById: () => folder, getFileById: id => ({ ...file(id.replace(/^id-/, '')), makeCopy: n => { S.files[n] = { c: 'copy', at: Date.now() }; return { getId: () => 'main' }; }, setTrashed() { delete books[id]; } }) },
    MailApp: { sendEmail: (...a) => S.mails.push(a) }, GmailApp: { sendEmail: (...a) => S.mails.push(a) },
    ScriptApp: { WeekDay: {}, getProjectTriggers: () => S.trig.map(t => ({ getHandlerFunction: () => t })), newTrigger: n => { S.trig.push(n); return any; } }
  };
  vm.createContext(G); vm.runInContext(fs.readFileSync(o.gs || GS, 'utf8'), G); S.G = G;
  S.seed = D => G.ENTITIES.forEach(e => { // the layout the live Sheet really has
    const s = G.sheetFor(e); (D[e] || []).forEach(r => { const row = G.SCHEMAS[e].map(c => c === 'stages' || c === 'ratio' ? JSON.stringify(r[c]) : /T18:30/.test(r[c]) && /ate|Since/.test(c) ? new Date(r[c]) : typeof r[c] === 'string' && !/^\d{4}-\d\d-\d\d$/.test(r[c]) ? "'" + r[c] : r[c] ?? ''); const n = s.getLastRow() + 1; if (n > s.getMaxRows()) s.insertRowsAfter(s.getMaxRows(), 500); s.appendRow(row); });
  });
  S.raw = t => G.doPost({ postData: { contents: t } }).t;
  S.sign = (body, key = 'k', x = {}) => { const payload = JSON.stringify({ client: 201, now: Date.now(), ...body }), ts = x.ts || Date.now(), nonce = x.nonce || cr.randomUUID(); return JSON.stringify({ v: 2, kid: cr.createHash('sha256').update(key).digest('hex').slice(0, 12), ts, nonce, payload: x.payload || payload, sig: cr.createHmac('sha256', key).update(`v2:${ts}:${nonce}:${payload}`).digest('hex') }); };
  S.post = (body, key, x) => JSON.parse(S.raw(S.sign(body, key, x)));
  S.rows = tab => { const s = main.getSheetByName(tab); return s ? s._s.a : []; };
  S.state = () => { G._begin(); const V = G._open(), o = {}; G.ENTITIES.forEach(e => { o[e] = JSON.parse(JSON.stringify(V[e].list)); }); return o; };
  return S;
}

// A phone running the real app code, without a screen. Inputs are typed with phone.fill({...}).
function phone(srv, name, o = {}) {
  const store = o.store || {}, inp = {}, listeners = {}; let btn = null, title = '', html = '', toasts = [];
  const el = () => { const t = { dataset: {}, style: {}, classList: { add() { }, remove() { }, toggle() { }, contains: () => false }, value: '', files: [], hidden: true, innerHTML: '', textContent: '', focus() { }, click() { }, appendChild() { }, addEventListener() { }, setAttribute() { }, closest: () => null, querySelector: () => null, querySelectorAll: () => [] }; return t; };
  const els = {}, q = s => { let m; if (s === '#save') return btn; if ((m = s.match(/^\[data-seg="(\w+)"\] \.on$/))) return { dataset: { v: inp[m[1]] ?? '' } }; if ((m = s.match(/^#([\w-]+)$/)) && m[1] in inp) return { value: String(inp[m[1]]), files: [] }; if (s === '#modal-root' || s === '#toast' || s === '#modal-title' || s === '#modal-body' || s === '.modal') return els[s] ||= el(); if (/^#(amount|sexrow|dead|gone|left|tw-same|tw-new)$/.test(s)) return els[s] ||= el(); return null; };
  const document = { querySelector: q, querySelectorAll: () => [], getElementById: () => null, addEventListener: (k, f) => { listeners[k] = f; }, removeEventListener() { }, createElement: el, body: el(), documentElement: el(), visibilityState: 'visible', hidden: false };
  const net = { on: true, dropReply: false, sent: 0, beforeReply: null }, skew = o.skew || 0;
  class D2 extends Date { constructor(...a) { a.length ? super(...a) : super(Date.now() + skew); } static now() { return Date.now() + skew; } }
  const C = {
    document, console, crypto: cr.webcrypto, TextEncoder, AbortController, URL, Blob, Date: D2, queueMicrotask, setTimeout: () => 1, clearTimeout() { }, setInterval() { }, sessionStorage: { setItem() { } }, innerWidth: 400, scrollTo() { },
    localStorage: { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } }, navigator: { get onLine() { return net.on; } }, history: { pushState() { }, replaceState() { }, back() { } }, location: { hash: '', origin: '', pathname: '' }, addEventListener() { },
    fetch: async (u, i) => { if (!net.on) throw new TypeError('Failed to fetch'); if (!i || i.method !== 'POST') return { ok: true, json: async () => JSON.parse(srv.G.doGet({ parameter: {} }).t) }; net.sent++; const t = srv.raw(i.body); if (net.beforeReply) await net.beforeReply(); if (net.dropReply) { net.dropReply = false; throw new TypeError('Failed to fetch'); } return { ok: true, status: 200, json: async () => JSON.parse(t) }; }
  };
  const idb = o.idb || {}; C.__idb = idb; C.__idbPut = (k, v, f) => { idb[k] = v; if (f) f(); };
  C.window = C; store['rbm.lang'] = 'en'; vm.createContext(C);
  ['i18n', 'core', 'app', 'send', 'sync', 'flows', 'insights'].forEach(f => vm.runInContext(fs.readFileSync(path.join(__dirname, '../js', f + '.js'), 'utf8'), C, { filename: f + '.js' }));
  const run = s => vm.runInContext(s, C);
  C.__open = (t, h, mount) => { title = t; html = h; btn = el(); els['#modal-root'] ||= el(); els['#modal-root'].hidden = false; if (els['#amount']) els['#amount'].dataset = {}; const r = el(); r.querySelector = q; if (mount) mount(r); }; C.__close = () => { q('#modal-root').hidden = true; btn = null; }; C.__toast = (m, e, u) => toasts.push({ m, e, u });
  run('openModal = __open; closeModal = __close; toast = __toast; render = () => {}; renderSync = () => {}; scheduleVersionSnapshot = () => {}; idbPut = __idbPut; idbGet = async () => null; _later = () => _saveFull(); pickState(_parse(_lsGet(LS_KEY)), _parse(__idb.main), _parse(_lsGet(LS_WAIT))); ENTITIES.forEach(e => state[e].forEach(plainDates)); resetShadow(); _apiKey = "' + (o.key || 'k') + '";');
  run(`state.meta.scriptUrl = 'http://x/exec'; state.meta.keeper = state.meta.keeper || '${name}';`);
  const P = {
    name, net, C, run, store, idb, inp, toasts, skew, el: s => els[s], title: () => title, html: () => html, save: () => btn && btn.onclick && btn.onclick(), sync: () => run('sync()'), get state() { return run('state'); },
    fill: v => { Object.keys(inp).forEach(k => delete inp[k]); Object.assign(inp, v); },
    rec: (e, id) => run('byId')(e, id), last: () => toasts[toasts.length - 1],
    today: () => run('todayISO()'), buckets: t => run('buckets')(t),
    litter(t, n, v = {}) { P.fill({ d: P.today(), n, ...v }); run('litterForm')(t); P.save(); }, // may ask about a twin
    remove(t, stage, why, v) { P.fill({ d: P.today(), stage, why, cause: 'Unknown', ...v }); run('removeForm')(t); P.save(); },
    move(a, b, stage, v) { P.fill({ d: P.today(), stage, ...v }); run('moveForm')(a, { to: b }); P.save(); },
    openCount(t) { const s = P.rec('trays', t), sp = run('cx()').sp[s.speciesId], bs = P.buckets(t), v = { am: s.adultMales || 0, af: s.adultFemales || 0, g: s.gravidFemales || 0, lac: s.lactatingFemales || 0, gs: s.gravidSince || P.today() }; sp.stages.slice(0, -1).forEach((q, i) => { v['y' + i] = bs.find(b => b.key === q.name && !b.adult)?.n || 0; }); P.fill(v); run('countForm')(t); return v; },
    count(t, ch) { P.openCount(t); Object.assign(inp, ch); P.save(); },
    sort(t, v) { P.fill({ d: P.today(), ...v }); run('sortForm')(t); P.save(); }, answer: (i, how) => run('answerHeld')(i, how), undo: () => P.last() && P.last().u && P.last().u()
  };
  return P;
}
// The service worker of a closed app: it has only the phone's IndexedDB and the network.
function worker(srv, p) {
  const C = { console, crypto: cr.webcrypto, TextEncoder, URL, Date, setTimeout, self: { location: { pathname: '/', origin: '' }, addEventListener() { } }, fetch: async (u, i) => { if (!p.net.on) throw new TypeError('Failed to fetch'); const t = srv.raw(i.body); if (p.net.dropReply) { p.net.dropReply = false; throw new TypeError('Failed to fetch'); } return { ok: true, json: async () => JSON.parse(t) }; } };
  vm.createContext(C); C.importScripts = f => vm.runInContext(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), C); vm.runInContext(fs.readFileSync(path.join(__dirname, '../sw.js'), 'utf8'), C);
  C.readDB = async (store, k) => store === 'keys' ? 'k' : p.idb[k]; return () => vm.runInContext('sendWaiting()', C);
}
module.exports = { server, phone, worker };
