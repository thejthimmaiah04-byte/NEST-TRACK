/**
 * NestTrak — Google Apps Script sync backend (v9)
 *
 * Sheet tabs:  Species | Shelves | Trays | Birth | Removal | Frozen Log | Events | Log | Backups
 *
 * ── Setup ────────────────────────────────────────────────────────────────────
 * 1. In the Sheet: Extensions › Apps Script. Replace everything with this file. Save.
 * 2. Script Properties: API_KEY must be set (it already is, if the app syncs today).
 * 3. Deploy › Manage deployments › Edit › Version: New version › Deploy.
 *    (Web app, execute as "Me", access "Anyone". The /exec address stays the same.)
 * 4. Reload the Sheet and use the NestTrak menu: items 1, 2, 3 in order.
 *
 * The colony arithmetic at the bottom is a copy of js/core.js (node tools/build.js).
 */

// ── Sheet tab names ───────────────────────────────────────────────────────────
var SHEET_NAMES = {
  species:     'Species',
  shelves:     'Shelves',
  trays:       'Trays',
  cohorts:     'Birth',
  removals:    'Removal',
  frozen_uses: 'Frozen Log',
  events:      'Events'
};

// ── Internal schemas (column order — do NOT change) ───────────────────────────
// WARNING: these are PHYSICAL column positions and the EXTRA columns start right after them.
// Never add a field here; list it in MORE instead (see "extra fields" below).
var SCHEMAS = {
  species:     ['id', 'name', 'stages', 'lifespan', 'gestation', 'ratio', 'updatedAt', 'deleted', 'syncedAt'],
  shelves:     ['id', 'name', 'sortOrder', 'updatedAt', 'deleted', 'syncedAt'],
  trays:       ['id', 'shelfId', 'name', 'speciesId', 'gravidFemales', 'lactatingFemales', 'gravidSince', 'adultMales', 'adultFemales', 'notes', 'updatedAt', 'deleted', 'syncedAt'],
  cohorts:     ['id', 'trayId', 'speciesId', 'birthDate', 'initialCount', 'notes', 'males', 'females', 'updatedAt', 'deleted', 'syncedAt'],
  removals:    ['id', 'cohortId', 'trayId', 'speciesId', 'date', 'stage', 'count', 'males', 'females', 'reason', 'cause', 'updatedAt', 'deleted', 'syncedAt'],
  frozen_uses: ['id', 'speciesId', 'stage', 'date', 'count', 'updatedAt', 'deleted', 'syncedAt'],
  // adult-number changes, pregnancy results, tray checks, weights, room readings
  events:      ['id', 'type', 'date', 'trayId', 'shelfId', 'cohortId', 'males', 'females', 'count', 'value', 'value2', 'reason', 'note', 'by', 'updatedAt', 'deleted', 'syncedAt']
};
var ENTITIES = ['species', 'shelves', 'trays', 'cohorts', 'removals', 'frozen_uses', 'events'];
var JSON_FIELDS = { stages: true, ratio: true };

// ── Column header labels  (_ prefix = will be hidden) ────────────────────────
var COL_LABEL_OVERRIDES = {
  trays:       { name: 'TRAY ID' },
  frozen_uses: { count: 'COUNT' }
};

var COL_LABELS = {
  id: '_ID', name: 'NAME', stages: '_STAGES_JSON',
  lifespan: 'LIFESPAN (DAYS)', gestation: 'GESTATION (DAYS)',
  sortOrder: '_ORDER', updatedAt: '_UPDATED', deleted: '_DELETED', syncedAt: '_SYNCED',
  shelfId: '_SHELF ID', speciesId: '_SPECIES ID', trayId: '_TRAY ID', cohortId: '_COHORT ID',
  birthDate: 'DATE', initialCount: 'COUNT', notes: 'NOTES',
  males: '♂', females: '♀', reason: 'REASON', cause: 'CAUSE', date: 'DATE', stage: 'STAGE', count: 'REMOVED',
  gravidFemales: 'GRAVID ♀', lactatingFemales: 'LACTATING ♀',
  adultMales: '♂ ADULTS', adultFemales: '♀ ADULTS'
};

// ── Extra human-readable columns (appended after schema cols) ─────────────────
// Species      : STAGES | SEX RATIO | PINKY | FUZZY | HOPPER | ADULT
// Shelves      : TRAYS  (count of live trays)
// Trays        : SPECIES (3-letter code) + dynamic stage count cols
// Birth        : TRAY | SPECIES
// Removal      : TRAY
// Frozen       : SPECIES
var EXTRA = {
  species:     ['STAGES', 'SEX RATIO', 'PINKY', 'FUZZY', 'HOPPER', 'ADULT'],
  shelves:     ['TRAYS'],
  trays:       ['SPECIES'],
  cohorts:     ['TRAY', 'SPECIES'],
  removals:    ['TRAY', 'SPECIES'],
  frozen_uses: ['SPECIES'],
  events:      []
};

// ── Which columns to HIDE (1-based) ──────────────────────────────────────────
// Species      : id(1) name(2) stages_json(3) lifespan(4) gestation(5) updated(6) deleted(7) synced(8)
//                  | STAGES(9) SEX_RATIO(10) PINKY(11) FUZZY(12) HOPPER(13) ADULT(14)
// Shelves      : id(1) name(2) order(3) updated(4) deleted(5) synced(6) | TRAYS(7)
// Trays        : id(1) shelfId(2) name(3) speciesId(4) gravid(5) lact(6) updated(7) deleted(8) synced(9) | SPECIES(10) ♂ADULTS(11) ♀ADULTS(12) stages(13+)
// Birth        : id(1) trayId(2) speciesId(3) date(4) count(5) notes(6) ♂(7) ♀(8) updated(9) deleted(10) synced(11) | TRAY(12) SPECIES(13)
// Removal      : id(1) cohortId(2) trayId(3) speciesId(4) date(5) stage(6) count(7) ♂(8) ♀(9) reason(10) cause(11) updated(12) deleted(13) synced(14) | TRAY(15) SPECIES(16)
// Frozen       : id(1) speciesId(2) stage(3) date(4) count(5) updated(6) deleted(7) synced(8) | SPECIES(9)
var HIDE = {
  species:     [1, 3, 6, 7, 8],             // show: NAME | LIFESPAN | GESTATION | STAGES | SEX RATIO | PINKY | FUZZY | HOPPER | ADULT
  shelves:     [1, 3, 4, 5, 6],             // show: NAME | TRAYS
  trays:       [1, 2, 4, 7, 8, 9],          // show: TRAY ID | GRAVID ♀ | LACTATING ♀ | SPECIES | ♂ ADULTS | ♀ ADULTS | [stage cols]
  cohorts:     [1, 2, 3, 7, 8, 9, 10, 11], // show: DATE | COUNT | NOTES | TRAY | SPECIES
  removals:    [1, 2, 3, 4, 12, 13, 14],    // show: DATE | STAGE | REMOVED | ♂ | ♀ | REASON | CAUSE | TRAY | SPECIES
  frozen_uses: [1, 2, 6, 7, 8],
  events:      [1, 15, 16, 17]
};

function _constTimeEqual(a, b) {
  if (a.length !== b.length) return false;
  var r = 0;
  for (var i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

// ── HTTP handlers ─────────────────────────────────────────────────────────────

function doGet() { // says which version is running; never returns data
  return json({ ok: true, version: SERVER_VERSION, now: Date.now() });
}

function doPost(e) {
  try {
    _begin();
    var auth = _authenticate(JSON.parse(e.postData.contents || '{}')), body = auth.body, who = auth.who; // checked before anything waits
    if (body.action === 'status') return json(_status(who));
    if (body.action && who.role === 'viewer') return json({ error: 'This device can only view' });
    if (body.action === 'uploadImage') return json(_saveImage(body));
    if (body.action === 'sendReport') { // the app only asks; the server builds the report and decides who receives it
      if (who.role !== 'manager') return json({ error: 'Only a manager can send reports' });
      if (body.html || !body.year) return json({ error: 'Please update the app to send reports' });
      var today = Core.dn(new Date()), yr = Number(body.year), all = _allData();
      _mail(body.month ? Core.monthlyReport(all, yr, Number(body.month), today) : Core.annualReport(all, yr, today));
      return json({ ok: true, sent: _reportTo().length });
    }
    _upgradeTabs(); var out = _sync(body, who);
    if (out.saved && out.saved.length && !_prop('BG')) { refreshNow(); dailyBackup(true); } // only until "Run setup" has scheduled these
    return json(out);
  } catch (err) {
    return json({ error: String((err && err.message) || err) });
  }
}

function _saveImage(body) {
  if (['image/jpeg', 'image/png', 'image/webp', 'image/heic'].indexOf(String(body.mimeType)) < 0) return { error: 'Only photos can be uploaded' };
  if (String(body.imageBase64 || '').length > 14000000) return { error: 'The photo is too large (10 MB limit)' };
  var top = 'RODENT BREEDING IMAGES', cause = String(body.cause || 'unknown').toLowerCase().replace(/[^a-z0-9 _\-]/g, '').slice(0, 60) || 'unknown';
  var name = String(body.fileName || 'photo').replace(/[^\w\-]/g, '_').slice(0, 80) + '.' + String(body.mimeType).split('/')[1];
  var r = DriveApp.getFoldersByName(top), root = r.hasNext() ? r.next() : DriveApp.createFolder(top);
  var s = root.getFoldersByName(cause), sub = s.hasNext() ? s.next() : root.createFolder(cause);
  var f = sub.createFile(Utilities.newBlob(Utilities.base64Decode(String(body.imageBase64 || '')), String(body.mimeType), name));
  return { ok: true, fileId: f.getId(), fileName: name };
}

function _status(who) {
  var trig = {}; try { ScriptApp.getProjectTriggers().forEach(function (t) { trig[t.getHandlerFunction()] = true; }); } catch (e) {}
  return { ok: true, version: SERVER_VERSION, device: who.name, role: who.role, triggers: trig, lastMonthlyBackup: _prop('LAST_MONTHLY_BACKUP_STAMP'), lastDailyBackup: _prop('LAST_BACKUP_DAY'), lastRestoreTest: _prop('RESTORE_TEST'), logCheck: _prop('LOG_CHECK'), recipients: who.role === 'manager' ? _reportTo() : [] };
}

// ── Saving what phones send ───────────────────────────────────────────────────
// A phone sends PACKAGES. One package = one thing a person did (a litter, a move, a count). It says
// "this field was X, now it is Y" or "2 fewer females", never "here is the whole record".
//   1. Each package is checked against the Sheet as it is now, then saved whole or refused whole.
//   2. It is written to the Log tab first. If the script dies half way, _recover() finishes the job.
//   3. The answer says exactly which packages are in the Sheet. A package sent twice is saved once.
// Order and versions come from STAMP, a number only the server raises. Phone clocks never decide who wins.
var COUNTERS = { adultMales: 1, adultFemales: 1, gravidFemales: 1, lactatingFemales: 1 };
var LOG_TAB = 'Log', LOG_HEAD = ['TIME', 'PERSON', 'ACTION', 'TRAY', 'RESULT', 'TAB', 'CHANGE (before, after)', 'PHONE TIME', 'DEVICE', 'PHONE', 'RECORD ID', 'ENTRY ID', 'STAMP'];

var _memo = {}, _SS = null; // _SS: the scratch spreadsheet used by the restore test
function _begin() { _memo = {}; _moreColMemo = {}; }
function _book() { return _SS || SpreadsheetApp.getActiveSpreadsheet(); }
function _prop(k) { return PropertiesService.getScriptProperties().getProperty(k) || ''; }
function _setProps(o) { var p = PropertiesService.getScriptProperties(); Object.keys(o).forEach(function (k) { p.setProperty(k, String(o[k])); }); }
function _newStamp() { return Math.max(Date.now(), (Number(_prop('STAMP')) || 0) + 1); }
function _locked(ms, fn) { var l = LockService.getScriptLock(); if (!l.tryLock(ms)) return null; try { return fn(); } finally { SpreadsheetApp.flush(); l.releaseLock(); } }

function _sync(body, who) {
  var ops = Array.isArray(body.ops) ? body.ops.slice(0, 50) : [], since = Number(body.since) || 0;
  var last = Number(_prop('STAMP')) || 0, gen = Number(_prop('GEN')) || 1, modern = Number(body.client) >= 201;
  var ans = { ok: true, version: SERVER_VERSION, role: who.role, device: who.name, gen: gen, lastBackup: _prop('LAST_BACKUP_DAY'), changes: {}, saved: [], refused: [], accepted: {}, conflicts: {} };
  if (!modern) for (var k in body.changes || {}) if (body.changes[k].length) throw new Error('Please close and reopen the app: this version is too old to save safely. Your entries stay on the phone.');
  if (modern && since && Number(body.gen) !== gen) { ans.reload = true; return ans; } // the Sheet was restored: phones must start from its copy
  if (!ops.length && since && last && since >= last) { ans.serverTime = since; return ans; } // nothing new: no waiting, no reading
  var r = _locked(20000, function () {
    _recover(); _checkRollback();
    if (modern && since && Number(body.gen) !== (Number(_prop('GEN')) || 1)) { ans.gen = Number(_prop('GEN')); ans.reload = true; return ans; }
    var V = _open();
    if (ops.length) _apply(ops, V, who, body, ans);
    ENTITIES.forEach(function (e) {
      var l = V[e].list.filter(function (o) { return !since || Number(o.syncedAt) > since; }).map(_plain);
      if (l.length) ans.changes[e] = l;
    });
    ans.serverTime = Math.max(Number(_prop('STAMP')) || 0, since) || Date.now();
    return ans;
  });
  if (!r) { ans.busy = true; return ans; } // another phone is saving; the app tries again by itself
  return r;
}
function _plain(o) { var c = {}; for (var k in o) if (k !== '_row') c[k] = o[k]; return c; }

// Every record, read once.
function _open() {
  var V = { out: {} };
  ENTITIES.forEach(function (e) {
    var d = readAll(e), m = {}, list = [];
    d.rows.forEach(function (row, i) { if (row.id === '' || row.id == null) return; var o = hydrate(e, row); o.id = String(o.id); o._row = i + 2; if (m[o.id]) list.splice(list.indexOf(m[o.id]), 1); m[o.id] = o; list.push(o); });
    V[e] = { m: m, list: list, d: d };
  });
  V.removals.list.forEach(function (r) { if (!r.deleted && r.cohortId) V.out[r.cohortId] = (V.out[r.cohortId] || 0) + (Number(r.count) || 0); });
  return V;
}

function _apply(ops, V, who, body, ans) {
  var sh = _logSheet(), known = {}, n = sh.getLastRow(), stamp = _newStamp(), dirty = {}, rows = [], ahead = Number(body.now) ? Date.now() - Number(body.now) : 0;
  if (n > 1) { var res0 = sh.getRange(2, 5, n - 1, 1).getValues(); sh.getRange(2, 12, n - 1, 1).getValues().forEach(function (r, i) { known[r[0]] = known[r[0]] === 'saved' ? 'saved' : String(res0[i][0]); }); }
  var tz = Session.getScriptTimeZone(), time = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd HH:mm:ss');
  ops.forEach(function (op) {
    if (!op || !/^[\w.\-]{1,64}$/.test(String(op.id))) return;
    if (known[op.id] === 'saved') { ans.saved.push(op.id); return; } // its answer got lost last time
    var at = Number(op.at) + ahead; if (!isFinite(at)) at = Date.now();
    var r = _check(op, V, who, at), res = r.no ? 'refused: ' + r.no.why : 'saved';
    var pt = Utilities.formatDate(new Date(Number(op.at) || Date.now()), tz, 'yyyy-MM-dd HH:mm:ss');
    var log = function (e, id, tray, ch) { rows.push([time, op.by, op.what, tray, res, SHEET_NAMES[e] || e, JSON.stringify(ch).slice(0, 49000), pt, who.name, op.phone, id, op.id, stamp]); };
    var tn = function (o) { var t = V.trays.m[o.trayId]; return o.shelfId !== undefined && o.name ? o.name : t ? t.name : ''; };
    if (r.no) {
      r.no.id = op.id; r.no.now = {}; // the Sheet's own copy of whatever this package touched
      (Array.isArray(op.ch) ? op.ch.slice(0, 400) : []).forEach(function (c) {
        if (!c || !V[c.e]) return; var o = V[c.e].m[c.id]; if (o) (r.no.now[c.e] = r.no.now[c.e] || []).push(_plain(o));
        if (!/^refused/.test(known[op.id] || '')) { var a = {}; Object.keys(c.set || {}).forEach(function (f) { a[f] = c.set[f]; }); Object.keys(c.inc || {}).forEach(function (f) { a[f] = ['change', c.inc[f]]; }); log(c.e, c.id, tn(o || { trayId: a.trayId && a.trayId[1] }), a); }
      });
      ans.refused.push(r.no); known[op.id] = 'refused'; return;
    }
    Object.keys(r.T).forEach(function (key) {
      var t = r.T[key], ch = {}; if (!t.fields.length) return;
      t.fields.forEach(function (f) { ch[f] = [t.old && t.old[f] !== undefined ? t.old[f] : null, t.o[f] === undefined ? null : t.o[f]]; });
      _keep(V, dirty, t.e, t.o, t.fields, t.old); log(t.e, t.o.id, tn(t.o), ch);
    });
    ans.saved.push(op.id); known[op.id] = 'saved';
  });
  if (!rows.length) return;
  _commit(V, dirty, rows, stamp, who.name);
}

// The Log first, then the tabs. JOURNAL is set in between, so a crash can be completed later.
function _commit(V, dirty, rows, stamp, via) {
  var sh = _logSheet(), from = sh.getLastRow() + 1, any = Object.keys(dirty).length;
  if (any) _setProps({ JOURNAL: JSON.stringify({ from: from, stamp: stamp, via: via }) });
  _appendBlock(sh, rows.map(function (r) { return r.map(_cell); })); SpreadsheetApp.flush();
  if (any) { _save(V, dirty, stamp, via); SpreadsheetApp.flush(); _setProps({ STAMP: stamp, STALE: '1', LOG_ROWS: from + rows.length - 1 }); PropertiesService.getScriptProperties().deleteProperty('JOURNAL'); }
  else _setProps({ LOG_ROWS: from + rows.length - 1 });
}
function _recover() {
  var j = _prop('JOURNAL'); if (!j) return; j = JSON.parse(j);
  var sh = _logSheet(), n = sh.getLastRow(), dirty = {};
  if (n >= j.from) {
    var V = _open(), tab = {}; ENTITIES.forEach(function (e) { tab[SHEET_NAMES[e]] = e; });
    sh.getRange(j.from, 1, n - j.from + 1, LOG_HEAD.length).getValues().forEach(function (r) {
      if (Number(r[12]) !== j.stamp || r[4] !== 'saved') return;
      var e = tab[r[5]], ch = JSON.parse(r[6]), old = V[e].m[r[10]], o = old ? _plain(old) : { id: String(r[10]), deleted: false }; if (old) o._row = old._row;
      Object.keys(ch).forEach(function (f) { o[f] = ch[f][1]; }); _keep(V, dirty, e, o, Object.keys(ch), old);
    });
    _save(V, dirty, j.stamp, j.via); SpreadsheetApp.flush(); _begin();
    _setProps({ STAMP: Math.max(j.stamp, Number(_prop('STAMP')) || 0), STALE: '1', LOG_ROWS: n });
  }
  PropertiesService.getScriptProperties().deleteProperty('JOURNAL');
}
// Google's "version history" can take the whole file back. The log is then shorter than it was.
function _checkRollback() {
  var was = Number(_prop('LOG_ROWS')) || 0, n = was ? _logSheet().getLastRow() : 0; if (!was || n >= was) return false;
  _setProps({ GEN: (Number(_prop('GEN')) || 1) + 1, LOG_ROWS: n, STAMP: _newStamp() });
  _alertAdmins('The Google Sheet went back to an earlier version: ' + (was - n) + ' lines of its Log are gone. All phones will reload from the Sheet. If this was not intended, use NestTrak menu › Restore a backup.');
  return true;
}

function _keep(V, dirty, e, o, fields, old) {
  var L = V[e], i = old ? L.list.indexOf(old) : -1;
  if (e === 'removals') { if (old && !old.deleted && old.cohortId) V.out[old.cohortId] -= Number(old.count) || 0; if (!o.deleted && o.cohortId) V.out[o.cohortId] = (V.out[o.cohortId] || 0) + (Number(o.count) || 0); }
  if (i >= 0) L.list[i] = o; else L.list.push(o); L.m[o.id] = o;
  var d = (dirty[e] = dirty[e] || {}), had = d[o.id] || {}; fields.forEach(function (f) { had[f] = 1; }); d[o.id] = had;
}

// Text that looks like a formula, a number or a date must stay text ("1-2" would become 1 February).
function _cell(v) { return typeof v === 'string' && /^[=+@\-'\d]/.test(v) && !/^\d{4}-\d\d-\d\d( \d\d:\d\d:\d\d)?$/.test(v) ? "'" + v : v == null ? '' : v; }
function _appendBlock(sh, rows) {
  if (!rows.length) return; var at = sh.getLastRow() + 1, more = at + rows.length - 1 - sh.getMaxRows();
  if (more > 0) sh.insertRowsAfter(sh.getMaxRows(), more + 200);
  sh.getRange(at, 1, rows.length, rows[0].length).setValues(rows);
}

// Writes changed records in blocks. A field that did not change keeps exactly what its cell held.
function _save(V, dirty, stamp, via) {
  var code = function (id) { var s = V.species.m[id]; return s ? String(s.name).replace(/[^A-Za-z]/g, '').slice(0, 3).toUpperCase() || s.name : ''; };
  var tray = function (id) { return (V.trays.m[id] || {}).name || ''; }, DATES = { birthDate: 1, date: 1, gravidSince: 1 };
  Object.keys(dirty).forEach(function (e) {
    var d = V[e].d, sh = d.sh, cols = SCHEMAS[e], put = [], add = [];
    Object.keys(dirty[e]).forEach(function (id) {
      var o = V[e].m[id], raw = o._row ? d.rows[o._row - 2] : null, ch = dirty[e][id]; o.updatedAt = o.syncedAt = stamp; o.via = via;
      var vals = cols.map(function (c) {
        if (c === 'updatedAt' || c === 'syncedAt') return stamp;
        if (c === 'deleted') return !!o.deleted;
        if (raw && !ch[c]) return raw[c] instanceof Date || Object.prototype.toString.call(raw[c]) === '[object Date]' ? raw[c] : _cell(raw[c]);
        var v = o[c]; if (JSON_FIELDS[c]) return JSON.stringify(v == null ? [] : v);
        return _cell(DATES[c] && v ? Core.d10(v) || v : v);
      });
      if (e === 'species') {
        var st = o.stages || [], sd = function (n) { var x = stageStartDay(st, n); return x !== null ? x + 'd+' : ''; };
        vals.push(formatStages(st), o.ratio && o.ratio.males ? o.ratio.males + '♂ : ' + o.ratio.females + '♀' : '', sd('Pinky'), sd('Fuzzy'), sd('Hopper'), sd('Adult'));
      }
      if (e === 'shelves') vals.push(raw ? raw._extra[0] : '');
      if (e === 'trays' || e === 'frozen_uses') vals.push(code(o.speciesId));
      if (e === 'cohorts' || e === 'removals') vals.push(_cell(tray(o.trayId)), code(o.speciesId));
      var more = raw ? _parseMore(raw._more) : {}; MORE[e].forEach(function (f) { if (f === 'via' || ch[f]) more[f] = o[f] === undefined ? null : o[f]; if (more[f] == null || more[f] === '') delete more[f]; });
      (o._row ? put : add).push({ row: o._row, o: o, vals: vals, more: [JSON.stringify(more)] });
    });
    put.sort(function (a, b) { return a.row - b.row; });
    for (var i = 0; i < put.length;) { var j = i + 1; while (j < put.length && put[j].row === put[j - 1].row + 1) j++; _writeRun(sh, put[i].row, put.slice(i, j), d.moreCol); i = j; }
    if (add.length) {
      var at = sh.getLastRow() + 1, need = at + add.length - 1 - sh.getMaxRows(); if (need > 0) sh.insertRowsAfter(sh.getMaxRows(), need + 200);
      _writeRun(sh, at, add, d.moreCol); add.forEach(function (a, i) { a.o._row = at + i; });
    }
    delete _memo[e];
  });
}
function _writeRun(sh, row, run, moreCol) {
  sh.getRange(row, 1, run.length, run[0].vals.length).setValues(run.map(function (r) { return r.vals; }));
  sh.getRange(row, moreCol, run.length, 1).setValues(run.map(function (r) { return r.more; }));
}

function _logSheet() {
  var ss = _book(), sh = ss.getSheetByName(LOG_TAB); if (sh) return sh;
  sh = ss.insertSheet(LOG_TAB); sh.getRange(1, 1, 1, LOG_HEAD.length).setValues([LOG_HEAD]).setFontWeight('bold').setBackground('#1a1a2e').setFontColor('#ffffff'); sh.setFrozenRows(1);
  return sh;
}

// ── May this package be saved? ────────────────────────────────────────────────
// Returns { T: changed records } or { no: { code, why, info } }. Nothing is changed here.
function _check(op, V, who, at) {
  var T = {}, sure = {}; (Array.isArray(op.sure) ? op.sure : []).forEach(function (s) { sure[s] = 1; });
  var no = function (code, why, info) { throw { no: { code: code, why: why, info: info || {} } }; };
  var get = function (e, id) { var t = T[e + '|' + id]; return t ? t.o : V[e].m[id]; }, live = function (e, id) { var o = get(e, id); return o && !o.deleted ? o : null; };
  var each = function (e, fn) { V[e].list.forEach(function (o) { if (!T[e + '|' + o.id] && !o.deleted) fn(o); }); Object.keys(T).forEach(function (k) { var t = T[k]; if (t.e === e && !t.o.deleted) fn(t.o, t); }); };
  var tname = function (id) { return (get('trays', id) || {}).name || 'tray'; }, num = Core.num;
  try {
    if (who.role === 'viewer') no('role', 'This device can only view');
    if (!Array.isArray(op.ch) || !op.ch.length || op.ch.length > 400) no('bad', 'This entry could not be read');
    if (op.see) { // a count only means something if nobody changed the tray while it was being counted
      var st = live('trays', op.see.trayId), left = op.see.left || {}, same = st && num(st.adultMales) === num(op.see.m) && num(st.adultFemales) === num(op.see.f);
      if (st) each('cohorts', function (c) { if (c.trayId === st.id && Math.max(0, num(c.initialCount) - (V.out[c.id] || 0)) !== num(left[c.id])) same = false; });
      if (!same) no('recount', 'Someone else changed this tray while it was being counted. Please count it again.', { trayId: op.see.trayId });
    }
    op.ch.forEach(function (c) {
      if (!c || ENTITIES.indexOf(c.e) < 0 || !/^[A-Za-z0-9_.\-]{1,64}$/.test(String(c.id))) no('bad', 'This entry could not be read');
      var key = c.e + '|' + c.id, cur = get(c.e, c.id), old = V[c.e].m[c.id], allowed = SCHEMAS[c.e].concat(MORE[c.e]);
      if (c.isNew && cur) no('exists', 'A record with this ID is already in the Sheet', { e: c.e, id: c.id });
      if (!c.isNew && !cur) no('missing', 'This belongs to another entry that is not in the Sheet', { e: c.e, id: c.id });
      if (cur && cur.deleted && !(c.set && c.set.deleted)) no('gone', 'This ' + (c.e === 'trays' ? 'tray' : 'record') + ' was deleted on another phone', { e: c.e, id: c.id });
      var o = cur ? _plain(cur) : { id: String(c.id), deleted: false }, f = T[key] ? T[key].fields : []; if (cur && cur._row) o._row = cur._row;
      if (c.isNew) o.enteredAt = new Date(at).toISOString(), f.push('enteredAt');
      Object.keys(c.set || {}).forEach(function (k) {
        if (allowed.indexOf(k) < 0 || k === 'id' || k === 'updatedAt' || k === 'syncedAt' || k === 'via' || k === 'enteredAt' || !Array.isArray(c.set[k])) return;
        var was = c.set[k][0], v = c.set[k][1];
        if (typeof v === 'string') v = v.slice(0, 500);
        if (k === 'countedAt') v = Math.max(at, num(o[k]));                                      // the server's time, not the phone's
        else if (k === 'lastChecked') { if (Core.dn(o[k]) > Core.dn(v)) return; }
        else if (!c.isNew && Core.same(o[k], v)) return;                       // both people did the same thing
        else if (!c.isNew && !Core.same(o[k], was)) { if (op.fill) return; no('clash', 'Two people changed the same thing', { e: c.e, id: c.id, f: k, mine: v, theirs: o[k] === undefined ? null : o[k], by: o.by || '' }); }
        o[k] = v; if (f.indexOf(k) < 0) f.push(k);
      });
      Object.keys(c.inc || {}).forEach(function (k) {
        var d = Number(c.inc[k]); if (c.e !== 'trays' || !COUNTERS[k] || !isFinite(d) || Math.floor(d) !== d) no('bad', 'This entry could not be read'); if (!d) return;
        var v = num(o[k]) + d;
        if (v < 0) { if (k === 'lactatingFemales' || (k === 'gravidFemales' && op.ch.some(function (q) { return q.e === 'cohorts' && q.isNew; }))) v = 0; else no('stock', tname(c.id) + ' has ' + (num(o[k]) || 'no') + ' ' + { adultMales: '♂ adults', adultFemales: '♀ adults', gravidFemales: 'pregnant ♀' }[k] + ' in the Sheet', { e: 'trays', id: c.id, f: k, have: num(o[k]), want: -d }); }
        o[k] = v; if (f.indexOf(k) < 0) f.push(k);
      });
      T[key] = { e: c.e, o: o, old: old, fields: f };
    });
    var over = {}, moved = {}, fz = {}, chicksOrStock = false;
    Object.keys(T).forEach(function (key) {
      var t = T[key], o = t.o, was = t.old, e = t.e, why = _problem(e, o, who, !!was), changed = function (k) { return t.fields.indexOf(k) >= 0; };
      if (why && !(was && _problem(e, was, who, true) === why && !changed('deleted'))) no('bad', why, { e: e, id: o.id });
      if (o.deleted && !(was && was.deleted)) {
        if (e === 'trays') { if (num(o.adultMales) + num(o.adultFemales) > 0) no('notempty', o.name + ' still has animals in the Sheet', { e: e, id: o.id }); each('cohorts', function (c) { if (c.trayId === o.id && num(c.initialCount) > (V.out[c.id] || 0)) no('notempty', o.name + ' still has animals in the Sheet', { e: e, id: o.id }); }); }
        if (e === 'cohorts') each('removals', function (r) { if (r.cohortId === o.id) no('used', 'Animals from this group were removed on another phone', { e: e, id: o.id }); });
        if (e === 'shelves') each('trays', function (r) { if (r.shelfId === o.id) no('used', 'This shelf still has trays', { e: e, id: o.id }); });
        if (e === 'species') ['trays', 'cohorts', 'removals'].forEach(function (q) { each(q, function (r) { if (r.speciesId === o.id) no('used', 'This species is in use', { e: e, id: o.id }); }); });
      }
      if (!o.deleted) [['trayId', 'trays', 'tray'], ['cohortId', 'cohorts', 'group'], ['shelfId', 'shelves', 'shelf'], ['speciesId', 'species', 'species']].forEach(function (q) {
        if (o[q[0]] && (!was || was.deleted || changed(q[0])) && !live(q[1], o[q[0]])) no(get(q[1], o[q[0]]) ? 'gone' : 'missing', get(q[1], o[q[0]]) ? 'The ' + q[2] + ' was deleted on another phone' : 'This belongs to another entry that is not in the Sheet', { e: q[1], id: o[q[0]] });
      });
      if (e === 'removals') {
        [[was, 1], [o, -1]].forEach(function (p) { var r = p[0]; if (r && !r.deleted && r.cohortId) over[r.cohortId] = (over[r.cohortId] || 0) - p[1] * num(r.count); });
        if (o.reason === 'Frozen' || (was && was.reason === 'Frozen')) chicksOrStock = true;
      }
      if (e === 'cohorts' && was && num(o.initialCount) < num(was.initialCount)) over[o.id] = over[o.id] || 0;
      if (e === 'frozen_uses') chicksOrStock = true;
      if (!was && (e === 'cohorts' || (e === 'removals' && o.trayId))) moved[o.trayId] = 1;
      if (e === 'trays' && was && (num(was.adultMales) !== num(o.adultMales) || num(was.adultFemales) !== num(o.adultFemales))) moved[o.id] = 1;
    });
    Object.keys(over).forEach(function (id) { // never more out than in
      var c = get('cohorts', id), b = V.cohorts.m[id]; if (!c) return;
      var out = V.out[id] || 0, had = b ? Math.max(0, out - num(b.initialCount)) : 0, now = Math.max(0, out + over[id] - num(c.initialCount));
      if (now > had) { var last = V.removals.list.filter(function (r) { return r.cohortId === id && !r.deleted; }).sort(function (p, q) { return q.updatedAt - p.updatedAt; })[0] || {}; no('stock', (Math.max(0, num(b ? b.initialCount : 0) - out) ? 'Only ' + Math.max(0, num(b ? b.initialCount : 0) - out) : 'None') + ' of these pups are left in ' + tname(c.trayId) + ' in the Sheet', { e: 'cohorts', id: id, trayId: c.trayId, have: Math.max(0, num(b ? b.initialCount : 0) - out), want: over[id], by: last.by || '', what: last.reason || '', n: last.count || 0 }); }
    });
    if (chicksOrStock) {
      var first = (V.species.list.filter(function (s) { return !s.deleted; })[0] || {}).id, key = function (r, use) { return Core.isChick(r) ? 'chick' : (r.speciesId || (use ? first : '') || '') + '|' + r.stage; };
      var tally = function (o, sign, use) { if (o && !o.deleted && (use || o.reason === 'Frozen')) { var k = key(o, use); fz[k] = (fz[k] || 0) + sign * num(o.count); } };
      Object.keys(T).forEach(function (k) { var t = T[k]; if (t.e === 'removals') { tally(t.old, -1); tally(t.o, 1); } if (t.e === 'frozen_uses') { tally(t.old, 1, 1); tally(t.o, -1, 1); } });
      Object.keys(fz).forEach(function (k) {
        if (fz[k] >= 0) return; var have = 0;
        V.removals.list.forEach(function (r) { if (!r.deleted && r.reason === 'Frozen' && key(r) === k) have += num(r.count); }); V.frozen_uses.list.forEach(function (u) { if (!u.deleted && key(u, 1) === k) have -= num(u.count); });
        if (have + fz[k] < 0) no('stock', 'The freezer now has only ' + Math.max(0, have) + ' of these in the Sheet', { f: 'freezer', have: Math.max(0, have), want: -fz[k] });
      });
    }
    if (!op.see && !sure.counted) Object.keys(moved).forEach(function (id) {
      var t = V.trays.m[id]; if (sure['counted:' + id]) return; if (t && Number(t.countedAt) > at) no('counted', t.name + ' was counted after this happened, before this entry arrived', { trayId: id, at: Number(t.countedAt) });
    });
    if (!sure.twin) Object.keys(T).forEach(function (key) {
      var t = T[key], o = t.o; if (t.e !== 'cohorts' || t.old || Core.kind(o) !== 'birth') return; var d = Core.dn(o.birthDate);
      each('cohorts', function (c, own) { if (!own && c.trayId === o.trayId && Core.kind(c) === 'birth' && Math.abs(Core.dn(c.birthDate) - d) <= 1) no('twin', num(c.initialCount) + ' pups born ' + Core.nice(c.birthDate) + ' are already saved in ' + tname(o.trayId), { id: c.id, trayId: o.trayId, n: num(c.initialCount), date: c.birthDate, by: c.by || '' }); });
    });
    return { T: T };
  } catch (x) { if (x && x.no) return x; throw x; }
}

// ── The log must explain the Sheet ────────────────────────────────────────────
// Rebuilds every record from the Log and compares. Changes that did not come through the app (typing in a
// tab, pasted cells, deleted rows) are found here, logged, and passed on to the phones.
function _writeBaseline() {
  if (_prop('BASELINE')) return 0;
  var V = _open(), rows = [], stamp = _newStamp(), t = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');
  ENTITIES.forEach(function (e) { V[e].list.forEach(function (o) { rows.push([t, '', 'Starting point', '', 'saved', SHEET_NAMES[e], JSON.stringify(_all(e, o)), '', 'Setup', '', o.id, 'baseline', stamp]); }); });
  _commit(V, {}, rows, stamp, 'Setup'); _setProps({ BASELINE: rows.length, STAMP: Math.max(stamp, Number(_prop('STAMP')) || 0) });
  return rows.length;
}
function _all(e, o) { var c = {}; SCHEMAS[e].concat(MORE[e]).forEach(function (f) { if (['id', 'updatedAt', 'syncedAt', 'via'].indexOf(f) < 0 && o[f] != null && o[f] !== '') c[f] = [null, o[f]]; }); return c; }
function _replay() {
  var sh = _logSheet(), n = sh.getLastRow(), R = {}, tab = {}; ENTITIES.forEach(function (e) { R[e] = {}; tab[SHEET_NAMES[e]] = e; });
  if (n > 1) sh.getRange(2, 1, n - 1, LOG_HEAD.length).getValues().forEach(function (r) { var e = tab[r[5]]; if (r[4] !== 'saved' || !e) return; var o = R[e][r[10]] = R[e][r[10]] || { id: String(r[10]) }, ch = JSON.parse(r[6]); for (var f in ch) o[f] = ch[f][1]; });
  return R;
}
var BLANK_IS_0 = { initialCount: 1, count: 1, sortOrder: 1, lifespan: 1, gestation: 1, gravidFemales: 1, lactatingFemales: 1 };
function checkLog(quiet, person) {
  if (!_prop('BASELINE')) { if (quiet !== true) _say('Run setup first.'); return null; }
  var r = _locked(60000, function () {
    _begin(); _recover(); _checkRollback();
    var V = _open(), R = _replay(), dirty = {}, rows = [], stamp = _newStamp(), t = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss'), found = [];
    ENTITIES.forEach(function (e) {
      var fs = SCHEMAS[e].concat(MORE[e]).filter(function (f) { return ['id', 'updatedAt', 'syncedAt', 'via'].indexOf(f) < 0; }), add = function (o, ch, old, how) {
        rows.push([t, person || 'Someone in the Sheet', how, (V.trays.m[o.trayId] || {}).name || (e === 'trays' ? o.name : ''), 'saved', SHEET_NAMES[e], JSON.stringify(ch), '', 'Google Sheet', '', o.id, 'sheet-' + stamp, stamp]); _keep(V, dirty, e, o, Object.keys(ch), old); found.push(SHEET_NAMES[e] + ' ' + (o.name || o.id) + ': ' + how.toLowerCase()); };
      V[e].list.slice().forEach(function (o) {
        var was = R[e][o.id]; if (!was) return add(o, _all(e, o), o, 'Row added in the Sheet');
        var ch = {}; fs.forEach(function (f) { if (BLANK_IS_0[f] && !Core.num(was[f]) && !Core.num(o[f])) return; if (!Core.same(was[f], o[f])) ch[f] = [was[f] === undefined ? null : was[f], o[f] === undefined ? null : o[f]]; });
        if (Object.keys(ch).length) add(o, ch, o, 'Changed in the Sheet');
      });
      Object.keys(R[e]).forEach(function (id) { if (V[e].m[id]) return; var o = R[e][id]; if (o.deleted) return; o.deleted = true; o.delReason = 'Row was deleted in the Sheet'; var ch = _all(e, o); ch.deleted = [false, true]; add(o, ch, null, 'Row deleted in the Sheet'); });
    });
    if (rows.length) _commit(V, dirty, rows, stamp, 'Google Sheet');
    _setProps({ LOG_CHECK: Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd') + (rows.length ? ': ' + rows.length + ' changes made in the Sheet' : ': matches') });
    return found;
  });
  if (r && r.length && !person) _alertAdmins('Changes were made directly in the Google Sheet, not in the app. They were kept, written to the Log and sent to the phones:\n\n' + r.slice(0, 40).join('\n') + (r.length > 40 ? '\n…and ' + (r.length - 40) + ' more' : ''));
  if (quiet !== true) _say(!r ? 'The Sheet is busy. Try again in a minute.' : r.length ? r.length + ' changes made directly in the Sheet were found and logged.' : 'The Sheet matches its Log exactly.');
  return r;
}
function onHandEdit(e) { // trigger: someone typed in a tab
  try { if (!e || !e.range || Object.keys(SHEET_NAMES).every(function (k) { return SHEET_NAMES[k] !== e.range.getSheet().getName(); })) return; checkLog(true, (e.user && e.user.getEmail && e.user.getEmail()) || 'Someone in the Sheet'); } catch (x) { Logger.log('onHandEdit: ' + x); }
}

// ── Summary tabs: refreshed in the background, so nobody waits for them ───────
function refreshSummaries() { // trigger: every 10 minutes
  _begin(); _locked(5000, function () { _recover(); _checkRollback(); }); _watchBackups();
  if (_prop('STALE') === '1') refreshNow();
}
function refreshNow() {
  _setProps({ STALE: '0' });
  var ok = _locked(20000, function () { _begin(); updateTrayStageStats(); updateShelfStats(); ENTITIES.forEach(readAll); return true; });
  if (!ok) return _setProps({ STALE: '1' });
  _updateFrozenSummary(); _updateShelfTabs(); _updateBirthHistory(); _updateIntakeHistory(); _updateDeathHistory();
}
function _updateShelfTabs() { // one tab per shelf
  try {
    var x = Core.build(_allData()), day = Core.dn(new Date()), order = Core.stageOrder(x), last = {}; x.species.forEach(function (s) { last[x.sp[s.id].last] = 1; });
    var young = order.filter(function (s) { return !last[s]; }), head = ['TRAY', 'SPECIES', '♂ MALES', '♀ FEMALES', 'GRAVID ♀', 'LACTATING ♀'].concat(young.map(function (s) { return s.toUpperCase(); }), ['TO SORT', 'TOTAL']);
    x.shelfList.forEach(function (s) {
      var name = 'Shelf ' + s.name, sh = _book().getSheetByName(name) || _book().insertSheet(name);
      var rows = x.trayList.filter(function (t) { return t.shelfId === s.id; }).sort(function (a, b) { return String(a.name).localeCompare(String(b.name), undefined, { numeric: true }); }).map(function (t) {
        var c = Core.trayCensus(x, t, day); return [_cell(t.name), (x.sp[t.speciesId] || {}).name || '', c.males, c.females, Core.num(t.gravidFemales), Core.num(t.lactatingFemales)].concat(young.map(function (q) { return c.stages[q] || 0; }), [c.unsorted, c.onRecord]);
      });
      _table(sh, head, rows);
    });
  } catch (err) { Logger.log('_updateShelfTabs (non-fatal): ' + err); }
}
function _table(sh, head, rows) {
  sh.clearContents(); var all = [head].concat(rows), more = all.length - sh.getMaxRows(); if (more > 0) sh.insertRowsAfter(sh.getMaxRows(), more + 50);
  sh.getRange(1, 1, all.length, head.length).setValues(all);
  sh.getRange(1, 1, 1, head.length).setFontWeight('bold').setBackground('#1a1a2e').setFontColor('#ffffff').setFontSize(10); sh.setFrozenRows(1);
}

// ── Date parsing helper ───────────────────────────────────────────────────────
// Fix C7: handles both yyyymmdd (compact) and yyyy-mm-dd (ISO) formats.
// new Date('20261201') returns Invalid Date; new Date('2026-12-01') is correct.
function _parseDate(s) {
  s = String(s || '').trim();
  if (/^\d{8}$/.test(s)) s = s.slice(0,4) + '-' + s.slice(4,6) + '-' + s.slice(6,8);
  return new Date(s);
}

// ── Nightly backup: every record including deleted ones, the whole Log, and a fingerprint ──
function _pack() { // call while locked
  var V = _open(), sh = _logSheet(), n = sh.getLastRow(), D = { format: 3, exportedAt: new Date().toISOString(), serverVersion: SERVER_VERSION, stamp: Number(_prop('STAMP')) || 0, gen: Number(_prop('GEN')) || 1 };
  ENTITIES.forEach(function (e) { D[e] = V[e].list.map(_plain); });
  D.log = n ? sh.getRange(1, 1, n, LOG_HEAD.length).getValues() : [];
  return D;
}
function _totals(D, day) {
  var live = {}; ENTITIES.forEach(function (e) { live[e] = (D[e] || []).filter(function (r) { return !r.deleted; }); });
  var x = Core.build(live), c = Core.census(x, day), f = Core.freezer(x, 0, 99999), o = { adults: c.adults, young: c.young, toSort: c.unsorted, freezer: f.total, chicks: f.chicks, records: {} };
  ENTITIES.forEach(function (e) { o.records[e] = (D[e] || []).length; });
  return o;
}
function _sha(s) { return _hex(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8)); }
function _putFile(folder, name, text) { var f = folder.getFilesByName(name); if (f.hasNext()) f.next().setContent(text); else folder.createFile(name, text, 'application/json'); }

function dailyBackup(once) { // trigger: every night
  try {
    var day = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd'); if (once === true && _prop('LAST_BACKUP_DAY') === day) return true;
    var D = _locked(60000, function () { _begin(); _recover(); return _pack(); }); if (!D) throw new Error('the Sheet was busy');
    var folder = _getBackupFolder(), text = JSON.stringify(D), name = 'nesttrak-daily-' + day + '.json', check = { file: name, log: JSON.parse(_prop('LOG_SEAL') || 'null'), sha256: _sha(text), takenAt: D.exportedAt, totals: _totals(D, Core.dn(day)) };
    _putFile(folder, name, text); _putFile(folder, name.replace('.json', '.check.json'), JSON.stringify(check, null, 2));
    var back = folder.getFilesByName(name).next().getBlob().getDataAsString('UTF-8'); if (_sha(back) !== check.sha256) throw new Error('the saved file does not match what was sent');
    var cutoff = Date.now() - 35 * 864e5, all = folder.getFiles(); // monthly and yearly copies are never removed
    while (all.hasNext()) { var f = all.next(); if (/^nesttrak-daily-/.test(f.getName()) && f.getName().indexOf(day) < 0 && f.getDateCreated().getTime() < cutoff) f.setTrashed(true); }
    _setProps({ LAST_BACKUP_DAY: day, LAST_BACKUP_AT: Date.now() });
    return true;
  } catch (err) { _alertAdmins('The nightly backup FAILED: ' + err); return false; }
}
// The Log only ever grows. Each night its lines are fingerprinted; if older lines differ the next night, someone edited it.
function _sealLog() {
  var r = _locked(60000, function () {
    var sh = _logSheet(), n = sh.getLastRow(), was = JSON.parse(_prop('LOG_SEAL') || '{}'), rows = n ? sh.getRange(1, 1, n, LOG_HEAD.length).getValues() : [], print = function (k) { return _sha(JSON.stringify(rows.slice(0, k))); };
    var ok = !was.rows || (n >= was.rows && print(was.rows) === was.sha256); _setProps({ LOG_SEAL: JSON.stringify({ rows: n, sha256: print(n), date: new Date().toISOString() }) }); return { ok: ok, since: was.date };
  });
  if (r && !r.ok) _alertAdmins('Older lines of the Log were changed or removed after ' + r.since + '. The Log should never be edited. Compare it with the Log in the last monthly copy.');
  return r;
}
function nightly() { [_sealLog, function () { checkLog(true); }, dailyBackup, refreshNow].forEach(function (f) { try { f(); } catch (e) { _alertAdmins('A nightly task failed: ' + e); } }); }
function _watchBackups() { // warns once a day if there has been no good backup for 48 hours
  var at = Number(_prop('LAST_BACKUP_AT')) || 0, day = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  if (!at || Date.now() - at < 48 * 36e5 || _prop('WARNED') === day) return;
  _setProps({ WARNED: day }); _alertAdmins('There has been no good backup since ' + _prop('LAST_BACKUP_DAY') + '. Open the Sheet and use NestTrak menu › Back up now.');
}

// ── Restore ───────────────────────────────────────────────────────────────────
function _loadBackup(ref) {
  var id = (String(ref).match(/[-\w]{25,}/) || [])[0], folder = _getBackupFolder(), file; if (/^nesttrak-/.test(ref)) id = null;
  if (id) file = DriveApp.getFileById(id); else { var it = folder.getFilesByName(ref); if (!it.hasNext()) throw new Error('No file called "' + ref + '" is in the backup folder'); file = it.next(); }
  var text = file.getBlob().getDataAsString('UTF-8'), c = folder.getFilesByName(file.getName().replace('.json', '.check.json')), check = null;
  if (c.hasNext()) { check = JSON.parse(c.next().getBlob().getDataAsString('UTF-8')); if (_sha(text) !== check.sha256) throw new Error('This backup file was changed or damaged: its fingerprint does not match'); }
  var D = JSON.parse(text); if (!Array.isArray(D.trays) || !Array.isArray(D.cohorts)) throw new Error('This is not a colony backup');
  return { D: D, name: file.getName(), check: check };
}
function _restorePlan(D, V) { // what would change; nothing is written
  var plan = [];
  ENTITIES.forEach(function (e) {
    if (!Array.isArray(D[e])) return; var seen = {}, fs = SCHEMAS[e].concat(MORE[e]).filter(function (f) { return ['id', 'updatedAt', 'syncedAt', 'via'].indexOf(f) < 0; });
    D[e].forEach(function (b) {
      if (!b || !b.id) return; seen[b.id] = 1; var old = V[e].m[b.id], ch = {}, o = old ? _plain(old) : { id: String(b.id), deleted: false }; if (old) o._row = old._row;
      fs.forEach(function (f) { if (D.format !== 3 && !(f in b)) return; var v = b[f] === undefined ? null : b[f]; if (/Date$|^date$|Since$/.test(f)) v = Core.d10(v) || v; if (!Core.same(o[f], v)) { ch[f] = [o[f] === undefined ? null : o[f], v]; o[f] = v; } });
      if (Object.keys(ch).length || !old) plan.push({ e: e, o: o, old: old, ch: ch, how: old ? 'changed' : 'added' });
    });
    V[e].list.forEach(function (o) { if (seen[o.id] || o.deleted) return; var c = _plain(o); c._row = o._row; c.deleted = true; c.delReason = 'Not in the restored backup'; plan.push({ e: e, o: c, old: o, ch: { deleted: [false, true], delReason: [null, c.delReason] }, how: 'removed' }); });
  });
  return plan;
}
function _restore(B, person) {
  return _locked(60000, function () {
    _begin(); _recover(); var V = _open(), plan = _restorePlan(B.D, V), stamp = _newStamp(), dirty = {}, t = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');
    var rows = plan.map(function (p) { return [t, person, 'Restored from ' + B.name, (V.trays.m[p.o.trayId] || {}).name || '', 'saved', SHEET_NAMES[p.e], JSON.stringify(p.ch), '', 'Google Sheet', '', p.o.id, 'restore-' + stamp, stamp]; });
    plan.forEach(function (p) { _keep(V, dirty, p.e, p.o, Object.keys(p.ch), p.old); });
    if (rows.length) _commit(V, dirty, rows, stamp, 'Restore');
    _setProps({ GEN: (Number(_prop('GEN')) || 1) + 1 }); _begin(); // every phone now reloads before it may send
    var day = Core.dn(new Date()), now = _open(), N = {}; ENTITIES.forEach(function (e) { N[e] = now[e].list; });
    var a = _totals(N, day), b = _totals(B.D, day); delete a.records; delete b.records;
    return { changes: plan.length, same: JSON.stringify(a) === JSON.stringify(b), totals: a, wanted: b };
  });
}
function restoreBackup() {
  try {
    var ref = _ask('Restore a backup, step 1 of 2.\n\nPaste the link or the full name of the file, for example nesttrak-daily-2026-12-25.json'); if (!ref) return;
    var B = _loadBackup(ref); _begin(); var plan = _restorePlan(B.D, _open()), n = { changed: 0, added: 0, removed: 0 }, T = _totals(B.D, Core.dn(new Date())); plan.forEach(function (p) { n[p.how]++; });
    if (!plan.length) return _say('The Sheet already matches this backup.');
    var y = _ask('Restore a backup, step 2 of 2.\n\n' + B.name + (B.check ? ' (fingerprint checked)' : ' (older file, no fingerprint)') + '\n\n' + n.changed + ' records go back to older values\n' + n.added + ' records come back\n' + n.removed + ' newer records will be marked as deleted\n\nAfterwards: ' + T.adults + ' adults, ' + T.young + ' young, ' + T.toSort + ' to sort, ' + T.freezer + ' in the freezer.\n\nA safety copy is made first. All phones will reload. Type RESTORE to go ahead.');
    if (y !== 'RESTORE') return _say('Nothing was changed.');
    var s = monthlyBackup(true); if (!s.ok) return _say('Nothing was changed: the safety copy failed (' + s.error + ').');
    var r = _restore(B, 'Sheet menu'); if (!r) return _say('The Sheet is busy. Nothing was changed; try again in a minute.');
    refreshNow(); _say(r.same ? 'Restored. The totals match the backup.' : 'Restored, but the totals do NOT match the backup. Please check before going on.');
  } catch (e) { _say('Not restored: ' + (e.message || e)); }
}
// Rebuilds the newest backup in a blank spreadsheet and compares it, record by record.
function restoreTest() { // trigger: every three months
  var tmp = null, msg, ok = false, name = '';
  try {
    name = 'nesttrak-daily-' + _prop('LAST_BACKUP_DAY') + '.json'; var B = _loadBackup(name), D = B.D, day = Core.dn(new Date());
    tmp = SpreadsheetApp.create('NestTrak restore test (safe to delete)'); _SS = tmp; _begin();
    var V = _open(), dirty = {}; ENTITIES.forEach(function (e) { D[e].forEach(function (r) { var o = _plain(r); _keep(V, dirty, e, o, Object.keys(o), null); }); });
    _save(V, dirty, 1, 'Restore test'); SpreadsheetApp.flush(); _begin();
    var W = _open(), bad = 0, N = {}; ENTITIES.forEach(function (e) { N[e] = W[e].list; if (N[e].length !== D[e].length) bad++; D[e].forEach(function (r) { var o = W[e].m[r.id]; SCHEMAS[e].concat(MORE[e]).forEach(function (f) { if (['updatedAt', 'syncedAt', 'via'].indexOf(f) < 0 && (!o || !Core.same(o[f], r[f]))) bad++; }); }); });
    ok = !bad && JSON.stringify(_totals(N, day)) === JSON.stringify(_totals(D, day));
    msg = ok ? 'passed' : 'FAILED: ' + bad + ' differences';
  } catch (e) { msg = 'FAILED: ' + (e.message || e); }
  _SS = null; _begin(); if (tmp) try { DriveApp.getFileById(tmp.getId()).setTrashed(true); } catch (x) {}
  _logBackup('Restore test', '', { tabs: {}, isDemand: false, note: name + ' ' + msg }, ok); _setProps({ RESTORE_TEST: Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd') + ': ' + msg });
  if (!ok) _alertAdmins('The backup restore test ' + msg + ' (' + name + '). Until this is solved, do not rely on the backups.');
  _say('Restore test ' + msg + '.'); return ok;
}

// ── Monthly full-Sheet backup (B1) ───────────────────────────────────────────
// Copies the entire spreadsheet (all tabs, formatting, formulas) into the
// designated Drive folder plus a JSON data export and a row-count manifest.
// Called by a time-driven trigger on the 1st of each month at 02:00.
// Also callable on-demand from the "NestTrak → Back up now" menu item.
//
// Set BACKUP_FOLDER_ID in Script Properties to the target Drive folder ID.
// The ID comes from the folder URL: drive.google.com/drive/folders/<ID>
function monthlyBackup(isDemand) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(60000); // never run mid-sync
  } catch(e) {
    Logger.log('Monthly backup skipped: could not acquire lock — ' + e);
    return { ok: false, error: 'lock_timeout' };
  }
  try {
    var props  = PropertiesService.getScriptProperties();
    var tz     = Session.getScriptTimeZone();
    var folder = _getBackupFolder();
    if (!folder) {
      _alertAdmins('NestTrak backup FAILED: BACKUP_FOLDER_ID not set in Script Properties.');
      return { ok: false, error: 'no_folder' };
    }

    var ss    = SpreadsheetApp.getActive();
    SpreadsheetApp.flush(); // pending writes must be in the file before it is copied
    var stamp = Utilities.formatDate(new Date(), tz, 'yyyy-MM');
    var copyName = 'NestTrak Backup ' + stamp;

    // ── Build manifest (row counts per sheet) ────────────────────────────
    var manifest = { takenAt: new Date().toISOString(), stamp: stamp, isDemand: isDemand === true, tabs: {} };
    ss.getSheets().forEach(function(sh) {
      manifest.tabs[sh.getName()] = sh.getLastRow();
    });

    // ── Copy the whole spreadsheet ───────────────────────────────────────
    // Avoid overwriting an existing copy (append timestamp suffix instead).
    var safeName = copyName;
    var nameCheck = folder.getFilesByName(copyName);
    if (nameCheck.hasNext()) {
      safeName = copyName + ' (' + Utilities.formatDate(new Date(), tz, 'HH-mm-ss') + ')';
    }
    var copyFile = DriveApp.getFileById(ss.getId()).makeCopy(safeName, folder);

    // ── Verify: open copy and compare row counts ─────────────────────────
    var copyOk = true;
    try {
      var copySS = SpreadsheetApp.openById(copyFile.getId());
      Object.keys(manifest.tabs).forEach(function(shName) {
        var cs = copySS.getSheetByName(shName);
        if (!cs || cs.getLastRow() !== manifest.tabs[shName]) copyOk = false;
      });
    } catch(ve) {
      copyOk = false;
      Logger.log('Monthly backup verification error: ' + ve);
    }

    // ── JSON data export ─────────────────────────────────────────────────
    _begin(); _recover(); var exportData = _pack();
    var jsonName = 'NestTrak Data ' + stamp + '.json';
    var existingJson = folder.getFilesByName(jsonName);
    if (existingJson.hasNext()) {
      existingJson.next().setContent(JSON.stringify(exportData));
    } else {
      folder.createFile(jsonName, JSON.stringify(exportData), 'application/json');
    }

    // ── Manifest file ─────────────────────────────────────────────────────
    manifest.sheetFileId = copyFile.getId();
    manifest.verified    = copyOk;
    var mfName = 'NestTrak Manifest ' + stamp + '.json';
    var existingMf = folder.getFilesByName(mfName);
    if (existingMf.hasNext()) {
      existingMf.next().setContent(JSON.stringify(manifest, null, 2));
    } else {
      folder.createFile(mfName, JSON.stringify(manifest, null, 2), 'application/json');
    }

    // ── Log to Backups tab ───────────────────────────────────────────────
    _logBackup(stamp, copyFile.getId(), manifest, copyOk);

    if (!copyOk) {
      _alertAdmins('NestTrak monthly backup ' + stamp + ' VERIFICATION FAILED — please check the Drive folder and restore from JSON if needed.');
    }

    Logger.log('Monthly backup ' + stamp + (copyOk ? ' ✓ verified' : ' ✗ FAILED verification'));
    if (copyOk) {
      PropertiesService.getScriptProperties().setProperty('LAST_MONTHLY_BACKUP_STAMP', stamp);
    }
    return { ok: copyOk, stamp: stamp, fileId: copyFile.getId(), error: copyOk ? '' : 'the copy did not match' };
  } catch (err) {
    _alertAdmins('NestTrak monthly backup ERROR: ' + String(err));
    Logger.log('Monthly backup failed: ' + err);
    return { ok: false, error: String(err) };
  } finally {
    lock.releaseLock();
  }
}

// ── Backup Drive folder ──────────────────────────────────────────────────────
// Uses BACKUP_FOLDER_ID when set. If that ID is set but cannot be opened this THROWS, so the
// failure is reported - it must never quietly redirect backups to some other folder.
function _getBackupFolder() {
  var folderId = (PropertiesService.getScriptProperties().getProperty('BACKUP_FOLDER_ID') || '').trim();
  if (folderId) return DriveApp.getFolderById(folderId);
  var folders = DriveApp.getFoldersByName('RAT-TRACK Backups');
  return folders.hasNext() ? folders.next() : DriveApp.createFolder('RAT-TRACK Backups');
}

// ── Log a backup run to the Backups sheet tab ────────────────────────────────
function _logBackup(stamp, fileId, manifest, verified) {
  try {
    var ss      = SpreadsheetApp.getActive();
    var tabName = 'Backups';
    var sh      = ss.getSheetByName(tabName);
    if (!sh) {
      sh = ss.insertSheet(tabName);
      sh.getRange(1, 1, 1, 6).setValues([['DATE', 'STAMP', 'FILE ID', 'TABS', 'VERIFIED', 'NOTES']]);
      sh.getRange(1, 1, 1, 6).setFontWeight('bold').setBackground('#1a1a2e').setFontColor('#fff');
      sh.setFrozenRows(1);
    }
    var tabCount = Object.keys(manifest.tabs || {}).length;
    sh.appendRow([
      new Date().toISOString(),
      stamp,
      fileId || '',
      tabCount,
      verified ? '✓' : '✗ FAILED',
      manifest.note || (manifest.isDemand ? 'On-demand' : 'Scheduled')
    ]);
  } catch(e) {
    Logger.log('_logBackup failed (non-fatal): ' + e);
  }
}

// ── Alert admins on backup failure ───────────────────────────────────────────
function _alertAdmins(message) {
  try {
    var props = PropertiesService.getScriptProperties();
    var admins = (props.getProperty('ADMIN_EMAILS') || '').split(',').map(function(e) { return e.trim(); }).filter(Boolean);
    if (!admins.length) admins = [Session.getEffectiveUser().getEmail()];
    admins.forEach(function(addr) {
      if (!addr) return;
      MailApp.sendEmail(addr, 'NestTrak Backup Alert', message);
    });
  } catch(e) {
    Logger.log('_alertAdmins failed (non-fatal): ' + e);
  }
}

// ── On-demand backup from the Sheet menu ─────────────────────────────────────
function backupNow() {
  var result = monthlyBackup(true);
  var msg = (result && result.ok)
    ? 'Backup complete - verified copy saved to Drive.'
    : 'Backup FAILED: ' + ((result && result.error) || 'the copy did not match the original') + '. See Executions for details.';
  Logger.log(msg);
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) {} // no UI when run from the editor
}

// ── Birth History sheet ───────────────────────────────────────────────────────
// Creates / refreshes a "Birth History" sheet tab.
// Columns: DATE | TRAY | SPECIES | COUNT | NOTES
// Sorted by date descending (newest first).
function _updateBirthHistory() {
  try {
    var ss = _book();
    var tabName = 'Birth History';
    var sh = ss.getSheetByName(tabName);
    if (!sh) sh = ss.insertSheet(tabName);

    var ctx = buildNameMaps();
    var allCohorts = _readSheet('cohorts'); // live only
    // Exclude externally sourced intakes — they have their own sheet
    var cohorts = allCohorts.filter(function(c) {
      return Core.kind(c) === 'birth';
    });

    // Sort by birthDate descending
    cohorts.sort(function(a, b) {
      var da = a.birthDate ? _parseDate(a.birthDate).getTime() : 0;
      var db = b.birthDate ? _parseDate(b.birthDate).getTime() : 0;
      return db - da;
    });

    var headers = ['DATE', 'TRAY', 'SPECIES', 'COUNT', 'NOTES'];
    var rows = cohorts.map(function(c) {
      var dateStr = '';
      try {
        if (c.birthDate) {
          var d = _parseDate(c.birthDate);
          dateStr = Utilities.formatDate(d, Session.getScriptTimeZone(), 'yyyy-MM-dd');
        }
      } catch(e) { dateStr = String(c.birthDate || ''); }
      return [
        dateStr,
        ctx.trayName(c.trayId),
        ctx.speciesName(c.speciesId),
        Number(c.initialCount) || 0,
        c.notes || ''
      ];
    });

    sh.clearContents();
    var allValues = [headers].concat(rows);
    sh.getRange(1, 1, allValues.length, headers.length).setValues(allValues);
    sh.getRange(1, 1, 1, headers.length)
      .setFontWeight('bold').setBackground('#1a1a2e').setFontColor('#ffffff').setFontSize(10);
    sh.setFrozenRows(1);
    try { sh.autoResizeColumns(1, headers.length); } catch(e) {}
  } catch (err) {
    Logger.log('_updateBirthHistory failed (non-fatal): ' + err);
  }
}

// ── Death History sheet ───────────────────────────────────────────────────────
// Creates / refreshes a "Death History" sheet tab.
// Shows only removals with reason = "Dead" / "dead" / "Death".
// Columns: DATE | TRAY | SPECIES | STAGE | COUNT | ♂ | ♀ | CAUSE
// Sorted by date descending (newest first).
function _updateDeathHistory() {
  try {
    var ss = _book();
    var tabName = 'Death History';
    var sh = ss.getSheetByName(tabName);
    if (!sh) sh = ss.insertSheet(tabName);

    var ctx = buildNameMaps();
    var removals = _readSheet('removals'); // live only

    // Filter to deaths only
    var deaths = removals.filter(function(r) {
      return String(r.reason || '').toLowerCase() === 'dead' ||
             String(r.reason || '').toLowerCase() === 'death';
    });

    // Sort by date descending
    deaths.sort(function(a, b) {
      var da = a.date ? _parseDate(a.date).getTime() : 0;
      var db = b.date ? _parseDate(b.date).getTime() : 0;
      return db - da;
    });

    var headers = ['DATE', 'TRAY', 'SPECIES', 'STAGE', 'COUNT', '♂', '♀', 'CAUSE'];
    var rows = deaths.map(function(r) {
      var dateStr = '';
      try {
        if (r.date) {
          var d = _parseDate(r.date);
          dateStr = Utilities.formatDate(d, Session.getScriptTimeZone(), 'yyyy-MM-dd');
        }
      } catch(e) { dateStr = String(r.date || ''); }
      var males   = (r.males   !== '' && r.males   != null) ? Number(r.males)   : '';
      var females = (r.females !== '' && r.females != null) ? Number(r.females) : '';
      return [
        dateStr,
        ctx.trayName(r.trayId),
        ctx.speciesName(r.speciesId),
        r.stage || '',
        Number(r.count) || 0,
        males,
        females,
        r.cause || ''
      ];
    });

    sh.clearContents();
    var allValues = [headers].concat(rows);
    sh.getRange(1, 1, allValues.length, headers.length).setValues(allValues);
    sh.getRange(1, 1, 1, headers.length)
      .setFontWeight('bold').setBackground('#1a1a2e').setFontColor('#ffffff').setFontSize(10);
    sh.setFrozenRows(1);
    try { sh.autoResizeColumns(1, headers.length); } catch(e) {}
  } catch (err) {
    Logger.log('_updateDeathHistory failed (non-fatal): ' + err);
  }
}

// ── Frozen Stock summary sheet ────────────────────────────────────────────────
// Overwrites a "Frozen" sheet with current stock per species × stage.
// Stock = sum of Frozen removals − sum of frozen_uses, both per speciesId + stage.
// Columns: SPECIES | STAGE | IN FREEZER
function _updateFrozenSummary() {
  try {
    var ss = _book();
    var tabName = 'Frozen';
    var sh = ss.getSheetByName(tabName);
    if (!sh) sh = ss.insertSheet(tabName);

    var ctx = buildNameMaps();

    var all = _allData(), x = Core.build(all), fz = Core.freezer(x, 0, 99999), order = Core.stageOrder(x);
    var rows = Object.keys(fz.stock).filter(function (k) { return fz.stock[k]; }).map(function (k) { var p = k.split('|'); return { spId: p[0], stage: p[1], cnt: fz.stock[k] }; });
    if (fz.chicks) rows.push({ spId: '', stage: 'Chick', cnt: fz.chicks });
    rows.sort(function (a, b) { return a.spId < b.spId ? -1 : a.spId > b.spId ? 1 : order.indexOf(a.stage) - order.indexOf(b.stage); });

    var headers = ['SPECIES', 'STAGE', 'IN FREEZER'];
    var data = rows.map(function(r) {
      // Chick intake records have no speciesId — label them clearly
      var isChick = (!r.spId && r.stage === 'Chick');
      var speciesLabel = isChick ? 'Chick' : (ctx.speciesName(r.spId) || r.spId || '—');
      var stageLabel   = isChick ? 'Intake only' : r.stage;
      return [speciesLabel, stageLabel, r.cnt];
    });

    sh.clearContents();
    var allValues = [headers].concat(data.length ? data : [['—', '—', 0]]);
    sh.getRange(1, 1, allValues.length, 3).setValues(allValues);
    sh.getRange(1, 1, 1, 3)
      .setFontWeight('bold').setBackground('#1a1a2e').setFontColor('#ffffff').setFontSize(10);
    sh.setFrozenRows(1);
    try { sh.autoResizeColumns(1, 3); } catch(e) {}
  } catch (err) {
    Logger.log('_updateFrozenSummary failed (non-fatal): ' + err);
  }
}

// ── Intake History sheet ──────────────────────────────────────────────────────
// Creates / refreshes an "Intake History" sheet tab.
// Shows only cohort records that were externally sourced (notes starts with "Intake · ").
// Columns: DATE RECEIVED | TRAY | SPECIES | STAGE | COUNT | SOURCE
// Sorted by date descending (newest first).
function _updateIntakeHistory() {
  try {
    var ss = _book();
    var tabName = 'Intake History';
    var sh = ss.getSheetByName(tabName);
    if (!sh) sh = ss.insertSheet(tabName);

    var ctx = buildNameMaps();
    var allCohorts = _readSheet('cohorts');
    var intakes = allCohorts.filter(function(c) {
      return Core.kind(c) === 'intake';
    });

    intakes.sort(function(a, b) {
      var da = a.birthDate ? _parseDate(a.birthDate).getTime() : 0;
      var db = b.birthDate ? _parseDate(b.birthDate).getTime() : 0;
      return db - da;
    });

    var headers = ['DATE RECEIVED', 'TRAY', 'SPECIES', 'STAGE', 'COUNT', 'SOURCE'];
    var rows = intakes.map(function(c) {
      var notesStr = String(c.notes || '');
      var stagePart = '', intakeDateStr = '', sourcePart = '';

      // New format: 'Intake · stage · yyyy-mm-dd — source'
      var newFmt = notesStr.match(/^Intake · ([^ ·]+(?:\s[^ ·]+)*) · (\d{4}-\d{2}-\d{2})(?:\s*—\s*(.*))?$/);
      if (newFmt) {
        stagePart     = newFmt[1] || '';
        intakeDateStr = newFmt[2] || '';
        sourcePart    = (newFmt[3] || '').trim();
      } else {
        // Legacy format: 'Intake · stage — source'
        var legacy = notesStr.replace(/^Intake · /, '');
        var dashIdx = legacy.indexOf(' — ');
        stagePart  = dashIdx >= 0 ? legacy.slice(0, dashIdx).trim() : legacy.trim();
        sourcePart = dashIdx >= 0 ? legacy.slice(dashIdx + 3).trim() : '';
        // Fall back to back-calculated birthDate if no stored intakeDate
        try {
          if (c.birthDate) {
            intakeDateStr = Utilities.formatDate(_parseDate(c.birthDate), Session.getScriptTimeZone(), 'yyyy-MM-dd');
          }
        } catch(e) { intakeDateStr = String(c.birthDate || ''); }
      }

      return [
        intakeDateStr,
        ctx.trayName(c.trayId),
        ctx.speciesName(c.speciesId),
        stagePart,
        Number(c.initialCount) || 0,
        sourcePart
      ];
    });

    sh.clearContents();
    var allValues = [headers].concat(rows);
    sh.getRange(1, 1, allValues.length, headers.length).setValues(allValues);
    sh.getRange(1, 1, 1, headers.length)
      .setFontWeight('bold').setBackground('#1a1a2e').setFontColor('#ffffff').setFontSize(10);
    sh.setFrozenRows(1);
    try { sh.autoResizeColumns(1, headers.length); } catch(e) {}
  } catch (err) {
    Logger.log('_updateIntakeHistory failed (non-fatal): ' + err);
  }
}

// Read all live (non-deleted) records from a sheet as plain objects
function _readSheet(entity) { // live records, cleaned the same way the app receives them
  return readAll(entity).rows.map(function (r) { return hydrate(entity, r); }).filter(function (r) { return r.id && !r.deleted; });
}

// ── Manual trigger: run from Apps Script editor to force-rebuild Frozen sheet ──
function rebuildFrozenSummary() {
  _updateFrozenSummary();
  try { SpreadsheetApp.getUi().alert('Frozen sheet rebuilt successfully.'); } catch(e) {}
}

// ── Gmail authorisation helper ────────────────────────────────────────────────
// Run ONCE from the Apps Script editor to grant Gmail permission.
// Without this (or an appsscript.json oauthScopes entry), the first
// GmailApp.sendEmail() call from the web app fails with a permission error.
function authoriseGmail() {
  try {
    var aliases = GmailApp.getAliases(); // triggers Gmail OAuth without sending anything
    Logger.log('SUCCESS: Gmail authorised. Aliases: [' + aliases.join(', ') + ']. Re-deploy the web app as a NEW version now.');
  } catch(err) {
    Logger.log('FAILED: ' + err);
  }
}

// ── Sheet helpers ─────────────────────────────────────────────────────────────

function sheetFor(entity) {
  var ss        = _book();
  var sheetName = SHEET_NAMES[entity];
  var sh        = ss.getSheetByName(sheetName);
  if (!sh) {
    var oldSh = ss.getSheetByName(entity);
    if (oldSh) {
      try { oldSh.setName(sheetName); sh = oldSh; } catch(e) {
        if (oldSh.getLastRow() <= 1) ss.deleteSheet(oldSh);
        sh = ss.getSheetByName(sheetName);
        if (!sh) { sh = ss.insertSheet(sheetName); setupSheet(sh, entity); }
      }
    } else {
      sh = ss.insertSheet(sheetName);
      setupSheet(sh, entity);
    }
  }
  return sh;
}

function setupSheet(sh, entity) {
  var cols      = SCHEMAS[entity];
  var extra     = EXTRA[entity] || [];
  var overrides = COL_LABEL_OVERRIDES[entity] || {};
  var headers   = cols.map(function(c) { return overrides[c] || COL_LABELS[c] || c.toUpperCase(); }).concat(extra);
  var total     = headers.length;

  sh.appendRow(headers);
  sh.setFrozenRows(1);

  var hdr = sh.getRange(1, 1, 1, total);
  hdr.setFontWeight('bold').setBackground('#1a1a2e').setFontColor('#ffffff').setFontSize(10);

  (HIDE[entity] || []).forEach(function(col1) {
    if (col1 <= total) sh.hideColumns(col1);
  });
}

function readAll(entity) { // one read per tab, remembered until something is written
  if (_memo[entity]) return _memo[entity];
  var sh = sheetFor(entity), cols = SCHEMAS[entity], n = Math.max(1, sh.getLastRow()), fixed = cols.length + (EXTRA[entity] || []).length;
  var moreCol = _moreCol(sh, entity), all = sh.getRange(1, 1, n, Math.max(sh.getLastColumn(), moreCol, fixed)).getValues(), index = {};
  var rows = all.slice(1).map(function (row, i) {
    var o = {}; cols.forEach(function (c, j) { o[c] = row[j]; });
    o._more = row[moreCol - 1]; o._extra = row.slice(cols.length, fixed);
    if (o.id !== '') { if (index[o.id]) Logger.log('Duplicate ID in ' + entity + ': ' + o.id); index[o.id] = i + 2; }
    return o;
  });
  return (_memo[entity] = { sh: sh, cols: cols, rows: rows, index: index, moreCol: moreCol });
}

function buildNameMaps() {
  var maps = { shelves: {}, species: {}, trays: {} };
  ['shelves', 'species', 'trays'].forEach(function (entity) { // readAll remembers, so each tab is read once per run
    readAll(entity).rows.forEach(function (row) {
      var id = String(row.id || ''), nm = String(row.name || ''); if (!id) return;
      maps[entity][id] = entity === 'species' ? nm.replace(/[^A-Za-z]/g, '').substring(0, 3).toUpperCase() || nm : nm;
    });
  });

  var speciesKeys = Object.keys(maps.species);
  var singleSpeciesCode = speciesKeys.length === 1 ? maps.species[speciesKeys[0]] : null;

  return {
    shelfName:   function(id) { return maps.shelves[String(id || '')] || ''; },
    speciesName: function(id) { return maps.species[String(id || '')] || singleSpeciesCode || ''; },
    trayName:    function(id) { return maps.trays[String(id || '')] || ''; }
  };
}

// "Pinky 0d · Fuzzy 5d · Hopper 10d · Adult 21d"
function formatStages(stages) {
  var arr;
  if (Array.isArray(stages)) { arr = stages; }
  else { try { arr = JSON.parse(stages || '[]'); } catch(e) { arr = []; } }
  if (!arr || !arr.length) return '';
  return arr.map(function(s) {
    return (s.name || '') + ' ' + (Number(s.startDay || s.days || 0)) + 'd';
  }).join(' · ');
}

function stageStartDay(stages, stageName) {
  for (var i = 0; i < stages.length; i++) {
    if ((stages[i].name || '').toLowerCase() === stageName.toLowerCase()) {
      return Number(stages[i].startDay || stages[i].days || 0);
    }
  }
  return null;
}

function hydrate(entity, row) {
  var obj = {};
  SCHEMAS[entity].forEach(function(c) {
    var v = row[c];
    if (JSON_FIELDS[c]) {
      try {
        if (typeof v === 'string' && v.indexOf('=') >= 0 && v.charAt(0) === '{') {
          // Legacy Java-toString format: {males=1.0, females=3.0} — convert to JSON object
          var mM = v.match(/males[=:]([0-9.]+)/), fM = v.match(/females[=:]([0-9.]+)/);
          v = (mM && fM) ? { males: parseFloat(mM[1]), females: parseFloat(fM[1]) } : [];
        } else {
          v = JSON.parse(v || (c === 'ratio' ? '{}' : '[]'));
        }
      } catch(e) { v = []; }
    } else if (c === 'deleted') {
      v = (v === true || v === 'true' || v === 'TRUE');
    } else if (['initialCount','count','sortOrder','males','females',
                'updatedAt','syncedAt','lifespan','gestation','gravidFemales','lactatingFemales',
                'adultMales','adultFemales','value','value2'].indexOf(c) >= 0) {
      // Unknown stays unknown: a blank ♂/♀ is not zero.
      if (v === '' || v == null) v = ['males', 'females', 'adultMales', 'adultFemales', 'value', 'value2'].indexOf(c) >= 0 ? null : 0;
      else { v = Number(v); if (isNaN(v)) v = null; }
    } else if (c === 'birthDate' || c === 'date' || c === 'gravidSince') {
      v = Core.d10(v) || v; // local calendar day; cutting a timestamp at 'T' gave the day before
    }
    else if (c !== 'id' && v !== '' && v != null) v = Object.prototype.toString.call(v) === '[object Date]' ? Core.d10(v) : String(v); // a name like 12 is still a name
    obj[c] = v;
  });
  var more = _parseMore(row._more);
  MORE[entity].forEach(function (f) { if (more[f] !== undefined) obj[f] = more[f]; });
  return obj;
}

function json(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ── Computed stats ────────────────────────────────────────────────────────────

function updateTrayStageStats() {
  // Stage columns are found by heading. The ♂/♀ adult columns belong to the keepers and are never written here.
  var d = readAll('trays'), sh = d.sh; if (!d.rows.length) return;
  var x = Core.build(_allData()), day = Core.dn(new Date()), stages = Core.stageOrder(x), last = {};
  x.species.forEach(function (s) { last[x.sp[s.id].last] = 1; });
  var fixed = SCHEMAS.trays.length + EXTRA.trays.length, hdr = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
  var col = function (label) { for (var i = fixed; i < hdr.length; i++) if (hdr[i] === label) return i + 1; hdr.push(label); sh.getRange(1, hdr.length).setValue(label).setFontWeight('bold').setBackground('#1a1a2e').setFontColor('#ffffff'); return hdr.length; };
  var c = d.rows.map(function (t) { return x.trays[t.id] ? Core.trayCensus(x, x.trays[t.id], day) : null; });
  var write = function (label, f) { sh.getRange(2, col(label), c.length, 1).setValues(c.map(function (k) { return [k ? f(k) : '']; })); };
  stages.forEach(function (s) { write(s, function (k) { return (k.stages[s] || 0) + (last[s] ? k.adults : 0); }); });
  write('TO SORT', function (k) { return k.unsorted; }); delete _memo.trays;
}

function updateShelfStats() {
  var shelfData   = readAll('shelves');
  if (!shelfData.rows.length) return;
  var sh          = shelfData.sh;
  var traysColIdx = SCHEMAS.shelves.length + 1; // col 7

  var trayCounts = {};
  readAll('trays').rows.forEach(function(t) {
    if (!t.deleted) trayCounts[t.shelfId] = (trayCounts[t.shelfId] || 0) + 1;
  });

  sh.getRange(2, traysColIdx, shelfData.rows.length, 1).setValues(shelfData.rows.map(function (q) { return [q.deleted ? '' : trayCounts[q.id] || 0]; }));
  delete _memo.shelves;
}

// ── v8: extra fields, security, reports ───────────────────────────────────────
var SERVER_VERSION = 9;

// New fields live together in ONE hidden '_MORE' column, found by its header. Nothing that is
// already in the Sheet moves. To add a field: list it here. Never add it to SCHEMAS.
var MORE = {
  species: ['via'], shelves: ['via'],
  trays: ['lastChecked', 'countedAt', 'by', 'enteredAt', 'delReason', 'via'],
  cohorts: ['type', 'entryDate', 'entryStage', 'source', 'dam', 'damsInTray', 'weanedOn', 'weanedCount', 'transferId', 'reviewed', 'distinct', 'by', 'enteredAt', 'delReason', 'via'],
  removals: ['notes', 'itemType', 'transferId', 'sexEstimated', 'distinct', 'by', 'enteredAt', 'delReason', 'via'],
  frozen_uses: ['itemType', 'notes', 'by', 'enteredAt', 'delReason', 'via'],
  events: ['transferId', 'enteredAt', 'delReason', 'via']
};
var MORE_HEADER = '_MORE';

var _moreColMemo = {}; // lasts for one run only
function _moreCol(sh, entity) {
  return _moreColMemo[entity] || (_moreColMemo[entity] = _findMoreCol(sh, entity));
}
function _findMoreCol(sh, entity) {
  var last = Math.max(sh.getLastColumn(), 1), hdr = sh.getRange(1, 1, 1, last).getValues()[0];
  for (var i = 0; i < hdr.length; i++) if (String(hdr[i]) === MORE_HEADER) return i + 1;
  var col = Math.max(last, SCHEMAS[entity].length + (EXTRA[entity] || []).length) + 1;
  sh.getRange(1, col).setValue(MORE_HEADER);
  sh.hideColumns(col);
  return col;
}
function _parseMore(v) { try { var o = v ? JSON.parse(v) : {}; return o && typeof o === 'object' ? o : {}; } catch (e) { return {}; } }

// ── Who is calling ────────────────────────────────────────────────────────────
// Each device has its own key and role (NestTrak menu › Add a device). Keys are never sent:
// the app signs the whole request. The old shared API_KEY keeps working until it is turned off.
function _devices() {
  var p = PropertiesService.getScriptProperties(), out = [];
  var d = {}; try { d = JSON.parse(p.getProperty('DEVICES') || '{}'); } catch (e) {}
  Object.keys(d).forEach(function (n) { out.push({ name: n, key: d[n].key, role: d[n].role }); });
  var raw = (p.getProperty('API_KEY') || '').trim();
  if (raw) {
    var ks = [raw]; if (raw.charAt(0) === '[') { try { ks = JSON.parse(raw); } catch (e) {} }
    ks.forEach(function (k) { if (k) out.push({ name: 'Shared key', key: String(k), role: 'manager', shared: true }); });
  }
  return out;
}
function _hex(bytes) { return bytes.map(function (b) { return ('0' + (b < 0 ? b + 256 : b).toString(16)).slice(-2); }).join(''); }
function _kid(key) { return _hex(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, key, Utilities.Charset.UTF_8)).slice(0, 12); }

// Returns { who, body } or throws.
function _authenticate(env) {
  var devices = _devices();
  if (!devices.length) throw new Error('Unauthorized: no key is set up on the server');
  if (env.v === 2) {
    var ts = Number(env.ts || 0), nonce = String(env.nonce || '').slice(0, 64), payload = String(env.payload || '');
    var dev = devices.filter(function (d) { return _kid(d.key) === env.kid; })[0];
    if (!dev || !nonce) throw new Error('Unauthorized: this key is not recognised');
    var want = _hex(Utilities.computeHmacSha256Signature('v2:' + ts + ':' + nonce + ':' + payload, dev.key, Utilities.Charset.UTF_8));
    if (!_constTimeEqual(String(env.sig || '').toLowerCase(), want)) throw new Error('Unauthorized: bad signature');
    if (Math.abs(Date.now() - ts) > 300000) throw new Error('Unauthorized: check the date and time on this device');
    var cache = CacheService.getScriptCache();
    if (cache.get('n:' + nonce)) throw new Error('Unauthorized: repeated request');
    cache.put('n:' + nonce, '1', 660);
    return { who: dev, body: JSON.parse(payload) };
  }
  if (PropertiesService.getScriptProperties().getProperty('UNSIGNED_OFF')) throw new Error('Unauthorized: please update the app');
  var sent = String(env.key || ''), old = devices.filter(function (d) { return d.shared && d.key === sent; })[0];
  if (!sent || !old) throw new Error('Unauthorized: invalid API key');
  return { who: old, body: env };
}

// ── Checks before anything is saved ───────────────────────────────────────────
// Returns a reason to refuse the record, or ''.
function _problem(entity, r, who, exists) {
  if (!/^[A-Za-z0-9_.\-]{1,64}$/.test(String(r.id))) return 'The record ID is not valid';
  if (who.role === 'viewer') return 'This device can only view';
  if (who.role === 'keeper' && (entity === 'species' || entity === 'shelves')) return 'Only a manager can change species and shelves';
  if (who.role === 'keeper' && entity === 'trays' && r.deleted) return 'Only a manager can delete a tray';
  if (r.deleted) return '';
  var bad = '', whole = ['count', 'initialCount', 'males', 'females', 'gravidFemales', 'lactatingFemales', 'adultMales', 'adultFemales', 'weanedCount'];
  whole.forEach(function (f) {
    var v = r[f]; if (v === '' || v == null) return; v = Number(v);
    var min = entity === 'events' ? -5000 : 0;
    if (!isFinite(v) || Math.floor(v) !== v || v < min || v > 5000) bad = 'The number in "' + f + '" is not valid';
  });
  if (bad) return bad;
  var df = { cohorts: 'birthDate', removals: 'date', frozen_uses: 'date', events: 'date' }[entity];
  if (df) {
    var d = Core.dn(r[df]);
    if (d == null) return 'The date is missing or not valid';
    if (d > Core.dn(new Date()) + 1) return 'The date is in the future';
  }
  if (entity === 'removals' || entity === 'cohorts') {
    var n = Number(entity === 'removals' ? r.count : r.initialCount) || 0;
    if (n < 1) return 'The count must be at least 1';
    if ((Number(r.males) || 0) + (Number(r.females) || 0) > n) return 'Males and females add up to more than the count';
  }
  return '';
}

function _allData() { var o = {}; ENTITIES.forEach(function (e) { o[e] = _readSheet(e); }); return o; }

// ── Reports: built and sent by the server, to a list only the Sheet owner can change ──
function _reportTo() {
  var p = PropertiesService.getScriptProperties();
  var l = (p.getProperty('REPORT_EMAILS') || p.getProperty('ADMIN_EMAILS') || '').split(',').map(function (s) { return s.trim(); }).filter(function (s) { return /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(s); });
  return l.length ? l : [Session.getEffectiveUser().getEmail()];
}
function _mail(r) {
  var p = PropertiesService.getScriptProperties(), day = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  var used = (p.getProperty('MAIL_COUNT') || '').split('|'), n = used[0] === day ? Number(used[1]) : 0;
  if (n >= 10) throw new Error('Ten reports were already sent today');
  GmailApp.sendEmail(_reportTo().join(','), r.subject, r.text, { htmlBody: r.html, name: 'RAT-TRACK' });
  p.setProperty('MAIL_COUNT', day + '|' + (n + 1));
}
function sendMonthlyReport() { // trigger: 1st of the month, covers the month that just ended
  try {
    var t = new Date(), m = t.getMonth(), y = t.getFullYear(); if (m === 0) { m = 12; y--; }
    _mail(Core.monthlyReport(_allData(), y, m, Core.dn(t)));
  } catch (e) { _alertAdmins('The monthly colony report could not be sent: ' + e); throw e; }
}
function sendWeeklyDigest() { // trigger: Monday morning
  try { _mail(Core.weeklyDigest(_allData(), Core.dn(new Date()) - 1)); } catch (e) { _alertAdmins('The weekly colony summary could not be sent: ' + e); throw e; }
}

// ── Frozen research export ────────────────────────────────────────────────────
// A dated folder of CSV files plus a manifest with a fingerprint of each file. Never overwritten.
function freezeResearchExport() {
  var day = Core.dn(new Date()), T = Core.research(_allData(), day), folder = _getBackupFolder();
  var no = (Number(_prop('DATASET')) || 0) + 1, name = 'Dataset ' + ('00' + no).slice(-3) + ' · ' + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH-mm'), f = folder.createFolder(name);
  _setProps({ DATASET: no });
  var man = { dataset: no, created: new Date().toISOString(), dataUpTo: Core.fromDn(day), serverVersion: SERVER_VERSION, files: {} };
  Object.keys(T).forEach(function (k) {
    var c = Core.csv(T[k]); f.createFile(k + '.csv', c, 'text/csv');
    man.files[k + '.csv'] = { rows: T[k].length - 1, sha256: _hex(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, c, Utilities.Charset.UTF_8)) };
  });
  f.createFile('manifest.json', JSON.stringify(man, null, 2), 'application/json');
  _say('Saved "' + name + '" in the backup folder.');
  return man;
}

// ── Setup: run once after pasting this file; safe to run again ─────────────────
// Each Sheet needs its own backup folder: a trial copy must never write over the real backups.
function _claimFolder() {
  if (!_prop('BACKUP_FOLDER_ID')) return 'choose the backup folder first (step 1 of this menu)';
  var f = _getBackupFolder(), n = 'nesttrak-owner.txt', me = _book().getId(), it = f.getFilesByName(n);
  if (!it.hasNext()) { f.createFile(n, me); return ''; }
  return it.next().getBlob().getDataAsString().trim() === me ? '' : 'the folder "' + f.getName() + '" already belongs to another Sheet. Choose an empty folder for this one (if this Sheet replaces the old one, delete ' + n + ' in the folder first)';
}
function setup() {
  var no = _claimFolder(); if (no) { _say('Stopped, nothing was changed: ' + no + '.'); return; }
  var done = [], b = monthlyBackup(true);
  if (!b.ok) { _say('Stopped, nothing was changed: the safety backup failed (' + (b.error || 'the copy did not match') + ').'); return; }
  done.push('Backup saved in "' + _getBackupFolder().getName() + '"');
  _begin(); var fixed = repairShiftedRows(); if (fixed) done.push(fixed + ' misplaced removal rows repaired');
  _begin(); tidySheets(); done.push('Tabs and headings checked');
  _begin(); var base = _locked(60000, _writeBaseline); if (base == null) { _say('Stopped: the Sheet is busy. Run setup again in a minute.'); return; }
  if (base) done.push('Log started with ' + base + ' records'); else checkLog(true);
  lockLog();
  var have = {}; ScriptApp.getProjectTriggers().forEach(function (t) { have[t.getHandlerFunction()] = 1; });
  var on = function (f, make) { if (!have[f]) make(ScriptApp.newTrigger(f)); };
  on('nightly', function (t) { t.timeBased().everyDays(1).atHour(1).create(); });
  on('refreshSummaries', function (t) { t.timeBased().everyMinutes(10).create(); });
  on('onHandEdit', function (t) { t.forSpreadsheet(SpreadsheetApp.getActive()).onEdit().create(); });
  on('monthlyBackup', function (t) { t.timeBased().onMonthDay(1).atHour(2).create(); });
  on('freezeResearchExport', function (t) { t.timeBased().onMonthDay(1).atHour(4).create(); });
  on('sendMonthlyReport', function (t) { t.timeBased().onMonthDay(1).atHour(6).create(); });
  on('sendWeeklyDigest', function (t) { t.timeBased().onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(7).create(); });
  on('quarterlyTest', function (t) { t.timeBased().onMonthDay(2).atHour(3).create(); });
  _setProps({ BG: '1' }); dailyBackup();
  done.push('Nightly and monthly backups, reports, research export and restore tests are scheduled');
  done.push('Reports go to: ' + _reportTo().join(', '));
  _say('Setup finished.\n\n• ' + done.join('\n• '));
}
function quarterlyTest() { if (new Date().getMonth() % 3 === 0) restoreTest(); }
function lockLog() { // only the owner (and this script) can change the Log
  var sh = _logSheet(); if (sh.getProtections(SpreadsheetApp.ProtectionType.SHEET).length) return;
  var p = sh.protect().setDescription('Permanent log: never edit'); p.removeEditors(p.getEditors()); if (p.canDomainEdit()) p.setDomainEdit(false);
}

// Some removal rows were saved with SPECIES in DATE, the date in STAGE, the stage in REMOVED,
// the number in ♂ and the reason in CAUSE. Only rows matching that exact pattern are touched.
function repairShiftedRows() {
  var d = readAll('removals'), n = 0, now = Date.now(), sp = {};
  var stage = { Chick: 1 };
  readAll('species').rows.forEach(function (s) { sp[s.id] = 1; hydrate('species', s).stages.forEach(function (t) { stage[t.name] = 1; }); });
  d.rows.forEach(function (r, i) {
    var day = Core.d10(r.stage), num = Number(r.males);
    if (Core.d10(r.date) || !day || !stage[r.count] || !(num > 0) || !r.cause || r.reason) return;
    if (r.date && !sp[r.date]) return;
    var fix = { speciesId: r.date || '', date: day, stage: r.count, count: num, males: '', females: '', reason: r.cause, cause: '', updatedAt: now, deleted: false, syncedAt: now };
    d.sh.getRange(i + 2, 1, 1, d.cols.length).setValues([d.cols.map(function (c) { return c in fix ? fix[c] : r[c]; })]); n++;
  });
  if (n) Logger.log('Repaired ' + n + ' misplaced removal rows');
  return n;
}

// Checks headings and hidden columns. Never inserts, moves or deletes a column.
function _checkTabs() {
  var oldLog = _book().getSheetByName('Frozen'); // before v190 the "Frozen Log" tab was called "Frozen"
  if (oldLog && !_book().getSheetByName('Frozen Log') && /STAGE/.test(oldLog.getRange(1, 1, 1, 3).getValues()[0].join().toUpperCase()) && /_ID/.test(String(oldLog.getRange(1, 1).getValue()))) oldLog.setName('Frozen Log');
  ENTITIES.forEach(function (e) {
    var sh = sheetFor(e), cols = SCHEMAS[e], o = COL_LABEL_OVERRIDES[e] || {};
    var want = cols.map(function (c) { return o[c] || COL_LABELS[c] || c.toUpperCase(); }).concat(EXTRA[e] || []);
    var hdr = sh.getRange(1, 1, 1, want.length).getValues()[0];
    want.forEach(function (w, i) { if (String(hdr[i]).trim() === '') sh.getRange(1, i + 1).setValue(w).setFontWeight('bold').setBackground('#1a1a2e').setFontColor('#ffffff'); });
    _moreCol(sh, e);
  });
  _setProps({ TABS_FOR: String(SERVER_VERSION) });
}
// After a new Code.gs is deployed, the first save checks the tabs by itself; nobody has to remember to.
function _upgradeTabs() {
  if (_prop('TABS_FOR') === String(SERVER_VERSION)) return;
  try { _locked(20000, function () { _begin(); _checkTabs(); SpreadsheetApp.flush(); _begin(); return true; }); } catch (e) { Logger.log('Tab check failed, will try again: ' + e); _begin(); } // never blocks a save
}
function tidySheets() {
  _checkTabs();
  updateTrayStageStats(); updateShelfStats(); _updateFrozenSummary(); _updateShelfTabs(); _updateBirthHistory(); _updateIntakeHistory(); _updateDeathHistory();
}
function protectTabs() {
  var ss = SpreadsheetApp.getActive(), n = 0;
  ENTITIES.forEach(function (e) {
    var sh = ss.getSheetByName(SHEET_NAMES[e]); if (!sh || sh.getProtections(SpreadsheetApp.ProtectionType.SHEET).length) return;
    sh.protect().setDescription('App data: change it in the app').setWarningOnly(true); n++;
  });
  _say(n + ' tabs now show a warning before anyone edits them by hand.');
}

function _say(msg) { Logger.log(msg); try { SpreadsheetApp.getUi().alert(msg); } catch (e) {} }
function _ask(q) { var ui = SpreadsheetApp.getUi(), r = ui.prompt(q, ui.ButtonSet.OK_CANCEL); return r.getSelectedButton() === ui.Button.OK ? r.getResponseText().trim() : null; }

function addDevice() {
  var name = _ask('Name for this device or person (for example: Shelf phone)'); if (!name) return;
  var role = (_ask('Type one: keeper (records work), manager (everything) or viewer (read only)') || '').toLowerCase();
  if (['keeper', 'manager', 'viewer'].indexOf(role) < 0) return _say('Nothing was added: type keeper, manager or viewer.');
  var p = PropertiesService.getScriptProperties(), d = {}; try { d = JSON.parse(p.getProperty('DEVICES') || '{}'); } catch (e) {}
  if (d[name]) return _say('That name is already in use.');
  var key = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').slice(0, 40);
  d[name] = { key: key, role: role }; p.setProperty('DEVICES', JSON.stringify(d));
  SpreadsheetApp.getUi().alert('Key for ' + name + ' (' + role + '). Enter it in the app under Settings:\n\n' + key); // not logged
}
function removeDevice() {
  var p = PropertiesService.getScriptProperties(), d = {}; try { d = JSON.parse(p.getProperty('DEVICES') || '{}'); } catch (e) {}
  var name = _ask('Which device should lose access?\n\n' + (Object.keys(d).join('\n') || '(none yet)')); if (!name) return;
  if (!d[name]) return _say('No device has that name.');
  delete d[name]; p.setProperty('DEVICES', JSON.stringify(d)); _say(name + ' can no longer connect.');
}
function turnOffUnsigned() { PropertiesService.getScriptProperties().setProperty('UNSIGNED_OFF', '1'); _say('Older versions of the app can no longer connect. If a phone stops syncing, close and reopen the app on it.'); }
function turnOffSharedKey() {
  var p = PropertiesService.getScriptProperties(), d = {}; try { d = JSON.parse(p.getProperty('DEVICES') || '{}'); } catch (e) {}
  if (!Object.keys(d).some(function (n) { return d[n].role === 'manager'; })) return _say('Add at least one manager device first, or nobody could manage the app.');
  p.deleteProperty('API_KEY'); _say('The old shared key no longer works. Every phone now needs its own key.');
}
function setReportEmails() {
  var v = _ask('Who should get the reports? Separate addresses with commas.\n\nNow: ' + _reportTo().join(', ')); if (v == null) return;
  PropertiesService.getScriptProperties().setProperty('REPORT_EMAILS', v); _say('Reports go to: ' + _reportTo().join(', '));
}
function setBackupFolder() {
  var v = _ask('Paste the link of the Google Drive folder for backups'); if (!v) return;
  var id = (v.match(/folders\/([\w-]+)/) || [])[1] || v, f;
  try { f = DriveApp.getFolderById(id); } catch (e) { return _say('That folder could not be opened. Nothing was changed.'); }
  PropertiesService.getScriptProperties().setProperty('BACKUP_FOLDER_ID', id); _say('Backups will go to "' + f.getName() + '".');
}

// ── Add "NestTrak" menu to the Sheet ─────────────────────────────────────────
function onOpen() {
  SpreadsheetApp.getUi().createMenu('NestTrak')
    .addItem('1. Choose backup folder', 'setBackupFolder')
    .addItem('2. Choose who gets reports', 'setReportEmails')
    .addItem('3. Run setup', 'setup')
    .addSeparator()
    .addItem('Back up now', 'backupNow')
    .addItem('Restore a backup', 'restoreBackup')
    .addItem('Test the newest backup', 'restoreTest')
    .addItem('Check the Sheet against its Log', 'checkLog')
    .addItem('Send last month’s report now', 'sendMonthlyReport')
    .addItem('Save a research export', 'freezeResearchExport')
    .addSeparator()
    .addItem('Add a device', 'addDevice')
    .addItem('Remove a device', 'removeDevice')
    .addItem('Block old app versions', 'turnOffUnsigned')
    .addItem('Turn off the old shared key', 'turnOffSharedKey')
    .addItem('Warn before hand edits', 'protectTabs')
    .addToUi();
}

// ==== CORE START (generated by tools/build.js, do not edit here) ====
/* ==================================================================
   core.js — the single source of truth for every colony number.

   Used by the app AND bundled into apps-script/Code.gs (tools/build.js),
   so a screen, the emailed report and the Sheet cannot disagree.
   No DOM and no Apps Script calls in here: plain records in, numbers out.

   Words used throughout
     adults      the ♂/♀ number kept on each tray
     young       pups that have not reached the adult stage
     unsorted    pups past the adult day that nobody has confirmed yet
     confirmed   adults + young           (the headline number)
     on record   confirmed + unsorted     (what the ledger balances on)
   ================================================================== */
var Core = (function () {
  'use strict';

  /* ---------- dates: everything is 'yyyy-mm-dd' or a whole day number ---------- */
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function d10(v) {
    if (v == null || v === '') return '';
    if (Object.prototype.toString.call(v) === '[object Date]')
      return isNaN(v) ? '' : v.getFullYear() + '-' + pad(v.getMonth() + 1) + '-' + pad(v.getDate());
    var s = String(v).trim();
    if (/^\d{8}$/.test(s)) s = s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6);
    if (/^\d{4}-\d\d-\d\dT/.test(s)) return d10(new Date(s)); // UTC timestamp → local calendar day
    if (!/^\d{4}-\d\d-\d\d$/.test(s)) return '';
    return isNaN(Date.parse(s)) ? '' : s;
  }
  function dn(v) { var s = d10(v); return s ? Math.round(Date.parse(s + 'T00:00:00Z') / 864e5) : null; }
  function fromDn(n) { return new Date(n * 864e5).toISOString().slice(0, 10); }
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function nice(n) { var s = typeof n === 'number' ? fromDn(n) : d10(n); return s ? +s.slice(8) + ' ' + MON[+s.slice(5, 7) - 1] : '—'; }

  function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }
  // Is this the same value? Blank, null and false are one; dates compare by day; 5 and "5" are equal.
  function same(a, b) {
    var none = function (v) { return v == null || v === '' || v === false; };
    if (none(a) || none(b)) return none(a) && none(b);
    var p = d10(a), q = d10(b); if (p && q) return p === q;
    if (typeof a === 'object' || typeof b === 'object') return JSON.stringify(a) === JSON.stringify(b);
    if ((typeof a === 'number' || typeof b === 'number') && isFinite(a) && isFinite(b)) return Number(a) === Number(b);
    return String(a) === String(b);
  }
  function sum(a) { var t = 0; for (var i = 0; i < a.length; i++) t += a[i]; return t; }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function title(s) { s = String(s || ''); return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase(); }

  /* ---------- meaning of records ---------- */
  var INTERNAL = { Matured: 1, AlreadyCounted: 1 };            // bookkeeping, not animals leaving
  var USED = { Feeding: 1, Harvest: 1, Harvested: 1, Used: 1, Sold: 1 };
  // FrozenBefore: frozen in the past and already in the freezer log, so it must not add to stock again.
  var FROZEN = { Frozen: 1, FrozenBefore: 1 };
  function isChick(r) { return r.itemType === 'chick' || r.stage === 'Chick'; }

  function kind(c) {
    var n = String(c.notes || '');
    if (c.type === 'transfer' || /^Transfer from /.test(n)) return 'transfer';
    if (c.type === 'birth' || c.type === 'intake' || c.type === 'found') return c.type;
    return /^Intake/.test(n) ? 'intake' : 'birth';
  }
  function intakeStage(c) {
    if (c.entryStage) return c.entryStage;
    var m = String(c.notes || '').match(/^Intake · ([^·—]+)/);
    return m ? m[1].trim() : '';
  }

  /* ---------- index ---------- */
  function build(D) {
    var x = { sp: {}, trays: {}, shelves: {}, cohorts: [], byTray: {}, rem: [], evByTray: {}, D: D };
    function alive(e) { return (D[e] || []).filter(function (r) { return r && r.id && !r.deleted; }); }
    x.species = alive('species');
    x.species.forEach(function (s) {
      var st = (Array.isArray(s.stages) ? s.stages : []).slice().sort(function (a, b) { return num(a.startDay) - num(b.startDay); });
      x.sp[s.id] = { id: s.id, name: title(s.name), stages: st, last: st.length ? st[st.length - 1].name : 'Adult', adultDay: st.length ? num(st[st.length - 1].startDay) : 21, gestation: num(s.gestation) || 21, ratio: s.ratio || null };
    });
    x.shelfList = alive('shelves'); x.shelfList.forEach(function (s) { x.shelves[s.id] = s; });
    x.trayList = alive('trays'); x.trayList.forEach(function (t) { x.trays[t.id] = t; });
    x.events = alive('events'); x.uses = alive('frozen_uses');
    x.events.forEach(function (e) { e = { r: e, day: dn(e.date) }; (x.evByTray[e.r.trayId] = x.evByTray[e.r.trayId] || []).push(e); });

    var cm = {};
    alive('cohorts').forEach(function (c) {
      var sp = x.sp[c.speciesId] || x.sp[(x.trays[c.trayId] || {}).speciesId];
      var k = kind(c), born = dn(c.birthDate), n0 = num(c.initialCount), es = intakeStage(c), ent = dn(c.entryDate);
      if (ent == null && k === 'intake') {
        var m = String(c.notes || '').match(/· (\d{4}-\d\d-\d\d)/);
        if (m) ent = dn(m[1]);
        else if (sp && born != null) sp.stages.forEach(function (s) { if (s.name === es) ent = born + num(s.startDay); });
      }
      if (ent == null) ent = born;
      var o = { r: c, id: c.id, trayId: c.trayId, sp: sp, spId: sp ? sp.id : '', kind: k, born: born, entry: ent, entryStage: es, n0: n0, left: n0, rem: [], over: 0, lastAt: -1 };
      cm[c.id] = o; x.cohorts.push(o); (x.byTray[c.trayId] = x.byTray[c.trayId] || []).push(o);
    });
    x.cohortById = cm;

    x.rem = alive('removals').map(function (r) {
      var c = cm[r.cohortId], t = x.trays[r.trayId], spId = r.speciesId || (c && c.spId) || (t && t.speciesId) || '';
      return { r: r, c: c, day: dn(r.date), n: num(r.count), spId: spId, sp: x.sp[spId], stage: r.stage, reason: r.reason, bad: dn(r.date) == null || !isFinite(Number(r.count)) };
    }).sort(function (a, b) { return (a.day || 0) - (b.day || 0); });
    x.badRows = x.rem.filter(function (r) { return r.bad; });
    x.rem = x.rem.filter(function (r) { return !r.bad; });
    x.rem.forEach(function (r) {
      r.eff = 0; r.tally = false; r.sorted = /^Sorted/.test(r.r.notes || ''); r.freezerOnly = !r.c && !r.r.trayId;
      if (r.c) {
        r.eff = Math.min(r.n, r.c.left); r.c.left -= r.eff; r.c.over += r.n - r.eff;
        r.at = Math.max(r.day, r.c.entry); r.c.lastAt = Math.max(r.c.lastAt, r.at); r.c.rem.push(r);
      } else if (r.r.trayId && r.sp && r.stage === r.sp.last && x.trays[r.r.trayId]) {
        r.tally = true; r.eff = r.n; r.at = r.day;               // taken from the tray's adult number
      }
    });
    x.first = Math.min.apply(null, x.cohorts.map(function (c) { return c.entry; }).filter(function (d) { return d != null; }).concat([99999]));
    x.lastDay = Math.max.apply(null, x.rem.map(function (r) { return r.day; }).concat(x.cohorts.map(function (c) { return c.entry || 0; })));
    return x;
  }

  /* ---------- counting ---------- */
  function stageAt(sp, age) {
    if (!sp || !sp.stages.length) return 'Unknown';
    var n = sp.stages[0].name;
    sp.stages.forEach(function (s) { if (age >= num(s.startDay)) n = s.name; });
    return n;
  }
  function cohortNet(c, day) {
    if (c.entry == null || day < c.entry) return 0;
    if (day >= c.lastAt) return c.left; // nothing left it after this day
    var n = c.n0;
    for (var i = 0; i < c.rem.length; i++) if (c.rem[i].at <= day) n -= c.rem[i].eff;
    return n;
  }
  // Adults are stored as today's number; an earlier day is found by undoing later changes.
  function adultsAt(x, t, day) {
    var n = num(t.adultMales) + num(t.adultFemales);
    (x.evByTray[t.id] || []).forEach(function (e) { if (e.r.type === 'adult' && e.day > day) n -= num(e.r.males) + num(e.r.females); });
    if (!x._tally) { x._tally = {}; x.rem.forEach(function (r) { if (r.tally) (x._tally[r.r.trayId] = x._tally[r.r.trayId] || []).push(r); }); }
    (x._tally[t.id] || []).forEach(function (r) { if (r.at > day) n += r.eff; });
    return Math.max(0, n);
  }
  function trayCensus(x, t, day) {
    var o = { adults: adultsAt(x, t, day), males: num(t.adultMales), females: num(t.adultFemales), stages: {}, young: 0, unsorted: 0, oldest: null };
    (x.byTray[t.id] || []).forEach(function (c) {
      var n = cohortNet(c, day); if (n <= 0) return;
      var age = day - c.born;
      if (c.sp && age >= c.sp.adultDay) { o.unsorted += n; o.oldest = Math.max(o.oldest || 0, age); }
      else { var s = stageAt(c.sp, age); o.stages[s] = (o.stages[s] || 0) + n; o.young += n; }
    });
    o.confirmed = o.adults + o.young; o.onRecord = o.confirmed + o.unsorted;
    return o;
  }
  function census(x, day, filter) {
    var o = { adults: 0, males: 0, females: 0, stages: {}, young: 0, unsorted: 0, trays: 0, occupied: 0 };
    x.trayList.forEach(function (t) {
      if (filter && !filter(t)) return;
      var c = trayCensus(x, t, day);
      o.trays++; if (c.onRecord) o.occupied++;
      ['adults', 'males', 'females', 'young', 'unsorted'].forEach(function (k) { o[k] += c[k]; });
      Object.keys(c.stages).forEach(function (s) { o.stages[s] = (o.stages[s] || 0) + c.stages[s]; });
    });
    o.confirmed = o.adults + o.young; o.onRecord = o.confirmed + o.unsorted;
    return o;
  }

  /* ---------- the ledger: every animal in or out between two days ---------- */
  function ledger(x, from, to, spId) {
    var f = spId ? function (t) { return t.speciesId === spId; } : null, L = {
      open: census(x, from - 1, f), close: census(x, to, f), births: 0, litters: 0, intakes: 0, intakeByStage: {}, movedIn: 0, movedOut: 0,
      used: 0, frozen: 0, died: 0, missing: 0, other: 0, corrections: 0, usedBy: {}, frozenBy: {}, diedBy: {}, cause: {}
    };
    var add = function (m, k, n) { m[k || 'Unknown'] = (m[k || 'Unknown'] || 0) + n; };
    x.cohorts.forEach(function (c) {
      if (c.entry < from || c.entry > to || (spId && c.spId !== spId) || !x.trays[c.trayId]) return;
      if (c.kind === 'birth') { L.births += c.n0; L.litters++; }
      else if (c.kind === 'intake') { L.intakes += c.n0; add(L.intakeByStage, c.entryStage, c.n0); }
      else if (c.kind === 'found') L.corrections += c.n0;
      else L.movedIn += c.n0;
    });
    x.rem.forEach(function (r) {
      if (!r.eff || r.at < from || r.at > to || (spId && r.spId !== spId)) return;
      if (r.c && !x.trays[r.c.trayId]) return;
      var n = r.eff;
      if (INTERNAL[r.reason]) L.corrections -= n;
      else if (r.reason === 'Transfer') L.movedOut += n;
      else if (r.reason === 'Dead') { L.died += n; add(L.diedBy, r.stage, n); add(L.cause, r.r.cause, n); }
      else if (FROZEN[r.reason]) { L.frozen += n; add(L.frozenBy, r.stage, n); }
      else if (USED[r.reason]) { L.used += n; add(L.usedBy, r.stage, n); }
      else if (r.reason === 'Unaccounted') L.missing += n;
      else L.other += n;
    });
    x.events.forEach(function (e) {
      var d = dn(e.date), t = x.trays[e.trayId];
      if (e.type !== 'adult' || d < from || d > to || !t || (spId && t.speciesId !== spId)) return;
      var n = num(e.males) + num(e.females);
      if (e.reason === 'moved') L.movedIn += n; else L.corrections += n;
    });
    L.moves = L.movedIn - L.movedOut;
    L.expected = L.open.onRecord + L.births + L.intakes + L.moves - L.used - L.frozen - L.died - L.missing - L.other + L.corrections;
    L.gap = L.close.onRecord - L.expected;
    L.balanced = L.gap === 0;
    L.preRecords = from <= x.first;
    var ad = 0; for (var d = from; d <= to; d++) ad += census(x, d, f).onRecord;
    L.animalDays = ad;
    L.deathRate = ad ? L.died / ad * 1000 : null;
    return L;
  }

  /* ---------- freezer ---------- */
  function freezer(x, from, to) {
    var o = { stock: {}, total: 0, chicks: 0, inTrays: 0, inDirect: 0, out: 0, opening: 0, oldest: null }, lots = {};
    var put = function (sp, st, n) { var k = sp + '|' + st; o.stock[k] = (o.stock[k] || 0) + n; };
    x.rem.forEach(function (r) {
      if (r.reason !== 'Frozen' || r.day > to) return;
      if (isChick(r.r)) { o.chicks += r.n; return; }
      put(r.spId, r.stage, r.n); (lots[r.spId + '|' + r.stage] = lots[r.spId + '|' + r.stage] || []).push([r.day, r.n]);
      if (r.day < from) o.opening += r.n; else if (r.freezerOnly) o.inDirect += r.n; else o.inTrays += r.n;
    });
    var use30 = 0, front = {};
    x.uses.forEach(function (u) {
      var d = dn(u.date), n = num(u.count); if (d == null || d > to) return;
      if (isChick(u)) { o.chicks -= n; return; }
      var k = (u.speciesId || (x.species[0] || {}).id) + '|' + u.stage;
      o.stock[k] = (o.stock[k] || 0) - n;
      if (d < from) o.opening -= n; else o.out += n;
      if (d > to - 30) use30 += n;
      var q = lots[k] || [], i = front[k] || 0; while (n > 0 && i < q.length) { var t = Math.min(n, q[i][1]); q[i][1] -= t; n -= t; if (q[i][1] <= 0) i++; } front[k] = i; // oldest first
    });
    Object.keys(o.stock).forEach(function (k) { o.total += o.stock[k]; });
    Object.keys(lots).forEach(function (k) { lots[k].forEach(function (l) { if (l[1] > 0 && (o.oldest == null || l[0] < o.oldest)) o.oldest = l[0]; }); });
    o.use30 = use30; o.daysSupply = use30 ? Math.round(o.total / (use30 / 30)) : null;
    return o;
  }

  /* ---------- breeding ---------- */
  function pregnancies(x, day) {
    return x.trayList.filter(function (t) { return num(t.gravidFemales) > 0; }).map(function (t) {
      var s = dn(t.gravidSince), sp = x.sp[t.speciesId], due = s != null && sp ? s + sp.gestation : null;
      return { tray: t, n: num(t.gravidFemales), due: due, late: due == null ? null : day - due };
    }).sort(function (a, b) { return (b.late == null ? -999 : b.late) - (a.late == null ? -999 : a.late); });
  }
  // Pinkies logged as "intake" and not yet reviewed: may be litters born here.
  function unreviewed(x) {
    return x.cohorts.filter(function (c) { return c.kind === 'intake' && !c.r.reviewed && c.sp && c.sp.stages.length && c.entryStage === c.sp.stages[0].name; });
  }
  function litters(x, o) {
    o = o || {}; var un = {}; if (o.include) unreviewed(x).forEach(function (c) { un[c.id] = 1; });
    return x.cohorts.filter(function (c) {
      return (c.kind === 'birth' || un[c.id]) && c.n0 > 0 && (!o.spId || c.spId === o.spId) && (o.from == null || c.born >= o.from) && (o.to == null || c.born <= o.to);
    }).map(function (c) {
      var t = x.trays[c.trayId] || {}, sh = x.shelves[t.shelfId] || {};
      return { id: c.id, n: c.n0, day: c.born, trayId: c.trayId, tray: t.name, shelf: sh.name || '—', spId: c.spId, females: c.r.damsInTray != null && c.r.damsInTray !== '' ? num(c.r.damsInTray) : null, dam: c.r.dam || '', weaned: c.r.weanedCount == null || c.r.weanedCount === '' ? null : num(c.r.weanedCount) };
    });
  }

  /* ---------- data checks ---------- */
  function checks(x, day) {
    var out = [];
    function add(code, sev, label, items) { if (items.length) out.push({ code: code, sev: sev, label: label, items: items }); }
    var tn = function (id) { return (x.trays[id] || {}).name || id || '—'; };
    add('shifted', 'error', 'Removal rows with values in the wrong columns', x.badRows.map(function (r) { return { id: r.r.id, entity: 'removals', text: [r.r.date, r.r.stage, r.r.count, r.r.males].join(' · ') }; }));
    add('over', 'error', 'More animals removed than the litter had', x.cohorts.filter(function (c) { return c.over > 0; }).map(function (c) { return { id: c.id, trayId: c.trayId, entity: 'cohorts', text: tn(c.trayId) + ': ' + c.n0 + ' in, ' + (c.n0 + c.over) + ' out' }; }));
    add('sex', 'error', '♂ + ♀ is more than the count', x.rem.filter(function (r) { return num(r.r.males) + num(r.r.females) > r.n; }).map(function (r) { return { id: r.r.id, trayId: r.r.trayId, entity: 'removals', text: tn(r.r.trayId) + ' ' + nice(r.day) }; }));
    add('future', 'error', 'Dated in the future', x.cohorts.filter(function (c) { return c.born > day; }).map(function (c) { return { id: c.id, trayId: c.trayId, entity: 'cohorts', text: tn(c.trayId) + ' ' + nice(c.born) }; }).concat(x.rem.filter(function (r) { return r.day > day; }).map(function (r) { return { id: r.r.id, trayId: r.r.trayId, entity: 'removals', text: tn(r.r.trayId) + ' ' + nice(r.day) }; })));
    add('nodate', 'error', 'No date', x.cohorts.filter(function (c) { return c.born == null; }).map(function (c) { return { id: c.id, trayId: c.trayId, entity: 'cohorts', text: tn(c.trayId) }; }));
    var seen = {}; x.trayList.forEach(function (t) { (seen[t.name] = seen[t.name] || []).push(t); });
    add('dup', 'error', 'Two trays share a name', Object.keys(seen).filter(function (k) { return seen[k].length > 1; }).map(function (k) { return { id: seen[k][0].id, trayId: seen[k][0].id, entity: 'trays', text: k }; }));
    // Look-alikes: maybe one event entered twice, maybe two real ones. Only a person can tell.
    var twins = function (l, key) {
      var g = {}; l.forEach(function (o) { (g[key(o)] = g[key(o)] || []).push(o); });
      return Object.keys(g).map(function (k) { return g[k]; }).filter(function (a) { return a.length > 1 && a.filter(function (o) { return !o.r.distinct; }).length > 1 && !a.every(function (o) { return o.r.transferId && o.r.transferId === a[0].r.transferId; }); });
    };
    add('twin', 'warn', 'Two entries that look the same', twins(x.cohorts.filter(function (c) { return (c.kind === 'birth' || c.kind === 'intake') && x.trays[c.trayId]; }), function (c) { return [c.trayId, c.born, c.n0, c.kind].join('|'); })
      .map(function (a) { return { id: a[0].id, trayId: a[0].trayId, entity: 'cohorts', ids: a.map(function (c) { return c.id; }), text: tn(a[0].trayId) + ': ' + a.length + ' × ' + a[0].n0 + ' pups, ' + nice(a[0].born) }; })
      .concat(twins(x.rem.filter(function (r) { return r.r.trayId && !INTERNAL[r.reason] && r.reason !== 'Transfer' && r.reason !== 'Unaccounted'; }), function (r) { return [r.r.trayId, r.day, r.stage, r.n, r.reason, r.r.males, r.r.females].join('|'); })
        .map(function (a) { return { id: a[0].r.id, trayId: a[0].r.trayId, entity: 'removals', ids: a.map(function (r) { return r.r.id; }), text: tn(a[0].r.trayId) + ': ' + a.length + ' × ' + a[0].n + ' ' + a[0].stage + ' ' + String(a[0].reason).toLowerCase() + ', ' + nice(a[0].day) }; })));
    add('gravid', 'warn', 'More pregnant or nursing females than females', x.trayList.filter(function (t) { return num(t.gravidFemales) + num(t.lactatingFemales) > num(t.adultFemales); }).map(function (t) { return { id: t.id, trayId: t.id, entity: 'trays', text: t.name + ': ' + (num(t.gravidFemales) + num(t.lactatingFemales)) + ' of ' + num(t.adultFemales) }; }));
    add('nospecies', 'warn', 'Removals with no species', x.rem.filter(function (r) { return !r.spId && !isChick(r.r); }).map(function (r) { return { id: r.r.id, entity: 'removals', text: nice(r.day) + ' · ' + r.n + ' ' + r.stage }; }));
    return out;
  }

  /* ---------- statistics ---------- */
  function rng(seed) { var a = seed >>> 0; return function () { a = (a + 0x6D2B79F5) | 0; var t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  function mean(a) { return a.length ? sum(a) / a.length : null; }
  function quant(a, q) { if (!a.length) return null; var s = a.slice().sort(function (p, r) { return p - r; }), i = (s.length - 1) * q, l = Math.floor(i); return s[l] + (s[Math.min(l + 1, s.length - 1)] - s[l]) * (i - l); }
  function groupBy(a, f) { var m = {}; a.forEach(function (v) { var k = f(v); (m[k] = m[k] || []).push(v); }); return m; }

  // Litter size. Litters from one tray are not independent, so the 95% range resamples trays.
  function litterStats(list) {
    var v = list.map(function (l) { return l.n; }), n = v.length; if (n < 2) return { n: n, mean: mean(v) };
    var m = mean(v), va = sum(v.map(function (y) { return (y - m) * (y - m); })) / (n - 1);
    var g = groupBy(list, function (l) { return l.trayId; }), ks = Object.keys(g), r = rng(7), bs = [];
    if (ks.length > 2) for (var i = 0; i < 2000; i++) { var s = 0, c = 0; for (var j = 0; j < ks.length; j++) g[ks[Math.floor(r() * ks.length)]].forEach(function (l) { s += l.n; c++; }); bs.push(s / c); }
    return { n: n, trays: ks.length, mean: m, sd: Math.sqrt(va), median: quant(v, .5), min: Math.min.apply(null, v), max: Math.max.apply(null, v), dispersion: va / m, k: va > m ? m * m / (va - m) : null, lo: quant(bs, .025), hi: quant(bs, .975), large: v.filter(function (y) { return y > 16; }).length };
  }
  // Do groups differ? Shuffles whole trays between groups (tray means), so pups are not over-counted.
  function compare(list, key) {
    var t = groupBy(list, function (l) { return l.trayId + '§' + l[key]; });
    var u = Object.keys(t).map(function (k) { return { g: String(t[k][0][key]), m: mean(t[k].map(function (l) { return l.n; })), n: t[k].length }; });
    var g = groupBy(u, function (a) { return a.g; });
    var names = Object.keys(g).filter(function (k) { return g[k].length >= 5 && k !== 'null'; }).sort();
    var rows = names.map(function (k) { return { name: k, trays: g[k].length, litters: sum(g[k].map(function (a) { return a.n; })), mean: mean(g[k].map(function (a) { return a.m; })) }; });
    if (names.length < 2) return { rows: rows, p: null };
    var pool = u.filter(function (a) { return names.indexOf(a.g) >= 0; }), gm = mean(pool.map(function (a) { return a.m; }));
    var stat = function (lab) { var S = {}, N = {}; pool.forEach(function (a, i) { S[lab[i]] = (S[lab[i]] || 0) + a.m; N[lab[i]] = (N[lab[i]] || 0) + 1; }); return sum(Object.keys(S).map(function (k) { var d = S[k] / N[k] - gm; return N[k] * d * d; })); };
    var lab = pool.map(function (a) { return a.g; }), obs = stat(lab), r = rng(11), hit = 1, R = 4999;
    for (var i = 0; i < R; i++) { var p = lab.slice(); for (var j = p.length - 1; j > 0; j--) { var q = Math.floor(r() * (j + 1)), z = p[j]; p[j] = p[q]; p[q] = z; } if (stat(p) >= obs - 1e-9) hit++; }
    return { rows: rows, p: hit / (R + 1) };
  }
  // Trays needed in EACH of two groups to see a difference in mean litter size (80% power, 5% two-sided).
  function traysNeeded(list, diff) {
    var g = groupBy(list, function (l) { return l.trayId; }), m = Object.keys(g).map(function (k) { return mean(g[k].map(function (l) { return l.n; })); });
    if (m.length < 5 || !(diff > 0)) return null;
    var a = mean(m), v = sum(m.map(function (y) { return (y - a) * (y - a); })) / (m.length - 1);
    return { sd: Math.sqrt(v), n: Math.ceil(2 * 7.849 * v / (diff * diff)) + 1 };
  }
  // Fate by age (Aalen–Johansen): what share has been frozen, used or died by each day of age.
  // Animals join at the age they entered; kept, moved and still-alive animals are censored.
  function fate(x, day, spId, maxAge) {
    var A = maxAge || 21, enter = [], ev = { Frozen: [], Used: [], Died: [] }, cens = [], i;
    for (i = 0; i <= A; i++) { enter[i] = 0; cens[i] = 0; ev.Frozen[i] = ev.Used[i] = ev.Died[i] = 0; }
    x.cohorts.forEach(function (c) {
      if (c.born == null || (spId && c.spId !== spId) || c.entry > day) return;
      var ea = c.entry - c.born; if (ea < 0 || ea > A) return;
      enter[ea] += c.n0; var left = c.n0;
      c.rem.forEach(function (r) {
        if (r.at > day || !r.eff) return; var a = r.at - c.born; left -= r.eff; if (a > A) { return; }
        var k = r.reason === 'Dead' ? 'Died' : FROZEN[r.reason] ? 'Frozen' : USED[r.reason] ? 'Used' : null;
        if (k) ev[k][a] += r.eff; else cens[a] += r.eff;
      });
      var now = day - c.born; if (left > 0 && now <= A) cens[now] += left;
    });
    var S = 1, risk = 0, cum = { Frozen: 0, Used: 0, Died: 0 }, rows = [];
    for (i = 0; i <= A; i++) {
      risk += enter[i]; var d = 0;
      if (risk > 0) { ['Frozen', 'Used', 'Died'].forEach(function (k) { cum[k] += S * ev[k][i] / risk; d += ev[k][i]; }); S *= 1 - d / risk; }
      rows.push({ age: i, risk: risk, alive: S, Frozen: cum.Frozen, Used: cum.Used, Died: cum.Died });
      risk -= d + cens[i];
    }
    return rows;
  }
  // Weekly control chart. Square-root scale because the counts are heavily skewed.
  function control(v) {
    var s = v.map(function (y) { return Math.sqrt(y); }), m = mean(s), mr = []; for (var i = 1; i < s.length; i++) mr.push(Math.abs(s[i] - s[i - 1]));
    var w = 2.66 * (mean(mr) || 0), lo = Math.max(0, m - w), hi = m + w;
    return { centre: m * m, lo: lo * lo, hi: hi * hi, flags: s.map(function (y) { return y > hi || y < lo; }) };
  }
  function weekly(x, day, weeks, spId) {
    var out = []; for (var w = weeks - 1; w >= 0; w--) out.push({ from: day - w * 7 - 6, to: day - w * 7, frozen: 0, used: 0, died: 0, added: 0, exits: {}, adds: {} });
    var at = function (d) { return out[weeks - 1 - Math.floor((day - d) / 7)]; };
    x.cohorts.forEach(function (c) { if (c.kind === 'transfer' || c.kind === 'found' || c.entry > day || (spId && c.spId !== spId)) return; var w = at(c.entry); if (w) { w.added += c.n0; var a = c.entry - c.born; w.adds[a] = (w.adds[a] || 0) + c.n0; } });
    x.rem.forEach(function (r) { if (!r.eff || r.sorted || r.at > day || (spId && r.spId !== spId)) return; var w = at(r.at); if (!w) return; if (FROZEN[r.reason]) w.frozen += r.eff; else if (USED[r.reason]) w.used += r.eff; else if (r.reason === 'Dead') w.died += r.eff; });
    return out;
  }
  // Simulated forecast of young stock: known pups age day by day, new arrivals are drawn from
  // recent weeks, and animals leave at the recent rate for their stage.
  function forecast(x, day, o) {
    o = o || {}; var W = o.weeks || 8, runs = o.runs || 200, look = Math.min(56, day - x.first), r = rng(3), spIds = o.spId ? [o.spId] : Object.keys(x.sp), models = [];
    if (look < 21) return null;
    spIds.forEach(function (id) {
      var sp = x.sp[id], days = {}, ex = {}, start = [], i; if (!sp || !sp.stages.length) return;
      for (i = 0; i < sp.adultDay; i++) start[i] = 0;
      x.cohorts.forEach(function (c) {
        if (c.spId !== id || c.born == null || c.entry > day) return;
        for (var d = Math.max(c.entry, day - look + 1); d <= day; d++) { var a = d - c.born; if (a >= sp.adultDay) break; var n = cohortNet(c, d); if (n) { var s = stageAt(sp, a); days[s] = (days[s] || 0) + n; } }
        c.rem.forEach(function (m) { var a = m.at - c.born; if (m.at <= day && m.at > day - look && a < sp.adultDay) { var s = stageAt(sp, a); ex[s] = (ex[s] || 0) + m.eff; } });
        var a0 = day - c.born; if (a0 >= 0 && a0 < sp.adultDay) start[a0] += cohortNet(c, day);
      });
      var hz = start.map(function (_, a) { var s = stageAt(sp, a); return days[s] ? Math.min(.95, (ex[s] || 0) / (days[s] + (ex[s] || 0))) : 0; });
      models.push({ sp: sp, start: start, hz: hz, wk: weekly(x, day, Math.floor(look / 7), id) });
    });
    var bin = function (n, p) { if (n <= 0 || p <= 0) return 0; if (n > 60) { var u = Math.sqrt(-2 * Math.log(r() || 1e-9)) * Math.cos(6.283185 * r()); return Math.max(0, Math.min(n, Math.round(n * p + u * Math.sqrt(n * p * (1 - p))))); } var k = 0; for (var i = 0; i < n; i++) if (r() < p) k++; return k; };
    var tot = [], st = [], ripe = []; for (var w = 0; w <= W; w++) { tot[w] = []; ripe[w] = []; st[w] = {}; }
    for (var q = 0; q < runs; q++) {
      var T = [], R = [], ST = []; for (w = 0; w <= W; w++) { T[w] = 0; R[w] = 0; ST[w] = {}; }
      models.forEach(function (m) {
        var v = m.start.slice(), mat = 0;
        for (var w = 0; w <= W; w++) {
          v.forEach(function (n, a) { if (n) { T[w] += n; var s = stageAt(m.sp, a); ST[w][s] = (ST[w][s] || 0) + n; } }); R[w] += mat; if (w === W) break;
          var add = m.wk[Math.floor(r() * m.wk.length)].adds, plan = {};
          Object.keys(add).forEach(function (a) { if (+a < v.length) { var d = Math.floor(r() * 7); (plan[d] = plan[d] || []).push([+a, add[a]]); } });
          for (var d = 0; d < 7; d++) { mat += v.pop(); v.unshift(0); for (var a = 0; a < v.length; a++) if (v[a]) v[a] -= bin(v[a], m.hz[a]); (plan[d] || []).forEach(function (p) { v[p[0]] += p[1]; }); }
        }
      });
      for (w = 0; w <= W; w++) { tot[w].push(T[w]); ripe[w].push(R[w]); Object.keys(ST[w]).forEach(function (s) { st[w][s] = (st[w][s] || 0) + ST[w][s] / runs; }); }
    }
    return tot.map(function (a, w) { return { week: w, day: day + w * 7, mid: Math.round(quant(a, .5)), lo: Math.round(quant(a, .1)), hi: Math.round(quant(a, .9)), stages: st[w], matured: Math.round(quant(ripe[w], .5)) }; });
  }
  // Would the forecast have been right? Re-run it from past dates using only what was known then.
  function backtest(D, day, horizon) {
    var out = [];
    for (var k = 1; k <= 4; k++) {
      var o = day - horizon * 7 - (k - 1) * 7, B = {};
      Object.keys(D).forEach(function (e) { if (Array.isArray(D[e])) B[e] = D[e]; });
      var full = build(D), keep = {}; full.cohorts.forEach(function (c) { if (c.entry <= o) keep[c.id] = 1; });
      B.cohorts = (D.cohorts || []).filter(function (c) { return keep[c.id]; });
      B.removals = (D.removals || []).filter(function (r) { var d = dn(r.date); return d != null && d <= o; });
      var f = forecast(build(B), o, { weeks: horizon, runs: 200 }); if (!f) continue;
      var act = census(full, o + horizon * 7).young, p = f[horizon];
      out.push({ from: o, predicted: p.mid, lo: p.lo, hi: p.hi, actual: act, inside: act >= p.lo && act <= p.hi, err: act ? Math.abs(p.mid - act) / act : null });
    }
    return out;
  }

  /* ---------- emails ---------- */
  function monthRange(y, m) { return [Math.round(Date.UTC(y, m - 1, 1) / 864e5), Math.round(Date.UTC(y, m, 1) / 864e5) - 1]; }
  var S = {
    page: 'margin:0;padding:0;background:#eef1f4;', box: 'width:100%;max-width:640px;margin:0 auto;background:#ffffff;font-family:Arial,Helvetica,sans-serif;color:#1f2933;font-size:15px;line-height:1.5;',
    sec: 'padding:20px 20px 4px;', h2: 'margin:0 0 8px;font-size:17px;color:#123a5c;', th: 'text-align:left;font-size:13px;color:#4a5867;padding:7px 6px;border-bottom:2px solid #c9d2db;', td: 'padding:7px 6px;border-bottom:1px solid #e3e8ed;vertical-align:top;', n: 'text-align:right;', note: 'margin:8px 0 0;font-size:13px;color:#4a5867;'
  };
  function fmt(n) { return n == null ? '—' : String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  function table(head, rows) {
    return '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:14px;"><tr>' + head.map(function (h, i) { return '<th style="' + S.th + (i ? S.n : '') + '">' + esc(h) + '</th>'; }).join('') + '</tr>' +
      rows.map(function (r) { return '<tr>' + r.map(function (c, i) { return '<td style="' + S.td + (i ? S.n : '') + (r.bold ? 'font-weight:bold;' : '') + '">' + esc(c) + '</td>'; }).join('') + '</tr>'; }).join('') + '</table>';
  }
  function sec(h, body) { return '<div style="' + S.sec + '"><h2 style="' + S.h2 + '">' + esc(h) + '</h2>' + body + '</div>'; }
  function note(t) { return '<p style="' + S.note + '">' + esc(t) + '</p>'; }
  function shell(head, sub, body, foot) {
    return '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="' + S.page + '"><div style="' + S.box + '"><div style="background:#123a5c;color:#ffffff;padding:20px;"><div style="font-size:22px;font-weight:bold;">' + esc(head) + '</div><div style="font-size:14px;color:#dbe6f0;">' + esc(sub) + '</div></div>' + body + '<div style="padding:20px;font-size:12px;color:#4a5867;">' + esc(foot) + '</div></div></body></html>';
  }
  function stageOrder(x) { var m = {}; x.species.forEach(function (s) { x.sp[s.id].stages.forEach(function (t) { m[t.name] = Math.min(m[t.name] == null ? 1e9 : m[t.name], num(t.startDay)); }); }); return Object.keys(m).sort(function (a, b) { return m[a] - m[b]; }); }

  function ledgerRows(cols) {
    var line = function (l, f, sign) { return [l].concat(cols.map(function (c) { var v = f(c); return (sign && v ? sign : '') + fmt(v); })); };
    var signed = function (l, f) { return [l].concat(cols.map(function (c) { var v = f(c); return (v > 0 ? '+' : '') + fmt(v); })); };
    var rows = [line('At the start', function (c) { return c.open.onRecord; }), line('Born here', function (c) { return c.births; }, '+'), line('Brought in', function (c) { return c.intakes; }, '+'), line('Used for feeding', function (c) { return c.used; }, '−'), line('Frozen', function (c) { return c.frozen; }, '−'), line('Died', function (c) { return c.died; }, '−'), line('Not found', function (c) { return c.missing; }, '−')];
    if (cols.some(function (c) { return c.moves; })) rows.push(signed('Moved, other tray not recorded', function (c) { return c.moves; }));
    if (cols.some(function (c) { return c.other; })) rows.push(line('Other reasons', function (c) { return c.other; }, '−'));
    rows.push(signed('Corrections', function (c) { return c.corrections; }));
    if (cols.some(function (c) { return c.gap; })) rows.push(signed('Unexplained difference', function (c) { return c.gap; }));
    var end = line('At the end', function (c) { return c.close.onRecord; }); end.bold = 1; rows.push(end); return rows;
  }

  // On how many days did someone record a death, or confirm that there were none? Without this, "0 deaths" means nothing.
  function deathDays(x, from, to) {
    var s = {}; x.rem.forEach(function (r) { if (r.reason === 'Dead' && r.day >= from && r.day <= to) s[r.day] = 1; });
    x.events.forEach(function (e) { var d = dn(e.date); if (e.type === 'nodeaths' && d >= from && d <= to) s[d] = 1; });
    return { checked: Object.keys(s).length, days: to - from + 1 };
  }
  // The colony and the freezer at the end of each of the last weeks, with what came in and went out.
  function freezerTotal(x, to) { // the same number as freezer(x, 0, to).total, without working out the batches
    var n = 0; x.rem.forEach(function (r) { if (r.reason === 'Frozen' && r.day <= to && !isChick(r.r)) n += r.n; });
    x.uses.forEach(function (u) { var d = dn(u.date); if (d != null && d <= to && !isChick(u)) n -= num(u.count); }); return n;
  }
  function history(x, day, weeks, spId) {
    var f = spId ? function (t) { return t.speciesId === spId; } : null;
    return weekly(x, day, weeks, spId).filter(function (w) { return w.to >= x.first; }).map(function (w) {
      var c = census(x, w.to, f); w.day = w.to; w.adults = c.adults; w.young = c.young; w.unsorted = c.unsorted; w.onRecord = c.onRecord; w.freezer = spId ? null : freezerTotal(x, w.to); return w;
    });
  }
  // Trays due in each of the next weeks; the first covers today to 6 days ahead.
  function dueByWeek(x, day, weeks, spId) {
    var out = []; for (var i = 0; i < weeks; i++) out.push({ from: day + i * 7, to: day + i * 7 + 6, trays: 0, names: [] });
    pregnancies(x, day).forEach(function (p) { if (p.due == null || p.due < day || (spId && p.tray.speciesId !== spId)) return; var w = out[Math.floor((p.due - day) / 7)]; if (w) { w.trays++; w.names.push(p.tray.name); } });
    return out;
  }
  var INK = { adults: '#257de0', young: '#f47230', unsorted: '#9aa5b1', frozen: '#00b894', used: '#f2a600', died: '#ee7fac', added: '#257de0' };
  // rows: [label, [ line, line ], text]; a line is a list of [number, colour]. Tables only: mail programs drop SVG.
  function bars(rows, key) {
    var max = Math.max.apply(null, [1].concat(rows.map(function (r) { return Math.max.apply(null, r[1].map(function (l) { return sum(l.map(function (p) { return p[0]; })); })); })));
    var line = function (l) {
      var left = 100, cells = l.filter(function (p) { return p[0] > 0; }).map(function (p) { var w = Math.min(left, Math.max(1, Math.round(p[0] / max * 100))); left -= w; return w ? '<td width="' + w + '%" bgcolor="' + p[1] + '" style="background:' + p[1] + ';border-right:2px solid #ffffff;font-size:1px;line-height:12px;">&nbsp;</td>' : ''; }).join('');
      return '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;table-layout:fixed;margin:2px 0;"><tr>' + cells + (left ? '<td width="' + left + '%" style="font-size:1px;line-height:12px;">&nbsp;</td>' : '') + '</tr></table>';
    };
    return (key ? '<p style="margin:0 0 6px;font-size:13px;color:#4a5867;">' + key.map(function (k) { return '<span style="white-space:nowrap;margin-right:14px;"><span style="color:' + k[1] + ';font-size:16px;">&#9632;</span> ' + esc(k[0]) + '</span> '; }).join('') + '</p>' : '')
      + '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:13px;">' + rows.map(function (r) {
        return '<tr><td width="24%" style="padding:3px 6px 3px 0;">' + esc(r[0]) + '</td><td style="padding:3px 0;">' + r[1].map(line).join('') + '</td><td width="19%" style="padding:3px 0 3px 8px;text-align:right;white-space:nowrap;">' + esc(r[2]) + '</td></tr>';
      }).join('') + '</table>';
  }
  function sizeBars(h) { return bars(h.map(function (w) { return [nice(w.day), [[[w.adults, INK.adults], [w.young, INK.young], [w.unsorted, INK.unsorted]]], fmt(w.onRecord)]; }), [['Adults', INK.adults], ['Young', INK.young], ['Older pups to sort', INK.unsorted]]); }
  function flowBars(h) { return bars(h.map(function (w) { return [nice(w.day), [[[w.added, INK.added]], [[w.frozen, INK.frozen], [w.used, INK.used], [w.died, INK.died]]], '+' + fmt(w.added) + ' / −' + fmt(w.frozen + w.used + w.died)]; }), [['Born or brought in', INK.added], ['Frozen', INK.frozen], ['Fed', INK.used], ['Died', INK.died]]); }
  function monthlyReport(D, y, m, today) {
    var x = build(D), r = monthRange(y, m), partial = today != null && today < r[1], to = partial ? today : r[1];
    var name = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][m - 1] + ' ' + y;
    var all = ledger(x, r[0], to), sps = x.species.filter(function (s) { return x.trayList.some(function (t) { return t.speciesId === s.id; }); }), each = sps.map(function (s) { return ledger(x, r[0], to, s.id); });
    var py = m === 1 ? y - 1 : y, pm = m === 1 ? 12 : m - 1, pr = monthRange(py, pm), hasPrev = pr[1] >= x.first, prev = hasPrev ? ledger(x, pr[0], pr[1]) : null;
    var back = []; for (var i = 1; i <= 3; i++) { var bm = m - i, by = y; if (bm < 1) { bm += 12; by--; } var b = monthRange(by, bm); if (b[0] > x.first) back.push(ledger(x, b[0], b[1])); }
    var fz = freezer(x, r[0], to), pg = pregnancies(x, to), late = pg.filter(function (p) { return p.late > 4; }), soon = pg.filter(function (p) { return p.late != null && p.late <= 0 && p.late > -28; }), un = unreviewed(x), ck = checks(x, to);
    var unN = sum(un.map(function (c) { return c.n0; })), ls = litterStats(litters(x, { from: r[0], to: to })), c = all.close;

    var trust = [];
    if (!all.balanced) trust.push('the animal count does not balance (' + (all.gap > 0 ? '+' : '') + all.gap + ')');
    if (c.unsorted) trust.push(fmt(c.unsorted) + ' older pups still need sorting');
    if (un.length) trust.push(un.length + ' pinky entries are not yet marked as born here or brought in');
    var acts = [];
    if (late.length) acts.push('Close ' + late.length + ' pregnancies that are past their due date.');
    if (c.unsorted) acts.push('Sort ' + fmt(c.unsorted) + ' pups that passed the adult age.');
    if (un.length) acts.push('Mark ' + un.length + ' pinky entries (' + fmt(unN) + ' pups) as born here or brought in.');
    if (fz.daysSupply > 180) acts.push('The freezer holds about ' + fmt(fz.daysSupply) + ' days of supply at the last 30 days’ rate. Consider breeding less.');
    var err = ck.filter(function (k) { return k.sev === 'error'; }); if (err.length) acts.push('Fix ' + sum(err.map(function (k) { return k.items.length; })) + ' records with errors (Reports › Data checks).');

    var diff = prev ? c.confirmed - prev.close.confirmed : null;
    var lead = 'The colony had ' + fmt(c.confirmed) + ' confirmed animals on ' + nice(to) + (diff == null ? '' : ', ' + (diff === 0 ? 'the same as' : fmt(Math.abs(diff)) + (diff > 0 ? ' more than' : ' fewer than')) + ' at the end of the month before') + '. ' + fmt(all.births) + ' were recorded as born and ' + fmt(all.intakes) + ' as brought in; ' + fmt(all.used + all.frozen) + ' were used or frozen and ' + fmt(all.died) + ' died.';
    var body = '<div style="' + S.sec + '"><p style="margin:0 0 10px;">' + esc(lead) + '</p><p style="margin:0;padding:10px 12px;background:' + (trust.length ? '#fdf3dc' : '#e4f4ea') + ';"><b>' + (trust.length ? 'Read with care: ' : 'Records are complete: ') + '</b>' + esc(trust.length ? trust.join('; ') + '.' : 'every animal is accounted for.') + '</p></div>';
    if (acts.length) body += sec('What needs doing', '<ul style="margin:0;padding-left:20px;">' + acts.map(function (a) { return '<li style="margin:0 0 6px;">' + esc(a) + '</li>'; }).join('') + '</ul>');
    var hs = history(x, to, 8);
    if (hs.length > 1) body += sec('Animals on record, last ' + hs.length + ' weeks', sizeBars(hs) + note('Each bar is the last day of a week. Adults before a tray was first counted are worked back from later changes.')) + sec('In and out, week by week', flowBars(hs) + note('Upper bar: animals added. Lower bar: animals taken out. Moves between trays are left out.'));
    var many = sps.length > 1, cols = many ? each.concat([all]) : [all], heads = many ? sps.map(function (s) { return x.sp[s.id].name; }).concat(['Total']) : ['Animals'];
    body += sec('Animals in and out', table([''].concat(heads), ledgerRows(cols)) + note('Counts every animal on record, including ' + fmt(c.unsorted) + ' older pups not yet sorted.' + (all.preRecords ? ' Records began on ' + nice(x.first) + ', so the starting number is an estimate.' : '')));
    var so = stageOrder(x), sr = so.map(function (s) { return [s].concat(cols.map(function (k) { return fmt((k.close.stages[s] || 0) + (sps.some(function (p) { return x.sp[p.id].last === s; }) ? k.close.adults : 0)); })); });
    sr.push(['Older pups to sort'].concat(cols.map(function (k) { return fmt(k.close.unsorted); }))); sr.push(['Trays with animals'].concat(cols.map(function (k) { return k.close.occupied + ' of ' + k.close.trays; })));
    body += sec('Who is in the trays', table([''].concat(heads), sr));
    var av = function (f) { return back.length ? fmt(mean(back.map(f))) : '—'; }, pv = function (f) { return prev ? fmt(f(prev)) : '—'; };
    var cmp = [['Confirmed animals', function (l) { return l.close.confirmed; }], ['Born here', function (l) { return l.births; }], ['Brought in', function (l) { return l.intakes; }], ['Used for feeding', function (l) { return l.used; }], ['Frozen', function (l) { return l.frozen; }], ['Died', function (l) { return l.died; }]].map(function (q) { return [q[0], fmt(q[1](all)), pv(q[1]), av(q[1])]; });
    body += sec('Compared with before', table(['', partial ? 'So far' : 'This month', 'Last month', 'Average*'], cmp) + note('*Average of up to 3 earlier full months with records (' + back.length + ' available).'));
    body += sec('Breeding', table(['', ''], [['Litters born', fmt(all.litters)], ['Pups per litter', ls.n ? ls.mean.toFixed(1) + (ls.lo != null ? ' (likely ' + ls.lo.toFixed(1) + '–' + ls.hi.toFixed(1) + ')' : '') : '—'], ['Trays due in the next 4 weeks', fmt(soon.length)], ['Pregnancies past due', fmt(late.length)], ['Pinky entries to review', un.length + ' (' + fmt(unN) + ' pups)']]));
    var causes = Object.keys(all.cause).map(function (k) { return [k, fmt(all.cause[k])]; });
    body += sec('Deaths', (causes.length ? table(['Cause', 'Animals'], causes) : '<p style="margin:0;">No deaths were recorded.</p>') + note(all.deathRate == null ? '' : all.deathRate.toFixed(2) + ' deaths per 1,000 animal-days. A very low rate usually means that some deaths are not being logged.') + (function (q) { return note('Deaths were checked on ' + q.checked + ' of ' + q.days + ' days (a death recorded, or "none today" confirmed).'); })(deathDays(x, r[0], to)));
    var fr = Object.keys(fz.stock).filter(function (k) { return fz.stock[k]; }).map(function (k) { var p = k.split('|'); return [(x.sp[p[0]] || { name: 'Unknown' }).name + ' ' + p[1], fmt(fz.stock[k])]; });
    body += sec('Freezer', table(['', 'Animals'], [['At the start', fmt(fz.opening)], ['Frozen from trays', '+' + fmt(fz.inTrays)], ['Added directly', '+' + fmt(fz.inDirect)], ['Taken out', '−' + fmt(fz.out)], Object.assign(['At the end', fmt(fz.total)], { bold: 1 })]) + '<div style="height:12px"></div>' + table(['In stock now', 'Animals'], fr.concat(fz.chicks ? [['Chicks (counted separately)', fmt(fz.chicks)]] : [])) + note((fz.daysSupply == null ? 'Nothing was taken out in the last 30 days.' : 'About ' + fmt(fz.daysSupply) + ' days of supply at the last 30 days’ rate.') + (fz.oldest != null ? ' Oldest stock: ' + nice(fz.oldest) + ', if the oldest is used first.' : '')));
    var fc = forecast(x, to, { weeks: 4, runs: 200 });
    if (fc) body += sec('Young stock, next 4 weeks', table(['Week of', 'Most likely', 'Likely range'], fc.slice(1).map(function (p) { return [nice(p.day), fmt(p.mid), fmt(p.lo) + '–' + fmt(p.hi)]; })) + note('Assumes that recent weeks continue. Pups under the adult age only.'));
    var sh = x.shelfList.slice().sort(function (a, b) { return num(a.sortOrder) - num(b.sortOrder); }).map(function (s) { var k = census(x, to, function (t) { return t.shelfId === s.id; }); var o = [s.name, k.occupied + '/' + k.trays, fmt(k.adults), fmt(k.young), fmt(k.unsorted)]; o.bar = [s.name, [[[k.adults, INK.adults], [k.young, INK.young], [k.unsorted, INK.unsorted]]], fmt(k.onRecord)]; return o; });
    if (sh.length) body += sec('By shelf', bars(sh.map(function (o) { return o.bar; }), [['Adults', INK.adults], ['Young', INK.young], ['Older pups to sort', INK.unsorted]]) + '<div style="height:12px"></div>' + table(['Shelf', 'In use', 'Adults', 'Young', 'To sort'], sh));
    if (ck.length) body += sec('Data checks', table(['Check', 'Records'], ck.map(function (k) { return [k.label, String(k.items.length)]; })));
    return { subject: 'Colony report — ' + name + (partial ? ' (so far)' : ''), html: shell('Colony report', name + (partial ? ', up to ' + nice(to) : ''), body, 'RAT-TRACK. Numbers come from the records entered in the app.'), text: lead + (acts.length ? '\n\nWhat needs doing:\n- ' + acts.join('\n- ') : ''), balanced: all.balanced, ledger: all };
  }

  function weeklyDigest(D, day) {
    var x = build(D), L = ledger(x, day - 6, day), pg = pregnancies(x, day), due = pg.filter(function (p) { return p.late != null && p.late <= 0 && p.late > -8; }), late = pg.filter(function (p) { return p.late > 4; }), un = unreviewed(x), fz = freezer(x, day - 6, day);
    var sorted = x.trayList.map(function (t) { return { t: t, c: trayCensus(x, t, day) }; }).filter(function (o) { return o.c.unsorted; }).sort(function (a, b) { return b.c.unsorted - a.c.unsorted; });
    var body = sec('This week', table(['', ''], [['Confirmed animals', fmt(L.close.confirmed)], ['Born / brought in', fmt(L.births) + ' / ' + fmt(L.intakes)], ['Used / frozen', fmt(L.used) + ' / ' + fmt(L.frozen)], ['Died', fmt(L.died)], ['Days checked for deaths', deathDays(x, day - 6, day).checked + ' of 7'], ['Freezer stock', fmt(fz.total)]]));
    var hs = history(x, day, 8); if (hs.length > 1) body += sec('Animals on record', sizeBars(hs)) + sec('In and out, week by week', flowBars(hs) + note('Upper bar: added. Lower bar: taken out.'));
    body += sec('Due in the next 7 days', due.length ? table(['Tray', 'Due'], due.map(function (p) { return [p.tray.name, nice(p.due)]; })) : '<p style="margin:0;">Nothing is due.</p>');
    var todo = []; if (late.length) todo.push(['Pregnancies past due', late.length + ' trays']); if (sorted.length) todo.push(['Older pups to sort', fmt(L.close.unsorted) + ' in ' + sorted.length + ' trays']); if (un.length) todo.push(['Pinky entries to review', String(un.length)]);
    if (todo.length) body += sec('Waiting', table(['', ''], todo) + (sorted.length ? note('Start with trays ' + sorted.slice(0, 8).map(function (o) { return o.t.name + ' (' + o.c.unsorted + ')'; }).join(', ') + '.') : ''));
    return { subject: 'This week in the colony — ' + nice(day), html: shell('This week in the colony', nice(day - 6) + ' to ' + nice(day), body, 'RAT-TRACK weekly summary.'), text: 'Confirmed animals: ' + L.close.confirmed };
  }

  function annualReport(D, y, today) {
    var x = build(D), rows = [], hb = [], T = { b: 0, i: 0, u: 0, f: 0, d: 0 };
    for (var m = 1; m <= 12; m++) { var r = monthRange(y, m); if (r[1] < x.first || r[0] > today) continue; var L = ledger(x, r[0], Math.min(r[1], today)); T.b += L.births; T.i += L.intakes; T.u += L.used; T.f += L.frozen; T.d += L.died; rows.push([MON[m - 1], fmt(L.births), fmt(L.intakes), fmt(L.used), fmt(L.frozen), fmt(L.died), fmt(L.close.confirmed)]); hb.push({ label: MON[m - 1], added: L.births + L.intakes, frozen: L.frozen, used: L.used, died: L.died, alive: L.close.confirmed }); }
    var t = ['Year', fmt(T.b), fmt(T.i), fmt(T.u), fmt(T.f), fmt(T.d), '']; t.bold = 1; rows.push(t);
    return { subject: 'Colony report — ' + y, html: shell('Colony report', String(y), sec('Confirmed animals at the end of each month', bars(hb.map(function (h) { return [h.label, [[[h.alive, INK.adults]]], fmt(h.alive)]; }))) + sec('In and out each month', bars(hb.map(function (h) { return [h.label, [[[h.added, INK.added]], [[h.frozen, INK.frozen], [h.used, INK.used], [h.died, INK.died]]], '+' + fmt(h.added) + ' / −' + fmt(h.frozen + h.used + h.died)]; }), [['Born or brought in', INK.added], ['Frozen', INK.frozen], ['Fed', INK.used], ['Died', INK.died]])) + sec('Month by month', '<div style="overflow-x:auto">' + table(['', 'Born', 'In', 'Used', 'Frozen', 'Died', 'Alive'], rows) + '</div>' + note('“Alive” is confirmed animals at the end of each month. Months without records are left out.')), 'RAT-TRACK yearly summary.'), text: 'Colony report ' + y };
  }

  /* ---------- research export: tidy tables, one row per thing ---------- */
  function research(D, day) {
    var x = build(D), tn = function (id) { return (x.trays[id] || {}).name || ''; }, sn = function (id) { return ((x.shelves[(x.trays[id] || {}).shelfId]) || {}).name || ''; }, un = {}; unreviewed(x).forEach(function (c) { un[c.id] = 1; });
    var T = {};
    T.groups = [['group_id', 'species', 'tray_id', 'tray', 'shelf', 'origin', 'origin_confirmed', 'birth_date', 'birth_date_exact', 'entry_date', 'entry_stage', 'n_start', 'dam', 'females_in_tray', 'weaned_date', 'n_weaned', 'n_left', 'recorded_by']].concat(x.cohorts.map(function (c) { return [c.id, c.spId, c.trayId, tn(c.trayId), sn(c.trayId), c.kind, un[c.id] ? 0 : 1, d10(c.r.birthDate), c.kind === 'birth' ? 1 : 0, c.entry == null ? '' : fromDn(c.entry), c.entryStage, c.n0, c.r.dam, c.r.damsInTray, d10(c.r.weanedOn), c.r.weanedCount, cohortNet(c, day), c.r.by]; }));
    T.exits = [['exit_id', 'group_id', 'species', 'tray_id', 'date', 'age_days', 'stage', 'n', 'n_male', 'n_female', 'fate', 'cause', 'from', 'recorded_by']].concat(x.rem.map(function (r) { return [r.r.id, r.r.cohortId, r.spId, r.r.trayId, fromDn(r.day), r.c && r.c.born != null ? r.day - r.c.born : '', r.stage, r.n, r.r.males, r.r.females, r.reason, r.r.cause, r.freezerOnly ? 'freezer_only' : r.tally ? 'adults' : r.c ? 'group' : 'unlinked', r.r.by]; }));
    T.events = [['event_id', 'type', 'date', 'tray_id', 'shelf_id', 'group_id', 'males', 'females', 'n', 'value', 'value2', 'reason', 'note', 'recorded_by']].concat(x.events.map(function (e) { return [e.id, e.type, d10(e.date), e.trayId, e.shelfId, e.cohortId, e.males, e.females, e.count, e.value, e.value2, e.reason, e.note, e.by]; }));
    T.freezer_out = [['use_id', 'date', 'species', 'stage', 'n', 'recorded_by']].concat(x.uses.map(function (u) { return [u.id, d10(u.date), u.speciesId, u.stage, num(u.count), u.by]; }));
    T.daily = [['date', 'species', 'adults', 'young', 'unsorted']]; x.species.forEach(function (s) { for (var d = x.first; d <= day; d++) { var c = census(x, d, function (t) { return t.speciesId === s.id; }); T.daily.push([fromDn(d), s.id, c.adults, c.young, c.unsorted]); } });
    T.dictionary = [['table', 'column', 'meaning']].concat(DICT.map(function (l) { return l.split('|'); }));
    return T;
  }
  var DICT = [
    'groups|group_id|One row for each group of animals that entered a tray together (a litter, a purchase or a move)',
    'groups|origin|birth = born here; intake = brought in; transfer = moved from another tray; found = found at a count',
    'groups|origin_confirmed|0 = a pinky entry logged as an intake that nobody has reviewed; it may be a litter born here',
    'groups|birth_date|Birth date. Estimated from the stage on arrival unless birth_date_exact is 1',
    'groups|entry_date, entry_stage|When the group entered the records, and its stage then',
    'groups|n_start, n_left|Animals at entry, and animals not yet recorded as leaving',
    'groups|dam|Mother ID, if known. Blank = unknown',
    'groups|females_in_tray|Adult females in the tray at birth. More than 1 = the mother is uncertain',
    'groups|weaned_date, n_weaned|Weaning date and pups alive at weaning. Blank = not recorded, never 0',
    'exits|age_days|Date of exit minus birth date. Blank for adults taken from the tray number',
    'exits|n_male, n_female|Blank = not recorded',
    'exits|fate|Feeding, Frozen, FrozenBefore (already in the freezer log), Dead, Sold, Transfer, Unaccounted, Matured or AlreadyCounted (became an adult; not a loss), Other',
    'exits|from|group = from a group; adults = from the tray adult number; freezer_only = never in a tray, exclude from colony analysis; unlinked = source unknown',
    'events|type|adult = change to the adult number; preg = pregnancy result; count = tray check; wean = weaning; weight = n animals weighing value grams in total; env = shelf reading',
    'events|value, value2|env: temperature in C and humidity in %. weight: total grams. count: number expected before the check',
    'freezer_out|n|Animals taken out of the freezer',
    'daily|adults, young, unsorted|Animals on record at the end of each day. Adults before a tray was first counted are reconstructed from later changes',
    'all|recorded_by|Name set on the phone that made the entry',
    'all|general|The tray is the independent unit. Pups in one litter, and litters in one tray, are not independent observations'
  ];
  function csv(rows) { return rows.map(function (r) { return r.map(function (v) { v = v == null ? '' : String(v); if (/^[=+@\t\r]/.test(v) || (/^-/.test(v) && isNaN(v))) v = "'" + v; return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }).join(','); }).join('\n'); }

  return { history: history, dueByWeek: dueByWeek, same: same, deathDays: deathDays, d10: d10, dn: dn, fromDn: fromDn, nice: nice, num: num, esc: esc, title: title, fmt: fmt, INTERNAL: INTERNAL, USED: USED, isChick: isChick, kind: kind, build: build, stageAt: stageAt, cohortNet: cohortNet, trayCensus: trayCensus, census: census, ledger: ledger, freezer: freezer, pregnancies: pregnancies, unreviewed: unreviewed, litters: litters, checks: checks, litterStats: litterStats, compare: compare, traysNeeded: traysNeeded, FROZEN: FROZEN, fate: fate, control: control, weekly: weekly, forecast: forecast, backtest: backtest, stageOrder: stageOrder, monthRange: monthRange, monthlyReport: monthlyReport, weeklyDigest: weeklyDigest, annualReport: annualReport, research: research, csv: csv };
})();
if (typeof module !== 'undefined') module.exports = Core;
// ==== CORE END ====
