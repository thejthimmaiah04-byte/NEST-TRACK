/* =========================================================================
   Rodent Breeding Monitor — offline-first tracker with Google Sheets sync
   ========================================================================= */

'use strict';

/* ------------------------------------------------------------------ *
 *  Constants & helpers
 * ------------------------------------------------------------------ */
const LS_KEY          = 'rbm.state.v1';

/* ── IndexedDB mirror (Layer 1 redundancy) ────────────────────────────────── *
 * Writes alongside localStorage so either store can recover the other.
 * All calls are fire-and-forget; IDB errors never block the UI.            */
const IDB_NAME  = 'rattrack-v1';
const IDB_STORE = 'state';
const IDB_KEYS  = 'keys';    // object store for API key — never touches localStorage
let _idb = null;
const IDB_HIST  = 'history'; // object store name for version snapshots
const HIST_MAX  = 10;        // rolling window — one slot per day, 10 days

// Runtime cache for the API key loaded from IndexedDB.
// Kept in memory only — never serialised into state or localStorage.
let _apiKey = '';

function _openIDB() {
  if (_idb) return Promise.resolve(_idb);
  return new Promise((res, rej) => {
    const req = indexedDB.open(IDB_NAME, 4); // v4: added 'keys' store for API key
    req.onupgradeneeded = e => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
      if (db.objectStoreNames.contains(IDB_HIST)) db.deleteObjectStore(IDB_HIST);
      db.createObjectStore(IDB_HIST); // out-of-line key (dateKey string)
      if (!db.objectStoreNames.contains(IDB_KEYS)) db.createObjectStore(IDB_KEYS);
    };
    req.onsuccess = e => { _idb = e.target.result; res(_idb); };
    req.onerror   = () => rej(req.error);
  });
}

// Reads the API key from IDB (falls back to '' if IDB is blocked or key absent).
async function _idbGetKey() {
  try {
    const db = await _openIDB();
    return new Promise(res => {
      const req = db.transaction(IDB_KEYS, 'readonly').objectStore(IDB_KEYS).get('apiKey');
      req.onsuccess = () => res(req.result || '');
      req.onerror   = () => res('');
    });
  } catch { return ''; }
}

// Writes the API key to IDB (fire-and-forget; errors are swallowed).
async function _idbSetKey(k) {
  try {
    const db = await _openIDB();
    return new Promise(res => {
      const tx = db.transaction(IDB_KEYS, 'readwrite');
      tx.objectStore(IDB_KEYS).put(k, 'apiKey');
      tx.oncomplete = () => res(true);
      tx.onerror    = () => res(false);
    });
  } catch { return false; }
}

/* ── Version history (daily snapshots) ────────────────────────────────────── *
 * One slot per calendar day. Today's slot is overwritten on every save so it *
 * always reflects the latest state of the day. Keeps last 10 days.           */
let _snapshotTimer = null;

function _todayKey() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0');
}

function scheduleVersionSnapshot(label) {
  clearTimeout(_snapshotTimer);
  _snapshotTimer = setTimeout(() => _commitSnapshot(label), 1500);
}

function _commitSnapshot(label) {
  _snapshotTimer = null;
  let raw;
  try { raw = localStorage.getItem(LS_KEY); } catch(e) {}
  if (!raw) return;
  const dateKey = _todayKey();
  const entry = { dateKey, savedAt: Date.now(), label: label || 'change', state: raw };
  _openIDB().then(db => {
    const tx    = db.transaction(IDB_HIST, 'readwrite');
    const store = tx.objectStore(IDB_HIST);
    // Overwrite today's slot (keyed by dateKey)
    store.put(entry, dateKey);
    // Prune days beyond rolling 10-day window
    const allReq = store.getAllKeys();
    allReq.onsuccess = () => {
      const keys = (allReq.result || []).slice().sort(); // ascending date strings
      const excess = keys.length - HIST_MAX;
      if (excess > 0) keys.slice(0, excess).forEach(k => store.delete(k));
    };
  }).catch(() => {});
}

function _timeAgo(ms) {
  const s = Math.floor(ms / 1000);
  if (s < 60)   return s + 's ago';
  if (s < 3600) return Math.floor(s / 60) + 'm ago';
  if (s < 86400) return Math.floor(s / 3600) + 'h ago';
  return Math.floor(s / 86400) + 'd ago';
}

function renderVersionHistory() {
  const container = $('#version-history-list');
  if (!container) return;
  container.innerHTML = '<p class="small muted">Loading…</p>';
  _openIDB().then(db => {
    const tx  = db.transaction(IDB_HIST, 'readonly');
    const req = tx.objectStore(IDB_HIST).getAll();
    req.onsuccess = () => {
      const entries = (req.result || []).slice().reverse(); // newest first
      if (!entries.length) {
        container.innerHTML = '<p class="small muted">No history yet — a daily snapshot is saved automatically.</p>';
        return;
      }
      const today = _todayKey();
      container.innerHTML = entries.map(e => {
        const dateKey = e.dateKey || today;
        const isToday = dateKey === today;
        const d = new Date(e.savedAt);
        const dateLabel = isToday
          ? 'Today'
          : d.toLocaleDateString([], { weekday:'short', month:'short', day:'numeric' });
        const timeLabel = d.toLocaleTimeString([], { hour:'2-digit', minute:'2-digit' });
        return `<div class="ver-row">
          <div class="ver-meta">
            <span class="ver-time">${dateLabel}</span>
            <span class="ver-ago">${timeLabel}</span>
          </div>
          <button class="btn sm" data-act="restore-version" data-datekey="${esc(e.dateKey || today)}">Restore</button>
        </div>`;
      }).join('');
    };
    req.onerror = () => { container.innerHTML = '<p class="small muted">Could not load history.</p>'; };
  }).catch(() => { container.innerHTML = '<p class="small muted">IndexedDB unavailable.</p>'; });
}
function idbPut(key, value) {
  _openIDB().then(db => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put(value, key);
  }).catch(() => {});
}
function idbGet(key) {
  return _openIDB().then(db => new Promise((res, rej) => {
    const tx  = db.transaction(IDB_STORE, 'readonly');
    const req = tx.objectStore(IDB_STORE).get(key);
    req.onsuccess = () => res(req.result);
    req.onerror   = () => rej(req.error);
  })).catch(() => null);
}
const STAGE_COLORS    = ['--s0','--s1','--s2','--s3','--s4'];
const DEATH_CAUSES    = ['Unknown','Fight','Eaten','Disease','Flooding','Dystocia','Cannibalism','Hypothermia','Age/Natural','Culled','Lump','Water Level'];
const WIZ_DEATH_CAUSES = ['Lump','Unknown','Fight','Disease','Water Level','Eaten'];
const STAGE_HEX       = ['#fb7185','#facc15','#94a3b8','#e2c97e','#fb923c'];
const SYNC_DEBOUNCE   = 4000;   // ms after last edit before auto-uploading
const AUTO_PULL_MS    = 300000; // background pull interval (5 min — visibilitychange handles freshness)
const SYNC_TIMEOUT_MS = 45000;  // Apps Script cold-start can take 30-40s
const SYNC_FAIL_PAUSE = 3;      // pause auto-pull after this many consecutive failures

const $   = (sel, root = document) => root.querySelector(sel);
const $$  = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const uid = () => {
  const arr = new Uint32Array(2);
  crypto.getRandomValues(arr);
  return 'r' + Date.now().toString(36) + arr[0].toString(36) + arr[1].toString(36);
};
const now = () => Date.now();
const _localYMDStr = d => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
const todayISO = () => _localYMDStr(new Date());
// Store dates as yyyymmdd (e.g. "20260802")
const toYMD     = d  => _localYMDStr(d).replace(/-/g,'');
// Parse "20260802", "2026-08-02", or full ISO timestamp → local-timezone Date
const parseYMD  = s  => { s=String(s||''); if(/^\d{8}$/.test(s)) s=s.slice(0,4)+'-'+s.slice(4,6)+'-'+s.slice(6,8); if(s.length>10) { const d=new Date(s); if(!isNaN(d)) return new Date(d.getFullYear(),d.getMonth(),d.getDate()); s=s.slice(0,10); } return new Date(s?s+'T00:00:00':NaN); };
// "20260802" → "2026-08-02" for <input type="date">
const ymdToInput = s => { s=String(s||''); return /^\d{8}$/.test(s)?s.slice(0,4)+'-'+s.slice(4,6)+'-'+s.slice(6,8):s; };
// Normalize any date string to yyyymmdd for lexicographic comparison
const normYMD   = s  => toYMD(parseYMD(s));

const esc = s => String(s ?? '').replace(/[&<>"']/g, c =>
  ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

// Returns true if dateStr (any supported format) is a plausible colony date (2015–2040)
function isValidDate(dateStr) {
  if (!dateStr) return false;
  const d = parseYMD(dateStr);
  if (isNaN(d.getTime())) return false;
  const y = d.getFullYear();
  return y >= 2015 && y <= 2040;
}

function daysBetween(fromDateStr, toDate = new Date()) {
  const a = parseYMD(fromDateStr); // handles both formats
  const b = new Date(toDate.getFullYear(), toDate.getMonth(), toDate.getDate());
  return Math.floor((b - a) / 86400000);
}
function addDays(date, n) { const d = new Date(date); d.setDate(d.getDate() + n); return d; }
function fmtDate(d) {
  return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0');
}
function fmtDisplayDate(str) {
  // Convert yyyy-mm-dd string to "27 Oct 2026" for user-facing display
  if (!str || str.length < 10) return str;
  const [y, mo, day] = str.split('-');
  const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const m = parseInt(mo, 10) - 1;
  return `${parseInt(day, 10)} ${months[m] || mo} ${y}`;
}
function fmtTimestamp(ms) {
  const d = new Date(ms);
  const ymd = d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0');
  const hm  = String(d.getHours()).padStart(2,'0') + '-' + String(d.getMinutes()).padStart(2,'0');
  return ymd + ': ' + hm;
}

// Returns { males, females } for the adult population of a tray.
// Source of truth: tray.adultMales / tray.adultFemales (set via Save in modal or auto-updated on transfer).
// Legacy fallback for trays not yet migrated: sum cohort males/females (no removal subtraction).
function trayAdultSex(trayId, sp) {
  const tray = byId('trays', trayId);
  if (!tray) return null;
  if (tray.adultMales != null || tray.adultFemales != null) {
    return { males: Number(tray.adultMales) || 0, females: Number(tray.adultFemales) || 0 };
  }
  if (!sp?.stages?.length) return null;
  const lastStage = [...sp.stages].sort((a, b) => (b.startDay||0) - (a.startDay||0))[0]?.name;
  if (!lastStage) return null;
  const today = new Date();
  let males = 0, females = 0, tracked = false;
  for (const c of live('cohorts')) {
    if (c.trayId !== trayId || cohortNet(c, today) <= 0) continue;
    if (stageIndexAt(c, today).name !== lastStage) continue;
    if (c.males == null && c.females == null) continue;
    tracked = true;
    males   += Number(c.males) || 0;
    females += Number(c.females) || 0;
  }
  return tracked ? { males, females } : null;
}

// One-time migration: backfill speciesId on bulk-intake frozen records that lost it
// through a Google Sheets sync round-trip (old schema didn't include speciesId).
// Only runs when exactly one species exists so attribution is unambiguous.
function migrateFrozenIntakeSpecies() {
  const sp = live('species');
  if (!sp.length) return;
  // Find which species has attributed frozen bulk-intake records
  let spId;
  if (sp.length === 1) {
    spId = sp[0].id;
  } else {
    // Use species that owns ALL currently-attributed frozen records (removal has speciesId)
    const attrIds = new Set(
      state.removals
        .filter(r => !r.deleted && r.reason === 'Frozen' && r.speciesId && !r.cohortId && !r.trayId)
        .map(r => r.speciesId)
    );
    if (attrIds.size === 1) spId = [...attrIds][0];
    else return; // ambiguous — skip
  }
  let dirty = false;
  for (const r of state.removals) {
    if (r.deleted || r.reason !== 'Frozen' || r.speciesId) continue;
    if (r.cohortId || r.trayId) continue; // only bulk-intake records
    r.speciesId = spId;
    r.updatedAt = now();
    dirty = true;
  }
  if (dirty) saveState();
}

// One-time migration: promote cohort-level sex data → tray.adultMales/adultFemales
function migrateTraySexData() {
  let dirty = false;
  for (const tray of live('trays')) {
    if (tray.adultMales != null || tray.adultFemales != null) continue;
    const sp = byId('species', tray.speciesId);
    if (!sp?.stages?.length) continue;
    const lastStage = [...sp.stages].sort((a, b) => (b.startDay||0) - (a.startDay||0))[0]?.name;
    if (!lastStage) continue;
    const today = new Date();
    let males = 0, females = 0, tracked = false;
    for (const c of live('cohorts')) {
      if (c.trayId !== tray.id || cohortNet(c, today) <= 0) continue;
      if (stageIndexAt(c, today).name !== lastStage) continue;
      if (c.males == null && c.females == null) continue;
      tracked = true;
      const rems = live('removals').filter(r => r.cohortId === c.id);
      const remM = rems.reduce((s, r) => s + (Number(r.males) || 0), 0);
      const remF = rems.reduce((s, r) => s + (Number(r.females) || 0), 0);
      males   += Math.max(0, (Number(c.males) || 0) - remM);
      females += Math.max(0, (Number(c.females) || 0) - remF);
    }
    if (tracked) { tray.adultMales = males; tray.adultFemales = females; dirty = true; }
  }
  if (dirty) saveState();
}

function migrateTrayNamePrefixes() {
  let dirty = false;
  for (const tray of live('trays')) {
    const shelf = byId('shelves', tray.shelfId);
    if (!shelf) continue;
    const shelfLetter = shelf.name.trim()[0]?.toUpperCase();
    if (!shelfLetter) continue;
    const m = tray.name.match(/^([A-Za-z]+)-(\d+.*)$/);
    if (!m) continue;
    if (m[1].toUpperCase() !== shelfLetter) {
      tray.name = `${shelfLetter}-${m[2]}`;
      dirty = true;
    }
  }
  if (dirty) saveState();
}

// One-time migration: H shelf trays were numbered starting at 16 after G trays were
// renamed from H- to G- prefix. Renumber H-16..H-30 → H-1..H-15.
function migrateTrayHRenumber() {
  let dirty = false;
  for (const tray of live('trays')) {
    const m = tray.name.match(/^H-(\d+)$/);
    if (!m) continue;
    const num = parseInt(m[1]);
    if (num >= 16) {
      tray.name = `H-${num - 15}`;
      dirty = true;
    }
  }
  if (dirty) saveState();
}

// Returns current adult count for a tray.
// When sex is tracked (tray.adultMales/adultFemales set), sex sum IS the count.
// Falls back to cohort-based count otherwise.
function trayAdultCount(tray, sp) {
  if (!tray) return 0;
  if (tray.adultMales != null || tray.adultFemales != null) {
    return (Number(tray.adultMales) || 0) + (Number(tray.adultFemales) || 0);
  }
  if (!sp?.stages?.length) return 0;
  const lastStage = [...sp.stages].sort((a, b) => (b.startDay||0) - (a.startDay||0))[0]?.name;
  if (!lastStage) return 0;
  const today = new Date();
  let count = 0;
  for (const c of live('cohorts')) {
    if (c.trayId !== tray.id || cohortNet(c, today) <= 0) continue;
    if (stageIndexAt(c, today).name !== lastStage) continue;
    count += cohortNet(c, today);
  }
  return count;
}

// Returns Map<stage, count> of animals currently in the freezer
function frozenByStage() {
  const m = new Map();
  live('removals').filter(r => r.reason === 'Frozen' && r.stage && r.itemType !== 'chick' && r.stage !== 'Chick').forEach(r => {
    m.set(r.stage, (m.get(r.stage) || 0) + (r.count || 0));
  });
  live('frozen_uses').filter(u => u.stage && u.itemType !== 'chick' && u.stage !== 'Chick').forEach(u => {
    m.set(u.stage, (m.get(u.stage) || 0) - (u.count || 0));
  });
  for (const [k, v] of m) if (v <= 0) m.delete(k);
  return m;
}

// Returns Map<spId, Map<stageName, count>>
function frozenBySpeciesStage() {
  const resolveSpId = r => (r.speciesId || null)
    || byId('cohorts', r.cohortId)?.speciesId
    || byId('trays',   r.trayId)?.speciesId
    || null;

  const m = new Map();
  live('removals').filter(r => r.reason === 'Frozen' && r.stage && r.itemType !== 'chick' && r.stage !== 'Chick').forEach(r => {
    const spId = resolveSpId(r); if (!spId) return;
    if (!m.has(spId)) m.set(spId, new Map());
    const sm = m.get(spId);
    sm.set(r.stage, (sm.get(r.stage) || 0) + (r.count || 0));
  });
  live('frozen_uses').filter(u => u.stage && u.itemType !== 'chick' && u.stage !== 'Chick').forEach(u => {
    const spId = u.speciesId || null;
    if (spId && m.has(spId)) {
      const sm = m.get(spId);
      sm.set(u.stage, (sm.get(u.stage) || 0) - (u.count || 0));
    } else {
      // legacy use with no speciesId — deduct from first species that has this stage
      for (const sm of m.values()) {
        if (sm.has(u.stage)) { sm.set(u.stage, sm.get(u.stage) - (u.count || 0)); break; }
      }
    }
  });
  for (const [spId, sm] of m) {
    for (const [stage, v] of sm) if (v <= 0) sm.delete(stage);
    if (!sm.size) m.delete(spId);
  }
  return m;
}

// Total frozen count across all stages
function totalFrozen() {
  let t = 0;
  frozenByStage().forEach(v => t += v);
  return t;
}

// Returns chick count from direct intake only (itemType: 'chick')
function chicksInFreezer() {
  const intakes = live('removals').filter(r => r.itemType === 'chick').reduce((s, r) => s + (r.count || 0), 0);
  const uses    = live('frozen_uses').filter(u => u.itemType === 'chick').reduce((s, u) => s + (u.count || 0), 0);
  return Math.max(0, intakes - uses);
}

// Returns [{sp, count}] for species with a positive frozen balance
function frozenStock() {
  const totals = {};
  live('removals').filter(r => r.reason === 'Frozen').forEach(r => {
    // support direct intakes (speciesId on removal) and cohort-based removals
    const spId = r.speciesId || byId('cohorts', r.cohortId)?.speciesId || byId('trays', r.trayId)?.speciesId;
    if (!spId) return;
    totals[spId] = (totals[spId] || 0) + (r.count || 0);
  });
  live('frozen_uses').forEach(u => {
    if (!u.speciesId) return;
    totals[u.speciesId] = (totals[u.speciesId] || 0) - (u.count || 0);
  });
  return Object.entries(totals)
    .map(([spId, count]) => ({ sp: byId('species', spId), count }))
    .filter(x => x.count > 0);
}

// Green = ideal (1♂ : target♀); Yellow = workable (1♂ : target±1♀); Red = everything else
// Red triggers: no males, no females, more than 1 male, ratio too far off
function ratioStatus(males, females, ratio) {
  if (!males || males === 0) return 'off';   // no males → red
  if (!females || females === 0) return 'off'; // no females → red
  if (males > 1) return 'off';               // more than 1 male → red
  // Parse legacy string format: "{males=1.0, females=3.0}"
  if (typeof ratio === 'string') {
    const m = ratio.match(/males[=:](\d+\.?\d*)/);
    const f = ratio.match(/females[=:](\d+\.?\d*)/);
    if (m && f) ratio = { males: parseFloat(m[1]), females: parseFloat(f[1]) };
    else ratio = null;
  }
  const target = ratio ? Math.round(ratio.females / (ratio.males || 1)) : 3;
  if (females === target)     return 'ok';    // ideal → green
  if (females === target - 1 || females === target + 1) return 'close'; // ±1 → yellow
  return 'off';                              // too far off → red
}
function stageColor(i) { return `var(${STAGE_COLORS[i % STAGE_COLORS.length]})`; }

/* ------------------------------------------------------------------ *
 *  State
 * ------------------------------------------------------------------ */
const ENTITIES = ['species','shelves','trays','cohorts','removals','frozen_uses'];
// Separate key so scriptUrl survives rbm.state.v1 wipes (browser clear-data, etc.)
const LS_SCRIPT_URL_KEY = 'rbm.scriptUrl';

let state = {
  species:[], shelves:[], trays:[], cohorts:[], removals:[], frozen_uses:[],
  meta: { scriptUrl:'', lastSync:0, forecastWeeks:8 },
  pending: {}
};

function _applyRaw(raw) {
  const p = JSON.parse(raw);
  state = Object.assign(state, p);
  for (const e of ENTITIES) state[e] = state[e] || [];
  state.meta    = Object.assign({ scriptUrl:'', lastSync:0, forecastWeeks:8 }, state.meta);
  state.pending = state.pending || {};
  // Restore scriptUrl from its dedicated key if the main state was wiped
  if (!state.meta.scriptUrl) {
    state.meta.scriptUrl = localStorage.getItem(LS_SCRIPT_URL_KEY) || '';
  }
}

function loadState() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) {
      _applyRaw(raw);
      idbPut('main', raw); // keep IDB in sync with localStorage
    } else {
      // localStorage empty — attempt async recovery from IndexedDB
      idbGet('main').then(saved => {
        if (saved) {
          try {
            _applyRaw(saved);
            localStorage.setItem(LS_KEY, saved); // restore LS from IDB
            toast('⚠ Restored from IndexedDB backup — data recovered', true);
            render();
            return;
          } catch(e2) { console.warn('IDB restore failed', e2); }
        }
        // Nothing in IDB either — check if we have a saved scriptUrl to auto-restore from Sheets
        const savedUrl = localStorage.getItem(LS_SCRIPT_URL_KEY) || '';
        if (savedUrl) {
          state.meta.scriptUrl = savedUrl;
          // lastSync stays 0 → init() will do a full pull from Sheets automatically
        }
      });
    }
  } catch(e) { console.warn('load failed', e); }
}

let _saveTimer = null;
let _savePending = false;

function _doSave() {
  _savePending = false;
  try {
    const serialized = JSON.stringify(state);
    if (serialized.length > 4_000_000) toast('⚠ Storage nearly full — export a backup now', true);
    localStorage.setItem(LS_KEY, serialized);
    if (state.meta.scriptUrl) localStorage.setItem(LS_SCRIPT_URL_KEY, state.meta.scriptUrl);
    idbPut('main', serialized);
  } catch(e) {
    console.warn('save failed', e);
    toast('⚠ Storage full — export a backup immediately!', true);
  }
}

function saveState() {
  if (!_savePending) { _savePending = true; _doSave(); } // immediate first write in a burst
  clearTimeout(_saveTimer);
  _saveTimer = setTimeout(() => { if (_savePending) _doSave(); _saveTimer = null; }, 500);
}

function seedExample() {
  const mouse = rec('species', { name:'Mouse', stages:[
    {name:'Pinky', startDay:0},{name:'Fuzzy', startDay:5},
    {name:'Hopper', startDay:10},{name:'Adult', startDay:21}
  ]});
  state.species.push(mouse);
  const shelf = rec('shelves', { name:'Shelf 1', sortOrder:0 });
  state.shelves.push(shelf);
  state.trays.push(rec('trays', { shelfId:shelf.id, name:'Tray 1', speciesId:mouse.id }));
  clearPending();
}

function rec(entity, fields) {
  return Object.assign({ id:uid(), updatedAt:now(), deleted:false }, fields);
}

// Readable ID generators
// Fix C9: check ALL records (including deleted) so IDs from deleted trays/species
// are never reused — reuse would let a new record inherit an old record's history.
function genTrayId(shelfId) {
  const shelf = byId('shelves', shelfId);
  const prefix = shelf ? shelf.name.trim()[0].toUpperCase() : 'T';
  let n = state.trays.filter(t => t.shelfId === shelfId).length + 1;
  while (state.trays.some(t => t.id === `${prefix}-${n}`)) n++;
  return `${prefix}-${n}`;
}
function genSpeciesId(name) {
  const base = name.trim().slice(0,3).toUpperCase().replace(/[^A-Z]/g,'') || 'SPP';
  if (!state.species.some(s => s.id === base)) return base;
  for (let i = 2; i < 20; i++) {
    const cand = base.slice(0,2) + i;
    if (!state.species.some(s => s.id === cand)) return cand;
  }
  return uid();
}

let _uploadTimer = null;
function scheduleUpload() {
  clearTimeout(_uploadTimer);
  _uploadTimer = setTimeout(() => {
    if (navigator.onLine && state.meta.scriptUrl && pendingCount() > 0 && !syncing)
      uploadChanges();
    _uploadTimer = null;
  }, SYNC_DEBOUNCE);
}

function touch(entity, record) {
  scheduleVersionSnapshot(entity);
  record.updatedAt = now();
  markPending(entity, record.id);
  saveState();
  markTabsDirty(); // data changed — all tabs need refresh on next visit
  renderSync();
  scheduleUpload();
}
function upsertLocal(entity, record) {
  const arr = state[entity];
  const i = arr.findIndex(r => r.id === record.id);
  if (i >= 0) arr[i] = record; else arr.push(record);
}
function removeRecord(entity, id) {
  const r = state[entity].find(x => x.id === id);
  if (!r) return;
  r.deleted = true;
  touch(entity, r);
}
function markPending(entity, id) {
  state.pending[entity] = state.pending[entity] || {};
  state.pending[entity][id] = true;
}
function clearPending() { state.pending = {}; }
function pendingCount() {
  return ENTITIES.reduce((n,e) => n + Object.keys(state.pending[e] || {}).length, 0);
}

const live  = entity => state[entity].filter(r => !r.deleted);
const byId  = (entity, id) => state[entity].find(r => r.id === id);
const speciesOf = obj => {
  if (!obj) return null;
  const exact = byId('species', obj.speciesId);
  if (exact && !exact.deleted) return exact;
  return null; // Don't silently return wrong species in multi-species setups
};

/* ------------------------------------------------------------------ *
 *  Domain calculations
 * ------------------------------------------------------------------ */
function cohortNet(cohort, asOf = new Date()) {
  const asYMD = toYMD(asOf);
  let removed = 0;
  for (const r of state.removals) {
    if (r.deleted || r.cohortId !== cohort.id) continue;
    if (normYMD(r.date) <= asYMD) removed += Number(r.count) || 0;
  }
  return Math.max(0, (Number(cohort.initialCount) || 0) - removed);
}

function stageIndexAt(cohort, atDate = new Date()) {
  const sp = speciesOf(cohort);
  if (!sp || !sp.stages?.length) return { idx:0, name:'—', species:sp };
  if (!cohort.birthDate) return { idx:0, name:'Unknown', species:sp, age:null, stages:[] };
  const stages = [...sp.stages].sort((a,b) => a.startDay - b.startDay);
  const age = daysBetween(cohort.birthDate, atDate);
  if (isNaN(age)) return { idx:0, name:'Unknown', species:sp, age:null, stages };
  // Fix C2a: cohort not yet born at the target date — do not count as stage 0
  if (age < 0) return { idx:-1, name:'Unborn', species:sp, age, stages };
  let idx = 0;
  for (let i = 0; i < stages.length; i++) {
    if (age >= stages[i].startDay) idx = i; else break;
  }
  return { idx, name:stages[idx].name, species:sp, age, stages };
}

function stageTotalsAt(atDate = new Date(), filter = () => true, forecastMode = false) {
  // Build removal index once so cohortNet doesn't scan all removals per cohort call
  const removalsByCohort = new Map();
  for (const r of state.removals) {
    if (r.deleted) continue;
    if (!removalsByCohort.has(r.cohortId)) removalsByCohort.set(r.cohortId, []);
    removalsByCohort.get(r.cohortId).push(r);
  }

  const totals = new Map();
  let total = 0;

  // For adult-stage counts, use tray-level sex tally (authoritative) per tray, not per cohort
  // Exception: forecastMode uses cohort-based arithmetic so maturing animals project correctly
  const adultTraysCounted = new Set();

  for (const c of live('cohorts')) {
    if (!filter(c)) continue;
    const sp = speciesOf(c);
    if (!sp?.stages?.length) continue;
    const lastStage = [...sp.stages].sort((a, b) => (b.startDay||0) - (a.startDay||0))[0]?.name;
    const { name } = stageIndexAt(c, atDate);

    // Fix C2a: skip cohorts not yet born at the target date
    if (name === 'Unborn') continue;

    if (name === lastStage) {
      if (forecastMode) {
        // Forecast: count each cohort's net animals so adults maturing from sub-stages show up
        const rems = removalsByCohort.get(c.id) || [];
        const asYMD = toYMD(atDate);
        let removed = rems.reduce((s, r) => normYMD(r.date) <= asYMD ? s + (Number(r.count)||0) : s, 0);
        const net = Math.max(0, (Number(c.initialCount)||0) - removed);
        if (net <= 0) continue;
        if (sp?.lifespan && daysBetween(c.birthDate, atDate) >= sp.lifespan) continue;
        totals.set(lastStage, (totals.get(lastStage) || 0) + net);
        total += net;
      } else {
        // Current view: count once per tray via stored sex tally (authoritative)
        const tray = byId('trays', c.trayId);
        if (!tray || adultTraysCounted.has(tray.id)) continue;
        if (!filter({ ...c, trayId: tray.id })) continue;
        adultTraysCounted.add(tray.id);
        const adultCount = trayAdultCount(tray, sp);
        if (adultCount <= 0) continue;
        totals.set(lastStage, (totals.get(lastStage) || 0) + adultCount);
        total += adultCount;
      }
    } else {
      // Non-adult stages: use cohortNet with pre-built removal index
      const rems = removalsByCohort.get(c.id) || [];
      const asYMD = toYMD(atDate);
      let removed = rems.reduce((s, r) => normYMD(r.date) <= asYMD ? s + (Number(r.count)||0) : s, 0);
      const net = Math.max(0, (Number(c.initialCount)||0) - removed);
      if (net <= 0) continue;
      if (sp?.lifespan && daysBetween(c.birthDate, atDate) >= sp.lifespan) continue;
      totals.set(name, (totals.get(name) || 0) + net);
      total += net;
    }
  }

  // Also count adults in trays that have no cohorts but have tray-level sex data
  if (!forecastMode) {
    for (const tray of live('trays')) {
      if (adultTraysCounted.has(tray.id)) continue;
      if (tray.adultMales == null && tray.adultFemales == null) continue;
      const sp = byId('species', tray.speciesId);
      if (!sp?.stages?.length) continue;
      if (!filter({ speciesId: tray.speciesId, trayId: tray.id })) continue;
      const lastStage = [...sp.stages].sort((a, b) => (b.startDay||0) - (a.startDay||0))[0]?.name;
      if (!lastStage) continue;
      const adultCount = trayAdultCount(tray, sp);
      if (adultCount <= 0) continue;
      totals.set(lastStage, (totals.get(lastStage) || 0) + adultCount);
      total += adultCount;
      adultTraysCounted.add(tray.id);
    }
  }

  return { totals, total };
}

function orderedStageNames() {
  const first = new Map();
  for (const sp of live('species')) {
    for (const st of (sp.stages || [])) {
      if (!first.has(st.name) || st.startDay < first.get(st.name)) first.set(st.name, st.startDay);
    }
  }
  return [...first.entries()].sort((a,b) => a[1]-b[1]).map(e => e[0]);
}

function computeRemovalInsights() {
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - 30);
  const recent = live('removals').filter(r => r.count > 0 && parseYMD(r.date) >= cutoff);
  const byStage = new Map();
  for (const r of recent) {
    const cohort = live('cohorts').find(c => c.id === r.cohortId);
    if (!cohort) continue;
    const { name } = stageIndexAt(cohort, parseYMD(r.date));
    byStage.set(name, (byStage.get(name) || 0) + (Number(r.count) || 0));
  }
  const weeksObs = 30 / 7;
  const rates = new Map();
  for (const [name, total] of byStage) rates.set(name, total / weeksObs);
  return rates;
}

function forecast(weeks, filter = () => true) {
  const names = orderedStageNames();
  const rates = computeRemovalInsights();
  const points = [];
  for (let w = 0; w <= weeks; w++) {
    const d = addDays(new Date(), w * 7);
    const { totals } = stageTotalsAt(d, filter, true);
    const adjustedTotals = new Map();
    let total = 0;
    names.forEach(nm => {
      const base = totals.get(nm) || 0;
      const predicted = Math.round((rates.get(nm) || 0) * w);
      const adjusted = Math.max(0, base - predicted);
      adjustedTotals.set(nm, adjusted);
      total += adjusted;
    });
    points.push({ week:w, date:d, totals:adjustedTotals, total });
  }
  return { names, points };
}

function renderTrayStageBarChart(shelfId = 'all', trayId = 'all', speciesId = 'all') {
  const today = new Date();
  const names = orderedStageNames();
  if (!names.length) return '';

  let trays = live('trays');
  if (speciesId !== 'all') trays = trays.filter(t => t.speciesId === speciesId);
  if (shelfId   !== 'all') trays = trays.filter(t => t.shelfId === shelfId);
  if (trayId    !== 'all') trays = trays.filter(t => t.id === trayId);

  // Aggregate counts across all trays — one total per stage
  const stageTotals = new Map();
  for (const tray of trays) {
    for (const c of live('cohorts').filter(c => c.trayId === tray.id && cohortNet(c) > 0)) {
      const { name } = stageIndexAt(c, today);
      stageTotals.set(name, (stageTotals.get(name) || 0) + cohortNet(c));
    }
  }

  const stageData = names.map((nm, i) => ({ nm, i, count: stageTotals.get(nm) || 0 }))
                         .filter(d => d.count > 0);
  if (!stageData.length) return '';

  // Dimensions
  const VW = 560, PT = 20, PL = 36, PR = 16;
  const drawW = VW - PL - PR;
  const drawH = 148;
  const xLabelH = 22;
  const VH = PT + drawH + xLabelH;

  const maxVal  = Math.max(1, ...stageData.map(d => d.count));
  const numBars = stageData.length;
  const groupW  = drawW / numBars;
  const barW    = Math.max(20, Math.min(72, groupW * 0.55));

  let bars = '', xLabels = '', yLines = '';

  // Y-axis baseline + gridlines
  yLines += `<line x1="${PL}" y1="${PT + drawH}" x2="${PL + drawW}" y2="${PT + drawH}" stroke="rgba(255,255,255,.15)" stroke-width="1"/>`;
  for (let t = 1; t <= 4; t++) {
    const frac = t / 4;
    const yy   = PT + drawH * (1 - frac);
    const val  = Math.round(maxVal * frac);
    yLines += `<line x1="${PL}" y1="${yy}" x2="${PL + drawW}" y2="${yy}" class="g-grid"/>`;
    yLines += `<text x="${PL - 5}" y="${yy + 4}" class="g-dt" text-anchor="end">${val}</text>`;
  }

  // One bar per stage
  stageData.forEach(({ nm, i, count }, idx) => {
    const bh    = (count / maxVal) * drawH;
    const cx    = PL + idx * groupW + groupW / 2;
    const bx    = cx - barW / 2;
    const by    = PT + drawH - bh;
    const color = STAGE_HEX[i % STAGE_HEX.length];
    bars += `<rect x="${bx}" y="${by}" width="${barW}" height="${bh}"
      rx="4" fill="${color}" opacity=".85">
      <title>${esc(nm)}: ${count}</title></rect>`;
    bars += `<text x="${cx}" y="${by - 6}" class="g-dt" text-anchor="middle" font-weight="700" fill="${color}">${count}</text>`;
    xLabels += `<text x="${cx}" y="${PT + drawH + xLabelH - 4}"
      class="g-dt" text-anchor="middle">${esc(tStage(nm))}</text>`;
  });

  return `<div class="gantt-wrap">
    <svg class="gantt-svg" viewBox="0 0 ${VW} ${VH}" xmlns="http://www.w3.org/2000/svg">
      <defs><style>
        .g-dt{font:10px Inter,sans-serif;fill:var(--text-2)}
        .g-grid{stroke:rgba(255,255,255,.07);stroke-width:1}
      </style></defs>
      ${yLines}${bars}${xLabels}
    </svg>
  </div>`;
}

function renderCohortTimeline(shelfId = 'all', trayId = 'all') {
  const PAST  = 14;
  const FUT   = 70;
  const TOTAL = PAST + FUT;
  const LW    = 116; // label column width
  const DPX   = 5;   // px per day
  const RH    = 34;  // row height
  const RG    = 4;   // row gap
  const HDR   = 32;  // header height
  const PAD_B = 12;
  const today     = new Date();
  const startDate = addDays(today, -PAST);

  // Collect trays to show, applying shelf / tray filters
  let trays = live('trays');
  if (shelfId !== 'all') trays = trays.filter(t => t.shelfId === shelfId);
  if (trayId  !== 'all') trays = trays.filter(t => t.id      === trayId);

  // Group active cohorts by tray — one row per tray
  const trayRows = [];
  for (const tray of trays) {
    const cohorts = live('cohorts')
      .filter(c => c.trayId === tray.id && cohortNet(c) > 0)
      .sort((a, b) => parseYMD(a.birthDate) - parseYMD(b.birthDate)); // oldest first
    if (!cohorts.length) continue;
    const netTotal = cohorts.reduce((s, c) => s + cohortNet(c), 0);
    trayRows.push({ tray, cohorts, netTotal });
  }

  if (!trayRows.length) return '';

  const W = LW + TOTAL * DPX;
  const H = HDR + trayRows.length * (RH + RG) + PAD_B;
  const todayX = LW + PAST * DPX;

  // Week gridlines + date labels
  let grid = '', hdates = '';
  for (let d = 0; d <= TOTAL; d += 7) {
    const x  = LW + d * DPX;
    const dt = addDays(startDate, d);
    grid += `<line x1="${x}" y1="${HDR - 4}" x2="${x}" y2="${H - PAD_B}" class="g-grid"/>`;
    if (Math.abs(x - todayX) > 22)
      hdates += `<text x="${x}" y="18" class="g-dt" text-anchor="middle">${fmtDate(dt)}</text>`;
  }

  // One row per tray; multiple cohorts draw layered bars within the row
  let rows = '';
  trayRows.forEach(({ tray, cohorts, netTotal }, ri) => {
    const y = HDR + ri * (RH + RG);

    // Row background stripe
    rows += `<rect x="${LW}" y="${y + 2}" width="${TOTAL * DPX}" height="${RH - 4}" rx="4" class="g-row-bg"/>`;

    // Draw each cohort's stage bars — oldest behind, newest in front
    cohorts.forEach((cohort, ci) => {
      const sp     = speciesOf(cohort);
      const stages = sp?.stages ? [...sp.stages].sort((a,b) => a.startDay - b.startDay) : [];
      const birth  = parseYMD(cohort.birthDate);
      // Newer cohorts get a slightly thinner bar so layering is visible
      const shrink = ci * 3;
      const barY   = y + 5 + shrink;
      const barH   = RH - 10 - shrink * 2;

      if (stages.length) {
        stages.forEach((st, si) => {
          const nextSt   = stages[si + 1];
          const segStart = new Date(Math.max(+addDays(birth, st.startDay), +startDate));
          const segEnd   = nextSt
            ? new Date(Math.min(+addDays(birth, nextSt.startDay), +addDays(today, FUT)))
            : addDays(today, FUT);
          if (segStart >= segEnd) return;
          const dx  = Math.floor((segStart - startDate) / 86400000);
          const dw  = Math.ceil((segEnd - segStart) / 86400000);
          const sx  = LW + dx * DPX;
          const sw  = dw * DPX;
          const hex = STAGE_HEX[si % STAGE_HEX.length];
          const past = segEnd <= today;
          rows += `<rect x="${sx}" y="${barY}" width="${sw}" height="${barH}" rx="3"
            fill="${hex}" opacity="${past ? .28 : .72}"><title>${esc(tray.name)} · ${esc(st.name)}</title></rect>`;
          if (si > 0)
            rows += `<line x1="${sx}" y1="${y + 3}" x2="${sx}" y2="${y + RH - 3}"
              stroke="${hex}" stroke-width="1.5" opacity=".4"/>`;
        });
      } else {
        const dx = Math.max(0, Math.floor((+birth - +startDate) / 86400000));
        const sw = Math.max(DPX, (PAST - dx) * DPX);
        rows += `<rect x="${LW + dx * DPX}" y="${barY}" width="${sw}" height="${barH}"
          rx="3" fill="#94a3b8" opacity=".35"/>`;
      }
    });

    // Cohort-count badge (when tray has >1 cohort)
    const badge = cohorts.length > 1
      ? ` <tspan style="font-size:9px;opacity:.65">(${cohorts.length})</tspan>` : '';
    rows += `<text x="${LW - 6}" y="${y + RH/2 + 4}" class="g-lbl" text-anchor="end">${esc(tray.name)}${badge}</text>`;
    rows += `<text x="${LW + TOTAL * DPX + 2}" y="${y + RH/2 + 4}" class="g-cnt" text-anchor="start">${netTotal}</text>`;
  });

  const todayLine = `
    <line x1="${todayX}" y1="${HDR - 4}" x2="${todayX}" y2="${H - PAD_B}" class="g-today"/>
    <text x="${todayX}" y="18" class="g-today-lbl" text-anchor="middle">Today</text>`;

  return `<div class="gantt-wrap">
    <svg class="gantt-svg" viewBox="0 0 ${W + 28} ${H}" xmlns="http://www.w3.org/2000/svg">
      <defs><style>
        .g-dt{font:10px Inter,sans-serif;fill:var(--text-2)}
        .g-lbl{font:600 11px Inter,sans-serif;fill:var(--text)}
        .g-cnt{font:11px Inter,sans-serif;fill:var(--text-2)}
        .g-row-bg{fill:rgba(255,255,255,.04)}
        .g-grid{stroke:rgba(255,255,255,.07);stroke-width:1}
        .g-today{stroke:#f97316;stroke-width:2;stroke-dasharray:4 3}
        .g-today-lbl{font:600 9px Inter,sans-serif;fill:#f97316}
      </style></defs>
      ${grid}${rows}${hdates}${todayLine}
    </svg>
  </div>`;
}

function renderRemovalInsights(rates) {
  if (!rates || !rates.size) return '';
  const names = orderedStageNames();
  const chips = names
    .filter(nm => (rates.get(nm) || 0) >= 0.1)
    .map(nm => {
      const i = names.indexOf(nm);
      const hex = STAGE_HEX[i % STAGE_HEX.length];
      return `<span class="insight-chip">
        <span class="insight-dot" style="background:${hex}"></span>
        <span class="insight-stage">${esc(tStage(nm))}</span>
        <span class="insight-rate">~${rates.get(nm).toFixed(1)}/wk</span>
      </span>`;
    });
  if (!chips.length) return '';
  return `<div class="removal-insights">
    <div class="ri-head">Learned removal patterns <span class="ri-sub">30-day avg</span></div>
    <div class="ri-chips">${chips.join('')}</div>
  </div>`;
}

/* ------------------------------------------------------------------ *
 *  Navigation & history
 * ------------------------------------------------------------------ */
let activeTab = 'dashboard';
let _modalPushed = false;

function switchTab(name, pushHistory = true) {
  activeTab = name;
  const primaryTabs = ['dashboard', 'trays', 'charts', 'freezer'];
  const isSecondary = !primaryTabs.includes(name);
  $$('.tab').forEach(t => {
    if (t.id === 'tab-more-btn') {
      t.classList.remove('active');
      t.classList.toggle('secondary-active', isSecondary);
    } else {
      t.classList.toggle('active', t.dataset.tab === name);
    }
  });
  $$('.panel').forEach(p => p.classList.toggle('active', p.id === 'tab-' + name));
  $$('.more-item').forEach(item => item.classList.toggle('active', item.dataset.tab === name));
  if (pushHistory) history.pushState({ tab: name }, '');
  const fab = document.querySelector('.fab');
  if (fab) fab.style.display = name === 'trays' ? '' : 'none';
  render();
}

function initHistory() {
  history.replaceState({ tab: activeTab }, '');
}

window.addEventListener('popstate', e => {
  // Back pressed while modal is open → close modal (already popped by browser)
  if (!$('#modal-root').hidden) {
    _modalPushed = false;
    $('#modal-root').hidden = true;
    $('#modal-body').innerHTML = '';
    return;
  }
  const tab = e.state?.tab;
  if (tab && tab !== activeTab) switchTab(tab, false);
});

// Warn before closing if there are changes not yet uploaded
window.addEventListener('beforeunload', e => {
  if (pendingCount() > 0) {
    e.preventDefault();
    e.returnValue = 'You have changes not yet uploaded to Google Sheets. Upload them before closing!';
  }
});

/* ------------------------------------------------------------------ *
 *  Rendering
 * ------------------------------------------------------------------ */
let dashFilterSpecies  = 'all';
let fcVisibleStages   = null; // null = all visible; Set of stage names when filtered
let chartFilterShelf   = 'all';
let chartFilterTray    = 'all';
let chartFilterSpecies = 'all';
let collapsedShelves  = new Set(); // shelf IDs currently collapsed in Trays tab
let selectedShelfId   = null;      // shelf being viewed in Trays tab (null = overview)

const ALL_TABS = ['dashboard','trays','charts','freezer','calendar','maturity','species','settings','reports'];
const _tabDirty = Object.fromEntries(ALL_TABS.map(t => [t, true]));

function markTabsDirty(...tabs) {
  const list = tabs.length ? tabs : ALL_TABS;
  list.forEach(t => { _tabDirty[t] = true; });
}

function render() {
  renderSync();
  const tab = activeTab;
  if (!_tabDirty[tab]) return;
  _tabDirty[tab] = false;
  if      (tab === 'dashboard') renderDashboard();
  else if (tab === 'trays')     renderTrays();
  else if (tab === 'charts')    renderCharts();
  else if (tab === 'freezer')   renderFreezer();
  else if (tab === 'calendar')  renderCalendar();
  else if (tab === 'maturity')  renderMaturity();
  else if (tab === 'species')   renderSpecies();
  else if (tab === 'settings')  { renderSettings(); renderVersionHistory(); }
  else if (tab === 'reports')   renderReports();
}

/* ---------- Shuffle Recommendations ---------- */
function computeShuffleRecommendations() {
  const now = new Date();
  const trayData = [];

  for (const tray of live('trays')) {
    const sp = speciesOf(tray);
    if (!sp?.stages?.length) continue;

    const sex = trayAdultSex(tray.id, sp);
    if (!sex || (sex.males === 0 && sex.females === 0)) continue;
    trayData.push({ tray, sp, males: sex.males, females: sex.females });
  }

  const recs = [];
  const usedDonors = new Map(); // trayId → males already pledged

  // Pass 1 — trays with females but no male → find a donor with ≥2 males
  const needsMale  = trayData.filter(t => t.males === 0 && t.females >= 1);
  const hasSurplus = trayData.filter(t => t.males >= 2);
  for (const need of needsMale) {
    const donor = hasSurplus.find(d =>
      d.sp.id === need.sp.id &&
      d.tray.id !== need.tray.id &&
      d.males - (usedDonors.get(d.tray.id) || 0) >= 2
    );
    if (!donor) continue;
    usedDonors.set(donor.tray.id, (usedDonors.get(donor.tray.id) || 0) + 1);
    recs.push({
      from: donor.tray, to: need.tray, count: 1, sex: '♂',
      detail: t('rec_move_male').replace('{from}', donor.tray.name).replace('{to}', need.tray.name).replace('{to}', need.tray.name)
    });
  }

  // Pass 2 — use species target ratio to pair excess-female trays with deficit trays
  const pledgedToReceiver = new Map(); // trayId → females already pledged to arrive
  for (const donor of trayData) {
    if (donor.males === 0) continue;
    const tgtF = donor.sp.ratio?.females ?? 3;
    const excess = Math.floor(donor.females - donor.males * tgtF);
    if (excess < 1) continue;
    if (recs.some(r => r.from?.id === donor.tray.id && r.sex === '♀')) continue;
    const receiver = trayData.find(d =>
      d.sp.id === donor.sp.id &&
      d.tray.id !== donor.tray.id &&
      d.males > 0 &&
      Math.ceil(d.males * (d.sp.ratio?.females ?? 3) - d.females) - (pledgedToReceiver.get(d.tray.id) || 0) >= 1
    );
    if (!receiver) continue;
    const alreadyPledged = pledgedToReceiver.get(receiver.tray.id) || 0;
    const deficit = Math.ceil(receiver.males * (receiver.sp.ratio?.females ?? 3) - receiver.females) - alreadyPledged;
    const moveCount = Math.min(excess, deficit);
    if (moveCount < 1) continue;
    pledgedToReceiver.set(receiver.tray.id, alreadyPledged + moveCount);
    const countWord = moveCount === 1 ? t('one_word') : moveCount;
    recs.push({
      from: donor.tray, to: receiver.tray, count: moveCount, sex: '♀',
      detail: t('rec_move_female').replace('{n}', countWord).replace('{from}', donor.tray.name).replace('{to}', receiver.tray.name)
    });
  }

  // Pass 3 — trays with adults approaching lifespan (≥ 85% of lifespan)
  for (const { tray, sp } of trayData) {
    if (!sp.lifespan) continue;
    const adultCohorts = live('cohorts').filter(c => c.trayId === tray.id && cohortNet(c, now) > 0 && stageIndexAt(c, now).name === [...sp.stages].sort((a,b)=>(b.startDay||0)-(a.startDay||0))[0]?.name);
    const oldest = adultCohorts.reduce((best, c) => {
      const age = daysBetween(c.birthDate, now);
      return (age > (best || 0)) ? age : best;
    }, null);
    if (oldest == null) continue;
    const pct = oldest / sp.lifespan;
    if (pct >= 0.85) {
      recs.push({
        from: null, to: tray, count: 0, sex: '⏰',
        detail: `${tray.name} adults are ${oldest}d old — ${sp.lifespan}d max lifespan (${Math.round(pct*100)}%). Plan replacement cohort.`,
        actionLabel: 'Plan replacement', noCheckbox: true
      });
    }
  }

  // Pass 5 — adult trays with no sex data entered
  for (const tray of live('trays')) {
    if (tray.adultMales != null || tray.adultFemales != null) continue;
    const sp = speciesOf(tray);
    if (!sp?.stages?.length) continue;
    const lastStage = [...sp.stages].sort((a,b)=>(b.startDay||0)-(a.startDay||0))[0]?.name;
    const hasAdults = live('cohorts').some(c => c.trayId === tray.id && cohortNet(c, now) > 0 && stageIndexAt(c, now).name === lastStage);
    if (!hasAdults) continue;
    recs.push({
      from: null, to: tray, count: 0, sex: '❓',
      detail: `${tray.name} has adults but no sex data entered — open tray details to record ♂/♀ counts.`,
      actionLabel: 'Open tray', noCheckbox: true, trayId: tray.id
    });
  }

  const dismissedRecs = getDismissedRecIds();
  return recs.filter(r => !r.dismissable || !dismissedRecs.has(r.id));
}

/* ---------- Apply recommendation ---------- */
function applyRecommendation(el) {
  const fromId = el.dataset.from;
  const toId   = el.dataset.to;
  const count  = Number(el.dataset.count) || 1;
  const sex    = el.dataset.sex; // '♂' or '♀'
  const now    = new Date();

  const fromTray = byId('trays', fromId);
  const toTray   = byId('trays', toId);
  if (!fromTray || !toTray) { toast('Tray not found', true); el.checked = false; return; }

  // Find the latest adult cohort in the donor tray (may not exist for sex-only-tracked trays)
  const donorCohorts = live('cohorts')
    .filter(c => c.trayId === fromId && cohortNet(c, now) > 0)
    .sort((a, b) => (b.updatedAt || '') > (a.updatedAt || '') ? 1 : -1);
  const donor = donorCohorts[0]; // may be null for no-cohort adult trays — that's fine

  // Derive stage name from donor cohort or from tray's species definition
  const fromSp = byId('species', fromTray.speciesId);
  const lastFromStage = fromSp?.stages?.length
    ? [...fromSp.stages].sort((a, b) => b.startDay - a.startDay)[0].name : '';
  const stageName = donor ? (stageIndexAt(donor, now)?.name || lastFromStage) : lastFromStage;

  // Create a removal record (cohortId may be '' for no-cohort adult trays)
  const remRec = rec('removals', {
    cohortId:  donor?.id || '',
    trayId:    fromId,
    speciesId: fromTray.speciesId || '',
    date:      toYMD(now),
    stage:     stageName,
    count,
    males:     sex === '♂' ? count : 0,
    females:   sex === '♀' ? count : 0,
    reason:    'Transfer'
  });
  upsertLocal('removals', remRec); touch('removals', remRec);

  // ── Source tray: update sex counts ──
  if (fromTray.adultMales == null && fromTray.adultFemales == null) {
    const fromSex = trayAdultSex(fromId, fromSp);
    fromTray.adultMales   = fromSex?.males   ?? 0;
    fromTray.adultFemales = fromSex?.females ?? 0;
  }
  if (sex === '♂') fromTray.adultMales   = Math.max(0, (Number(fromTray.adultMales)   || 0) - count);
  else             fromTray.adultFemales  = Math.max(0, (Number(fromTray.adultFemales) || 0) - count);
  touch('trays', fromTray);

  // ── Destination tray: update sex counts ──
  if (toTray.adultMales == null && toTray.adultFemales == null) {
    const toSp  = byId('species', toTray.speciesId);
    const toSex = trayAdultSex(toId, toSp);
    toTray.adultMales   = toSex?.males   ?? 0;
    toTray.adultFemales = toSex?.females ?? 0;
  }
  if (sex === '♂') toTray.adultMales   = (Number(toTray.adultMales)   || 0) + count;
  else             toTray.adultFemales  = (Number(toTray.adultFemales) || 0) + count;
  touch('trays', toTray);

  // ── Destination tray: also keep cohort count in sync when cohort-based tracking is used ──
  const toSp = byId('species', toTray.speciesId);
  const lastToStage = toSp?.stages?.length
    ? [...toSp.stages].sort((a, b) => b.startDay - a.startDay)[0].name : '';
  const destAdult = live('cohorts').find(
    c => c.trayId === toId && cohortNet(c, now) > 0 && stageIndexAt(c, now)?.name === lastToStage
  );
  if (destAdult) {
    destAdult.initialCount = (Number(destAdult.initialCount) || 0) + count;
    if (sex === '♂') destAdult.males   = (Number(destAdult.males)   || 0) + count;
    else              destAdult.females = (Number(destAdult.females) || 0) + count;
    touch('cohorts', destAdult);
  } else if (toTray.adultMales == null && toTray.adultFemales == null) {
    // No sex tracking and no existing cohort: create a transfer intake cohort
    const newC = rec('cohorts', {
      trayId:       toId,
      speciesId:    toSp?.id || '',
      birthDate:    toYMD(now),
      initialCount: count,
      males:        sex === '♂' ? count : 0,
      females:      sex === '♀' ? count : 0,
      notes:        `Transfer from ${fromTray.name}`,
      type:         'intake'
    });
    upsertLocal('cohorts', newC); touch('cohorts', newC);
  }

  toast(`✓ Transferred ${count}${sex}  ${fromTray.name} → ${toTray.name}`);

  // Remove this row immediately and re-render dashboard so counts refresh
  const row = el.closest('.rec-row');
  if (row) row.remove();
  renderDashboard();
}

/* ---------- Dashboard ---------- */
function renderDashboard() {
  const el = $('#tab-dashboard');
  const speciesList = live('species');
  const filter = dashFilterSpecies === 'all'
    ? () => true
    : c => c.speciesId === dashFilterSpecies;

  const { totals, total } = stageTotalsAt(new Date(), filter);
  const names = orderedStageNames();

  // Sex totals per stage
  const stageMales = new Map(), stageFemales = new Map();
  const sexCountedTrays = new Set();
  for (const c of live('cohorts')) {
    if (!filter(c) || cohortNet(c) <= 0) continue;
    if (c.males == null && c.females == null) continue;
    const { name } = stageIndexAt(c, new Date());
    if (c.males)   stageMales.set(name,   (stageMales.get(name)   || 0) + Number(c.males));
    if (c.females) stageFemales.set(name, (stageFemales.get(name) || 0) + Number(c.females));
    sexCountedTrays.add(c.trayId);
  }
  // Also include tray-level sex data for trays with no cohorts
  for (const tray of live('trays')) {
    if (sexCountedTrays.has(tray.id)) continue;
    if (tray.adultMales == null && tray.adultFemales == null) continue;
    const sp = byId('species', tray.speciesId);
    if (!sp?.stages?.length) continue;
    if (!filter({ speciesId: tray.speciesId, trayId: tray.id })) continue;
    const lastStage = [...sp.stages].sort((a, b) => (b.startDay||0) - (a.startDay||0))[0]?.name;
    if (!lastStage) continue;
    const m = Number(tray.adultMales) || 0;
    const f = Number(tray.adultFemales) || 0;
    if (m) stageMales.set(lastStage,   (stageMales.get(lastStage)   || 0) + m);
    if (f) stageFemales.set(lastStage, (stageFemales.get(lastStage) || 0) + f);
  }

  if (live('cohorts').length === 0) {
    const noSpecies = !live('species').length;
    const noShelves = !live('shelves').length;
    const noTrays   = !live('trays').length;
    if (noSpecies || noShelves || noTrays) {
      const step1Done = !noSpecies, step2Done = step1Done && !noShelves, step3Done = step2Done && !noTrays;
      el.innerHTML = `
        <h2 class="section-title" style="margin:4px 0 16px">${t('welcome_title')}</h2>
        <div class="card" style="margin-bottom:16px">
          <p class="small" style="margin:0 0 14px;color:var(--muted)">${t('onb_intro')}</p>
          <div class="onboarding-steps">
            <div class="onb-step ${step1Done?'done':'active'}">
              <span class="onb-num">${step1Done?'✓':'1'}</span>
              <div class="onb-body">
                <div class="onb-title">${t('add_species')}</div>
                <div class="onb-sub">${t('onb_1_sub')}</div>
              </div>
              ${!step1Done ? `<button class="btn primary sm" data-act="add-species">${t('add_species')}</button>` : ''}
            </div>
            <div class="onb-step ${step2Done?'done':step1Done?'active':'locked'}">
              <span class="onb-num">${step2Done?'✓':'2'}</span>
              <div class="onb-body">
                <div class="onb-title">${t('add_shelf')}</div>
                <div class="onb-sub">${t('onb_2_sub')}</div>
              </div>
              ${step1Done && !step2Done ? `<button class="btn primary sm" data-act="add-shelf">${t('add_shelf')}</button>` : ''}
            </div>
            <div class="onb-step ${step3Done?'done':step2Done?'active':'locked'}">
              <span class="onb-num">${step3Done?'✓':'3'}</span>
              <div class="onb-body">
                <div class="onb-title">${t('onb_3_title')}</div>
                <div class="onb-sub">${t('onb_3_sub')}</div>
              </div>
              ${step2Done && !step3Done ? `<button class="btn sm" onclick="switchTab('trays')">${t('go_to_trays')}</button>` : ''}
            </div>
          </div>
        </div>`;
      return;
    }
    el.innerHTML = emptyState('🪹',t('es_no_litters'),t('es_no_litters_goto'));
    return;
  }

  // Per-species live count per stage (for multi-species breakdown)
  const bySpStageCount = new Map();
  const today = new Date();
  for (const c of live('cohorts')) {
    if (!filter(c) || cohortNet(c, today) <= 0) continue;
    const { name } = stageIndexAt(c, today);
    const spId = c.speciesId;
    if (!bySpStageCount.has(spId)) bySpStageCount.set(spId, new Map());
    const sm = bySpStageCount.get(spId);
    sm.set(name, (sm.get(name) || 0) + cohortNet(c, today));
  }
  for (const tray of live('trays')) {
    if (!filter({ speciesId: tray.speciesId, trayId: tray.id })) continue;
    const sp = byId('species', tray.speciesId);
    if (!sp?.stages?.length) continue;
    const lastStage = [...sp.stages].sort((a, b) => (b.startDay||0) - (a.startDay||0))[0]?.name;
    if (!lastStage) continue;
    const adultCnt = trayAdultCount(tray, sp);
    if (adultCnt <= 0) continue;
    if (!bySpStageCount.has(tray.speciesId)) bySpStageCount.set(tray.speciesId, new Map());
    const sm = bySpStageCount.get(tray.speciesId);
    sm.set(lastStage, (sm.get(lastStage) || 0) + adultCnt);
  }

  // Stat cards — tappable to open "remove by stage" modal
  const stageCards = names.map((nm, i) => {
    const v = totals.get(nm) || 0;
    const m = stageMales.get(nm) || 0;
    const f = stageFemales.get(nm) || 0;
    const sexLine = (m || f)
      ? `<div class="sex-info"><span>♂ ${m}</span><span>♀ ${f}</span></div>`
      : '';
    const spLines = speciesList.length > 1
      ? speciesList.map(sp => {
          const cnt = bySpStageCount.get(sp.id)?.get(nm) || 0;
          return `<div class="sp-stage-row"><span class="sp-stage-name">${esc(sp.name)}</span><span>${cnt}</span></div>`;
        }).join('')
      : '';
    return `<div class="stat-stage stat-stage-btn" data-s="${i}"
        data-act="remove-stage" data-stage="${esc(nm)}" data-sidx="${i}"
        role="button" tabindex="0" title="Remove ${esc(nm)}">
      <span class="stage-edge" style="background:${stageColor(i)}"></span>
      <div class="n">${v}</div>
      <div class="l">${esc(tStage(nm))}</div>
      ${sexLine}
      ${spLines}
      <div class="stat-stage-hint">${t('tap_to_remove')}</div>
    </div>`;
  }).join('');

  const stats = `<div class="stat-hero">
      <div class="n">${total}</div><div class="l">${t('total_alive')}</div>
    </div>${stageCards}`;

  let filterSel = '';
  if (speciesList.length > 1) {
    filterSel = `<select id="dash-filter" style="max-width:180px">
      <option value="all">${t('all_species_opt')}</option>
      ${speciesList.map(s => `<option value="${s.id}" ${s.id===dashFilterSpecies?'selected':''}>${esc(s.name)}</option>`).join('')}
    </select>`;
  }

  const recs = computeShuffleRecommendations();
  const recsHtml = recs.length ? `
    <div class="rec-section-head">
      <h2 class="section-title" style="margin:0">${t('recommendations')}</h2>
      <span class="rec-count-badge">${recs.length}</span>
    </div>
    <div class="rec-rows">
    ${recs.map((r, i) => {
      const sexIcon = r.sex;
      const isTransfer = sexIcon === '♂' || sexIcon === '♀';
      const urgency = sexIcon === '♂' ? 'urgent' : sexIcon === '♀' ? 'moderate' : 'info';
      const urgencyLabel = sexIcon === '♂' ? t('urgent_lbl') : sexIcon === '♀' ? t('moderate_lbl') : sexIcon === '⏰' ? t('aging_lbl') : sexIcon === '🤰' ? t('overdue_lbl') : t('action_lbl');
      if (r.dismissable) {
        const actAttr = r.trayId ? `data-act="open-tray-from-rec" data-trayid="${esc(r.trayId)}"` : '';
        return `
        <label class="rec-row ${urgency}" title="Tick to mark as checked">
          <input type="checkbox" class="rec-chk" data-act="rec-dismiss" data-rec-id="${esc(r.id)}" />
          <div class="rec-row-body">
            <div class="rec-row-top">
              <span class="rec-pill ${urgency}">${urgencyLabel}</span>
              <span class="rec-row-action">${sexIcon} ${esc(r.to?.name || '')}</span>
            </div>
            <div class="rec-row-detail">${esc(r.detail)}</div>
            ${r.trayId ? `<button class="btn sm" style="margin-top:6px" ${actAttr}>${esc(r.actionLabel||t('view_btn'))}</button>` : ''}
          </div>
        </label>`;
      }
      if (r.noCheckbox) {
        const actAttr = r.trayId ? `data-act="open-tray-from-rec" data-trayid="${esc(r.trayId)}"` : '';
        return `
        <div class="rec-row ${urgency}">
          <div class="rec-row-body">
            <div class="rec-row-top">
              <span class="rec-pill ${urgency}">${urgencyLabel}</span>
              <span class="rec-row-action">${sexIcon} ${esc(r.to?.name || '')}</span>
            </div>
            <div class="rec-row-detail">${esc(r.detail)}</div>
            ${r.trayId ? `<button class="btn sm" style="margin-top:6px" ${actAttr}>${esc(r.actionLabel||t('view_btn'))}</button>` : ''}
          </div>
        </div>`;
      }
      return `
      <label class="rec-row ${urgency}" title="Tick to apply — auto-updates tray data">
        <input type="checkbox" class="rec-chk" data-act="rec-done"
          data-from="${esc(r.from?.id||'')}" data-to="${esc(r.to?.id||'')}"
          data-count="${r.count}" data-sex="${esc(r.sex)}" data-idx="${i}" />
        <div class="rec-row-body">
          <div class="rec-row-top">
            <span class="rec-pill ${urgency}">${urgencyLabel}</span>
            <span class="rec-row-action">${t('move')} ${r.count}${r.sex}</span>
            <span class="rec-tray">${esc(r.from?.name||'')}</span>
            <span class="rec-arrow">→</span>
            <span class="rec-tray">${esc(r.to?.name||'')}</span>
          </div>
          <div class="rec-row-detail">${esc(r.detail)}</div>
        </div>
      </label>`;
    }).join('')}
    </div>` : '';

  el.innerHTML = `
    <div class="spread">
      <h2 class="section-title" style="margin:4px 0 0">${t('right_now')}</h2>
      ${filterSel}
    </div>
    <div class="stats-grid mt">${stats}</div>
    <p class="small muted" style="margin-top:8px;text-align:center">${t('tap_stage_remove')}</p>
    ${recsHtml}`;

  const df = $('#dash-filter');
  if (df) df.onchange = () => { dashFilterSpecies = df.value; renderDashboard(); };
}

function renderForecastChart(fc) {
  const vis = fcVisibleStages || new Set(fc.names);
  const visNames = fc.names.filter(nm => vis.has(nm));
  const max = Math.max(1, ...fc.points.map(p => {
    let t = 0; visNames.forEach(nm => { t += p.totals.get(nm) || 0; }); return t;
  }));
  const cols = fc.points.map(p => {
    let segs = '';
    let dominantColor = '';
    let dominantPct = 0;
    let total = 0;
    visNames.forEach(nm => {
      const i = fc.names.indexOf(nm);
      const v = p.totals.get(nm) || 0;
      if (v <= 0) return;
      total += v;
      const col = stageColor(i);
      const pct = (v / max) * 100;
      segs += `<span title="${esc(nm)}: ${v}" style="height:${pct}%;background:${col}"></span>`;
      if (pct > dominantPct) { dominantPct = pct; dominantColor = col; }
    });
    const isNow = p.week === 0;
    const glowStyle = dominantColor ? `background:${dominantColor};opacity:${isNow?'.7':'.35'}` : 'opacity:0';
    return `<div class="chart-col${isNow ? ' chart-col-now' : ''}" tabindex="0" role="button" aria-label="Week ${p.week}: ${total} animals">
      <div class="chart-tot">${total || ''}</div>
      <div class="bar" style="height:150px">${segs || '<span class="bar-empty"></span>'}<div class="bar-overlay"></div></div>
      <div class="chart-glow" style="${glowStyle}"></div>
      <div class="chart-x">${isNow ? 'Now' : fmtDate(p.date)}</div>
    </div>`;
  }).join('');
  return `<div class="chart-dark-wrap"><div class="chart-wrap"><div class="chart">${cols}</div></div></div>`;
}

function renderLegend(names) {
  const vis = fcVisibleStages || new Set(names);
  return `<div class="legend">${names.map((nm, i) => {
    const active = vis.has(nm);
    return `<button class="lg-btn${active ? ' active' : ''}" data-stage="${esc(nm)}" style="--sw:${stageColor(i)}">
      <span class="sw" style="background:${stageColor(i)}"></span>${esc(tStage(nm))}
    </button>`;
  }).join('')}</div>`;
}

function wireLegendBtns(fc) {
  $$('.lg-btn').forEach(btn => {
    btn.onclick = () => {
      const nm = btn.dataset.stage;
      if (!fcVisibleStages) fcVisibleStages = new Set(fc.names);
      if (fcVisibleStages.has(nm)) {
        if (fcVisibleStages.size > 1) fcVisibleStages.delete(nm);
      } else {
        fcVisibleStages.add(nm);
      }
      const area = $('#fc-chart-area');
      area.innerHTML = renderForecastChart(fc) + renderLegend(fc.names);
      wireLegendBtns(fc);
    };
  });
}

/* ---------- Charts ---------- */
function renderDonutChart(totals, names) {
  const vals = names.map(nm => totals.get(nm) || 0);
  const total = vals.reduce((s, v) => s + v, 0);
  if (!total) return '';

  const R = 68, ri = 44, CX = 84, CY = 84, SIZE = 168;
  const nonZero = vals.filter(v => v > 0).length;
  const GAP = nonZero > 1 ? 0.03 : 0;

  let slices = '';
  if (nonZero === 1) {
    const i = vals.findIndex(v => v > 0);
    slices = `<circle cx="${CX}" cy="${CY}" r="${R}" fill="${STAGE_HEX[i % STAGE_HEX.length]}" opacity=".88"/>
      <circle cx="${CX}" cy="${CY}" r="${ri}" fill="#1a1a1a"/>`;
  } else {
    let angle = -Math.PI / 2;
    vals.forEach((v, i) => {
      if (v <= 0) return;
      const sweep = (v / total) * 2 * Math.PI - GAP;
      if (sweep <= 0) return;
      const a1 = angle, a2 = angle + sweep;
      const large = sweep > Math.PI ? 1 : 0;
      const fmt = n => n.toFixed(2);
      slices += `<path d="M${fmt(CX+R*Math.cos(a1))},${fmt(CY+R*Math.sin(a1))} A${R},${R} 0 ${large},1 ${fmt(CX+R*Math.cos(a2))},${fmt(CY+R*Math.sin(a2))} L${fmt(CX+ri*Math.cos(a2))},${fmt(CY+ri*Math.sin(a2))} A${ri},${ri} 0 ${large},0 ${fmt(CX+ri*Math.cos(a1))},${fmt(CY+ri*Math.sin(a1))} Z" fill="${STAGE_HEX[i%STAGE_HEX.length]}" opacity=".88"/>`;
      angle += sweep + GAP;
    });
  }

  return `<svg class="donut-svg" viewBox="0 0 ${SIZE} ${SIZE}" width="${SIZE}" height="${SIZE}" xmlns="http://www.w3.org/2000/svg">
    ${slices}
    <text x="${CX}" y="${CY}" text-anchor="middle" dominant-baseline="middle" style="font:800 26px Inter,sans-serif;fill:#f0f0f0">${total}</text>
    <text x="${CX}" y="${CY+22}" text-anchor="middle" style="font:500 11px Inter,sans-serif;fill:#a8a8a8">alive</text>
  </svg>`;
}

function renderStageDistributionGrid(totals, names) {
  const vals = names.map(nm => totals.get(nm) || 0);
  const total = vals.reduce((s, v) => s + v, 0);
  if (!total) return '<p class="small muted">No animals currently alive.</p>';

  const cells = names.map((nm, i) => {
    const v = vals[i];
    const pct = Math.round(v / total * 100);
    const hex = STAGE_HEX[i % STAGE_HEX.length];
    return `<div class="dist-cell" data-s="${i}">
      <span class="dist-edge" style="background:${hex}"></span>
      <div class="dist-n" style="color:${hex}">${v}</div>
      <div class="dist-name">${esc(tStage(nm))}</div>
      <div class="dist-bar-wrap">
        <div class="dist-bar" style="width:${pct}%;background:${hex}"></div>
      </div>
      <div class="dist-pct">${pct}%</div>
    </div>`;
  }).join('');

  return `<div class="dist-grid">${cells}</div>`;
}

function renderPopulationForecast(shelfId = 'all', trayId = 'all', speciesId = 'all') {
  const DAYS = Math.round((state.meta.forecastWeeks || 8) * 7), STEP = 2; // sample every 2 days
  const today = new Date(); today.setHours(0,0,0,0);

  // Build cohort filter matching current shelf/tray/species selection
  const trayIds = (() => {
    if (trayId !== 'all') return new Set([trayId]);
    let trays = live('trays');
    if (speciesId !== 'all') trays = trays.filter(t => t.speciesId === speciesId);
    if (shelfId   !== 'all') trays = trays.filter(t => t.shelfId === shelfId);
    return (speciesId !== 'all' || shelfId !== 'all') ? new Set(trays.map(t => t.id)) : null;
  })();
  const cohortFilter = c => !trayIds || trayIds.has(c.trayId);

  // Sample x-axis: day offsets
  const xDays = [];
  for (let d = 0; d <= DAYS; d += STEP) xDays.push(d);

  // All stage names in chronological order
  const stageNames = orderedStageNames();
  if (!stageNames.length) return '';

  // Collect counts per stage per day (assumes no future removals, which is correct)
  const series = new Map(); // stageName → number[]
  stageNames.forEach(nm => series.set(nm, []));
  const deathSeries = []; // projected natural deaths (cumulative alive animals past lifespan)

  for (const d of xDays) {
    const at = addDays(today, d);
    const { totals } = stageTotalsAt(at, cohortFilter, true);
    stageNames.forEach(nm => series.get(nm).push(totals.get(nm) || 0));

    // Count cohorts that will have exceeded lifespan by this date
    let deaths = 0;
    for (const c of live('cohorts')) {
      if (!cohortFilter(c)) continue;
      const sp = speciesOf(c);
      if (!sp?.lifespan) continue;
      if (daysBetween(c.birthDate, at) >= sp.lifespan) deaths += cohortNet(c);
    }
    deathSeries.push(deaths);
  }
  const hasDeaths = deathSeries.some(v => v > 0);

  // Only keep stages that have any animals during the window
  const active = stageNames.filter(nm => series.get(nm).some(v => v > 0));
  if (!active.length) return '';

  // Max Y with 10 % headroom, snapped to a nice number
  let maxY = 1;
  active.forEach(nm => { maxY = Math.max(maxY, ...series.get(nm)); });
  if (hasDeaths) maxY = Math.max(maxY, ...deathSeries);
  maxY = Math.ceil(maxY * 1.12);

  // SVG layout
  const W = 560, H = 220, PL = 38, PR = 14, PT = 16, PB = 36;
  const cw = W - PL - PR, ch = H - PT - PB;
  const xS = d  => PL + (d / DAYS) * cw;
  const yS = v  => PT + ch - (v / maxY) * ch;

  // Y-axis gridlines + labels (4 levels)
  let grid = '';
  for (let i = 0; i <= 4; i++) {
    const v = Math.round(maxY * i / 4);
    const y = +yS(v).toFixed(1);
    grid += `<line x1="${PL}" y1="${y}" x2="${W-PR}" y2="${y}" stroke="var(--border)" stroke-dasharray="3,3" opacity=".55"/>`;
    grid += `<text x="${PL-5}" y="${y+4}" text-anchor="end" font-size="10" fill="var(--text-2)">${v}</text>`;
  }

  // X-axis ticks every 2 weeks
  let xAxis = '';
  for (let d = 0; d <= DAYS; d += 14) {
    const x = +xS(d).toFixed(1);
    const lbl = d === 0 ? 'Today' : '+' + d + 'd';
    xAxis += `<line x1="${x}" y1="${PT}" x2="${x}" y2="${H-PB}" stroke="var(--border)" stroke-dasharray="3,3" opacity=".35"/>`;
    xAxis += `<text x="${x}" y="${H-PB+15}" text-anchor="middle" font-size="10" fill="var(--text-2)">${lbl}</text>`;
  }

  // One line + area fill per active stage
  let lines = '';
  active.forEach(nm => {
    const color = STAGE_HEX[stageNames.indexOf(nm) % STAGE_HEX.length];
    const xyPts = xDays.map((d, j) => `${xS(d).toFixed(1)},${yS(series.get(nm)[j]).toFixed(1)}`);
    const polyPts = xyPts.join(' ');
    const baseY = +yS(0).toFixed(1);
    const area = `M${xS(xDays[0]).toFixed(1)},${baseY} ` +
      xDays.map((d, j) => `L${xS(d).toFixed(1)},${yS(series.get(nm)[j]).toFixed(1)}`).join(' ') +
      ` L${xS(xDays.at(-1)).toFixed(1)},${baseY} Z`;
    lines += `<path d="${area}" fill="${color}" fill-opacity=".1"/>`;
    lines += `<polyline points="${polyPts}" fill="none" stroke="${color}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>`;
    lines += `<circle cx="${xS(0).toFixed(1)}" cy="${yS(series.get(nm)[0]).toFixed(1)}" r="4" fill="${color}" stroke="var(--surface)" stroke-width="2"/>`;
  });

  // Natural death projection — dashed grey line
  if (hasDeaths) {
    const deathPts = xDays.map((d, j) => `${xS(d).toFixed(1)},${yS(deathSeries[j]).toFixed(1)}`).join(' ');
    lines += `<polyline points="${deathPts}" fill="none" stroke="#ef4444" stroke-width="1.8"
      stroke-dasharray="5,4" stroke-linejoin="round" stroke-linecap="round" opacity=".75"/>`;
  }

  // Population target line (if set and in range)
  if (state.meta.targetCount && state.meta.targetCount <= maxY * 1.5) {
    const ty = +yS(state.meta.targetCount).toFixed(1);
    const clampedTy = Math.max(PT, Math.min(H - PB, ty));
    lines += `<line x1="${PL}" y1="${clampedTy}" x2="${W-PR}" y2="${clampedTy}"
      stroke="#22c55e" stroke-width="1.8" stroke-dasharray="6,4" opacity=".9"/>`;
    lines += `<text x="${W-PR+2}" y="${clampedTy+4}" font-size="9" fill="#22c55e" font-weight="600">Target ${state.meta.targetCount}${state.meta.targetStage?' '+state.meta.targetStage:''}</text>`;
  }

  // Axes
  const axes = `
    <line x1="${PL}" y1="${PT}" x2="${PL}" y2="${H-PB}" stroke="var(--border)" stroke-width="1"/>
    <line x1="${PL}" y1="${H-PB}" x2="${W-PR}" y2="${H-PB}" stroke="var(--border)" stroke-width="1"/>
    <text x="${PL}" y="${PT-3}" font-size="9" fill="var(--text-2)">individuals</text>`;

  // Legend
  const legend = active.map(nm => {
    const color = STAGE_HEX[stageNames.indexOf(nm) % STAGE_HEX.length];
    return `<span style="display:inline-flex;align-items:center;gap:5px;margin-right:20px">
      <span style="font-size:11px;font-weight:600;color:var(--text)">${esc(tStage(nm))}</span>
      <svg width="22" height="10" viewBox="0 0 22 10" style="flex-shrink:0">
        <line x1="0" y1="5" x2="22" y2="5" stroke="${color}" stroke-width="2.5" stroke-linecap="round"/>
      </svg>
    </span>`;
  }).join('') + (hasDeaths ? `
    <span style="display:inline-flex;align-items:center;gap:5px;margin-right:20px">
      <span style="font-size:11px;font-weight:600;color:var(--text)">Natural deaths</span>
      <svg width="22" height="10" viewBox="0 0 22 10" style="flex-shrink:0">
        <line x1="0" y1="5" x2="22" y2="5" stroke="#ef4444" stroke-width="2" stroke-dasharray="5,3" stroke-linecap="round"/>
      </svg>
    </span>` : '');

  // Embed chart data for hover tooltip
  const chartData = JSON.stringify({
    xDays, STEP,
    stages: active.map(nm => ({
      name: nm,
      color: STAGE_HEX[stageNames.indexOf(nm) % STAGE_HEX.length],
      values: series.get(nm)
    })),
    deathValues: hasDeaths ? deathSeries : null,
    layout: { W, H, PL, PR, PT, PB, DAYS, maxY }
  });

  return `
    <div id="fc-wrap" style="position:relative">
      <script type="application/json" id="fc-data">${chartData}<\/script>
      <div class="fc-tt" id="fc-tooltip" style="display:none"></div>
      <div style="overflow-x:auto;-webkit-overflow-scrolling:touch">
        <svg id="fc-svg" width="100%" viewBox="0 0 ${W} ${H}" style="min-width:300px;overflow:visible">
          ${grid}${lines}${axes}${xAxis}
          <line id="fc-crosshair" x1="0" y1="${PT}" x2="0" y2="${H-PB}"
            stroke="rgba(255,255,255,.45)" stroke-width="1.5" stroke-dasharray="4,3"
            style="display:none" pointer-events="none"/>
          <rect id="fc-hit" x="${PL}" y="${PT}" width="${W-PL-PR}" height="${H-PT-PB}"
            fill="transparent" style="cursor:crosshair"/>
        </svg>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:6px 18px;margin-top:8px;padding-left:${PL}px">${legend}</div>
    </div>`;
}

function wireForeCastHover() {
  const wrap  = document.getElementById('fc-wrap');
  const dataEl = document.getElementById('fc-data');
  const svg   = document.getElementById('fc-svg');
  const tt    = document.getElementById('fc-tooltip');
  const ch    = document.getElementById('fc-crosshair');
  if (!wrap || !dataEl || !svg || !tt) return;

  const { xDays, STEP, stages, deathValues, layout } = JSON.parse(dataEl.textContent);
  const { W, H, PL, PR, PT, PB, DAYS, maxY } = layout;
  const cw = W - PL - PR, chwh = H - PT - PB;

  const xS = d => PL + (d / DAYS) * cw;
  const yS = v => PT + chwh - (v / maxY) * chwh;

  const hide = () => { tt.style.display = 'none'; if (ch) ch.style.display = 'none'; };

  svg.addEventListener('mousemove', e => {
    const rect  = svg.getBoundingClientRect();
    const svgX  = (e.clientX - rect.left) / rect.width * W;
    if (svgX < PL || svgX > W - PR) { hide(); return; }

    const frac = (svgX - PL) / cw;
    const j    = Math.max(0, Math.min(Math.round(frac * DAYS / STEP), xDays.length - 1));
    const day  = xDays[j];
    const cx   = +xS(day).toFixed(1);

    // Move crosshair
    if (ch) { ch.setAttribute('x1', cx); ch.setAttribute('x2', cx); ch.style.display = ''; }

    // Build tooltip
    const label   = day === 0 ? 'Today' : `+${day}d`;
    const dateObj = new Date(); dateObj.setDate(dateObj.getDate() + day);
    const dateStr = fmtDate(dateObj);
    let html = `<div class="fc-tt-date">${label} · ${dateStr}</div>`;
    for (const st of stages) {
      const v = st.values[j] || 0;
      if (v === 0) continue;
      html += `<div class="fc-tt-row">
        <span class="fc-tt-dot" style="background:${st.color}"></span>
        <span class="fc-tt-nm">${esc(tStage(st.name))}</span>
        <span class="fc-tt-val">${v}</span>
      </div>`;
    }
    if (deathValues) {
      const d = deathValues[j] || 0;
      if (d > 0) html += `<div class="fc-tt-row">
        <span class="fc-tt-dot" style="background:#ef4444"></span>
        <span class="fc-tt-nm">Natural deaths</span>
        <span class="fc-tt-val">${d}</span>
      </div>`;
    }
    tt.innerHTML = html;
    tt.style.display = 'block';

    // Position tooltip: right of crosshair, flip left if near edge
    const wrapRect = wrap.getBoundingClientRect();
    const ttW = tt.offsetWidth || 150;
    let left = e.clientX - wrapRect.left + 14;
    if (left + ttW > wrapRect.width - 8) left = e.clientX - wrapRect.left - ttW - 14;
    const top = Math.max(4, e.clientY - wrapRect.top - 24);
    tt.style.left = left + 'px';
    tt.style.top  = top + 'px';
  });

  svg.addEventListener('mouseleave', hide);

  // Touch support for chart tooltip (M-03)
  svg.addEventListener('touchstart', e => {
    e.preventDefault();
    const touch = e.touches[0];
    svg.dispatchEvent(new MouseEvent('mousemove', { clientX: touch.clientX, clientY: touch.clientY, bubbles: true }));
  }, { passive: false });
  svg.addEventListener('touchend', () => { setTimeout(hide, 2200); }, { passive: true });

  // Block all clicks inside the forecast card from reaching the global action router
  wrap.addEventListener('click', e => e.stopPropagation());
}

function renderCharts() {
  const el = $('#tab-charts');
  if (live('cohorts').length === 0) {
    el.innerHTML = emptyState('📊', t('es_no_data'),
      'Add animals to your trays to start seeing charts.');
    return;
  }

  const speciesList = live('species');
  const spFilter = chartFilterSpecies === 'all'
    ? () => true
    : c => c.speciesId === chartFilterSpecies;

  const shelves   = live('shelves');
  const allTrays  = chartFilterSpecies === 'all'
    ? live('trays')
    : live('trays').filter(t => t.speciesId === chartFilterSpecies);
  const shownTrays = chartFilterShelf === 'all'
    ? allTrays
    : allTrays.filter(t => t.shelfId === chartFilterShelf);

  const spOpts = speciesList.map(s =>
    `<option value="${s.id}" style="background:#1c1c1e;color:#f2f2f7" ${s.id === chartFilterSpecies ? 'selected' : ''}>${esc(s.name)}</option>`
  ).join('');
  const shelfOpts = shelves.map(s =>
    `<option value="${s.id}" ${s.id === chartFilterShelf ? 'selected' : ''}>${esc(s.name)}</option>`
  ).join('');
  const trayOpts = shownTrays.map(t =>
    `<option value="${t.id}" ${t.id === chartFilterTray ? 'selected' : ''}>${esc(t.name)}</option>`
  ).join('');

  const { totals } = stageTotalsAt(new Date(), spFilter);
  const names = orderedStageNames();
  const barChart = renderTrayStageBarChart(chartFilterShelf, chartFilterTray, chartFilterSpecies);
  const removalRates = computeRemovalInsights();
  const insights = renderRemovalInsights(removalRates);
  const forecast = renderPopulationForecast(chartFilterShelf, chartFilterTray, chartFilterSpecies);

  const spSelector = speciesList.length > 1 ? `
    <div style="margin-bottom:14px">
      <select id="cft-species" style="width:100%;font-size:14px;padding:8px 12px;border-radius:10px;background:var(--surface2);color:var(--text);border:1px solid var(--border)">
        <option value="all" style="background:#1c1c1e;color:#f2f2f7" ${chartFilterSpecies === 'all' ? 'selected' : ''}>All species</option>
        ${spOpts}
      </select>
    </div>` : '';

  el.innerHTML = `
    ${spSelector}
    <h2 class="section-title" style="margin-bottom:10px">${t('stage_distribution')}</h2>
    <div class="card" style="padding:14px">
      <div class="dist-combined">
        ${renderDonutChart(totals, names)}
        ${renderStageDistributionGrid(totals, names)}
      </div>
    </div>

    <h2 class="section-title" style="margin-top:26px;margin-bottom:10px">${t('individuals_by_stage')}</h2>
    <div class="card" style="padding:14px 10px 10px">
      <div class="chart-filter-row">
        <select id="cft-shelf">
          <option value="all" ${chartFilterShelf === 'all' ? 'selected' : ''}>${t('all_shelves')}</option>
          ${shelfOpts}
        </select>
        <select id="cft-tray">
          <option value="all" ${chartFilterTray === 'all' ? 'selected' : ''}>${t('all_trays')}</option>
          ${trayOpts}
        </select>
      </div>
      ${barChart || '<p class="small muted" style="padding:8px 0">No active cohorts in this view.</p>'}
      ${insights}
    </div>

    ${forecast ? `
    <h2 class="section-title" style="margin-top:26px;margin-bottom:4px">${t('pop_forecast')}</h2>
    <p class="small muted" style="margin:0 0 10px">${t('pop_forecast_sub')}</p>
    <div class="card" style="padding:14px 10px 10px">
      ${forecast}
    </div>` : ''}`;

  wireForeCastHover();

  // Wire selectors — re-render charts on change
  const spSel    = $('#cft-species', el);
  const shelfSel = $('#cft-shelf', el);
  const traySel  = $('#cft-tray', el);
  if (spSel) spSel.onchange = () => {
    chartFilterSpecies = spSel.value;
    chartFilterShelf   = 'all';
    chartFilterTray    = 'all';
    renderCharts();
  };
  if (shelfSel) shelfSel.onchange = () => {
    chartFilterShelf = shelfSel.value;
    chartFilterTray  = 'all';
    renderCharts();
  };
  if (traySel) traySel.onchange = () => {
    chartFilterTray = traySel.value;
    renderCharts();
  };
}

/* ---------- Remove by stage — 3-step flow ---------- */

// Step 1: ask how many + pick reason
/* Returns HTML for the "cause of death" selector + photo input, shown when reason=Dead */
function deathCauseHtml(hidden = true) {
  const style = hidden ? 'display:none;' : '';
  const causeBtns = DEATH_CAUSES.map((c, i) =>
    `<button type="button" class="reason-btn cause-btn${i === 0 ? ' active' : ''}" data-cause="${c}">${c}</button>`
  ).join('');
  return `
  <div class="field" id="cause-field" style="${style}margin-bottom:12px">
    <span class="small" style="display:block;margin-bottom:6px;font-weight:500">Cause of death</span>
    <div class="reason-btns cause-btns">${causeBtns}</div>
  </div>
  <div class="field" id="photo-field" style="${style}margin-bottom:16px">
    <span class="small" style="display:block;margin-bottom:6px;font-weight:500">Photo (optional)</span>
    <input type="file" id="death-photo" accept="image/*"
      style="width:100%;padding:6px;background:var(--surface);border:1px solid var(--border);
             border-radius:8px;color:var(--text);font-size:13px;cursor:pointer" />
  </div>`;
}

/* Wire cause buttons to stay mutually exclusive within root */
function wireCauseBtns(root) {
  $$('.cause-btn', root).forEach(b => b.onclick = () => {
    $$('.cause-btn', root).forEach(x => x.classList.remove('active'));
    b.classList.add('active');
  });
}

/* Show/hide cause+photo when reason buttons are toggled */
function wireReasonDeathToggle(root) {
  $$('.reason-btn:not(.cause-btn)', root).forEach(b => b.onclick = () => {
    $$('.reason-btn:not(.cause-btn)', root).forEach(x => x.classList.remove('active'));
    b.classList.add('active');
    const isDead = b.dataset.reason === 'Dead';
    const cf = $('#cause-field', root);
    const pf = $('#photo-field', root);
    if (cf) cf.style.display = isDead ? '' : 'none';
    if (pf) pf.style.display = isDead ? '' : 'none';
    // Highlight sex row as required when Dead is chosen
    const sr   = $('#rsm-sex-row', root);
    const note = $('#rsm-sex-note', root);
    if (sr)   sr.classList.toggle('sex-required', isDead);
    if (note) note.textContent = isDead
      ? 'Required for dead animals — which sex died?'
      : '♂ + ♀ must equal the count above';
  });
}

/* Upload a death photo to Google Drive via Apps Script */
function uploadDeathPhoto(file, trayId, trayName, date, cause) {
  const url = state.meta?.scriptUrl;
  if (!file || !url) return;
  const reader = new FileReader();
  reader.onload = () => {
    const [header, b64] = reader.result.split(',');
    const mimeType = (header.match(/:(.*?);/) || [])[1] || 'image/jpeg';
    const safeName = String(trayName || trayId).replace(/[^a-zA-Z0-9_-]/g, '_');
    fetch(url, {
      method: 'POST',
      body: JSON.stringify({
        action: 'uploadImage',
        imageBase64: b64,
        mimeType,
        fileName: safeName + '_' + date,
        cause: (cause || 'Unknown').toLowerCase()
      })
    }).catch(err => { console.error('Photo upload failed:', err); toast('Photo upload failed — check connection', true); });
  };
  reader.readAsDataURL(file);
}

function openRemoveByStage(stageName, stageIdx) {
  const today = new Date();
  const cohortTrayIds = new Set(
    live('cohorts')
      .filter(c => cohortNet(c, today) > 0 && stageIndexAt(c, today).name === stageName)
      .map(c => c.trayId)
  );
  let totalAvail = live('cohorts')
    .filter(c => cohortNet(c, today) > 0 && stageIndexAt(c, today).name === stageName)
    .reduce((s, c) => s + cohortNet(c, today), 0);
  // Also count trays with no cohorts in this stage but tray-level adult sex data
  for (const tray of live('trays')) {
    if (cohortTrayIds.has(tray.id)) continue;
    const sp = byId('species', tray.speciesId);
    if (!sp?.stages?.length) continue;
    const lastStage = [...sp.stages].sort((a,b) => (b.startDay||0)-(a.startDay||0))[0]?.name;
    if (lastStage !== stageName) continue;
    totalAvail += trayAdultCount(tray, sp);
  }

  if (totalAvail <= 0) return toast(`No active ${stageName} to remove`, true);

  openModal(`Remove ${esc(stageName)}`, `
    <p class="small muted" style="margin-bottom:14px">${totalAvail} ${esc(stageName)} available across all trays.</p>
    <div class="field-row" style="margin-bottom:14px">
      <label class="field" style="flex:1">
        <span>Date</span>
        <input id="rbs-date" type="date" value="${todayISO()}" />
      </label>
      <label class="field" style="flex:1">
        <span>How many to remove?</span>
        <input id="rbs-count" type="number" inputmode="numeric" pattern="[0-9]*" min="1" max="${totalAvail}" placeholder="e.g. 10" />
      </label>
    </div>
    <div class="field" style="margin-bottom:16px">
      <span class="small" style="display:block;margin-bottom:6px;font-weight:500">Reason for removal</span>
      <div class="reason-btns">
        <button class="reason-btn active" data-reason="Feeding">Feeding</button>
        <button class="reason-btn" data-reason="Frozen">${t('frozen_label')}</button>
      </div>
    </div>
    <button class="btn primary block" id="rbs-next">Find trays ›</button>
  `, root => {
    root.querySelectorAll('.reason-btn').forEach(b => {
      b.onclick = () => { root.querySelectorAll('.reason-btn').forEach(x => x.classList.remove('active')); b.classList.add('active'); };
    });
    $('#rbs-count', root).focus();

    const go = () => {
      const needed = parseInt($('#rbs-count', root).value, 10);
      const reason = $('.reason-btn.active', root)?.dataset.reason || 'Feeding';
      const date   = $('#rbs-date', root).value || todayISO();
      if (!isValidDate(date)) return toast(t('invalid_date'), true);
      if (!needed || needed < 1) return toast(t('enter_count'), true);
      _rbsShowTrays(stageName, stageIdx, needed, reason, undefined, date);
    };
    $('#rbs-next', root).onclick = go;
    $('#rbs-count', root).addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
  });
}

// Step 2: harvest-search-style tray grid
function _rbsShowTrays(stageName, stageIdx, needed, reason, cause, date) {
  const today = new Date();
  const isAdult = live('species').some(sp => {
    if (!sp.stages?.length) return false;
    return [...sp.stages].sort((a, b) => (b.startDay||0) - (a.startDay||0))[0]?.name === stageName;
  });

  // Build tray list (same logic as refreshHarvestResults)
  const matches = [];
  for (const tray of live('trays')) {
    let count = 0, oldestDate = null;
    for (const c of live('cohorts')) {
      if (c.trayId !== tray.id) continue;
      const net = cohortNet(c, today);
      if (net <= 0) continue;
      if (stageIndexAt(c, today).name !== stageName) continue;
      count += net;
      const bd = parseYMD(c.birthDate);
      if (!oldestDate || bd < oldestDate) oldestDate = bd;
    }
    if (count <= 0) continue;
    const unavail  = isAdult ? ((tray.gravidFemales || 0) + (tray.lactatingFemales || 0)) : 0;
    const available = Math.max(0, count - unavail);
    matches.push({ tray, count, available, oldestDate });
  }
  // Also include trays with no cohorts in this stage but tray-level adult sex data
  if (isAdult) {
    const cohortTrayIdsHere = new Set(matches.map(m => m.tray.id));
    for (const tray of live('trays')) {
      if (cohortTrayIdsHere.has(tray.id)) continue;
      const sp = byId('species', tray.speciesId);
      if (!sp?.stages?.length) continue;
      const lastStage = [...sp.stages].sort((a,b) => (b.startDay||0)-(a.startDay||0))[0]?.name;
      if (lastStage !== stageName) continue;
      const count = trayAdultCount(tray, sp);
      if (count <= 0) continue;
      const unavail = (tray.gravidFemales || 0) + (tray.lactatingFemales || 0);
      const available = Math.max(0, count - unavail);
      matches.push({ tray, count, available, oldestDate: null, noCohortsAdult: true });
    }
  }
  matches.sort((a, b) => (a.oldestDate || 0) - (b.oldestDate || 0));

  // Greedy suggestion — oldest trays first
  let remaining = needed;
  const suggested = new Set();
  const takeMap   = new Map();
  for (const m of matches) {
    if (remaining <= 0) break;
    if (m.available <= 0) continue;
    suggested.add(m.tray.id);
    takeMap.set(m.tray.id, Math.min(m.available, remaining));
    remaining -= m.available;
  }
  const total   = matches.reduce((s, m) => s + m.available, 0);
  const canFill = remaining <= 0;

  const btns = matches.map(m => {
    const cls      = suggested.has(m.tray.id) ? 'harvest-btn suggested' : 'harvest-btn';
    const ageDays  = m.oldestDate ? Math.floor((today - m.oldestDate) / 86400000) : null;
    const sp       = live('species').find(s => live('cohorts').some(c => c.trayId === m.tray.id && c.speciesId === s.id));
    const urgent   = sp?.lifespan && ageDays != null && (sp.lifespan - ageDays) <= 30;
    const gravidN  = isAdult && (m.tray.gravidFemales  || 0) > 0
      ? `<span class="hb-status gravid">${m.tray.gravidFemales} gravid</span>` : '';
    const lactN    = isAdult && (m.tray.lactatingFemales || 0) > 0
      ? `<span class="hb-status lact">${m.tray.lactatingFemales} lactating</span>` : '';
    return `<button class="${cls}${urgent ? ' urgent' : ''}"
        data-rbs-tray="${esc(m.tray.id)}"
        data-take="${takeMap.get(m.tray.id) || 0}"
        data-avail="${m.available}" data-total="${m.count}">
      <span class="hb-name">${esc(m.tray.name)}</span>
      ${ageDays != null ? `<span class="hb-age${urgent ? ' hb-age-warn' : ''}">${ageDays}d old</span>` : ''}
      ${gravidN}${lactN}
      <span class="hb-count">${m.available}<span class="hb-total-sm">/${m.count}</span></span>
    </button>`;
  }).join('');

  const statusCls = canFill ? 'harvest-status ok' : 'harvest-status warn';
  const statusMsg = canFill
    ? `&#10003; Can fill ${needed} from ${suggested.size} tray${suggested.size !== 1 ? 's' : ''} &middot; ${total} available`
    : `&#9888; Only ${total} of ${needed} available across all trays`;

  openModal(`Remove ${esc(stageName)} — pick a tray`, `
    <div style="display:flex;align-items:center;gap:10px;margin-bottom:14px;flex-wrap:wrap">
      <span class="small muted">Removing <b>${needed} ${esc(stageName)}</b> &middot; reason: <b>${esc(reason)}</b> &middot; <b>${date || todayISO()}</b></span>
      <button class="btn sm" id="rbs-back" style="margin-left:auto">&#8592; Back</button>
    </div>
    <div class="harvest-btns">${btns}</div>
    <div class="${statusCls}" style="margin-top:10px">${statusMsg}</div>
  `, root => {
    $('#rbs-back', root).onclick = () => openRemoveByStage(stageName, stageIdx);

    $$('[data-rbs-tray]', root).forEach(btn => {
      btn.onclick = () => _rbsFromTray(
        stageName, stageIdx,
        btn.dataset.rbsTray,
        needed,
        Number(btn.dataset.avail),
        Number(btn.dataset.take),
        reason,
        isAdult,
        cause,
        date
      );
    });
  });
}

// Step 3: confirm count from one tray (+ optional sex split)
function _rbsFromTray(stageName, stageIdx, trayId, needed, avail, suggestTake, reason, isAdult, cause, date) {
  const tray      = byId('trays', trayId);
  const trayName  = tray ? tray.name : trayId;
  const today     = new Date();
  const defCount  = Math.max(1, Math.min(suggestTake || needed, avail));

  const causeLabel = reason === 'Dead' ? ` · ${cause || 'Unknown'}` : '';
  openModal(`Remove from ${esc(trayName)}`, `
    <p class="small muted" style="margin-bottom:14px">
      ${avail} ${esc(stageName)} available &middot; need ${needed} total &middot; <b>${esc(reason)}${esc(causeLabel)}</b>
    </p>
    <label class="field" style="margin-bottom:${isAdult ? '10px' : '16px'}">
      <span>How many from this tray?</span>
      <input id="rbst-count" type="number" inputmode="numeric" pattern="[0-9]*" min="1" max="${avail}" value="${defCount}" />
    </label>
    ${isAdult ? `
    <div class="sex-row${reason === 'Dead' ? ' sex-required' : ''}" style="margin-bottom:${reason === 'Dead' ? '10px' : '16px'}">
      <label class="sex-lbl" style="flex:1"><span>♂ removed</span>
        <input id="rbst-m" type="number" inputmode="numeric" pattern="[0-9]*" min="0" placeholder="0" /></label>
      <label class="sex-lbl" style="flex:1"><span>♀ removed</span>
        <input id="rbst-f" type="number" inputmode="numeric" pattern="[0-9]*" min="0" placeholder="0" /></label>
    </div>
    ${reason === 'Dead' ? '<div class="small muted" style="margin-bottom:16px">Required — specify which sex died</div>' : ''}` : ''}
    ${reason === 'Dead' ? `<div class="field" style="margin-bottom:16px">
      <span class="small" style="display:block;margin-bottom:6px;font-weight:500">Photo (optional)</span>
      <input type="file" id="rbst-photo" accept="image/*"
        style="width:100%;padding:6px;background:var(--surface);border:1px solid var(--border);
               border-radius:8px;color:var(--text);font-size:13px;cursor:pointer" />
    </div>` : ''}
    <div class="gap">
      <button class="btn" id="rbst-back">&#8592; Pick another tray</button>
      <button class="btn primary" id="rbst-save" style="flex:1">Confirm removal</button>
    </div>
  `, root => {
    $('#rbst-count', root).focus();
    $('#rbst-back', root).onclick = () => _rbsShowTrays(stageName, stageIdx, needed, reason, cause, date);

    $('#rbst-save', root).onclick = () => {
      const n = parseInt($('#rbst-count', root).value, 10);
      if (!n || n < 1)  return toast(t('enter_count'), true);
      if (n > avail)    return toast(`Max ${avail} available in this tray`, true);

      const mRaw = $('#rbst-m', root)?.value;
      const fRaw = $('#rbst-f', root)?.value;
      const males   = isAdult && mRaw !== '' && mRaw != null ? Number(mRaw) : null;
      const females = isAdult && fRaw !== '' && fRaw != null ? Number(fRaw) : null;
      if (reason === 'Dead' && isAdult && males === null && females === null)
        return toast('Please specify ♂ or ♀ — which sex died?', true);
      const photoFile = reason === 'Dead' ? ($('#rbst-photo', root)?.files?.[0] || null) : null;

      // Distribute n across cohorts in this tray, oldest first
      const cohorts = live('cohorts')
        .filter(c => c.trayId === trayId && cohortNet(c, today) > 0 && stageIndexAt(c, today).name === stageName)
        .sort((a, b) => parseYMD(a.birthDate) - parseYMD(b.birthDate));

      let left = n, first = true;
      for (const c of cohorts) {
        if (left <= 0) break;
        const take = Math.min(left, cohortNet(c, today));
        const r = rec('removals', {
          cohortId: c.id, trayId, speciesId: tray?.speciesId || '',
          date: date || todayISO(), stage: stageName, count: take,
          males:   first ? males   : null,
          females: first ? females : null,
          reason, cause
        });
        upsertLocal('removals', r);
        touch('removals', r);
        left -= take;
        first = false;
      }

      // No-cohort adult tray (or partial cohort coverage): create a removal record for uncohorted portion
      if (left > 0 && isAdult) {
        const noCoR = rec('removals', {
          cohortId: '', trayId, speciesId: tray?.speciesId || '',
          date: date || todayISO(), stage: stageName, count: left,
          males, females, reason, cause
        });
        upsertLocal('removals', noCoR);
        touch('removals', noCoR);
      }

      // Sync tray-level sex counts with the removal
      if (isAdult && tray && (tray.adultMales != null || tray.adultFemales != null)) {
        if (left === n) {
          // No-cohort tray: decrement directly from total removed
          const rM = males != null ? males : Math.floor(n / 2);
          const rF = females != null ? females : (n - Math.floor(n / 2));
          if (tray.adultMales != null)   tray.adultMales   = Math.max(0, (tray.adultMales   || 0) - rM);
          if (tray.adultFemales != null) tray.adultFemales = Math.max(0, (tray.adultFemales || 0) - rF);
        } else if (males != null || females != null) {
          // Cohort tray: keep sex counts in sync if sex was specified
          if (males != null && tray.adultMales != null)     tray.adultMales   = Math.max(0, (tray.adultMales   || 0) - males);
          if (females != null && tray.adultFemales != null) tray.adultFemales = Math.max(0, (tray.adultFemales || 0) - females);
        }
        touch('trays', tray);
      }

      closeModal();
      render();
      if (photoFile) uploadDeathPhoto(photoFile, trayId, trayName, normYMD(date || todayISO()), cause);
      toast(`${n} ${stageName} removed from ${trayName} · ${reason}${causeLabel}`);
    };
  });
}

/* ---------- Harvest Search ---------- */
function refreshHarvestResults() {
  const spEl    = $('#harvest-species');
  const stageEl = $('#harvest-stage');
  const countEl = $('#harvest-count');
  const outEl   = $('#harvest-results');
  if (!stageEl || !countEl || !outEl) return;

  const speciesId = spEl?.value || 'all';
  const stage     = stageEl.value;
  const needed    = parseInt(countEl.value, 10);
  if (!stage || isNaN(needed) || needed < 1) { outEl.innerHTML = ''; return; }

  const today = new Date();
  const matches = [];

  for (const tray of live('trays')) {
    let count = 0;
    let oldestDate = null; // earliest birth date of cohorts in this stage
    for (const c of live('cohorts')) {
      if (c.trayId !== tray.id) continue;
      if (speciesId !== 'all' && c.speciesId !== speciesId) continue;
      const net = cohortNet(c, today);
      if (net <= 0) continue;
      if (stageIndexAt(c, today).name !== stage) continue;
      count += net;
      // Track oldest cohort (smallest birth date = entered world earliest)
      const bd = parseYMD(c.birthDate);
      if (!oldestDate || bd < oldestDate) oldestDate = bd;
    }
    if (count > 0) matches.push({ tray, count, oldestDate });
  }

  // Sort oldest animals first — they should be used before they die naturally
  matches.sort((a, b) => a.oldestDate - b.oldestDate);

  if (!matches.length) {
    const spName = speciesId !== 'all' ? (byId('species', speciesId)?.name || '') : '';
    outEl.innerHTML = `<p class="harvest-none">No ${esc(stage)}${spName ? ' ('+esc(spName)+')' : ''} available in any tray.</p>`;
    return;
  }

  // Greedy: pick oldest trays first until needed count is met
  let remaining = needed;
  const suggested = new Set();
  for (const m of matches) {
    if (remaining <= 0) break;
    suggested.add(m.tray.id);
    remaining -= m.count;
  }
  const total  = matches.reduce((s, m) => s + m.count, 0);
  const canFill = remaining <= 0;

  // Determine if searched stage is the last (adult) stage for any species in results
  const isAdultStage = matches.some(m => {
    const sp = live('species').find(s => live('cohorts').some(c => c.trayId === m.tray.id && c.speciesId === s.id));
    if (!sp?.stages?.length) return false;
    const last = [...sp.stages].sort((a,b) => (b.startDay||b.days||0)-(a.startDay||a.days||0))[0];
    return last?.name === stage;
  });

  const btns = matches.map(m => {
    const cls = suggested.has(m.tray.id) ? 'harvest-btn suggested' : 'harvest-btn';
    const ageDays = m.oldestDate ? Math.floor((today - m.oldestDate) / 86400000) : null;
    const sp = speciesId !== 'all' ? byId('species', speciesId)
      : live('species').find(s => live('cohorts').some(c => c.trayId === m.tray.id && c.speciesId === s.id));
    const urgent = sp?.lifespan && ageDays != null && (sp.lifespan - ageDays) <= 30;

    const unavailable = isAdultStage ? ((m.tray.gravidFemales || 0) + (m.tray.lactatingFemales || 0)) : 0;
    const available   = Math.max(0, m.count - unavailable);
    const gravidNote  = isAdultStage && (m.tray.gravidFemales || 0) > 0
      ? `<span class="hb-status gravid">${m.tray.gravidFemales} gravid</span>` : '';
    const lactNote    = isAdultStage && (m.tray.lactatingFemales || 0) > 0
      ? `<span class="hb-status lact">${m.tray.lactatingFemales} lactating</span>` : '';

    return `<button class="${cls}${urgent ? ' urgent' : ''}" data-act="open-tray" data-id="${m.tray.id}">
      <span class="hb-name">${esc(m.tray.name)}</span>
      ${ageDays != null ? `<span class="hb-age${urgent ? ' hb-age-warn' : ''}">${ageDays}d old</span>` : ''}
      ${gravidNote}${lactNote}
      <span class="hb-count">${available}<span class="hb-total-sm">/${m.count}</span></span>
    </button>`;
  }).join('');

  const statusCls = canFill ? 'harvest-status ok' : 'harvest-status warn';
  const statusMsg = canFill
    ? `✓ Can fill ${needed} from ${suggested.size} tray${suggested.size !== 1 ? 's' : ''} (${total} total available)`
    : `⚠ Only ${total} of ${needed} available across all trays`;

  outEl.innerHTML = `<div class="harvest-btns">${btns}</div>
    <div class="${statusCls}">${statusMsg}</div>`;
}

/* ---------- Freezer intake modal (log pre-existing frozen stock) ---------- */
function chickIntakeModal() {
  openModal('Add Chicks · Freezer', `
    <p class="small muted" style="margin-bottom:14px">Log chicks already in the freezer (intake only)</p>
    <div class="field-row" style="margin-bottom:14px">
      <label class="field" style="flex:1">
        <span>Count</span>
        <input id="chi-count" type="number" inputmode="numeric" pattern="[0-9]*" min="1" placeholder="e.g. 10" />
      </label>
      <label class="field" style="flex:1">
        <span>Date</span>
        <input id="chi-date" type="date" value="${todayISO()}" />
      </label>
    </div>
    <button class="btn primary block" id="chi-save">+ Add Chicks</button>
  `, root => {
    setTimeout(() => $('#chi-count', root)?.focus(), 80);
    $('#chi-save', root).onclick = () => {
      const count = parseInt($('#chi-count', root).value, 10);
      const date  = $('#chi-date', root).value || todayISO();
      if (!count || count < 1) return toast(t('enter_count'), true);
      const r = rec('removals', { cohortId: '', trayId: '', speciesId: '', date, stage: 'Chick', count, reason: 'Frozen', itemType: 'chick', notes: 'Direct intake' });
      upsertLocal('removals', r); touch('removals', r);
      toast(`❄ ${count} chick${count !== 1 ? 's' : ''} added to freezer`);
      closeModal(); render();
    };
  });
}

function chickUseModal() {
  const available = chicksInFreezer();
  if (available < 1) return toast('No chicks in freezer', true);
  openModal('Use Chicks · Freezer', `
    <p class="small muted" style="margin-bottom:14px">${available} chick${available !== 1 ? 's' : ''} available.</p>
    <div class="field-row" style="margin-bottom:14px">
      <label class="field" style="flex:1">
        <span>Count used</span>
        <input id="chu-count" type="number" inputmode="numeric" pattern="[0-9]*" min="1" max="${available}" placeholder="e.g. 2" />
      </label>
      <label class="field" style="flex:1">
        <span>Date</span>
        <input id="chu-date" type="date" value="${todayISO()}" />
      </label>
    </div>
    <button class="btn primary block" id="chu-save">Confirm Use</button>
  `, root => {
    setTimeout(() => $('#chu-count', root)?.focus(), 80);
    $('#chu-save', root).onclick = () => {
      const count = parseInt($('#chu-count', root).value, 10);
      const date  = $('#chu-date', root).value || todayISO();
      if (!count || count < 1) return toast(t('enter_count'), true);
      if (count > available) return toast(`Only ${available} available`, true);
      const u = rec('frozen_uses', { stage: 'Chick', count, date, itemType: 'chick', speciesId: '' });
      upsertLocal('frozen_uses', u); touch('frozen_uses', u);
      toast(`Used ${count} chick${count !== 1 ? 's' : ''} from freezer`);
      closeModal(); render();
    };
  });
}

function freezerIntakeModal() {
  const allSpecies = live('species');
  if (!allSpecies.length) return toast('No species defined', true);
  const names = orderedStageNames();
  const spOpts   = allSpecies.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
  const stageOpts = names.map(nm => `<option value="${esc(nm)}">${esc(tStage(nm))}</option>`).join('');
  openModal('Add Intake · Freezer', `
    <p class="small muted" style="margin-bottom:14px">Log animals already in the freezer</p>
    <label class="field" style="margin-bottom:14px">
      <span>Species</span>
      <select id="fzi-species">${spOpts}</select>
    </label>
    <div class="field-row" style="margin-bottom:14px">
      <label class="field" style="flex:1">
        <span>Stage</span>
        <select id="fzi-stage">${stageOpts}</select>
      </label>
      <label class="field" style="flex:1">
        <span>Date frozen</span>
        <input id="fzi-date" type="date" value="${todayISO()}" />
      </label>
    </div>
    <label class="field" style="margin-bottom:18px">
      <span>Count</span>
      <input id="fzi-count" type="number" inputmode="numeric" pattern="[0-9]*" min="1" placeholder="e.g. 5" />
    </label>
    <button class="btn primary block" id="fzi-save">❄ Add to Freezer</button>
  `, root => {
    setTimeout(() => $('#fzi-count', root)?.focus(), 80);
    $('#fzi-save', root).onclick = () => {
      const spId  = $('#fzi-species', root).value;
      const stage = $('#fzi-stage', root).value;
      const count = parseInt($('#fzi-count', root).value, 10);
      const date  = $('#fzi-date', root).value || todayISO();
      if (!stage) return toast('Select a stage', true);
      if (!count || count < 1) return toast(t('enter_count'), true);
      const r = rec('removals', {
        cohortId: '', trayId: '', speciesId: spId,
        date, stage, count, reason: 'Frozen', notes: 'Direct intake'
      });
      upsertLocal('removals', r); touch('removals', r);
      toast(`❄ ${count} ${tStage(stage)} added to freezer`);
      closeModal(); render();
    };
  });
}

/* ---------- Use frozen modal ---------- */
function useFrozenModal(stage, presetSpId) {
  const bySpStage = frozenBySpeciesStage();
  const available = presetSpId
    ? (bySpStage.get(presetSpId)?.get(stage) || 0)
    : (frozenByStage().get(stage) || 0);
  const sp = presetSpId ? byId('species', presetSpId) : null;
  const title = sp ? `Use frozen · ${esc(sp.name)} ${esc(tStage(stage))}` : `Use frozen · ${esc(tStage(stage))}`;
  openModal(title, `
    <p class="small muted" style="margin-bottom:14px">${available} frozen available.</p>
    <label class="field" style="margin-bottom:18px"><span>Count to use</span>
      <input id="frozen-use-count" type="number" inputmode="numeric" pattern="[0-9]*" min="1" max="${available}" placeholder="1" /></label>
    <button class="btn primary block" style="margin-top:14px" data-save>Confirm</button>
  `, root => {
    $('#frozen-use-count', root).focus();
    $('[data-save]', root).onclick = () => {
      const n = Number($('#frozen-use-count', root).value);
      if (!n || n < 1) return toast(t('enter_count'), true);
      if (n > available) return toast(`Only ${available} frozen available`, true);
      const r = rec('frozen_uses', { speciesId: presetSpId || null, stage, date: todayISO(), count: n });
      upsertLocal('frozen_uses', r); touch('frozen_uses', r);
      toast(`Used ${n} frozen ${sp ? sp.name + ' ' : ''}${tStage(stage)}`);
      closeModal(); render();
    };
  });
}

/* ---------- Edit freezer count directly ---------- */
function freezerEditModal(stage, spId, current) {
  const sp = spId ? byId('species', spId) : null;
  const label = sp ? `${esc(sp.name)} · ${esc(tStage(stage))}` : esc(tStage(stage));
  openModal(`Edit freezer count · ${label}`, `
    <p class="small muted" style="margin-bottom:14px">Current count: <b>${current}</b>. Set the new total — the difference will be recorded as an adjustment.</p>
    <label class="field" style="margin-bottom:18px"><span>New count</span>
      <input id="fz-edit-count" type="number" inputmode="numeric" pattern="[0-9]*" min="0" placeholder="${current}" value="${current}" /></label>
    <button class="btn primary block" style="margin-top:14px" data-save>Save</button>
  `, root => {
    const inp = $('#fz-edit-count', root);
    inp.select();
    $('[data-save]', root).onclick = () => {
      const newCount = Number(inp.value);
      if (isNaN(newCount) || newCount < 0) return toast('Enter a valid count', true);
      const diff = newCount - current;
      if (diff === 0) { closeModal(); return; }
      if (diff < 0) {
        // Record usage (reduce stock)
        const r = rec('frozen_uses', { speciesId: spId || null, stage, date: todayISO(), count: Math.abs(diff) });
        upsertLocal('frozen_uses', r); touch('frozen_uses', r);
      } else {
        // Record addition (increase stock)
        const r = rec('removals', { speciesId: spId || null, trayId: null, cohortId: null, stage, date: todayISO(), count: diff, reason: 'Frozen', cause: 'Manual adjustment' });
        upsertLocal('removals', r); touch('removals', r);
      }
      toast(`Freezer updated: ${tStage(stage)} → ${newCount}`);
      closeModal(); render();
    };
  });
}

/* ---------- Add to freezer modal (from Freezer tab — picks tray + stage) ---------- */
function addToFreezerModal() {
  const today = new Date();

  // Sex counts for a specific stage in a tray (like trayAdultSex but stage-generic)
  function stageSex(trayId, stage) {
    let males = 0, females = 0, tracked = false;
    for (const c of live('cohorts')) {
      if (c.trayId !== trayId || cohortNet(c) <= 0) continue;
      if (stageIndexAt(c, today).name !== stage) continue;
      if (c.males == null && c.females == null) continue;
      tracked = true;
      const rems = live('removals').filter(r => r.cohortId === c.id);
      const remM = rems.reduce((s, r) => s + (Number(r.males) || 0), 0);
      const remF = rems.reduce((s, r) => s + (Number(r.females) || 0), 0);
      males   += Math.max(0, (Number(c.males) || 0) - remM);
      females += Math.max(0, (Number(c.females) || 0) - remF);
    }
    return tracked ? { males, females } : null;
  }

  // Is this the last (adult) stage for the species in this tray?
  function isAdultStage(trayId, stage) {
    const c = live('cohorts').find(t => t.trayId === trayId && cohortNet(t) > 0);
    if (!c) return false;
    const sp = byId('species', c.speciesId);
    if (!sp?.stages?.length) return false;
    const last = [...sp.stages].sort((a, b) => (b.startDay || 0) - (a.startDay || 0))[0];
    return last?.name === stage;
  }

  function getMatches(stage, sex) {
    const map = new Map();
    live('cohorts').filter(c => cohortNet(c) > 0).forEach(c => {
      const tray = live('trays').find(t => t.id === c.trayId);
      if (!tray) return;
      if (stageIndexAt(c, today).name !== stage) return;
      const net = cohortNet(c);
      const bd  = parseYMD(c.birthDate);
      if (!map.has(tray.id)) map.set(tray.id, { tray, count: 0, oldestDate: null });
      const entry = map.get(tray.id);
      entry.count += net;
      if (!entry.oldestDate || bd < entry.oldestDate) entry.oldestDate = bd;
    });

    const results = [];
    for (const [trayId, entry] of map) {
      const adult     = isAdultStage(trayId, stage);
      const gravid    = adult ? (entry.tray.gravidFemales    || 0) : 0;
      const lactating = adult ? (entry.tray.lactatingFemales || 0) : 0;
      const sexData   = stageSex(trayId, stage);

      let available;
      if (sex === 'Male') {
        available = sexData ? sexData.males : entry.count;
      } else if (sex === 'Female') {
        const femTotal = sexData ? sexData.females : entry.count;
        available = Math.max(0, femTotal - gravid - lactating);
      } else {
        available = Math.max(0, entry.count - gravid - lactating);
      }

      if (available <= 0) continue;
      results.push({ tray: entry.tray, count: available, totalCount: entry.count,
                     oldestDate: entry.oldestDate, gravid, lactating, sexData });
    }
    return results.sort((a, b) => (a.oldestDate || 0) - (b.oldestDate || 0));
  }

  const allStages = orderedStageNames().filter(s =>
    live('cohorts').some(c => cohortNet(c) > 0 && stageIndexAt(c, today).name === s)
  );
  if (!allStages.length) return toast(t('no_live_trays'), true);

  const allSpecies = live('species');
  const stageOpts  = allStages.map(s => `<option value="${esc(s)}">${esc(tStage(s))}</option>`).join('');
  const spOpts     = allSpecies.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');

  openModal(t('freeze_from_tray'), `
    ${allSpecies.length > 1 ? `<label class="field" style="margin-bottom:10px">
      <span>Species</span>
      <select id="fz-species"><option value="all">All species</option>${spOpts}</select>
    </label>` : ''}
    <div class="reason-btns fz-sex-row">
      <button class="reason-btn" data-sex="Male">♂ Male</button>
      <button class="reason-btn active" data-sex="Both">Both</button>
      <button class="reason-btn" data-sex="Female">♀ Female</button>
    </div>
    <div class="fz-search-row">
      <select id="fz-stage">${stageOpts}</select>
      <input id="fz-count" type="number" inputmode="numeric" pattern="[0-9]*" min="1" placeholder="How many?" />
    </div>
    <div id="fz-results"></div>
  `, root => {
    let selectedSex = 'Both';

    root.querySelectorAll('[data-sex]').forEach(btn => {
      btn.onclick = () => {
        root.querySelectorAll('[data-sex]').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        selectedSex = btn.dataset.sex;
        refresh();
      };
    });

    const spFilterEl = $('#fz-species', root);
    if (spFilterEl) spFilterEl.onchange = refresh;

    function refresh() {
      const stage     = $('#fz-stage', root).value;
      const needed    = parseInt($('#fz-count', root).value, 10);
      const outEl     = $('#fz-results', root);
      const spFilter  = spFilterEl?.value || 'all';
      let matches = getMatches(stage, selectedSex);
      if (spFilter !== 'all') {
        matches = matches.filter(m => {
          const sp = speciesOf(m.tray);
          return sp?.id === spFilter;
        });
      }

      if (!matches.length) {
        const sexNote = selectedSex !== 'Both' ? ` (${selectedSex})` : '';
        outEl.innerHTML = `<p class="harvest-none">No ${esc(stage)}${sexNote} available to freeze.</p>`;
        return;
      }

      const total    = matches.reduce((s, m) => s + m.count, 0);
      const countSet = !isNaN(needed) && needed >= 1;

      const suggested = new Set();
      if (countSet) {
        let rem = needed;
        for (const m of matches) {
          if (rem <= 0) break;
          suggested.add(m.tray.id);
          rem -= m.count;
        }
      }

      const btns = matches.map(m => {
        const cls       = suggested.has(m.tray.id) ? 'harvest-btn suggested' : 'harvest-btn';
        const ageDays   = m.oldestDate ? Math.floor((today - m.oldestDate) / 86400000) : null;
        const gravidNote  = m.gravid    > 0 ? `<span class="hb-status gravid">${m.gravid} gravid</span>`      : '';
        const lactNote    = m.lactating > 0 ? `<span class="hb-status lact">${m.lactating} lactating</span>` : '';
        const sexIcon   = selectedSex === 'Male' ? '♂ ' : selectedSex === 'Female' ? '♀ ' : '';
        return `<button class="${cls}" data-tray-id="${m.tray.id}">
          <span class="hb-name">${esc(m.tray.name)}</span>
          ${ageDays != null ? `<span class="hb-age">${ageDays}d old</span>` : ''}
          ${gravidNote}${lactNote}
          <span class="hb-count">${sexIcon}${m.count}<span class="hb-total-sm"> alive</span></span>
        </button>`;
      }).join('');

      let statusHtml = '';
      if (countSet) {
        const canFill   = total >= needed;
        const statusCls = canFill ? 'harvest-status ok' : 'harvest-status warn';
        const statusMsg = canFill
          ? `✓ Can freeze ${needed} from ${suggested.size} tray${suggested.size !== 1 ? 's' : ''} (${total} total available)`
          : `⚠ Only ${total} of ${needed} available across all trays`;
        statusHtml = `<div class="${statusCls}" style="margin-top:8px">${statusMsg}</div>`;
      }

      outEl.innerHTML = `<div class="harvest-btns">${btns}</div>${statusHtml}`;

      outEl.querySelectorAll('[data-tray-id]').forEach(btn => {
        btn.onclick = () => {
          const n = parseInt($('#fz-count', root).value, 10);
          if (!n || n < 1) return toast('Enter a count first', true);
          const trayId = btn.dataset.trayId;
          const match  = matches.find(m => m.tray.id === trayId);
          if (!match) return;
          if (n > match.count) return toast(`Only ${match.count} available in ${match.tray.name}`, true);
          const matchCohort = live('cohorts')
            .filter(c => c.trayId === trayId && cohortNet(c) > 0 && stageIndexAt(c, today).name === stage)[0];
          const males   = selectedSex === 'Male'   ? n : selectedSex === 'Female' ? 0   : null;
          const females = selectedSex === 'Female' ? n : selectedSex === 'Male'   ? 0   : null;
          const r = rec('removals', { cohortId: matchCohort?.id || '', trayId,
            speciesId: byId('trays', trayId)?.speciesId || '', date: todayISO(),
            stage, count: n, males, females, reason: 'Frozen' });
          upsertLocal('removals', r); touch('removals', r);
          const sexStr = selectedSex !== 'Both' ? ` ${selectedSex}` : '';
          toast(`❄ Frozen ${n}${sexStr} ${stage} from ${match.tray.name}`);
          closeModal(); render();
        };
      });
    }

    $('#fz-stage', root).onchange = refresh;
    $('#fz-count', root).oninput  = refresh;
    refresh();
  });
}

/* ---------- Freezer tab ---------- */
function renderFreezer() {
  const el = $('#tab-freezer');
  const bySpStage = frozenBySpeciesStage();
  const frozen    = frozenByStage();
  const names     = orderedStageNames();

  const stagesWithStock = new Set();
  names.forEach(nm => stagesWithStock.add(nm));
  [...frozen.keys()].forEach(nm => stagesWithStock.add(nm));

  const total = totalFrozen();
  const allSpecies = live('species');

  if (!stagesWithStock.size) {
    el.innerHTML = emptyState('❄', t('es_freezer'), t('es_freezer_sub'));
    return;
  }

  let cards = '';
  if (allSpecies.length > 1) {
    // Only show stages that actually have stock
    const stagesActuallyFrozen = [...stagesWithStock].filter(nm => (frozen.get(nm) || 0) > 0);

    // Group tiles by species with a heading per species
    for (const sp of allSpecies) {
      const spHasAny = stagesActuallyFrozen.some(nm => (bySpStage.get(sp.id)?.get(nm) || 0) > 0);
      let spCards = '';
      for (const nm of stagesActuallyFrozen) {
        const i = names.indexOf(nm);
        const color = stageColor(i >= 0 ? i : 0);
        const count = bySpStage.get(sp.id)?.get(nm) || 0;
        spCards += `<div class="stat-stage" data-s="${i >= 0 ? i : 0}" style="cursor:default">
          <span class="stage-edge" style="background:${color}"></span>
          <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:2px">
            <div class="n" style="font-size:38px">${count}</div>
            <button class="btn" data-act="fz-edit" data-stage="${esc(nm)}" data-spid="${esc(sp.id)}" data-count="${count}"
              style="padding:4px;width:26px;height:26px;display:flex;align-items:center;justify-content:center;border-radius:6px;opacity:0.55;flex-shrink:0;margin-top:2px">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
            </button>
          </div>
          <div class="l">${esc(tStage(nm))}</div>
          <button class="btn sm primary" data-act="fz-use" data-stage="${esc(nm)}" data-spid="${esc(sp.id)}"
            style="margin-top:10px;width:100%" ${count < 1 ? 'disabled' : ''}>Use</button>
        </div>`;
      }
      if (spCards) cards += `<div style="grid-column:1/-1;margin-top:4px">
        <div class="small" style="font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--accent);padding:2px 0 6px">${esc(sp.name)}</div>
        <div class="stats-grid" style="margin:0">${spCards}</div>
      </div>`;
    }

  } else {
    for (const nm of stagesWithStock) {
      const i = names.indexOf(nm);
      const color = stageColor(i >= 0 ? i : 0);
      const count = frozen.get(nm) || 0;
      const spId  = allSpecies[0]?.id || '';
      cards += `<div class="stat-stage" data-s="${i >= 0 ? i : 0}" style="cursor:default">
        <span class="stage-edge" style="background:${color}"></span>
        <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:2px">
          <div class="n" style="font-size:38px">${count}</div>
          <button class="btn" data-act="fz-edit" data-stage="${esc(nm)}" data-spid="${esc(spId)}" data-count="${count}"
            style="padding:4px;width:26px;height:26px;display:flex;align-items:center;justify-content:center;border-radius:6px;opacity:0.55;flex-shrink:0;margin-top:2px">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
          </button>
        </div>
        <div class="l">${esc(tStage(nm))} · ${t('fz_in_freezer')}</div>
        <button class="btn sm primary" data-act="fz-use" data-stage="${esc(nm)}" data-spid="${esc(spId)}"
          style="margin-top:10px;width:100%" ${count < 1 ? 'disabled' : ''}>Use</button>
      </div>`;
    }
  }

  el.innerHTML = `
    <div class="spread">
      <h2 class="section-title" style="margin:4px 0 0">${t('freezer_title')}</h2>
      <div style="display:flex;gap:8px">
        <button class="btn sm" data-act="fz-intake">+ Log existing</button>
        <button class="btn sm primary" data-act="fz-add">+ From tray</button>
      </div>
    </div>
    <div class="stats-grid" style="margin-top:12px">
      <div class="stat-hero">
        <div class="n">${total}</div>
        <div class="l">${t('fz_total_label')}</div>
      </div>
      ${cards}
    </div>
    <div class="chick-tile" style="margin-top:14px;padding:16px 20px;background:var(--surface2);border-radius:12px;border:1px solid rgba(255,200,0,0.25);display:flex;align-items:center;justify-content:space-between;gap:12px">
      <div>
        <div style="font-size:28px;font-weight:700;line-height:1;color:#f5c400">${chicksInFreezer()}</div>
        <div class="small muted" style="margin-top:2px">${t('fz_chicks_label')}</div>
      </div>
      <div style="display:flex;gap:8px">
        <button class="btn sm" data-act="fz-chick-use" ${chicksInFreezer() < 1 ? 'disabled' : ''}>Use</button>
        <button class="btn sm primary" data-act="fz-chick-intake">+ Add</button>
      </div>
    </div>
    <p class="small muted" style="margin-top:14px;text-align:center">
      Tap <b>Use</b> to record feeding from the freezer.<br>
      To freeze from a specific tray, use Remove → Frozen inside that tray.
    </p>`;
}

/* ---------- Quick removal wizard (multi-step) ---------- */
function quickTrayRemoval(trayId, preselectedStage) {
  const tray = byId('trays', trayId);
  if (!tray) return;
  const today = new Date();
  const sp = speciesOf(tray);
  const lastStageName = sp?.stages?.length
    ? [...sp.stages].sort((a, b) => b.startDay - a.startDay)[0].name : null;

  // Build stage → available count map
  const cohorts = live('cohorts').filter(c => c.trayId === trayId && cohortNet(c, today) > 0);
  const stageMap = new Map();
  for (const c of cohorts) {
    const { name } = stageIndexAt(c, today);
    if (name === lastStageName) continue;
    stageMap.set(name, (stageMap.get(name) || 0) + cohortNet(c, today));
  }
  const adultRemCount = trayAdultCount(tray, sp);
  if (adultRemCount > 0 && lastStageName) stageMap.set(lastStageName, adultRemCount);
  if (!stageMap.size) return toast(t('no_live_animals'), true);

  let selectedStage = null;
  let selectedCount = 0;
  const isAdult = () => selectedStage === lastStageName;

  // If a stage was pre-selected (from tray detail), skip step 1
  if (preselectedStage && stageMap.has(preselectedStage)) {
    selectedStage = preselectedStage;
    step2();
    return;
  }

  // ── Step 1: stage ──
  function step1() {
    const stageBtns = [...stageMap.entries()].map(([nm, cnt]) =>
      `<button class="btn block" style="margin-bottom:10px;display:flex;justify-content:space-between;align-items:center"
        data-wiz-stage="${esc(nm)}">
        <span style="font-weight:600">${esc(tStage(nm))}</span>
        <span class="muted" style="font-size:13px">${cnt} available</span>
      </button>`
    ).join('');
    openModal(`Remove from ${esc(tray.name)}`, `
      <p class="small muted" style="margin-bottom:12px">Step 1 of 3 · Which stage?</p>
      ${stageBtns}
    `, root => {
      $$('[data-wiz-stage]', root).forEach(b => b.onclick = () => {
        selectedStage = b.dataset.wizStage;
        step2();
      });
    });
  }

  // ── Step 2: count ──
  function step2() {
    const avail = stageMap.get(selectedStage) || 0;
    openModal(`Remove ${esc(tStage(selectedStage))} · ${esc(tray.name)}`, `
      <p class="small muted" style="margin-bottom:12px">Step 2 of 3 · How many? (${avail} available)</p>
      <label class="field" style="margin-bottom:18px">
        <span>Count</span>
        <input id="wiz-count" type="number" inputmode="numeric" pattern="[0-9]*" min="1" max="${avail}" placeholder="e.g. 2" />
      </label>
      <div style="display:flex;gap:10px">
        <button class="btn" id="wiz-back2" style="flex:0 0 80px">← Back</button>
        <button class="btn primary" style="flex:1" id="wiz-next2">Next →</button>
      </div>
    `, root => {
      $('#wiz-back2', root).onclick = step1;
      const countEl = $('#wiz-count', root);
      setTimeout(() => countEl?.focus(), 80);
      const go = () => {
        const n = parseInt(countEl.value, 10);
        if (!n || n < 1) return toast(t('enter_count'), true);
        if (n > avail) return toast(`Only ${avail} available`, true);
        selectedCount = n;
        step3();
      };
      countEl.onkeydown = e => { if (e.key === 'Enter') go(); };
      $('#wiz-next2', root).onclick = go;
    });
  }

  // ── Step 3: reason ──
  function step3() {
    openModal(`${selectedCount} × ${esc(tStage(selectedStage))} · ${esc(tray.name)}`, `
      <p class="small muted" style="margin-bottom:12px">Step 3 of 3 · Why are they being removed?</p>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:14px">
        <button class="btn" style="padding:14px 8px;font-weight:600" data-wiz-reason="Feeding">Feeding</button>
        <button class="btn" style="padding:14px 8px;font-weight:600" data-wiz-reason="Frozen">${t('frozen_label')}</button>
        <button class="btn" style="padding:14px 8px;font-weight:600" data-wiz-reason="Dead">Dead</button>
        <button class="btn" style="padding:14px 8px;font-weight:600" data-wiz-reason="NewTray">New Tray</button>
      </div>
      <button class="btn" style="width:100%" id="wiz-back3">← Back</button>
    `, root => {
      $('#wiz-back3', root).onclick = step2;
      $$('[data-wiz-reason]', root).forEach(b => b.onclick = () => {
        const r = b.dataset.wizReason;
        if (r === 'Feeding') step4Feeding();
        else if (r === 'Frozen') doRemove('Frozen');
        else if (r === 'Dead') step4Dead();
        else if (r === 'NewTray') step4NewTray();
      });
    });
  }

  // ── Step 4a: Feeding → sex ──
  function step4Feeding() {
    openModal(`Feeding · ${selectedCount} ${esc(tStage(selectedStage))}`, `
      <p class="small muted" style="margin-bottom:12px">Which sex?</p>
      <div style="display:flex;flex-direction:column;gap:10px;margin-bottom:14px">
        <button class="btn block" data-wiz-sex="Male">♂ Male</button>
        <button class="btn block" data-wiz-sex="Female">♀ Female</button>
        <button class="btn block" data-wiz-sex="Both">Both / Mixed</button>
      </div>
      <button class="btn" style="width:100%" id="wiz-back4f">← Back</button>
    `, root => {
      $('#wiz-back4f', root).onclick = step3;
      $$('[data-wiz-sex]', root).forEach(b => b.onclick = () => doRemove('Feeding', undefined, b.dataset.wizSex));
    });
  }

  // ── Step 4b: Dead → cause ──
  function step4Dead() {
    const causeBtns = WIZ_DEATH_CAUSES.map((c, i) =>
      `<button class="reason-btn cause-btn${i === 0 ? ' active' : ''}" data-cause="${esc(c)}">${esc(c)}</button>`
    ).join('');
    openModal(`Cause of Death · ${esc(tray.name)}`, `
      <p class="small muted" style="margin-bottom:12px">What caused the death?</p>
      <div class="reason-btns" style="margin-bottom:18px">${causeBtns}</div>
      <div style="display:flex;gap:10px">
        <button class="btn" style="flex:0 0 80px" id="wiz-back4d">← Back</button>
        <button class="btn danger" style="flex:1" id="wiz-confirm-dead">Confirm Dead</button>
      </div>
    `, root => {
      wireCauseBtns(root);
      $('#wiz-back4d', root).onclick = step3;
      $('#wiz-confirm-dead', root).onclick = () => {
        const cause = $('.cause-btn.active', root)?.dataset.cause || 'Unknown';
        doRemove('Dead', cause);
      };
    });
  }

  // ── Step 4c: New Tray → destination ──
  function step4NewTray() {
    openModal(`New Tray · Where are they going?`, `
      <p class="small muted" style="margin-bottom:12px">Enter the destination tray</p>
      <div class="field-row" style="margin-bottom:18px">
        <label class="field" style="flex:1"><span>Shelf letter</span>
          <input id="wiz-shelf" type="text" placeholder="e.g. A" maxlength="4" style="text-transform:uppercase" /></label>
        <label class="field" style="flex:1"><span>Tray number</span>
          <input id="wiz-tray-num" type="text" inputmode="numeric" placeholder="e.g. 5" /></label>
      </div>
      <div style="display:flex;gap:10px">
        <button class="btn" style="flex:0 0 80px" id="wiz-back4t">← Back</button>
        <button class="btn primary" style="flex:1" id="wiz-confirm-newtray">Confirm Move</button>
      </div>
    `, root => {
      $('#wiz-back4t', root).onclick = step3;
      const shelfEl = $('#wiz-shelf', root);
      shelfEl.oninput = e => { e.target.value = e.target.value.toUpperCase(); };
      setTimeout(() => shelfEl?.focus(), 80);
      $('#wiz-confirm-newtray', root).onclick = () => {
        const shelf = shelfEl.value.trim().toUpperCase();
        const num = $('#wiz-tray-num', root).value.trim();
        if (!shelf || !num) return toast('Enter shelf letter and tray number', true);
        doRemove('Transfer', undefined, undefined, `${shelf}-${num}`);
      };
    });
  }

  // ── Commit removal ──
  function doRemove(reason, cause, sex, destTray) {
    const matchCohorts = live('cohorts')
      .filter(c => c.trayId === trayId && cohortNet(c, today) > 0 && stageIndexAt(c, today).name === selectedStage)
      .sort((a, b) => parseYMD(a.birthDate) - parseYMD(b.birthDate));

    const sexMales   = isAdult() && sex === 'Male'   ? selectedCount : isAdult() && sex === 'Female' ? 0 : null;
    const sexFemales = isAdult() && sex === 'Female' ? selectedCount : isAdult() && sex === 'Male'   ? 0 : null;

    let left = selectedCount;
    for (const c of matchCohorts) {
      if (left <= 0) break;
      const take = Math.min(left, cohortNet(c, today));
      const r = rec('removals', {
        cohortId: c.id, trayId, speciesId: tray.speciesId || '',
        date: todayISO(), stage: selectedStage,
        count: take,
        males:   isAdult() && sexMales   != null ? sexMales   : undefined,
        females: isAdult() && sexFemales != null ? sexFemales : undefined,
        reason, cause: reason === 'Dead' ? (cause || 'Unknown') : undefined,
        notes: destTray ? `Moved to ${destTray}` : undefined
      });
      upsertLocal('removals', r);
      touch('removals', r);
      left -= take;
    }

    // No-cohort adult tray: create a removal record for the uncohorted portion
    if (left > 0 && isAdult()) {
      const noCoR = rec('removals', {
        cohortId: '', trayId, speciesId: tray.speciesId || '',
        date: todayISO(), stage: selectedStage, count: left,
        males:   sexMales   != null ? sexMales   : undefined,
        females: sexFemales != null ? sexFemales : undefined,
        reason, cause: reason === 'Dead' ? (cause || 'Unknown') : undefined,
        notes: destTray ? `Moved to ${destTray}` : undefined
      });
      upsertLocal('removals', noCoR);
      touch('removals', noCoR);
      left = 0;
    }

    if (isAdult() && (tray.adultMales != null || tray.adultFemales != null)) {
      if (sex && sex !== 'Both') {
        if (sex === 'Male')   tray.adultMales   = Math.max(0, (Number(tray.adultMales)   || 0) - selectedCount);
        if (sex === 'Female') tray.adultFemales = Math.max(0, (Number(tray.adultFemales) || 0) - selectedCount);
      } else {
        // Sex not specified (Frozen, Dead, Other): deduct proportionally from current ratio
        const tot = (tray.adultMales || 0) + (tray.adultFemales || 0);
        if (tot > 0) {
          const remF = Math.round(selectedCount * (tray.adultFemales || 0) / tot);
          tray.adultMales   = Math.max(0, (tray.adultMales   || 0) - (selectedCount - remF));
          tray.adultFemales = Math.max(0, (tray.adultFemales || 0) - remF);
        }
      }
      touch('trays', tray);
    }

    closeModal();
    render();
    const label = destTray ? `New Tray → ${destTray}` : reason;
    const causeNote = reason === 'Dead' && cause ? ` · ${cause}` : '';
    const sexNote = sex && sex !== 'Both' ? ` ${sex}` : '';
    toast(`${selectedCount}${sexNote} ${tStage(selectedStage)} removed · ${label}${causeNote}`);
  }

  step1();
}

/* ---------- Trays ---------- */
function renderTrays() {
  const el = $('#tab-trays');
  const shelves = live('shelves').sort((a,b) => (a.sortOrder||0)-(b.sortOrder||0));
  const names = orderedStageNames();

  // Harvest search card (collapsed by default, expands on tap)
  const stageOpts   = names.map(nm => `<option value="${esc(nm)}">${esc(tStage(nm))}</option>`).join('');
  const speciesOpts = live('species').map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join('');
  let html = `
    <div class="harvest-card card" id="harvest-card">
      <button class="harvest-toggle" id="harvest-toggle" aria-expanded="false">
        <span class="harvest-icon">🔍</span>
        <span class="harvest-label">${t('find_harvest')}</span>
        <span class="harvest-toggle-arrow">›</span>
      </button>
      <div class="harvest-body" id="harvest-body" style="display:none;margin-top:12px">
        <input id="tray-search" type="search" placeholder="Search tray by name (e.g. D-30)…"
          style="width:100%;margin-bottom:10px;padding:8px 10px;background:var(--surface-2,#242424);border:1px solid var(--border);border-radius:8px;color:var(--text);font-size:13px;outline:none" />
        <div id="tray-search-results"></div>
        <hr class="hr" style="margin:10px 0" />
        <div class="harvest-row">
          <select id="harvest-species">
            <option value="all">${t('all_species_opt')}</option>
            ${speciesOpts}
          </select>
          <select id="harvest-stage">
            <option value="">${t('stage_opt')}</option>
            ${stageOpts}
          </select>
          <input id="harvest-count" type="number" inputmode="numeric" pattern="[0-9]*" min="1" placeholder="${t('how_many_q')}" />
        </div>
        <div id="harvest-results"></div>
      </div>
    </div>`;

  if (!shelves.length) {
    html += emptyState('🗄️', t('es_no_shelves'), t('es_no_shelves_sub'));
    el.innerHTML = html;
    const spEl2    = $('#harvest-species', el);
    const stageEl2 = $('#harvest-stage', el);
    const countEl2 = $('#harvest-count', el);
    if (spEl2)    spEl2.onchange    = refreshHarvestResults;
    if (stageEl2) stageEl2.onchange = refreshHarvestResults;
    if (countEl2) countEl2.oninput  = refreshHarvestResults;
    return;
  }

  // Validate selectedShelfId still exists
  if (selectedShelfId && !byId('shelves', selectedShelfId)) selectedShelfId = null;

  if (!selectedShelfId) {
    // ── SHELF OVERVIEW ──
    html += `<h2 class="section-title" style="margin:14px 0 10px">${t('shelves_title')}</h2>
      <div class="shelf-grid">`;
    for (const shelf of shelves) {
      const trays = live('trays').filter(t => t.shelfId === shelf.id);
      let totalAlive = 0;
      for (const t of trays) {
        // Offspring cohorts
        const cohorts = live('cohorts').filter(c => c.trayId === t.id);
        for (const c of cohorts) { const net = cohortNet(c); if (net > 0) totalAlive += net; }
        // Breeder adults (tracked at tray level, separate from cohorts)
        if (t.adultMales != null || t.adultFemales != null) {
          totalAlive += (Number(t.adultMales) || 0) + (Number(t.adultFemales) || 0);
        }
      }
      html += `<button class="shelf-card${totalAlive === 0 ? ' shelf-empty' : ''}" data-act="select-shelf" data-id="${shelf.id}">
        <div class="sc-name">${esc(shelf.name)}</div>
        <div class="sc-meta">${trays.length} tray${trays.length !== 1 ? 's' : ''}</div>
        <div class="sc-alive">${totalAlive} alive</div>
      </button>`;
    }
    html += `</div>`;
  } else {
    // ── TRAY VIEW ──
    const shelf = byId('shelves', selectedShelfId);
    const trays = live('trays').filter(t => t.shelfId === selectedShelfId)
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

    html += `
    <div class="shelf-nav">
      <button class="back-btn" data-act="back-shelves">← Shelves</button>
      <span class="shelf-nav-name">${esc(shelf.name)}</span>
      <div class="shelf-nav-actions">
        <button class="icon-btn" data-act="edit-shelf" data-id="${selectedShelfId}" title="Rename">✎</button>
        <button class="icon-btn" data-act="del-shelf" data-id="${selectedShelfId}" title="Delete">🗑</button>
      </div>
    </div>
    <div class="tray-grid">`;

    if (!trays.length) {
      html += `<p class="muted small" style="grid-column:1/-1">No trays yet. Tap + to add trays to this shelf.</p>`;
    }

    for (const tray of trays) {
      const sp = speciesOf(tray);
      const cohorts = live('cohorts').filter(c => c.trayId === tray.id);
      const lastStageName = sp?.stages?.length
        ? [...sp.stages].sort((a, b) => (b.startDay||0) - (a.startDay||0))[0]?.name : null;
      let total = 0;
      const stageCounts = new Map();
      for (const c of cohorts) {
        const net = cohortNet(c);
        if (net <= 0) continue;
        const { name } = stageIndexAt(c);
        if (name === lastStageName) continue; // adult stage handled below via sex tally
        total += net;
        stageCounts.set(name, (stageCounts.get(name)||0) + net);
      }
      // Adult count authoritative source: sex tally if set, else cohort fallback
      const adultTileCount = trayAdultCount(tray, sp);
      if (adultTileCount > 0 && lastStageName) {
        total += adultTileCount;
        stageCounts.set(lastStageName, adultTileCount);
      }
      let barSegs = '';
      names.forEach((nm,i) => {
        const v = stageCounts.get(nm) || 0;
        if (v > 0) barSegs += `<span style="flex:${v};background:${stageColor(i)}"></span>`;
      });
      const sex = trayAdultSex(tray.id, sp);
      const ratioDot = (() => {
        if (!sp) return '';
        const st  = sex ? ratioStatus(sex.males, sex.females, sp.ratio) : null;
        const m   = sex?.males   ?? 0;
        const f   = sex?.females ?? 0;
        const tgt = sp.ratio?.females ? `1♂ : ${sp.ratio.females}♀` : '';
        const msgNull  = 'No sex data yet — open tray to enter ♂/♀ counts';
        const msgOk    = `Sex ratio on target ✓  ♂${m} : ♀${f}`;
        const msgClose = `Sex ratio slightly off — ♂${m} : ♀${f}${tgt ? `  (target: ${tgt})` : ''}`;
        const msgOff   = m === 0 ? 'No males in tray — add at least 1 male'
                       : m  > 1 ? `Too many males (${m}) — ideal is 1 male`
                       : f === 0 ? 'No females in tray — add females'
                       : `Sex ratio incorrect — ♂${m} : ♀${f}${tgt ? `  (target: ${tgt})` : ''}`;
        const act = `data-act="show-ratio-info" style="cursor:pointer"`;
        if (st === null)    return `<span class="ratio-dot ok"    ${act} data-msg="${esc(msgNull)}"></span>`;
        if (st === 'ok')    return `<span class="ratio-dot ok"    ${act} data-msg="${esc(msgOk)}"></span>`;
        if (st === 'close') return `<span class="ratio-dot close" ${act} data-msg="${esc(msgClose)}"></span>`;
        return                     `<span class="ratio-dot off"   ${act} data-msg="${esc(msgOff)}"></span>`;
      })();
      const gravid    = tray.gravidFemales    || 0;
      const lactating = tray.lactatingFemales || 0;
      const reproRow  = (gravid || lactating) ? `
        <div class="tray-repro-row">
          ${gravid    ? `<span class="repro-badge gravid"    title="Gravid females">${gravid}</span>`    : ''}
          ${lactating ? `<span class="repro-badge lactating" title="Lactating females">${lactating}</span>` : ''}
        </div>` : '';
      const sexBadge = sex
        ? `<span class="sex-badge" title="Adult sex breakdown">♂${sex.males} ♀${sex.females}</span>`
        : '';
      const birthBadge = (() => {
        if (!tray.gravidSince || !sp?.gestation || !tray.gravidFemales) return '';
        const d = new Date(tray.gravidSince);
        d.setDate(d.getDate() + sp.gestation);
        const dl = Math.round((d - new Date()) / 86400000);
        if (dl > 14) return '';
        if (dl > 0)  return `<span class="birth-tile-badge">🐣 in ${dl}d</span>`;
        return `<span class="birth-tile-badge birth-tile-due">🐣 due!</span>`;
      })();
      html += `<div class="tray" data-act="open-tray" data-id="${tray.id}">
        <div class="tray-top">
          <div class="tray-top-left">
            <span class="tray-name">${esc(tray.name)}</span>
            <span class="tray-species">${sp ? esc(sp.name) : '—'}</span>
          </div>
          <div class="tray-top-right">
            ${birthBadge}
            ${ratioDot}
            <span class="tray-chevron">›</span>
          </div>
        </div>
        <div class="tray-body-row">
          <div class="tray-total">${total} <small>alive</small></div>
          ${sexBadge}
          ${reproRow}
        </div>
        <div class="stagebar">${barSegs || '<span style="flex:1"></span>'}</div>
      </div>`;
    }
    html += `</div>`;
  }

  el.innerHTML = html;

  // Wire harvest card toggle
  const harvestToggle = $('#harvest-toggle', el);
  const harvestBody   = $('#harvest-body', el);
  if (harvestToggle && harvestBody) {
    harvestToggle.onclick = () => {
      const open = harvestBody.style.display !== 'none';
      harvestBody.style.display = open ? 'none' : '';
      harvestToggle.setAttribute('aria-expanded', String(!open));
      harvestToggle.querySelector('.harvest-toggle-arrow').style.transform = open ? '' : 'rotate(90deg)';
      if (!open) setTimeout(() => $('#tray-search', el)?.focus(), 80);
    };
  }

  // Wire tray quick-search
  const traySearchEl = $('#tray-search', el);
  if (traySearchEl) {
    traySearchEl.addEventListener('input', () => {
      const q = traySearchEl.value.trim().toLowerCase();
      const resultsEl = $('#tray-search-results', el);
      if (!resultsEl) return;
      if (!q) { resultsEl.innerHTML = ''; return; }
      const today = new Date();
      const matches = live('trays').filter(t => t.name.toLowerCase().includes(q)).slice(0, 8);
      if (!matches.length) { resultsEl.innerHTML = `<p class="small muted" style="margin:4px 0">No trays match "${esc(q)}"</p>`; return; }
      const btns = matches.map(t => {
        const alive = live('cohorts').filter(c=>c.trayId===t.id).reduce((s,c)=>s+cohortNet(c,today),0);
        return `<button class="harvest-btn" data-act="open-tray" data-id="${esc(t.id)}">
          <span class="hb-name">${esc(t.name)}</span>
          <span class="hb-count">${alive}</span>
        </button>`;
      }).join('');
      resultsEl.innerHTML = `<div class="harvest-btns tray-search-grid">${btns}</div>`;
    });
  }

  // Wire harvest search inputs
  const spEl    = $('#harvest-species', el);
  const stageEl = $('#harvest-stage', el);
  const countEl = $('#harvest-count', el);
  if (spEl)    spEl.onchange    = refreshHarvestResults;
  if (stageEl) stageEl.onchange = refreshHarvestResults;
  if (countEl) countEl.oninput  = refreshHarvestResults;
}

/* ---------- Calendar ---------- */
let calYear  = new Date().getFullYear();
let calMonth = new Date().getMonth();
let calSelected = todayISO();

function getCalEvents() {
  const map = {};
  // Normalize to yyyy-mm-dd so stored yyyymmdd dates match the grid's keys
  const add = (date, ev) => { const k=ymdToInput(normYMD(date)); (map[k]=map[k]||[]).push(ev); };
  for (const c of live('cohorts')) {
    const tray = byId('trays', c.trayId);
    const sexParts = [];
    if (c.males   != null && Number(c.males)   > 0) sexParts.push('♂' + c.males);
    if (c.females != null && Number(c.females) > 0) sexParts.push('♀' + c.females);
    const sexStr = sexParts.length ? ' · ' + sexParts.join(' ') : '';
    // Legacy: records without type — treat as intake if notes starts with 'Intake'
    const isBirth  = !c.type ? !String(c.notes||'').startsWith('Intake') : c.type === 'birth';
    if (isBirth) {
      add(c.birthDate, {
        type:  'birth',
        count: Number(c.initialCount) || 0,
        label: `${c.initialCount} pinkies born`,
        sub:   `${tray?.name || '—'}${sexStr}`,
        color: 'var(--ok)'
      });
    } else {
      // Intake — use birthDate (intake date) same as births use it
      const intakeDate = c.birthDate;
      const stageName = String(c.notes||'').replace('Intake · ','') || 'animal';
      add(intakeDate, {
        type:  'intake',
        count: Number(c.initialCount) || 0,
        label: `${c.initialCount} ${stageName.toLowerCase()}${c.initialCount !== 1 ? 's' : ''} added`,
        sub:   `${tray?.name || '—'}${sexStr}`,
        color: '#60a5fa'
      });
    }
  }
  for (const tray of live('trays')) {
    if (!tray.gravidSince || !tray.gravidFemales) continue;
    const sp = speciesOf(tray);
    if (!sp?.gestation) continue;
    const d = new Date(tray.gravidSince);
    d.setDate(d.getDate() + sp.gestation);
    add(toYMD(d), {
      type: 'predicted-birth',
      label: `${tray.gravidFemales} expected pinkies`,
      sub:   `${tray.name} · ${sp.name} · gestation ${sp.gestation}d`,
      color: '#a78bfa'
    });
  }

  for (const r of live('removals')) {
    const tray = byId('trays', r.trayId);
    const stageStr = r.stage ? r.stage.toLowerCase() + (r.count !== 1 ? 's' : '') : 'animal' + (r.count !== 1 ? 's' : '');
    const sexParts = [];
    if (r.males != null && r.males !== '' && Number(r.males) > 0) sexParts.push('♂' + r.males);
    if (r.females != null && r.females !== '' && Number(r.females) > 0) sexParts.push('♀' + r.females);
    const sexStr = sexParts.length ? ' · ' + sexParts.join(' ') : '';
    const trayName = tray?.name || r.trayId || '—';
    if (r.reason === 'Dead') {
      const namedCause = DEATH_CAUSES.includes(r.cause) ? r.cause : null;
      const causeStr = namedCause && namedCause !== 'Unknown' ? ` · ${namedCause}` : '';
      add(r.date, {
        type:  'death',
        count: Number(r.count) || 0,
        label: `${r.count} ${stageStr} died${causeStr}`,
        sub:   `${trayName}${sexStr}`,
        color: '#dc2626'
      });
    } else {
      add(r.date, {
        type:  'removal',
        count: Number(r.count) || 0,
        label: `${r.count} ${stageStr} ${r.reason === 'Transfer' ? 'transferred' : r.reason === 'Sold' ? 'sold' : 'removed'}${sexStr}`,
        sub:   `${trayName}`,
        color: '#f97316'
      });
    }
  }
  return map;
}

function renderCalendar() {
  const el = $('#tab-calendar');
  const y = calYear, m = calMonth;
  const evMap = getCalEvents();

  const firstDay    = new Date(y, m, 1);
  const daysInMonth = new Date(y, m + 1, 0).getDate();
  const monthLabel  = firstDay.toLocaleDateString(undefined, { month:'long', year:'numeric' });
  const startDow    = (firstDay.getDay() + 6) % 7; // Monday = 0

  const DOW = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
  const dowCells = DOW.map(d => `<div class="cal-dow">${d}</div>`).join('');

  let cells = '';
  for (let i = 0; i < startDow; i++) cells += `<div class="cal-cell empty"></div>`;
  for (let d = 1; d <= daysInMonth; d++) {
    const dateStr = `${y}-${String(m+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
    const evs = evMap[dateStr] || [];
    const isToday = dateStr === todayISO();
    const isSel   = dateStr === calSelected;

    const dotTypes = [...new Set(evs.map(e => e.type))];
    const DOT_COLOR = { birth: 'var(--ok)', 'predicted-birth': '#a78bfa', removal: '#f97316', intake: '#60a5fa', death: '#dc2626' };
    const dots = dotTypes.map(t =>
      `<span class="cal-dot" style="background:${DOT_COLOR[t]||'var(--accent)'}"></span>`
    ).join('');

    cells += `<div class="cal-cell ${isToday?'today':''} ${isSel?'selected':''} ${evs.length?'has-ev':''}"
      data-act="cal-select" data-date="${dateStr}">
      <span class="cal-num">${d}</span>
      <div class="cal-dots">${dots}</div>
    </div>`;
  }

  // Selected day detail
  const selEvs = evMap[calSelected] || [];
  const fmtSel = fmtDisplayDate(calSelected);
  const evItems = selEvs.length
    ? selEvs.map(e => `
        <div class="cal-ev-item">
          <span class="cal-ev-dot" style="background:${e.color}"></span>
          <div>
            <div class="cal-ev-label">${esc(e.label)}</div>
            <div class="cal-ev-sub">${esc(e.sub)}</div>
          </div>
        </div>`).join('')
    : `<p class="muted small" style="margin:0;padding:6px 0">${t('no_events_day')}</p>`;

  // Legend — selected day counts
  const selBirths    = selEvs.filter(e=>e.type==='birth').reduce((s,e)=>s+(e.count||0),0);
  const selIntakes   = selEvs.filter(e=>e.type==='intake').reduce((s,e)=>s+(e.count||0),0);
  const selDeaths    = selEvs.filter(e=>e.type==='death').reduce((s,e)=>s+(e.count||0),0);
  const selRemovals  = selEvs.filter(e=>e.type==='removal').reduce((s,e)=>s+(e.count||0),0);
  const selPredicted = selEvs.filter(e=>e.type==='predicted-birth').length;
  const legendParts  = [
    selBirths    > 0 ? `<span class="lg"><span class="sw" style="background:var(--ok)"></span>${t('births_label')} (${selBirths})</span>` : '',
    selIntakes   > 0 ? `<span class="lg"><span class="sw" style="background:#60a5fa"></span>${t('intake_label')} (${selIntakes})</span>` : '',
    selDeaths    > 0 ? `<span class="lg"><span class="sw" style="background:#dc2626"></span>${t('deaths_label')} (${selDeaths})</span>` : '',
    selRemovals  > 0 ? `<span class="lg"><span class="sw" style="background:#f97316"></span>${t('removed_label')} (${selRemovals})</span>` : '',
    selPredicted > 0 ? `<span class="lg"><span class="sw" style="background:#a78bfa"></span>${t('expected_birth')} (${selPredicted})</span>` : '',
  ].filter(Boolean).join('');

  el.innerHTML = `
    <div class="cal-nav">
      <button class="icon-btn" data-act="cal-prev">‹</button>
      <span class="cal-month">${monthLabel}</span>
      <button class="icon-btn" data-act="cal-next">›</button>
    </div>

    <div class="card cal-card">
      <div class="cal-dow-row">${dowCells}</div>
      <div class="cal-grid">${cells}</div>
    </div>

    ${legendParts ? `<div class="legend" style="margin-top:10px">${legendParts}</div>` : ''}

    <div class="cal-day-detail">
      <div class="cal-day-head">${fmtSel}</div>
      ${evItems}
    </div>`;
}

/* ---------- Maturity ---------- */
function renderMaturity() {
  const el = $('#tab-maturity');
  const list = live('species');
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  let html = `<div class="spread"><h2 class="section-title" style="margin:4px 0 0">${t('maturity_timeline')}</h2></div>
    <p class="small muted" style="margin-bottom:16px">${t('maturity_subtitle')}</p>`;

  if (!list.length) {
    el.innerHTML = html + emptyState('🧬', t('es_no_species'), t('es_no_species_sub'));
    return;
  }

  const STAGE_HEX_SOFT = ['rgba(251,113,133,.15)','rgba(250,204,21,.13)','rgba(148,163,184,.13)','rgba(226,201,126,.13)','rgba(251,146,60,.14)'];
  const STAGE_BORDER   = ['#fb7185','#facc15','#94a3b8','#e2c97e','#fb923c'];

  for (const sp of list) {
    const stages = [...(sp.stages || [])].sort((a, b) => a.startDay - b.startDay);
    if (!stages.length) continue;

    // Calculate durations and "born today" dates
    const lastIdx = stages.length - 1;
    const maxDay  = sp.lifespan || (stages[lastIdx].startDay + 60);
    const totalSpan = maxDay;

    // Timeline bar segments
    const segments = stages.map((st, i) => {
      const start = st.startDay;
      const end   = i < lastIdx ? stages[i + 1].startDay : maxDay;
      const dur   = end - start;
      const pct   = ((dur / totalSpan) * 100);
      const color = STAGE_HEX_SOFT[i % STAGE_HEX_SOFT.length];
      const border= STAGE_BORDER[i % STAGE_BORDER.length];
      const fullName = esc(tStage(st.name));
      // For very narrow segments show 1–2 chars; below ~5% show nothing (tooltip still works)
      const labelText = pct >= 14 ? fullName : pct >= 6 ? fullName.charAt(0) : '';
      return `<div class="mat-seg" style="width:${pct.toFixed(2)}%;background:${color};border-bottom:3px solid ${border}" title="${fullName}: day ${start}–${end-1}">
        ${labelText ? `<span class="mat-seg-label" style="color:${border}">${labelText}</span>` : ''}
      </div>`;
    }).join('');

    // Day ruler ticks (every ~7 days, snapped to stage boundaries)
    const tickSet = new Set([0]);
    stages.forEach(st => tickSet.add(st.startDay));
    if (sp.lifespan) tickSet.add(maxDay);
    const ticks = [...tickSet].sort((a, b) => a - b).map(d => {
      const pct = ((d / totalSpan) * 100).toFixed(2);
      return `<div class="mat-tick" style="left:${pct}%"><span>${d}d</span></div>`;
    }).join('');

    // Stage detail rows
    const rows = stages.map((st, i) => {
      const start = st.startDay;
      const end   = i < lastIdx ? stages[i + 1].startDay : null;
      const dur   = end !== null ? end - start : null;
      const color = STAGE_BORDER[i % STAGE_BORDER.length];

      // Born-today target date
      const targetDate = new Date(today);
      targetDate.setDate(targetDate.getDate() + start);
      const targetStr = start === 0 ? 'Birth day' : targetDate.toLocaleDateString('en-GB', { day:'numeric', month:'short', year:'numeric' });

      const durLabel  = dur !== null ? `${dur} day${dur !== 1 ? 's' : ''}` : 'ongoing';
      const rangeLabel= end !== null ? `d${start}–d${end - 1}` : `d${start}+`;

      return `<tr>
        <td><span class="mat-dot" style="background:${color}"></span>${esc(tStage(st.name))}</td>
        <td class="num">${rangeLabel}</td>
        <td class="num">${durLabel}</td>
        <td class="num mat-date">${targetStr}</td>
      </tr>`;
    }).join('');

    // Summary chips
    const gestation = sp.gestation ? `<span class="sp-meta-chip">Gestation: ${sp.gestation}d</span>` : '';
    const lifespan  = sp.lifespan  ? `<span class="sp-meta-chip">Lifespan: ${sp.lifespan}d</span>` : '';
    const ratio     = sp.ratio     ? `<span class="sp-meta-chip">Ratio: ♂${sp.ratio.males}:♀${sp.ratio.females}</span>` : '';

    html += `<div class="card mat-card">
      <div class="spread" style="margin-bottom:14px">
        <b style="font-size:15px">${esc(sp.name)}</b>
        <div style="display:flex;gap:6px;flex-wrap:wrap">${gestation}${lifespan}${ratio}</div>
      </div>

      <!-- Visual timeline bar -->
      <div class="mat-bar-wrap">
        <div class="mat-bar">${segments}</div>
        <div class="mat-ruler">${ticks}</div>
      </div>

      <!-- Detail table -->
      <table class="tbl mt" style="margin-top:18px">
        <thead><tr>
          <th>Stage</th>
          <th class="num">Age range</th>
          <th class="num">Duration</th>
          <th class="num">Born today → reaches stage</th>
        </tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
  }

  el.innerHTML = html;
}

/* ---------- Species ---------- */
function renderSpecies() {
  const el = $('#tab-species');
  const list = live('species');
  let html = `<div class="spread"><h2 class="section-title" style="margin:4px 0 0">${t('species_stage_timing')}</h2>
    <button class="btn sm primary" data-act="add-species">+ ${t('tab_species')}</button></div>
    <p class="small muted">${t('species_stage_subtitle')}</p>`;

  if (!list.length) html += emptyState('🧬',t('es_no_species'),t('es_no_species2_sub'));

  for (const sp of list) {
    const stages = [...(sp.stages||[])].sort((a,b)=>a.startDay-b.startDay);
    const rows = stages.map((st,i) => {
      const next = stages[i+1];
      const dur = next ? (next.startDay - st.startDay) : null;
      return `<tr><td><span style="display:inline-block;width:10px;height:10px;border-radius:3px;background:${stageColor(i)};margin-right:7px;vertical-align:middle"></span>${esc(tStage(st.name))}</td>
        <td class="num">${dur !== null ? `${dur} day${dur !== 1 ? 's' : ''}` : 'until end'}</td></tr>`;
    }).join('');
    html += `<div class="card">
      <div class="spread"><div><b>${esc(sp.name)}</b><div class="species-id-chip">ID: <code>${esc(sp.id)}</code></div></div>
        <div class="row-actions">
          <button class="btn sm" data-act="edit-species" data-id="${sp.id}">Edit</button>
          <button class="icon-btn" data-act="del-species" data-id="${sp.id}" title="Delete">🗑</button>
        </div>
      </div>
      <table class="tbl mt"><thead><tr><th>Stage</th><th class="num">Duration</th></tr></thead><tbody>${rows}</tbody></table>
      <div class="sp-meta-row">
        ${sp.gestation ? `<span class="sp-meta-chip">Gestation: ${sp.gestation}d</span>` : ''}
        ${sp.lifespan  ? `<span class="sp-meta-chip">Lifespan: ${sp.lifespan}d</span>` : ''}
        ${sp.ratio     ? `<span class="sp-meta-chip">Ratio: ♂${sp.ratio.males}:♀${sp.ratio.females}</span>` : ''}
      </div>
    </div>`;
  }
  el.innerHTML = html;
}

/* ---------- Settings ---------- */
function exportCSV(entity) {
  const rows = live(entity);
  if (!rows.length) return toast(`No ${entity} to export`, true);
  const keys = [...new Set(rows.flatMap(r => Object.keys(r)))].filter(k => k !== 'deleted');
  const escape = v => (v == null ? '' : String(v).includes(',') || String(v).includes('"') ? `"${String(v).replace(/"/g,'""')}"` : String(v));
  const csv = [keys.join(','), ...rows.map(r => keys.map(k => escape(r[k])).join(','))].join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = `${entity}-${todayISO()}.csv`;
  a.click(); URL.revokeObjectURL(a.href);
}

function renderRecentlyDeleted() {
  const cutoff = Date.now() - 30 * 86400000;
  const deleted = [];
  for (const e of ENTITIES) {
    for (const r of state[e]) {
      if (r.deleted && (r.updatedAt || 0) >= cutoff) deleted.push({ entity: e, record: r });
    }
  }
  if (!deleted.length) return toast('No recently deleted records (within 30 days)', true);
  const rows = deleted.sort((a,b) => (b.record.updatedAt||0) - (a.record.updatedAt||0)).slice(0,20).map(({entity, record}) => {
    const label = record.name || record.id;
    const ts = record.updatedAt ? new Date(record.updatedAt).toLocaleDateString() : '—';
    return `<div class="deleted-row">
      <div><span class="deleted-entity">${entity}</span> <span class="deleted-label">${esc(label)}</span></div>
      <div style="display:flex;gap:8px;align-items:center">
        <span class="small muted">${ts}</span>
        <button class="btn sm" data-act="restore-record" data-entity="${esc(entity)}" data-id="${esc(record.id)}">Restore</button>
      </div>
    </div>`;
  }).join('');
  openModal(t('recently_deleted'), `
    <p class="small muted" style="margin-bottom:12px">Records deleted within the last 30 days. Restoring re-adds them to the live app.</p>
    <div class="deleted-list">${rows}</div>
  `);
}

function requestNotificationPermission() {
  if (!('Notification' in window)) return toast('Notifications not supported in this browser', true);
  Notification.requestPermission().then(p => {
    state.meta.notificationsGranted = p === 'granted';
    saveState();
    if (p === 'granted') toast(t('notif_enabled'));
    else if (p === 'denied') toast(t('notif_blocked'), true);
    else toast(t('notif_dismissed'));
    renderSettings();
  });
}

/* ── In-app notification bell ─────────────────────────────────────────────── */

function ratIcon(color) {
  return `<svg width="22" height="22" viewBox="0 0 32 32" fill="${color}" xmlns="http://www.w3.org/2000/svg">
    <!-- ears -->
    <ellipse cx="10" cy="7" rx="4.5" ry="5.5"/>
    <ellipse cx="22" cy="7" rx="4.5" ry="5.5"/>
    <!-- inner ears -->
    <ellipse cx="10" cy="7" rx="2.5" ry="3.5" fill="rgba(0,0,0,0.18)"/>
    <ellipse cx="22" cy="7" rx="2.5" ry="3.5" fill="rgba(0,0,0,0.18)"/>
    <!-- head -->
    <ellipse cx="16" cy="16" rx="9" ry="8"/>
    <!-- snout -->
    <ellipse cx="16" cy="21" rx="4" ry="3"/>
    <!-- eyes -->
    <circle cx="12" cy="14" r="1.5" fill="rgba(0,0,0,0.55)"/>
    <circle cx="20" cy="14" r="1.5" fill="rgba(0,0,0,0.55)"/>
    <!-- nose -->
    <circle cx="16" cy="22" r="1.2" fill="rgba(0,0,0,0.4)"/>
  </svg>`;
}

function getAppNotifications() {
  const notifs = [];
  const today = new Date(); today.setHours(0,0,0,0);
  const todayYMD = toYMD(today);

  // Births — gravid females due today only
  for (const tray of live('trays')) {
    if (!tray.gravidFemales || !tray.gravidSince) continue;
    const sp = speciesOf(tray);
    if (!sp?.gestation) continue;
    const dueDate  = addDays(parseYMD(tray.gravidSince), sp.gestation);
    const daysLeft = Math.floor((dueDate - today) / 86400000);
    if (daysLeft !== 0) continue; // today only
    notifs.push({
      id: 'birth-' + tray.id,
      type: 'warn', icon: '🐣',
      title: `${tray.name} — birth due today`,
      body:  `${tray.gravidFemales} gravid ♀ · expected ${fmtDate(dueDate)}`,
      action: 'open-tray-from-rec', actionLabel: 'View tray', trayId: tray.id
    });
  }

  // Births — litters recorded today only
  const birthsByTray = new Map();
  for (const c of live('cohorts')) {
    const cYMD = normYMD(c.birthDate);
    if (!cYMD || cYMD !== todayYMD) continue;
    const tray = byId('trays', c.trayId);
    const name = tray?.name || (c.trayId ? c.trayId : 'Unknown tray');
    const prev = birthsByTray.get(name) || { count: 0, litters: 0 };
    birthsByTray.set(name, { count: prev.count + (Number(c.initialCount) || 0), litters: prev.litters + 1 });
  }
  for (const [trayName, { count, litters }] of birthsByTray) {
    notifs.push({
      id: 'birth-today-' + trayName,
      type: 'info', icon: '🐣',
      title: `${trayName} — litter${litters !== 1 ? 's' : ''} born today`,
      body:  `${count} pinkies · ${litters} litter${litters !== 1 ? 's' : ''}`
    });
  }

  // Deaths — removals with reason='Dead' recorded today
  const deathsByTray = new Map();
  for (const r of live('removals')) {
    if (r.reason !== 'Dead') continue;
    if (normYMD(r.date) !== todayYMD) continue;
    const cnt = Number(r.count) || 0;
    if (!cnt) continue;
    const tray = byId('trays', r.trayId);
    const name = tray?.name || r.trayId;
    const prev = deathsByTray.get(name) || { count: 0, cause: r.cause };
    deathsByTray.set(name, { count: prev.count + cnt, cause: prev.cause || r.cause });
  }
  for (const [trayName, { count, cause }] of deathsByTray) {
    const causeStr = cause && cause !== 'Unknown' ? ` · ${cause}` : '';
    notifs.push({
      id: 'death-' + trayName,
      type: 'error', icon: '💀',
      title: `${trayName} — ${count} died today`,
      body:  `Reason: Dead${causeStr}`
    });
  }

  // Removals — non-death removals recorded today, grouped by reason
  const remReasonIcon = { Frozen: '❄️', Feeding: '🐍', Sold: '💰', Used: '📤', Escaped: '🚪' };
  const removalsByReason = new Map();
  for (const r of live('removals')) {
    if (r.reason === 'Dead') continue;
    if (normYMD(r.date) !== todayYMD) continue;
    const cnt = Number(r.count) || 0;
    if (!cnt) continue;
    const reason = r.reason || 'Removed';
    const prev = removalsByReason.get(reason) || 0;
    removalsByReason.set(reason, prev + cnt);
  }
  for (const [reason, count] of removalsByReason) {
    notifs.push({
      id: 'removal-today-' + reason,
      type: 'warn', icon: remReasonIcon[reason] || '📦',
      title: `${count} removed today`,
      body:  `Reason: ${reason}`
    });
  }

  return notifs;
}

function getDismissedRecIds() {
  try {
    const raw = localStorage.getItem('rbm.dismissed-recs');
    if (!raw) return new Set();
    const { date, ids } = JSON.parse(raw);
    if (date !== toYMD(new Date())) return new Set();
    return new Set(ids);
  } catch { return new Set(); }
}

function dismissRec(id) {
  try {
    const today = toYMD(new Date());
    const raw = localStorage.getItem('rbm.dismissed-recs');
    let ids = [];
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed.date === today) ids = parsed.ids || [];
    }
    if (!ids.includes(id)) ids.push(id);
    localStorage.setItem('rbm.dismissed-recs', JSON.stringify({ date: today, ids }));
  } catch {}
}

function getDismissedNotifIds() {
  try {
    const raw = localStorage.getItem('rbm.dismissed-notifs');
    if (!raw) return new Set();
    const { date, ids } = JSON.parse(raw);
    if (date !== toYMD(new Date())) return new Set(); // resets each day
    return new Set(ids);
  } catch { return new Set(); }
}

function dismissNotif(id) {
  try {
    const today = toYMD(new Date());
    const raw = localStorage.getItem('rbm.dismissed-notifs');
    let ids = [];
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed.date === today) ids = parsed.ids || [];
    }
    if (!ids.includes(id)) ids.push(id);
    localStorage.setItem('rbm.dismissed-notifs', JSON.stringify({ date: today, ids }));
  } catch {}
  renderNotificationBell();
}

function dismissNotifItem(item, id) {
  item.classList.remove('swiping');
  item.style.transform = '';
  item.style.opacity = '';
  item.classList.add('dismissed');
  dismissNotif(id);
  setTimeout(() => {
    item.remove();
    const list = $('#notif-list');
    if (list && !list.querySelector('.notif-item')) {
      list.innerHTML = `<div class="notif-empty">
        <span style="font-size:28px">✓</span>
        <span>All clear — no alerts</span>
      </div>`;
    }
  }, 280);
}

function renderNotificationBell() {
  const badge = $('#notif-badge');
  if (!badge) return;
  const dismissed = getDismissedNotifIds();
  const count = getAppNotifications().filter(n => !dismissed.has(n.id)).length;
  badge.textContent = count > 9 ? '9+' : String(count);
  badge.hidden = count === 0;
  const bell = $('#notif-bell');
  if (bell) bell.classList.toggle('has-notifs', count > 0);
}

function openNotifPanel() {
  const panel    = $('#notif-panel');
  const backdrop = $('#notif-backdrop');
  const list     = $('#notif-list');
  if (!panel || !list) return;

  const dismissed = getDismissedNotifIds();
  const notifs = getAppNotifications().filter(n => !dismissed.has(n.id));

  if (!notifs.length) {
    list.innerHTML = `<div class="notif-empty">
      <span style="font-size:28px">✓</span>
      <span>All clear — no alerts</span>
    </div>`;
  } else {
    list.innerHTML = notifs.map(n => `
      <div class="notif-item notif-type-${n.type}" data-notif-id="${esc(n.id)}">
        <span class="notif-icon">${n.iconSvg || n.icon || ''}</span>
        <div class="notif-content">
          <div class="notif-title">${esc(n.title)}</div>
          <div class="notif-desc">${esc(n.body)}</div>
        </div>
        ${n.action ? `<button class="btn sm notif-act" data-act="${esc(n.action)}"${n.trayId ? ` data-id="${esc(n.trayId)}"` : ''}>
          ${esc(n.actionLabel)}
        </button>` : ''}
        <button class="notif-dismiss" aria-label="Dismiss">✕</button>
      </div>`).join('');

    list.querySelectorAll('.notif-act').forEach(btn => {
      btn.addEventListener('click', closeNotifPanel);
    });

    list.querySelectorAll('.notif-item').forEach(item => {
      const id = item.dataset.notifId;

      item.querySelector('.notif-dismiss').addEventListener('click', () => {
        dismissNotifItem(item, id);
      });

      let startX = 0, startY = 0, dragging = false;

      item.addEventListener('touchstart', e => {
        startX = e.touches[0].clientX;
        startY = e.touches[0].clientY;
        dragging = false;
        item.classList.add('swiping');
      }, { passive: true });

      item.addEventListener('touchmove', e => {
        const dx = e.touches[0].clientX - startX;
        const dy = e.touches[0].clientY - startY;
        if (!dragging && Math.abs(dy) > Math.abs(dx)) {
          item.classList.remove('swiping');
          return; // vertical scroll, ignore
        }
        dragging = true;
        item.style.transform = `translateX(${dx}px)`;
        item.style.opacity = String(Math.max(0, 1 - Math.abs(dx) / 150));
      }, { passive: true });

      item.addEventListener('touchend', () => {
        item.classList.remove('swiping');
        const tx = new DOMMatrix(getComputedStyle(item).transform).m41;
        if (Math.abs(tx) > 80) {
          dismissNotifItem(item, id);
        } else {
          item.style.transform = '';
          item.style.opacity = '';
        }
      });
    });
  }

  panel.hidden    = false;
  if (backdrop) backdrop.hidden = false;
}

function closeNotifPanel() {
  const panel    = $('#notif-panel');
  const backdrop = $('#notif-backdrop');
  if (panel)    panel.hidden    = true;
  if (backdrop) backdrop.hidden = true;
}

function checkDueNotifications() {
  if (!state.meta.notificationsGranted || Notification.permission !== 'granted') return;
  const today = new Date();
  for (const tray of live('trays')) {
    if (!tray.gravidSince || !tray.gravidFemales) continue;
    const sp = speciesOf(tray);
    const gestation = sp?.gestation || 21;
    const dueDate = addDays(parseYMD(tray.gravidSince), gestation);
    const daysUntil = Math.floor((dueDate - today) / 86400000);
    const key = 'notif-birth-' + tray.id + '-' + tray.gravidSince;
    if (daysUntil <= 1 && daysUntil >= -3 && !sessionStorage.getItem(key)) {
      sessionStorage.setItem(key, '1');
      new Notification(`RAT-TRACK: Birth due in ${tray.name}`, {
        body: `${tray.gravidFemales} gravid ♀ — expected birth ${fmtDate(dueDate)}`,
        icon: 'icons/icon.png'
      });
    }
  }
}

function renderSettings() {
  const el = $('#tab-settings');
  const url  = state.meta.scriptUrl || '';
  const last = state.meta.lastSync ? fmtTimestamp(state.meta.lastSync) : 'never';
  const pc   = pendingCount();

  el.innerHTML = `
    <h2 class="section-title" style="margin:4px 0 10px">${t('google_sync')}</h2>
    <div class="card">
      <label class="field">
        <span>Apps Script Web App URL</span>
        <input id="script-url" type="url" placeholder="https://script.google.com/macros/s/…/exec" value="${esc(url)}" />
      </label>
      <p class="small muted" style="margin:0 0 10px">Once set, all changes sync automatically. Data also saves locally on this device and uploads when back online.</p>
      <label class="field" style="margin-bottom:10px">
        <span>API key <span class="muted" style="font-weight:400;font-size:11px">(optional — matches API_KEY in Apps Script Script Properties)</span></span>
        <input id="script-apikey" type="password" placeholder="leave blank if not set" value="${esc(_apiKey || state.meta.scriptApiKey || '')}" autocomplete="off" />
      </label>
      <div class="gap">
        <button class="btn primary" data-act="save-url">Save</button>
        ${url ? `<button class="btn" data-act="upload-changes">Upload changes</button>` : ''}
      </div>
      ${syncError ? `<p class="sync-error-msg">⚠ Last sync error: ${esc(syncError)}</p>` : ''}
      <hr class="hr" />
      <div class="small muted">
        <div class="spread"><span>${t('sync_status')}</span><span>${syncing?t('syncing'):syncError?t('sync_error'):pc>0?`${pc} ${t('sync')}`:url?t('up_to_date'):t('no_url_set')}</span></div>
        <div class="spread mt"><span>${t('last_sync')}</span><span>${last}</span></div>
        <div class="spread mt"><span>${t('network')}</span><span>${navigator.onLine?t('online'):t('offline')}</span></div>
      </div>
    </div>

    <h2 class="section-title">${t('backup_export')}</h2>
    <div class="card">
      <div class="gap" style="flex-wrap:wrap">
        <button class="btn" data-act="export">Export JSON</button>
        <button class="btn" data-act="import">Import JSON</button>
        <button class="btn" data-act="export-csv-removals">CSV: Removals</button>
        <button class="btn" data-act="export-csv-cohorts">CSV: Cohorts</button>
        <button class="btn" data-act="recently-deleted">Recently deleted</button>
      </div>
      <p class="small muted mt">JSON = full backup for re-import. CSV = spreadsheet-friendly export for reporting.</p>
    </div>

    <h2 class="section-title">${t('version_history')}</h2>
    <div class="card">
      <p class="small muted" style="margin:0 0 10px">One snapshot per day, updated continuously. Keeps the last ${HIST_MAX} days — restore any day instantly, no sync required.</p>
      <div id="version-history-list"></div>
    </div>

    <h2 class="section-title">${t('notif_section')}</h2>
    <div class="card">
      <p class="small muted" style="margin:0 0 10px">Get alerts when births are due or overdue. Requires browser permission.</p>
      <div class="gap">
        ${state.meta.notificationsGranted
          ? `<span class="small" style="color:var(--ok)">✓ Notifications enabled</span>
             <button class="btn sm" data-act="check-notifications">Check now</button>`
          : `<button class="btn primary" data-act="enable-notifications">Enable notifications</button>`
        }
      </div>
    </div>

    <h2 class="section-title">${t('pop_target')}</h2>
    <div class="card">
      <div class="field-row" style="flex-wrap:wrap;gap:10px">
        <label class="field" style="flex:1;min-width:120px">
          <span>${t('target_count')}</span>
          <input id="set-target-count" type="number" inputmode="numeric" pattern="[0-9]*" min="1" value="${state.meta.targetCount||''}" placeholder="e.g. 200" />
        </label>
        <label class="field" style="flex:1;min-width:120px">
          <span>${t('stage')}</span>
          <select id="set-target-stage">
            <option value="">${t('any_stage')}</option>
            ${orderedStageNames().map(nm => `<option value="${esc(nm)}" ${state.meta.targetStage===nm?'selected':''}>${esc(tStage(nm))}</option>`).join('')}
          </select>
        </label>
        <label class="field" style="flex:1;min-width:140px">
          <span>${t('target_date')}</span>
          <input id="set-target-date" type="date" value="${ymdToInput(state.meta.targetDate||'')}" />
        </label>
      </div>
      <button class="btn primary" data-act="save-target" style="margin-top:8px">${t('save_target')}</button>
      ${state.meta.targetCount ? `<button class="btn" data-act="clear-target" style="margin-top:8px">${t('clear_target')}</button>` : ''}
    </div>

    <h2 class="section-title">${t('change_language')} / Language</h2>
    <div class="card">
      <p class="small muted" style="margin:0 0 12px">Currently: <b>${getLang() === 'kn' ? 'ಕನ್ನಡ' : 'English'}</b></p>
      <div class="gap">
        <button class="btn${getLang()==='en'?' primary':''}" onclick="selectLang('en')">English</button>
        <button class="btn kn${getLang()==='kn'?' primary':''}" onclick="selectLang('kn')">ಕನ್ನಡ</button>
      </div>
    </div>

    <h2 class="section-title">${t('danger_zone')}</h2>
    <div class="card">
      <button class="btn danger" data-act="wipe">${t('erase_all')}</button>
    </div>`;
}

function emptyState(icon, title, sub) {
  return `<div class="empty"><div class="big">${icon}</div><b>${title}</b><div class="small mt">${sub}</div></div>`;
}

/* ------------------------------------------------------------------ *
 *  Modals
 * ------------------------------------------------------------------ */
function openModal(title, bodyHtml, onMount) {
  $('#modal-title').innerHTML = title;
  $('#modal-body').innerHTML  = bodyHtml;
  if ($('#modal-root').hidden) {
    history.pushState({ tab: activeTab, modal: true }, '');
    _modalPushed = true;
    // Attach Escape key handler on open; remove on close
    openModal._escHandler = e => { if (e.key === 'Escape') closeModal(); };
    document.addEventListener('keydown', openModal._escHandler);
  }
  $('#modal-root').hidden = false;
  if (onMount) onMount($('#modal-body'));
}

function closeModal() {
  if ($('#modal-root').hidden) return;
  $('#modal-root').hidden    = true;
  $('#modal-body').innerHTML = '';
  if (openModal._escHandler) {
    document.removeEventListener('keydown', openModal._escHandler);
    openModal._escHandler = null;
  }
  if (_modalPushed) {
    _modalPushed = false;
    history.back();
  }
}

function toast(msg, isErr = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (isErr?' err':'');
  t.hidden = false;
  if (navigator.vibrate) navigator.vibrate(isErr ? [20, 60, 20, 60, 20] : 40);
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.hidden = true; }, 2600);
}

/* ----- Shelf ----- */
function shelfModal(existing) {
  // rename-only — creation goes through newShelfModal()
  openModal(t('rename_shelf'), `
    <label class="field"><span>Shelf name</span>
      <input id="f-name" value="${esc(existing.name||'')}" placeholder="e.g. A or Top Rack" /></label>
    <button class="btn primary block" data-save>Save</button>
  `, root => {
    $('#f-name', root).focus();
    $('[data-save]', root).onclick = () => {
      const name = $('#f-name', root).value.trim();
      if (!name) return toast(t('enter_name'), true);
      const duplicate = live('shelves').find(s => s.id !== existing.id && s.name.toLowerCase() === name.toLowerCase());
      if (duplicate) return toast(`A shelf named "${name}" already exists`, true);
      existing.name = name; touch('shelves', existing);
      closeModal(); render();
    };
  });
}

function newShelfModal() {
  const speciesList = live('species');
  const opts = speciesList.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join('');
  const speciesField = speciesList.length
    ? `<label class="field"><span>Species for all trays</span><select id="f-species">${opts}</select></label>`
    : `<p class="small muted" style="margin:0 0 14px">No species yet — you can set species per tray later.</p>`;
  openModal(t('add_shelf'), `
    <label class="field"><span>Shelf name</span>
      <input id="f-shelf-name" placeholder="e.g. A or Top Rack" /></label>
    ${speciesField}
    <label class="field"><span>Number of trays to create</span>
      <input id="f-tray-count" type="number" inputmode="numeric" pattern="[0-9]*" min="1" max="100" placeholder="e.g. 20" /></label>
    <button class="btn primary block" data-save>Create shelf + trays</button>
  `, root => {
    $('#f-shelf-name', root).focus();
    $('[data-save]', root).onclick = () => {
      const name = $('#f-shelf-name', root).value.trim();
      const speciesId = speciesList.length ? ($('#f-species', root)?.value || null) : null;
      const trayCount = parseInt($('#f-tray-count', root).value, 10);
      if (!name)                             return toast(t('enter_shelf_name'), true);
      if (live('shelves').some(s => s.name.toLowerCase() === name.toLowerCase())) return toast(`A shelf named "${name}" already exists`, true);
      if (!trayCount || trayCount < 1 || trayCount > 100) return toast(t('enter_1_100'), true);
      const shelf = rec('shelves', { name, sortOrder: live('shelves').length });
      upsertLocal('shelves', shelf); touch('shelves', shelf);
      for (let i = 0; i < trayCount; i++) {
        const trayId = genTrayId(shelf.id);
        const tray = rec('trays', { id: trayId, shelfId: shelf.id, name: trayId, speciesId });
        upsertLocal('trays', tray); touch('trays', tray);
      }
      selectedShelfId = shelf.id;
      closeModal(); render();
      toast(`Created "${name}" with ${trayCount} tray${trayCount !== 1 ? 's' : ''}`);
    };
  });
}

function addTraysToShelfModal(shelfId) {
  const shelf = byId('shelves', shelfId);
  if (!shelf) return;
  const speciesList = live('species');
  const existingTray = live('trays').find(t => t.shelfId === shelfId);
  const defaultSpeciesId = existingTray?.speciesId || speciesList[0]?.id || null;
  const opts = speciesList.map(s =>
    `<option value="${s.id}" ${s.id === defaultSpeciesId ? 'selected' : ''}>${esc(s.name)}</option>`
  ).join('');
  const speciesField = speciesList.length
    ? `<label class="field"><span>Species</span><select id="f-species">${opts}</select></label>`
    : '';
  openModal(`Add trays to ${esc(shelf.name)}`, `
    <label class="field"><span>How many trays to add?</span>
      <input id="f-count" type="number" inputmode="numeric" pattern="[0-9]*" min="1" max="100" placeholder="e.g. 5" /></label>
    ${speciesField}
    <button class="btn primary block" data-save>Add trays</button>
  `, root => {
    $('#f-count', root).focus();
    $('[data-save]', root).onclick = () => {
      const count = parseInt($('#f-count', root).value, 10);
      const speciesId = speciesList.length ? ($('#f-species', root)?.value || null) : null;
      if (!count || count < 1 || count > 100) return toast(t('enter_1_100_b'), true);
      for (let i = 0; i < count; i++) {
        const trayId = genTrayId(shelfId);
        const tray = rec('trays', { id: trayId, shelfId, name: trayId, speciesId });
        upsertLocal('trays', tray); touch('trays', tray);
      }
      closeModal(); render();
      toast(`Added ${count} tray${count !== 1 ? 's' : ''} to ${shelf.name}`);
    };
  });
}

function showTrayFabMenu() {
  const existing = document.querySelector('.fab-menu');
  if (existing) { existing.remove(); return; }
  const menu = document.createElement('div');
  menu.className = 'fab-menu';
  const shelfName = selectedShelfId && byId('shelves', selectedShelfId)
    ? `Add trays to ${esc(byId('shelves', selectedShelfId).name)}`
    : 'Add trays (select a shelf first)';
  menu.innerHTML = `
    <button class="fab-menu-item" id="fmi-shelf">+ Add shelf</button>
    <button class="fab-menu-item" id="fmi-tray">${shelfName}</button>`;
  document.body.appendChild(menu);
  document.getElementById('fmi-shelf').onclick = () => { menu.remove(); newShelfModal(); };
  document.getElementById('fmi-tray').onclick  = () => {
    menu.remove();
    if (!selectedShelfId || !byId('shelves', selectedShelfId)) {
      toast(t('select_shelf'), true); return;
    }
    addTraysToShelfModal(selectedShelfId);
  };
  // Dismiss on next outside click
  setTimeout(() => document.addEventListener('click', () => menu.remove(), { once: true }), 10);
}

/* ----- Tray ----- */
function trayModal(shelfId, existing) {
  const speciesList = live('species');
  if (!speciesList.length) return toast(t('no_species_first'), true);
  const t = existing || {};
  const suggestedId = existing ? existing.id : genTrayId(shelfId); // e.g. "A-1"
  // If tray's speciesId doesn't match any live species, fall back to first
  const resolvedSpeciesId = speciesList.find(s => s.id === t.speciesId)?.id || speciesList[0]?.id;
  const opts = speciesList.map(s =>
    `<option value="${s.id}" ${s.id===resolvedSpeciesId?'selected':''}>${esc(s.name)} [${esc(s.id)}]</option>`).join('');
  openModal(existing?t('edit_tray'):t('add_tray'), `
    <label class="field"><span>Tray name</span>
      <input id="f-name" value="${esc(t.name || suggestedId)}" placeholder="e.g. A-1" /></label>
    <label class="field"><span>Species</span>
      <select id="f-species">${opts}</select></label>
    <button class="btn primary block" data-save>Save</button>
  `, root => {
    $('#f-name', root).focus();
    $('[data-save]', root).onclick = () => {
      const name = $('#f-name', root).value.trim();
      const speciesId = $('#f-species', root).value;
      if (!name) return toast(t('enter_name'), true);
      if (existing) { existing.name=name; existing.speciesId=speciesId; touch('trays',existing); }
      else { const r=rec('trays',{id:suggestedId, shelfId, name, speciesId}); upsertLocal('trays',r); touch('trays',r); }
      closeModal(); render();
    };
  });
}

/* ----- Edit tray counts ----- */
function editTrayCountsModal(trayId) {
  const tray = byId('trays', trayId);
  if (!tray) return;
  const sp = speciesOf(tray);
  const today = new Date();
  const stages = sp?.stages ? [...sp.stages].sort((a, b) => a.startDay - b.startDay) : [];
  const lastStageName = stages.length ? stages[stages.length - 1].name : null;

  // Current count per stage
  const stageCounts = {};
  for (const st of stages) {
    if (st.name === lastStageName) {
      stageCounts[st.name] = trayAdultCount(tray, sp);
    } else {
      stageCounts[st.name] = live('cohorts')
        .filter(c => c.trayId === trayId && stageIndexAt(c, today).name === st.name)
        .reduce((s, c) => s + cohortNet(c, today), 0);
    }
  }

  const rows = stages.map(st => `
    <div style="display:flex;align-items:center;gap:10px;margin-bottom:12px">
      <span style="font-weight:600;flex:1">${esc(tStage(st.name))}</span>
      <span class="muted small" style="min-width:52px;text-align:right">Now: ${stageCounts[st.name]}</span>
      <input class="etc-inp" data-stage="${esc(st.name)}" type="number" inputmode="numeric"
        min="0" value="${stageCounts[st.name]}"
        style="width:72px;padding:6px 8px;border-radius:8px;background:var(--surface2);border:1px solid var(--border);color:inherit;font-size:15px;text-align:center" />
    </div>
  `).join('');

  openModal(`Edit counts · ${esc(tray.name)}`, `
    <p class="small muted" style="margin-bottom:16px">Set the current count for each stage. Differences are logged as corrections.</p>
    ${rows}
    <button class="btn primary block" id="etc-save">Save changes</button>
  `, root => {
    $('#etc-save', root).onclick = () => {
      const inputs = $$('.etc-inp', root);
      let changed = false;
      let partialWarning = '';
      for (const inp of inputs) {
        const stageName = inp.dataset.stage;
        const newCount  = parseInt(inp.value, 10);
        if (isNaN(newCount) || newCount < 0) return toast('Enter a valid count for ' + stageName, true);
        const oldCount  = stageCounts[stageName];
        const diff      = newCount - oldCount;
        if (diff === 0) continue;
        changed = true;
        const isAdult = stageName === lastStageName;
        if (diff > 0) {
          if (isAdult && (tray.adultMales != null || tray.adultFemales != null)) {
            // Sex-tracked adults: distribute increase proportionally to current M/F ratio
            const curM = Number(tray.adultMales) || 0;
            const curF = Number(tray.adultFemales) || 0;
            const total = curM + curF;
            const addM = total > 0 ? Math.round(diff * curM / total) : Math.ceil(diff / 2);
            tray.adultMales   = curM + addM;
            tray.adultFemales = curF + (diff - addM);
            touch('trays', tray);
          } else {
            // Backdate birthDate so the new cohort is already at the target stage
            const st = stages.find(s => s.name === stageName);
            const birthDate = st?.startDay
              ? _localYMDStr(addDays(new Date(), -(st.startDay)))
              : todayISO();
            const c = rec('cohorts', {
              trayId, shelfId: tray.shelfId || '', speciesId: tray.speciesId || '',
              birthDate, initialCount: diff,
              type: 'intake', notes: `Intake · ${stageName}`
            });
            upsertLocal('cohorts', c); touch('cohorts', c);
          }
        } else {
          const abs = Math.abs(diff);
          const sexTracked = isAdult && (tray.adultMales != null || tray.adultFemales != null);
          if (sexTracked) {
            // Sex-tracked adult: adjust M/F counts directly
            const m = Number(tray.adultMales) || 0;
            const f = Number(tray.adultFemales) || 0;
            const fD = Math.min(f, abs);
            tray.adultFemales = f - fD;
            tray.adultMales   = Math.max(0, m - (abs - fD));
            touch('trays', tray);
          } else {
            // Cohort-tracked: attribute removal to existing cohorts so cohortNet() reflects the change
            let remaining = abs;
            const stageCohorts = live('cohorts')
              .filter(c => c.trayId === trayId && stageIndexAt(c, today).name === stageName)
              .sort((a, b) => cohortNet(b, today) - cohortNet(a, today));
            for (const c of stageCohorts) {
              if (remaining <= 0) break;
              const net = cohortNet(c, today);
              if (net <= 0) continue;
              const take = Math.min(remaining, net);
              const r = rec('removals', {
                trayId, cohortId: c.id, speciesId: tray.speciesId || '',
                stage: stageName, count: take, date: todayISO(),
                reason: 'Other', notes: 'Count adjustment'
              });
              upsertLocal('removals', r); touch('removals', r);
              remaining -= take;
            }
            if (remaining > 0)
              partialWarning = `Only removed ${abs - remaining} of ${abs} ${stageName}s — not enough animals at this stage`;
          }
        }
      }
      if (!changed) { toast('No changes made', true); return; }
      saveState(); uploadChanges();
      if (partialWarning) { toast(partialWarning, true); } else { toast('Counts updated'); }
      closeModal(); render();
    };
  });
}

/* ----- Tray detail ----- */
function trayDetailModal(trayId) {
  const tray = byId('trays', trayId);
  if (!tray) return;
  const sp = speciesOf(tray);
  const today = new Date();

  // Stages sorted by startDay, earliest first
  const stages = sp?.stages ? [...sp.stages].sort((a, b) => a.startDay - b.startDay) : [];
  const lastStageName = stages.length ? stages[stages.length - 1].name : 'Adult';

  // Map: stage name → array of {c, net} for cohorts currently at that stage
  const stageCohortsMap = {};
  for (const c of live('cohorts').filter(c => c.trayId === trayId)) {
    const { name } = stageIndexAt(c, today);
    const net = cohortNet(c, today);
    if (!stageCohortsMap[name]) stageCohortsMap[name] = [];
    stageCohortsMap[name].push({ c, net });
  }

  const adultCount  = trayAdultCount(tray, sp);
  const sex         = trayAdultSex(trayId, sp);
  const gravid      = tray.gravidFemales    || 0;
  const lactating   = tray.lactatingFemales || 0;
  const gravidSince = tray.gravidSince      || '';

  // ── Helpers ──────────────────────────────────────────────────────────────
  const expectedBirthStr = (() => {
    if (!gravidSince || !sp?.gestation) return '';
    const d = addDays(parseYMD(gravidSince), sp.gestation);
    const daysLeft = Math.round((d - today) / 86400000);
    const label = d.toLocaleDateString(undefined, { month:'short', day:'numeric' });
    if (daysLeft > 0)  return `<div class="birth-pred">🐣 Expected: <b>${label}</b> (${daysLeft}d)</div>`;
    if (daysLeft === 0) return `<div class="birth-pred due">🐣 Birth due today!</div>`;
    return '';
  })();

  const ratioHtml = (sp?.ratio?.males != null && sp?.ratio?.females != null && sex && (sex.males + sex.females) > 0) ? (() => {
    const st = ratioStatus(sex.males, sex.females, sp.ratio);
    const total = sex.males + sex.females;
    const idealM = Math.round(total * sp.ratio.males / (sp.ratio.males + sp.ratio.females));
    const idealF = total - idealM;
    const badge = st === 'ok' ? `<span class="ratio-status-ok">✓ on target</span>`
      : st === 'close' ? `<span class="ratio-status-close">~ ideal ♂${idealM}:♀${idealF}</span>`
      : `<span class="ratio-status-warn">⚠ ideal ♂${idealM}:♀${idealF}</span>`;
    return `<div class="ratio-section"><span class="ratio-label">Target ♂${sp.ratio.males}:♀${sp.ratio.females}</span> · ♂${sex.males} ♀${sex.females} ${badge}</div>`;
  })() : '';

  // ── Tab bar ───────────────────────────────────────────────────────────────
  const tabsHtml = stages.map((st, i) => {
    const cnt = st.name === lastStageName
      ? adultCount
      : (stageCohortsMap[st.name] || []).filter(x => x.net > 0).reduce((s, x) => s + x.net, 0);
    return `<button class="stg-tab${i === 0 ? ' active' : ''}" data-stg="${esc(st.name)}">
      ${esc(tStage(st.name))}<span class="stg-badge${cnt > 0 ? '' : ' empty'}">${cnt}</span>
    </button>`;
  }).join('') || `<button class="stg-tab active" data-stg="${esc(lastStageName)}">${esc(tStage(lastStageName))} <span class="stg-badge">${adultCount}</span></button>`;

  // ── Adult panel ───────────────────────────────────────────────────────────
  const femMax = sex ? sex.females : adultCount;
  const adultPanel = `
    <div class="stg-panel" data-panel="${esc(lastStageName)}">
      <div class="stg-count">${adultCount}<span class="stg-unit"> ${esc(lastStageName)}${adultCount !== 1 ? 's' : ''}</span></div>

      <div class="stg-section">
        <div class="stg-sect-head">${t('sex_breakdown')}</div>
        <div class="sex-row">
          <label class="sex-lbl"><span>${t('males_lbl')}</span>
            <input id="tray-sex-m" type="number" inputmode="numeric" pattern="[0-9]*" min="0" value="${tray.adultMales ?? ''}" placeholder="0" /></label>
          <label class="sex-lbl"><span>${t('females_lbl')}</span>
            <input id="tray-sex-f" type="number" inputmode="numeric" pattern="[0-9]*" min="0" value="${tray.adultFemales ?? ''}" placeholder="0" /></label>
          <button class="btn sm" data-save-sex="${trayId}" style="align-self:flex-end">Save</button>
        </div>
        <div class="stg-hint small muted">♂ + ♀ must equal ${adultCount} total${sex ? ` · current ♂${sex.males} ♀${sex.females}` : ''}</div>
      </div>

      <div class="stg-section">
        <div class="stg-sect-head">${t('female_status')}</div>
        <div class="sex-row">
          <label class="sex-lbl"><span>${t('gravid_lbl')}</span>
            <input id="f-gravid" type="number" inputmode="numeric" pattern="[0-9]*" min="0" max="${femMax}" value="${gravid}" placeholder="0" /></label>
          <label class="sex-lbl"><span>${t('lactating_lbl')}</span>
            <input id="f-lact" type="number" inputmode="numeric" pattern="[0-9]*" min="0" max="${femMax}" value="${lactating}" placeholder="0" /></label>
          <button class="btn sm" id="save-status" style="align-self:flex-end">Save</button>
        </div>
        <div style="display:flex;align-items:flex-end;gap:12px;margin-top:8px">
          <label class="sex-lbl" style="flex:0 0 auto;margin-top:0">
            <span>${t('gravid_since_lbl')}</span>
            <input id="f-gravid-since" type="date" value="${gravidSince}" style="width:150px" />
          </label>
          ${expectedBirthStr}
        </div>
        ${gravid + lactating > 0 ? `<div class="gravid-warn" style="margin-top:8px">⚠ ${gravid+lactating} female${gravid+lactating!==1?'s':''} unavailable for harvest</div>` : ''}
      </div>

      ${adultCount > 0 ? `<button class="btn danger" style="width:100%;margin-top:4px" id="remove-adults-btn">Remove ${esc(lastStageName)}s</button>` : ''}
    </div>`;

  // ── Non-adult stage panels ────────────────────────────────────────────────
  const nonAdultPanels = stages.filter(st => st.name !== lastStageName).map((st, i) => {
    const allCohs = live('cohorts')
      .filter(c => c.trayId === trayId && stageIndexAt(c, today).name === st.name)
      .sort((a, b) => parseYMD(a.birthDate) - parseYMD(b.birthDate));
    const liveCohs = allCohs.filter(c => cohortNet(c, today) > 0);
    const count = liveCohs.reduce((s, c) => s + cohortNet(c, today), 0);

    const cohortRows = allCohs.length ? allCohs.map(c => {
      const net = cohortNet(c, today);
      const isIntake = c.type === 'intake' || String(c.notes || '').startsWith('Intake · ');
      const notesStr = String(c.notes || '');
      // Format: 'Intake · stage · yyyy-mm-dd — source'  (or legacy without date)
      const intakeMatch = notesStr.match(/^Intake · [^ ·]+ · (\d{4}-\d{2}-\d{2})(?:\s*—\s*(.*))?$/);
      const receiptDate = intakeMatch ? parseYMD(intakeMatch[1]) : null;
      const userNote = isIntake
        ? (intakeMatch ? (intakeMatch[2] || '').trim() : notesStr.replace(/^Intake · [^—]*/, '').replace(/^—\s*/, '').trim())
        : notesStr;
      const displayDate = isIntake ? (receiptDate || parseYMD(c.birthDate)) : parseYMD(c.birthDate);
      const dateLabel = isIntake ? 'received' : 'born';
      const intakeBadge = isIntake ? '<span class="intake-tag">INTAKE</span>' : '';
      return `<div class="cohort-row${net <= 0 ? ' depleted' : ''}">
        <div>
          <span class="cn">${net}</span>
          ${intakeBadge}
          <span class="small muted"> · ${dateLabel} ${fmtDate(displayDate)}${userNote ? ' · ' + esc(userNote) : ''}</span>
        </div>
        <div class="cohort-btns">
          <button class="icon-btn" data-act="edit-cohort" data-id="${c.id}" data-trayid="${trayId}">✎</button>
          <button class="icon-btn" data-act="del-cohort" data-id="${c.id}">🗑</button>
        </div>
      </div>`;
    }).join('') : '<p class="muted small" style="padding:8px 0">No animals at this stage yet.</p>';

    const addBtns = i === 0
      ? `<button class="btn primary" data-act="add-litter" data-id="${trayId}">${t('add_litter_btn')}</button>
         <button class="btn" data-act="add-intake" data-id="${trayId}" data-stage="${esc(st.name)}">${t('add_intake_btn')}</button>`
      : `<button class="btn" data-act="add-intake" data-id="${trayId}" data-stage="${esc(st.name)}">${t('add_intake_btn')}</button>`;

    return `<div class="stg-panel" data-panel="${esc(st.name)}" style="display:none">
      <div class="stg-count">${count}<span class="stg-unit"> ${esc(tStage(st.name))}${count !== 1 ? 's' : ''}</span></div>
      <div class="stg-add-row">${addBtns}</div>
      <div class="stg-cohort-list">${cohortRows}</div>
      ${count > 0 ? `<button class="btn danger" style="width:100%;margin-top:4px" data-stg-remove="${esc(st.name)}">Remove ${esc(tStage(st.name))}s</button>` : ''}
    </div>`;
  }).join('');

  // ── Species mismatch banner ───────────────────────────────────────────────
  const exactSpecies = byId('species', tray.speciesId);
  const speciesMismatch = tray.speciesId && (!exactSpecies || exactSpecies.deleted);
  const mismatchBanner = speciesMismatch
    ? `<div class="species-mismatch-warn">⚠ Species not found — edit tray to fix.</div>` : '';

  const firstStageName = stages.length ? stages[0].name : lastStageName;

  openModal(`${esc(tray.name)} · ${sp ? esc(sp.name) : '—'}`, `
    ${mismatchBanner}
    <div class="stg-tab-bar-wrap"><div class="stg-tab-bar">${tabsHtml}</div></div>
    ${adultPanel}
    ${nonAdultPanels}
    <hr class="hr" style="margin:14px 0 10px" />
    <div class="tray-notes-section">
      <label class="field">
        <span style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.05em;color:var(--muted)">Observations / Notes</span>
        <textarea id="tray-notes-input" rows="2" placeholder="Temperature issues, health observations…" style="resize:vertical;min-height:44px;font-size:13px">${esc(tray.notes || '')}</textarea>
      </label>
      <button class="btn sm" id="save-tray-notes" style="margin-top:4px">${t('save_notes')}</button>
    </div>
    <div class="gap" style="margin-top:10px">
      <button class="btn secondary" data-act="edit-tray" data-id="${trayId}" style="flex:1">${t('edit_tray_btn')}</button>
      <button class="btn danger" data-act="del-tray" data-id="${trayId}" style="flex:1">${t('delete')}</button>
    </div>
  `, root => {
    // ── Tab switching ─────────────────────────────────────────────────────
    const tabs   = $$('.stg-tab', root);
    const panels = $$('.stg-panel', root);
    const showTab = name => {
      tabs.forEach(t => t.classList.toggle('active', t.dataset.stg === name));
      panels.forEach(p => {
        const active = p.dataset.panel === name;
        p.style.display = active ? '' : 'none';
        p.classList.toggle('active', active);
      });
    };
    tabs.forEach(t => t.addEventListener('click', () => showTab(t.dataset.stg)));
    showTab(firstStageName); // show first stage on open

    // ── Adult remove button ───────────────────────────────────────────────
    const rmAdultsBtn = $('#remove-adults-btn', root);
    if (rmAdultsBtn) rmAdultsBtn.onclick = () => quickTrayRemoval(trayId, lastStageName);

    // ── Non-adult remove buttons ──────────────────────────────────────────
    $$('[data-stg-remove]', root).forEach(btn => {
      btn.onclick = () => quickTrayRemoval(trayId, btn.dataset.stgRemove);
    });

    // ── Gravid / lactating save ───────────────────────────────────────────
    const saveStatusBtn = $('#save-status', root);
    if (saveStatusBtn) {
      saveStatusBtn.onclick = () => {
        const g = Number($('#f-gravid', root).value) || 0;
        const l = Number($('#f-lact',   root).value) || 0;
        const sexNow = trayAdultSex(trayId, sp);
        const femMax2 = sexNow ? sexNow.females : adultCount;
        if (g + l > femMax2) return toast(`Gravid + Lactating (${g+l}) exceeds females (${femMax2})`, true);
        tray.gravidFemales    = g;
        tray.lactatingFemales = l;
        tray.gravidSince = g > 0 ? ($('#f-gravid-since', root)?.value || '') : '';
        touch('trays', tray);
        toast(t('status_saved'));
        closeModal(); trayDetailModal(trayId); render();
      };
    }

    // ── Notes save ────────────────────────────────────────────────────────
    const saveNotesBtn = $('#save-tray-notes', root);
    if (saveNotesBtn) {
      saveNotesBtn.onclick = () => {
        tray.notes = $('#tray-notes-input', root).value.trim();
        touch('trays', tray);
        toast(t('notes_saved'));
      };
    }
  });
}

// Focused removal modal pre-filled for a specific stage (used by tray tab "Remove" buttons)
function removeFromStageModal(trayId, stageName) {
  const tray = byId('trays', trayId);
  if (!tray) return;
  const sp = speciesOf(tray);
  const today = new Date();
  const lastStageName = sp?.stages?.length
    ? [...sp.stages].sort((a, b) => b.startDay - a.startDay)[0].name : null;
  const isAdult = stageName === lastStageName;

  const available = isAdult
    ? trayAdultCount(tray, sp)
    : live('cohorts')
        .filter(c => c.trayId === trayId && cohortNet(c, today) > 0 && stageIndexAt(c, today).name === stageName)
        .reduce((s, c) => s + cohortNet(c, today), 0);

  if (!available) return toast(`No ${stageName}s to remove in this tray`, true);

  const sexRowHtml = isAdult ? `
    <div class="sex-row" id="rsm-sex-row" style="margin-bottom:14px">
      <label class="sex-lbl" style="flex:1"><span>${t('males_removed_lbl')}</span>
        <input id="rsm-m" type="number" inputmode="numeric" pattern="[0-9]*" min="0" placeholder="0" /></label>
      <label class="sex-lbl" style="flex:1"><span>${t('females_removed_lbl')}</span>
        <input id="rsm-f" type="number" inputmode="numeric" pattern="[0-9]*" min="0" placeholder="0" /></label>
    </div>
    <div id="rsm-sex-note" class="small muted" style="margin-bottom:12px">♂ + ♀ must equal the count above</div>` : '';

  openModal(`Remove ${esc(stageName)}s — ${esc(tray.name)}`, `
    <div class="field-row" style="margin-bottom:14px">
      <label class="field" style="flex:1"><span>Date</span>
        <input id="rsm-date" type="date" value="${todayISO()}" /></label>
      <label class="field" style="flex:1"><span>How many? (${available} available)</span>
        <input id="rsm-count" type="number" inputmode="numeric" pattern="[0-9]*" min="1" max="${available}" placeholder="e.g. 3" /></label>
    </div>
    ${sexRowHtml}
    <div class="field" style="margin-bottom:12px">
      <span class="small" style="display:block;margin-bottom:6px;font-weight:500">Reason</span>
      <div class="reason-btns">
        <button class="reason-btn active" data-reason="Feeding">Feeding</button>
        <button class="reason-btn" data-reason="Frozen">${t('frozen_label')}</button>
        <button class="reason-btn" data-reason="Dead">Dead</button>
        <button class="reason-btn" data-reason="Other">Other</button>
      </div>
    </div>
    ${deathCauseHtml(true)}
    <button class="btn primary block" id="rsm-save">Confirm removal</button>
  `, root => {
    wireReasonDeathToggle(root);
    wireCauseBtns(root);
    $('#rsm-count', root).focus();

    $('#rsm-save', root).onclick = () => {
      const n = parseInt($('#rsm-count', root).value, 10);
      const qDate = $('#rsm-date', root).value || todayISO();
      if (!isValidDate(qDate)) return toast('Invalid date', true);
      if (!n || n < 1) return toast(t('enter_count'), true);
      if (n > available) return toast(`Only ${available} available`, true);

      const reason = $('.reason-btn:not(.cause-btn).active', root)?.dataset.reason || 'Feeding';
      const cause  = reason === 'Dead' ? ($('.cause-btn.active', root)?.dataset.cause || 'Unknown') : undefined;
      const photoFile = reason === 'Dead' ? ($('#death-photo', root)?.files?.[0] || null) : null;

      let sexMales = null, sexFemales = null;
      if (isAdult) {
        const mVal = $('#rsm-m', root)?.value;
        const fVal = $('#rsm-f', root)?.value;
        sexMales   = mVal !== '' && mVal != null ? Number(mVal) : null;
        sexFemales = fVal !== '' && fVal != null ? Number(fVal) : null;
        if (sexMales !== null && sexFemales !== null && sexMales + sexFemales !== n)
          return toast(`♂ + ♀ (${sexMales+sexFemales}) must equal count (${n})`, true);
        // Dead removals must specify sex — cannot guess who died
        if (reason === 'Dead' && sexMales === null && sexFemales === null)
          return toast('Please specify ♂ or ♀ — which sex died?', true);
        // If sex-tracked and user left both M/F blank (non-Dead), infer proportionally
        if (sexMales === null && sexFemales === null && reason !== 'Dead' &&
            (tray.adultMales != null || tray.adultFemales != null)) {
          const curM = Number(tray.adultMales) || 0;
          const curF = Number(tray.adultFemales) || 0;
          const total = curM + curF;
          sexMales   = total > 0 ? Math.round(n * curM / total) : Math.ceil(n / 2);
          sexFemales = n - sexMales;
        }
      }

      // FIFO: remove from oldest cohorts first
      const matchCohorts = live('cohorts')
        .filter(c => c.trayId === trayId && cohortNet(c, today) > 0 && stageIndexAt(c, today).name === stageName)
        .sort((a, b) => parseYMD(a.birthDate) - parseYMD(b.birthDate));

      let left = n;
      for (const c of matchCohorts) {
        if (left <= 0) break;
        const take = Math.min(left, cohortNet(c, today));
        const r = rec('removals', { cohortId: c.id, trayId, speciesId: tray.speciesId || '', date: qDate, stage: stageName, count: take,
          males:   isAdult && sexMales   != null ? sexMales   : undefined,
          females: isAdult && sexFemales != null ? sexFemales : undefined,
          reason, cause });
        upsertLocal('removals', r);
        touch('removals', r);
        left -= take;
      }

      // No-cohort adult tray: create a removal record for the uncohorted portion
      if (left > 0 && isAdult) {
        const noCoR = rec('removals', { cohortId: '', trayId, speciesId: tray.speciesId || '', date: qDate, stage: stageName, count: left,
          males:   sexMales   != null ? sexMales   : undefined,
          females: sexFemales != null ? sexFemales : undefined,
          reason, cause });
        upsertLocal('removals', noCoR);
        touch('removals', noCoR);
        left = 0;
      }

      // Adjust stored adult sex counts
      if (isAdult && (sexMales !== null || sexFemales !== null)) {
        if (sexMales   !== null) tray.adultMales   = Math.max(0, (Number(tray.adultMales)   || 0) - sexMales);
        if (sexFemales !== null) tray.adultFemales = Math.max(0, (Number(tray.adultFemales) || 0) - sexFemales);
        touch('trays', tray);
      }

      closeModal();
      render();
      if (photoFile) uploadDeathPhoto(photoFile, trayId, tray.name, normYMD(qDate), cause);
      toast(`${n} ${stageName}${n !== 1 ? 's' : ''} removed · ${reason}${cause ? ' · ' + cause : ''}`);
    };
  });
}

function litterModal(trayId) {
  const tray = byId('trays', trayId);
  const sp = speciesOf(tray);
  openModal(t('add_litter_title'), `
    <p class="small muted">Into <b>${esc(tray.name)}</b> (${sp?esc(sp.name):'—'})</p>
    <div class="field-row">
      <label class="field"><span>Birth date</span><input id="f-date" type="date" value="${todayISO()}" /></label>

      <label class="field"><span>Count</span><input id="f-count" type="number" inputmode="numeric" pattern="[0-9]*" min="1" placeholder="e.g. 8" /></label>
    </div>
    <label class="field"><span>Notes (optional)</span><input id="f-notes" placeholder="e.g. dam #4" /></label>
    <button class="btn primary block" data-save>Add litter</button>
  `, root => {
    $('#f-count', root).focus();
    $('[data-save]', root).onclick = () => {
      const birthDate = $('#f-date', root).value;
      const initialCount = Number($('#f-count', root).value);
      const notes = $('#f-notes', root).value.trim();
      if (!birthDate) return toast(t('pick_birth_date'), true);
      if (!initialCount || initialCount <= 0) return toast(t('enter_count'), true);
      const r = rec('cohorts',{trayId, speciesId:tray.speciesId, birthDate, initialCount, notes, type:'birth'});
      upsertLocal('cohorts',r); touch('cohorts',r);
      toast(t('litter_added'));
      closeModal(); trayDetailModal(trayId); render();
    };
  });
}

/* ----- Add by stage (intake) ----- */
function intakeModal(trayId, preStage) {
  const tray = byId('trays', trayId);
  if (!tray) return;
  const sp = speciesOf(tray);
  if (!sp?.stages?.length) return toast(t('no_stages_sp'), true);

  const stages = [...sp.stages].sort((a, b) => a.startDay - b.startDay);

  const lastStageIdx = stages.length - 1;
  const rows = stages.map((st, i) => {
    const hex = STAGE_HEX[i % STAGE_HEX.length];
    const isAdult = i === lastStageIdx;
    return `<div class="intake-row">
      <span class="intake-dot" style="background:${hex}"></span>
      <span class="intake-name">${esc(tStage(st.name))}</span>
      <span class="intake-day small muted">day ${st.startDay}+</span>
      <input type="number" inputmode="numeric" pattern="[0-9]*" class="intake-input" min="0" placeholder="0"
        data-startday="${st.startDay}" data-stage="${esc(st.name)}" data-row="${i}" data-adult="${isAdult?'1':'0'}" />
    </div>
    <div class="sex-sub" id="isex-${i}" style="display:none">
      <label class="sex-label">♂ <input type="number" inputmode="numeric" pattern="[0-9]*" class="sex-male" min="0" placeholder="—" data-row="${i}" /></label>
      <label class="sex-label">♀ <input type="number" inputmode="numeric" pattern="[0-9]*" class="sex-female" min="0" placeholder="—" data-row="${i}" /></label>
    </div>
    ${isAdult ? `<div class="sex-sub gravid-sub-intake" id="igrv-${i}" style="display:none">
      <label class="sex-label">${t('gravid_lbl')} <input type="number" inputmode="numeric" pattern="[0-9]*" class="grv-gravid" min="0" placeholder="0" /></label>
      <label class="sex-label">${t('lactating_lbl')} <input type="number" inputmode="numeric" pattern="[0-9]*" class="grv-lact" min="0" placeholder="0" /></label>
    </div>` : ''}`;
  }).join('');

  openModal(`Add intake — ${esc(tray.name)}`, `
    <div class="field-row" style="margin-bottom:14px">
      <label class="field" style="flex:1"><span>Date received</span>
        <input id="intake-date" type="date" value="${todayISO()}" /></label>
      <label class="field" style="flex:1.6"><span>Source / supplier (optional)</span>
        <input id="intake-source" type="text" placeholder="e.g. Supplier name, transfer…" /></label>
    </div>
    <p class="small muted" style="margin-bottom:14px">External animals — recorded separately from in-house births. Enter count per stage.</p>
    <div class="intake-list">${rows}</div>
    <button class="btn primary block" id="intake-save" style="margin-top:16px">Add intake</button>
  `, root => {
    // Pre-focus the row matching the stage the user tapped from
    if (preStage) {
      const preInp = Array.from($$('.intake-input', root)).find(i => i.dataset.stage === preStage);
      if (preInp) { preInp.focus(); preInp.scrollIntoView?.({ block: 'center', behavior: 'smooth' }); }
    }
    $$('.intake-input', root).forEach(inp => {
      inp.addEventListener('input', () => {
        const hasCount = Number(inp.value) > 0;
        const sub = $(`#isex-${inp.dataset.row}`, root);
        if (sub) sub.style.display = hasCount ? 'flex' : 'none';
        if (inp.dataset.adult === '1') {
          const grv = $(`#igrv-${inp.dataset.row}`, root);
          if (grv) grv.style.display = hasCount ? 'flex' : 'none';
        }
      });
      // Auto-sum ♂+♀ → count whenever sex inputs change
      const ri = inp.dataset.row;
      const autoSum = () => {
        const m = Number($(`#isex-${ri} .sex-male`, root)?.value) || 0;
        const f = Number($(`#isex-${ri} .sex-female`, root)?.value) || 0;
        if (m || f) { inp.value = m + f; inp.dispatchEvent(new Event('input')); }
      };
      root.addEventListener('input', e => {
        if (e.target.closest(`#isex-${ri}`)) autoSum();
      });
    });

    $('#intake-save', root).onclick = () => {
      const inputs = $$('.intake-input', root);
      const intakeDate = parseYMD($('#intake-date', root).value || todayISO());
      const source = ($('#intake-source', root)?.value || '').trim();
      let added = 0;
      for (const inp of inputs) {
        const n = Number(inp.value);
        if (!n || n <= 0) continue;
        const startDay  = Number(inp.dataset.startday);
        const stageName = inp.dataset.stage;
        const ri        = inp.dataset.row;
        const birthDate = _localYMDStr(addDays(intakeDate, -startDay));
        const mVal = $(`#isex-${ri} .sex-male`, root)?.value;
        const fVal = $(`#isex-${ri} .sex-female`, root)?.value;
        const males   = mVal !== '' && mVal != null ? Number(mVal) : null;
        const females = fVal !== '' && fVal != null ? Number(fVal) : null;
        if (males !== null && females !== null && males + females > n)
          return toast(`♂ + ♀ (${males + females}) exceeds count (${n})`, true);
        if (inp.dataset.adult === '1' && females !== null) {
          const gravidVal = $(`#igrv-${ri} .grv-gravid`, root)?.value;
          const lactVal   = $(`#igrv-${ri} .grv-lact`, root)?.value;
          const g = Number(gravidVal) || 0;
          const l = Number(lactVal) || 0;
          if (g + l > females) return toast(`Gravid + Lactating (${g+l}) exceeds females (${females})`, true);
          tray.gravidFemales    = g;
          tray.lactatingFemales = l;
          touch('trays', tray);
        }
        const intakeDateISO = _localYMDStr(intakeDate);
        const noteStr = 'Intake · ' + stageName + ' · ' + intakeDateISO + (source ? ' — ' + source : '');
        const r = rec('cohorts', {
          trayId, speciesId: tray.speciesId,
          birthDate, initialCount: n,
          males, females,
          notes: noteStr,
          type: 'intake'
        });
        upsertLocal('cohorts', r);
        touch('cohorts', r);
        added += n;
      }
      if (!added) return toast('Enter at least one count', true);
      saveState();
      toast(`${added} animals added`);
      closeModal();
      trayDetailModal(trayId);
      render();
    };
  });
}

/* ----- Edit cohort ----- */
function editCohortModal(cohortId, trayId) {
  const c = byId('cohorts', cohortId);
  if (!c) return;
  const tray = byId('trays', trayId);
  const net = cohortNet(c);
  const alreadyRemoved = (Number(c.initialCount) || 0) - net;
  openModal(t('edit_litter'), `
    <p class="small muted" style="margin-bottom:14px">In <b>${esc(tray?.name || '')}</b></p>
    <div class="field-row">
      <label class="field"><span>Birth date</span>
        <input id="f-date" type="date" value="${ymdToInput(toYMD(parseYMD(c.birthDate)))}" /></label>
      <label class="field"><span>Initial count</span>
        <input id="f-count" type="number" inputmode="numeric" pattern="[0-9]*" min="${Math.max(1, alreadyRemoved)}" value="${c.initialCount}" /></label>
    </div>
    <div class="field-row">
      <label class="field"><span>${t('males_opt_lbl')}</span>
        <input id="f-males" type="number" inputmode="numeric" pattern="[0-9]*" min="0" value="${c.males ?? ''}" placeholder="—" /></label>
      <label class="field"><span>${t('females_opt_lbl')}</span>
        <input id="f-females" type="number" inputmode="numeric" pattern="[0-9]*" min="0" value="${c.females ?? ''}" placeholder="—" /></label>
    </div>
    <label class="field"><span>Notes (optional)</span>
      <input id="f-notes" value="${esc(c.notes || '')}" placeholder="e.g. dam #4" /></label>
    <button class="btn primary block" data-save>Save changes</button>
  `, root => {
    $('[data-save]', root).onclick = () => {
      const birthDate    = $('#f-date', root).value;
      const initialCount = Number($('#f-count', root).value);
      const notes        = $('#f-notes', root).value.trim();
      const mVal = $('#f-males', root).value;
      const fVal = $('#f-females', root).value;
      const males   = mVal !== '' ? Number(mVal) : null;
      const females = fVal !== '' ? Number(fVal) : null;
      if (!birthDate) return toast(t('pick_birth_date'), true);
      if (!initialCount || initialCount <= 0) return toast(t('enter_count'), true);
      if (initialCount < alreadyRemoved) return toast(`${alreadyRemoved} already removed — count must be at least ${alreadyRemoved}`, true);
      if (males !== null && females !== null && males + females > initialCount)
        return toast(`♂ + ♀ (${males + females}) exceeds count (${initialCount})`, true);
      c.birthDate = birthDate; c.initialCount = initialCount; c.notes = notes;
      c.males = males; c.females = females;
      touch('cohorts', c);
      saveState();
      toast('Litter updated');
      closeModal();
      trayDetailModal(trayId);
      render();
    };
  });
}

/* ----- Species editor ----- */
function speciesModal(existing) {
  const sp = existing || { name:'', stages:[
    {name:'Pinky',startDay:0},{name:'Fuzzy',startDay:7},
    {name:'Hopper',startDay:14},{name:'Adult',startDay:21}
  ]};
  // Convert startDay array → duration array for display
  const toDurations = stages => {
    const sorted = [...stages].sort((a,b)=>a.startDay-b.startDay);
    return sorted.map((st,i) => ({
      name: st.name,
      duration: sorted[i+1] ? sorted[i+1].startDay - st.startDay : null
    }));
  };
  const stageRows = stages => {
    const durs = toDurations(stages);
    return durs.map((st,i) => `
    <div class="stage-row">
      <input type="text" value="${esc(st.name)}" data-sname placeholder="Stage name" />
      ${st.duration !== null
        ? `<input type="number" inputmode="numeric" pattern="[0-9]*" value="${st.duration}" data-sdur placeholder="Days" min="1" />`
        : `<input type="text" value="until end" data-sdur-last disabled style="opacity:0.4;font-style:italic;width:80px" />`}
      <button class="icon-btn" data-del-stage="${i}">✕</button>
    </div>`).join('');
  };

  openModal(existing?t('edit_species'):t('add_species'), `
    <label class="field"><span>Species name</span>
      <input id="f-name" value="${esc(sp.name)}" placeholder="e.g. Mouse, Rat, Quail" /></label>
    <label class="field"><span>Species ID <span class="muted" style="font-weight:400;font-size:11px">(used to link trays — edit only to fix a mismatch)</span></span>
      <input id="f-species-id" value="${esc(sp.id||'')}" placeholder="auto" style="font-family:monospace;font-size:13px" /></label>
    <label class="field"><span>Target sex ratio (adults) <span class="muted" style="font-weight:400;font-size:11px">♂ : ♀ per breeding group</span></span>
      <div style="display:flex;gap:8px;align-items:center">
        <span class="small">♂</span>
        <input id="f-ratio-m" type="number" inputmode="numeric" pattern="[0-9]*" min="1" value="${sp.ratio?.males??1}" style="width:70px;text-align:center" />
        <span class="small muted">:</span>
        <span class="small">♀</span>
        <input id="f-ratio-f" type="number" inputmode="numeric" pattern="[0-9]*" min="1" value="${sp.ratio?.females??1}" style="width:70px;text-align:center" />
      </div>
    </label>
    <label class="field"><span>Gestation period (days)</span>
      <input id="f-gestation" type="number" inputmode="numeric" pattern="[0-9]*" min="1" value="${sp.gestation||''}" placeholder="e.g. 21" /></label>
    <label class="field"><span>Natural lifespan (days)</span>
      <input id="f-lifespan" type="number" inputmode="numeric" pattern="[0-9]*" min="1" value="${sp.lifespan||''}" placeholder="e.g. 730 = 2 years" /></label>
    <p class="small muted" style="margin:-8px 0 10px">Used to show a natural death curve on the forecast and to prioritise oldest animals in harvest search.</p>
    <span class="small muted">Stages — enter how many days the animal stays in each stage. The last stage has no end.</span>
    <div class="stage-rows mt" id="stage-rows">${stageRows(sp.stages)}</div>
    <button class="btn sm" id="add-stage">+ Add stage</button>
    <hr class="hr" />
    <button class="btn primary block" data-save>Save species</button>
  `, root => {
    const rowsEl = $('#stage-rows', root);
    // Collect as durations, then convert to startDays
    const collect = () => {
      const rows = $$('.stage-row', rowsEl);
      const result = [];
      let day = 0;
      rows.forEach((r, i) => {
        const name = $('[data-sname]',r).value.trim();
        const durEl = $('[data-sdur]',r);
        const dur = durEl ? (Number(durEl.value)||7) : null;
        result.push({ name, startDay: day, _dur: dur });
        if (dur !== null) day += dur;
      });
      return result;
    };
    const rebind = () => $$('[data-del-stage]', rowsEl).forEach(b => b.onclick = () => {
      const cur = collect(); cur.splice(Number(b.dataset.delStage),1);
      // Rebuild with stage names and durations
      const rebuilt = cur.map((s,i) => ({ name: s.name, startDay: s.startDay }));
      // Re-derive startDays from durations
      let d = 0;
      const withDays = cur.map(s => { const r = {name:s.name, startDay:d}; d += (s._dur||7); return r; });
      rowsEl.innerHTML = stageRows(withDays.length ? withDays : [{name:'',startDay:0}]); rebind();
    });
    rebind();
    $('#add-stage', root).onclick = () => {
      const cur = collect();
      // Insert new stage before last (which has no duration)
      const last = cur.pop();
      cur.push({name:'', startDay: last ? last.startDay : 0, _dur:7});
      if (last) cur.push(last);
      const withDays = (() => { let d=0; return cur.map(s=>{ const r={name:s.name,startDay:d}; d+=(s._dur||7); return r; }); })();
      rowsEl.innerHTML = stageRows(withDays); rebind();
    };
    $('[data-save]', root).onclick = () => {
      const name     = $('#f-name', root).value.trim();
      const newId    = $('#f-species-id', root).value.trim() || genSpeciesId(name);
      const ratioM   = parseInt($('#f-ratio-m', root).value, 10) || 1;
      const ratioF   = parseInt($('#f-ratio-f', root).value, 10) || 1;
      const ratio    = { males: ratioM, females: ratioF };
      const gestation = parseInt($('#f-gestation', root).value, 10) || null;
      const lifespan = parseInt($('#f-lifespan', root).value, 10) || null;
      let stages = collect().filter(s => s.name).map(s => ({name:s.name, startDay:s.startDay}));
      if (!name) return toast('Enter a species name', true);
      if (!stages.length) return toast('Add at least one stage', true);
      stages.sort((a,b)=>a.startDay-b.startDay);
      if (existing) {
        const oldId = existing.id;
        existing.name = name; existing.stages = stages; existing.gestation = gestation; existing.lifespan = lifespan; existing.ratio = ratio;
        if (newId !== oldId) {
          existing.id = newId;
          // Update all tray and cohort references to the new ID
          live('trays').forEach(t => { if (t.speciesId === oldId) { t.speciesId = newId; touch('trays', t); } });
          live('cohorts').forEach(c => { if (c.speciesId === oldId) { c.speciesId = newId; touch('cohorts', c); } });
        }
        touch('species', existing);
      } else {
        const r = rec('species', {id: newId, name, stages, gestation, lifespan, ratio});
        upsertLocal('species', r); touch('species', r);
      }
      closeModal(); render();
    };
  });
}

/* ------------------------------------------------------------------ *
 *  Global click routing
 * ------------------------------------------------------------------ */
function onClick(e) {
  if (e.target.closest('[data-close]')) return closeModal();

  const sexBtn = e.target.closest('[data-save-sex]');
  if (sexBtn) {
    const id = sexBtn.dataset.saveSex;
    const root = sexBtn.closest('.modal-body') || document;
    const tray = byId('trays', id);
    if (tray) {
      // New model: tray-level sex storage
      const mVal = root.querySelector('#tray-sex-m')?.value;
      const fVal = root.querySelector('#tray-sex-f')?.value;
      const m = mVal !== '' && mVal != null ? Number(mVal) : null;
      const f = fVal !== '' && fVal != null ? Number(fVal) : null;
      if (m !== null) tray.adultMales = m;
      if (f !== null) tray.adultFemales = f;
      saveState(); touch('trays', tray);
      toast('Sex counts saved');
      renderTrays();
      trayDetailModal(tray.id);
      return;
    }
    return;
  }

  const el = e.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act;
  const id  = el.dataset.id;

  switch (act) {
    case 'select-shelf': selectedShelfId = id; renderTrays(); return;
    case 'back-shelves': selectedShelfId = null; renderTrays(); return;
    case 'add-shelf':   return newShelfModal();
    case 'edit-shelf':  return shelfModal(byId('shelves',id));
    case 'del-shelf':   return confirmDeleteMsg(t('del_shelf_confirm'), () => {
      live('trays').filter(t=>t.shelfId===id).forEach(t=>cascadeDeleteTray(t.id));
      removeRecord('shelves',id);
      if (selectedShelfId === id) selectedShelfId = null;
      render();
    });
    case 'add-tray':    return trayModal(id);
    case 'edit-tray':   { if (byId('trays', id)) editTrayCountsModal(id); return; }
    case 'open-tray':   return trayDetailModal(id);
    case 'del-tray':    closeModal(); return confirmDeleteMsg(t('del_tray_confirm'), () => { cascadeDeleteTray(id); render(); });
    case 'add-litter':  return litterModal(id);
    case 'del-cohort':  return confirmDelete('litter', () => {
      const trayId = byId('cohorts',id)?.trayId;
      live('removals').filter(r=>r.cohortId===id).forEach(r=>removeRecord('removals',r.id));
      removeRecord('cohorts',id);
      render(); if (trayId) trayDetailModal(trayId);
    });
    case 'add-intake':   return intakeModal(id, el.dataset.stage || null);
    case 'edit-cohort':  return editCohortModal(id, el.dataset.trayid);
    case 'remove-stage': return openRemoveByStage(el.dataset.stage, Number(el.dataset.sidx));
    case 'quick-tray-remove': { e.stopPropagation(); return quickTrayRemoval(id); }
    case 'use-frozen':  return useFrozenModal(el.dataset.spid);  // legacy tray panel
    case 'show-ratio-info': { e.stopPropagation(); toast(el.dataset.msg); return; }
    case 'go-freezer':  return switchTab('freezer');
    case 'fz-use':      return useFrozenModal(el.dataset.stage, el.dataset.spid || null);
    case 'fz-edit':     return freezerEditModal(el.dataset.stage, el.dataset.spid || null, Number(el.dataset.count) || 0);
    case 'fz-add':      return addToFreezerModal();
    case 'fz-intake':        return freezerIntakeModal();
    case 'fz-chick-intake':  return chickIntakeModal();
    case 'fz-chick-use':     return chickUseModal();
    case 'add-species': return speciesModal();
    case 'edit-species':return speciesModal(byId('species',id));
    case 'del-species': return confirmDelete('species', () => { removeRecord('species',id); render(); });

    // Calendar navigation
    case 'cal-prev':
      calMonth--; if (calMonth < 0) { calMonth=11; calYear--; }
      renderCalendar(); return;
    case 'cal-next':
      calMonth++; if (calMonth > 11) { calMonth=0; calYear++; }
      renderCalendar(); return;
    case 'cal-select':
      calSelected = el.dataset.date; renderCalendar(); return;

    // Settings
    case 'save-url': {
      const v = $('#script-url')?.value.trim() || '';
      const k = $('#script-apikey')?.value.trim() || '';
      state.meta.scriptUrl = v;
      // API key lives in IndexedDB only — keep state.meta.scriptApiKey cleared
      delete state.meta.scriptApiKey;
      _apiKey = k;
      _idbSetKey(k); // fire-and-forget
      if (v) localStorage.setItem(LS_SCRIPT_URL_KEY, v); // persist separately from main state
      saveState(); render();
      if (v && navigator.onLine) {
        const isEmpty = ENTITIES.every(e => live(e).length === 0);
        toast(isEmpty ? 'Fetching all data from Google Sheets…' : 'Saved — pulling latest from Google Sheets…');
        pullFromSheets(0); // full pull when saving URL; never pushes
      } else {
        toast('Saved');
      }
      return;
    }
    case 'rec-done': return applyRecommendation(el);
    case 'rec-dismiss': {
      dismissRec(el.dataset.recId);
      const row = el.closest('.rec-row');
      if (row) row.remove();
      // Update badge or remove section if no rows left
      const rows = document.querySelectorAll('.rec-row');
      if (!rows.length) renderDashboard();
      else { const badge = document.querySelector('.rec-count-badge'); if (badge) badge.textContent = rows.length; }
      return;
    }
    case 'open-tray-from-rec': { const tId = el.dataset.id || el.dataset.trayid; const t = byId('trays', tId); if (t) { closeNotifPanel(); switchTab('trays'); setTimeout(() => trayDetailModal(t.id), 120); } return; }
    case 'sync-now':
    case 'upload-changes': uploadChanges(); return;
    case 'export': return exportJSON();
    case 'import': return importJSON();
    case 'export-csv-removals': return exportCSV('removals');
    case 'export-csv-cohorts':  return exportCSV('cohorts');
    case 'recently-deleted': return renderRecentlyDeleted();
    case 'restore-record': {
      const rec = byId(el.dataset.entity, el.dataset.id);
      if (rec) { rec.deleted = false; touch(el.dataset.entity, rec); toast('Restored'); closeModal(); render(); }
      return;
    }
    case 'restore-version': {
      const dateKey = el.dataset.datekey;
      _openIDB().then(db => {
        const req = db.transaction(IDB_HIST, 'readonly').objectStore(IDB_HIST).get(dateKey);
        req.onsuccess = () => {
          const entry = req.result;
          if (!entry) { toast('Version not found', true); return; }
          // Save current state as a new snapshot before overwriting
          _commitSnapshot('before-restore');
          try { localStorage.setItem(LS_KEY + '.pre-restore', localStorage.getItem(LS_KEY)); } catch(e) {}
          localStorage.setItem(LS_KEY, entry.state);
          idbPut('main', entry.state);
          _applyRaw(entry.state);
          // Mark everything pending so changes sync back up
          for (const e of ENTITIES) {
            if (!state.pending[e]) state.pending[e] = {};
            for (const r of (state[e] || [])) if (!r.deleted) state.pending[e][r.id] = r.updatedAt || 0;
          }
          saveState();
          toast('Restored to snapshot: ' + (entry.dateKey || dateKey));
          render();
          renderSync();
        };
        req.onerror = () => toast('Restore failed', true);
      }).catch(() => toast('Restore failed', true));
      return;
    }
    case 'enable-notifications': return requestNotificationPermission();
    case 'check-notifications':  checkDueNotifications(); toast('Checked birth notifications'); return;
    case 'save-target': {
      state.meta.targetCount = Number($('#set-target-count')?.value) || null;
      state.meta.targetStage = $('#set-target-stage')?.value || null;
      state.meta.targetDate  = normYMD($('#set-target-date')?.value || '');
      saveState(); toast('Target saved'); render(); return;
    }
    case 'clear-target': {
      state.meta.targetCount = null; state.meta.targetStage = null; state.meta.targetDate = null;
      saveState(); toast('Target cleared'); render(); return;
    }
    case 'wipe':   return confirmDelete('ALL local data', () => {
      localStorage.removeItem(LS_KEY);
      // Also clear IndexedDB so the IDB-restore path doesn't bring data back
      _openIDB().then(db => {
        const tx = db.transaction([IDB_STORE, IDB_KEYS], 'readwrite');
        tx.objectStore(IDB_STORE).clear();
        tx.objectStore(IDB_KEYS).clear();
        _apiKey = '';
        tx.oncomplete = () => location.reload();
        tx.onerror    = () => location.reload();
      }).catch(() => location.reload());
    });

    // Reports
    case 'rpt-save-emails': return _rptSaveSettings();
    case 'rpt-send-now':    return _rptSendNow(el);
  }
}

function cascadeDeleteTray(trayId) {
  live('cohorts').filter(c=>c.trayId===trayId).forEach(c => {
    live('removals').filter(r=>r.cohortId===c.id).forEach(r=>removeRecord('removals',r.id));
    removeRecord('cohorts',c.id);
  });
  removeRecord('trays',trayId);
}

function confirmDelete(what, fn) {
  openModal(t('confirm_del'), `
    <p>Delete this ${esc(what)}? This cannot be undone.</p>
    <div class="gap mt">
      <button class="btn danger" data-yes>${t('delete')}</button>
      <button class="btn" data-close>${t('cancel')}</button>
    </div>
  `, root => { $('[data-yes]',root).onclick = () => { closeModal(); fn(); }; });
}

function confirmDeleteMsg(msg, fn) {
  openModal(t('confirm_del'), `
    <p>${esc(msg)}</p>
    <div class="gap mt">
      <button class="btn danger" data-yes>${t('delete')}</button>
      <button class="btn" data-close>${t('cancel')}</button>
    </div>
  `, root => { $('[data-yes]',root).onclick = () => { closeModal(); fn(); }; });
}

/* ------------------------------------------------------------------ *
 *  Backup
 * ------------------------------------------------------------------ */
function exportJSON() {
  const ENTITIES_EXPORT = ['species','shelves','trays','cohorts','removals','frozen_uses'];
  const payload = { exportedAt: new Date().toISOString(), version: 1 };
  for (const e of ENTITIES_EXPORT) payload[e] = state[e] || [];
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `rattrack-backup-${todayISO()}.json`;
  a.click(); URL.revokeObjectURL(a.href);
  state.meta.lastExport = Date.now();
  saveState();
  toast('Backup downloaded');
}
function importJSON() {
  // Show a typed-confirmation modal first to prevent accidental overwrites
  openModal('Import Data',
    `<div style="display:flex;flex-direction:column;gap:14px">
      <div style="background:#3a1a1a;border:1px solid #c0392b;border-radius:8px;padding:12px 14px;font-size:13px;color:#f5a0a0">
        ⚠️ This will <strong>replace all local data</strong> with the contents of the imported file.
        Your current data will be auto-backed up to local storage (one slot) before import.
      </div>
      <p style="margin:0;font-size:14px">Type <strong>IMPORT</strong> to confirm:</p>
      <input id="import-confirm-input" type="text" placeholder="IMPORT"
        style="background:#1a1a2e;border:1px solid #333;border-radius:6px;padding:9px 12px;color:#e8e8f0;font-size:15px;width:100%">
      <div style="display:flex;gap:10px;justify-content:flex-end">
        <button class="btn secondary" data-close>Cancel</button>
        <button class="btn" id="import-confirm-btn" style="background:#c0392b">Import</button>
      </div>
    </div>`,
    body => {
      body.querySelector('#import-confirm-btn').addEventListener('click', () => {
        const val = body.querySelector('#import-confirm-input').value.trim();
        if (val !== 'IMPORT') { toast('Type IMPORT (all caps) to confirm', true); return; }
        closeModal();
        _doImport();
      });
      body.querySelector('#import-confirm-input').addEventListener('keydown', e => {
        if (e.key === 'Enter') body.querySelector('#import-confirm-btn').click();
      });
    }
  );
}

function _doImport() {
  const input = document.createElement('input');
  input.type = 'file'; input.accept = 'application/json';
  input.onchange = () => {
    const file = input.files[0]; if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(reader.result);
        // Schema validation: each entity must be an array
        const invalid = ENTITIES.filter(e => e in data && !Array.isArray(data[e]));
        if (invalid.length) { toast(`Import failed: ${invalid.join(', ')} not an array`, true); return; }
        // Spot-check required fields
        for (const e of ENTITIES) {
          const arr = data[e] || [];
          const badRow = arr.find(r => typeof r !== 'object' || !r.id);
          if (badRow) { toast(`Import failed: ${e} row missing id`, true); return; }
        }
        // Backup current state before overwriting
        try { localStorage.setItem(LS_KEY + '.pre-import', localStorage.getItem(LS_KEY)); } catch {}
        for (const e of ENTITIES) if (Array.isArray(data[e])) state[e] = data[e];
        if (data.meta) state.meta = Object.assign(state.meta, data.meta);
        saveState(); toast('Imported — previous data saved as backup'); render();
      } catch { toast('Invalid JSON file', true); }
    };
    reader.readAsText(file);
  };
  input.click();
}

/* ------------------------------------------------------------------ *
 *  Sync engine — fully automatic
 * ------------------------------------------------------------------ */
let syncTimer = null;
let syncing   = false;
let syncError = null; // last error message, cleared on success

// Sign a request body with HMAC-SHA256 so the server can detect replay attacks.
// Falls back to plain body if SubtleCrypto is unavailable (old browsers/HTTP).
async function _hmacSign(body, apiKey) {
  if (!apiKey || !window.crypto?.subtle) return body;
  try {
    const encoder = new TextEncoder();
    const nonce   = uid();
    const ts      = Date.now();
    const msg     = ts + ':' + nonce + ':' + apiKey;
    const keyMat  = await crypto.subtle.importKey(
      'raw', encoder.encode(apiKey),
      { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
    );
    const sigBuf = await crypto.subtle.sign('HMAC', keyMat, encoder.encode(msg));
    const sig = Array.from(new Uint8Array(sigBuf))
      .map(b => b.toString(16).padStart(2, '0')).join('');
    return { ...body, _ts: ts, _nonce: nonce, _sig: sig };
  } catch { return body; }
}

// Pull latest data FROM Google Sheets into the app. Never pushes local changes.
async function pullFromSheets(since) {
  if (syncing) return;
  if (!state.meta.scriptUrl) return;
  if (!navigator.onLine) { renderSync(); return; }

  const pullSince = (since !== undefined) ? since : (state.meta.lastSync || 0);
  syncing = true; renderSync();

  // Warn user if Apps Script is likely cold-starting (>5 s elapsed)
  const coldStartTimer = setTimeout(() => {
    if (syncing) toast('Still syncing — Apps Script is warming up…');
  }, 5000);

  const ctrl = new AbortController();
  const timeoutId = setTimeout(() => ctrl.abort(), SYNC_TIMEOUT_MS);
  try {
    const res = await fetch(state.meta.scriptUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(await _hmacSign({ since: pullSince, changes: {}, key: (_apiKey || state.meta.scriptApiKey) || undefined }, (_apiKey || state.meta.scriptApiKey))),
      signal: ctrl.signal
    });
    clearTimeout(timeoutId);
    clearTimeout(coldStartTimer);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if (data.error) throw new Error(data.error);

    const fullPull = pullSince === 0;
    let gotNewData = false;
    for (const e of ENTITIES) {
      for (const remote of (data.changes?.[e] || [])) {
        if (!remote.id) remote.id = 'sheet-' + btoa(JSON.stringify([e, remote.date||'', remote.trayId||'', remote.cohortId||'', remote.count||0, remote.reason||'', remote.stage||''])).replace(/[^a-zA-Z0-9]/g,'').slice(0,20);
        const local = byId(e, remote.id);
        const hasPending = !!state.pending[e]?.[remote.id];
        if (!hasPending && (!local || fullPull || (remote.updatedAt||0) >= (local.updatedAt||0))) {
          upsertLocal(e, Object.assign({}, local || {}, remote));
          gotNewData = true;
        }
      }
    }
    state.meta.lastSync = data.serverTime || now();
    state.meta.syncFailCount = 0;
    syncError = null;
    saveState();
    syncing = false; renderSync();
    if (gotNewData || fullPull) { markTabsDirty(); render(); }
  } catch(err) {
    clearTimeout(timeoutId);
    clearTimeout(coldStartTimer);
    syncError = err.name === 'AbortError' ? 'Timed out — script took >25s' : err.message;
    state.meta.syncFailCount = (state.meta.syncFailCount || 0) + 1;
    state.meta.lastSyncFail = now();
    saveState();
    syncing = false; renderSync();
    console.warn('pull failed', syncError);
  }
}

// Return the set of tray IDs that have pending changes (directly or via cohorts/removals).
// Only these trays will be included in the Sheets summary upload.
function dirtyTrayIds() {
  const ids = new Set();
  for (const id of Object.keys(state.pending.trays    || {})) ids.add(id);
  for (const id of Object.keys(state.pending.cohorts  || {})) { const c = byId('cohorts', id);  if (c?.trayId) ids.add(c.trayId); }
  for (const id of Object.keys(state.pending.removals || {})) { const r = byId('removals', id); if (r) { const c = byId('cohorts', r.cohortId); if (c?.trayId) ids.add(c.trayId); } }
  return ids;
}

// Build per-shelf summary — only includes trays in the dirtyTrayIds set.
// The backend row-level merge then updates only those rows, leaving all
// other trays in the sheet completely untouched.
function buildSummary(trayFilter) {
  const today = new Date();
  const summary = {};
  // Pre-index cohorts by trayId to avoid O(n²) inner filter
  const cohortsByTray = {};
  for (const c of live('cohorts')) (cohortsByTray[c.trayId] ||= []).push(c);
  for (const shelf of live('shelves').sort((a, b) => (a.sortOrder||0) - (b.sortOrder||0))) {
    const trays = live('trays').filter(t => t.shelfId === shelf.id && (!trayFilter || trayFilter.has(t.id)));
    if (!trays.length) continue;
    summary[shelf.name] = trays.map(tray => {
      const sp = speciesOf(tray);
      const stages = sp?.stages ? [...sp.stages].sort((a, b) => a.startDay - b.startDay) : [];
      const lastStageName = stages.length ? stages[stages.length - 1].name : null;

      // Tally cohort animals per non-adult stage
      const stageCounts = {};
      for (const c of (cohortsByTray[tray.id] || [])) {
        const { name } = stageIndexAt(c, today);
        if (name === lastStageName) continue; // adults counted from tray fields
        const net = cohortNet(c, today);
        if (net > 0) stageCounts[name] = (stageCounts[name] || 0) + net;
      }

      const adultM = Number(tray.adultMales) || 0;
      const adultF = Number(tray.adultFemales) || 0;
      const nonAdult = Object.values(stageCounts).reduce((s, v) => s + v, 0);

      const entry = {
        name: tray.name,
        species: sp?.name || '',
        males: adultM,
        females: adultF,
        gravid: Number(tray.gravidFemales) || 0,
        lactating: Number(tray.lactatingFemales) || 0,
        total: adultM + adultF + nonAdult
      };
      // Add each non-adult stage count by name
      for (const st of stages.slice(0, -1)) {
        entry[st.name] = stageCounts[st.name] || 0;
      }
      return entry;
    });
  }
  return summary;
}

// Upload pending local changes TO Google Sheets. Only called by explicit user action.
async function uploadChanges() {
  if (syncing) return;
  if (!state.meta.scriptUrl) { toast('Set up Google Sheets URL in Settings first', true); return; }
  if (!navigator.onLine) { toast('Offline — connect to upload', true); return; }

  const pc = pendingCount();
  if (pc === 0) {
    toast(t('no_pending'));
    pullFromSheets();
    return;
  }

  syncing = true; renderSync();

  const coldStartTimer = setTimeout(() => {
    if (syncing) toast('Still uploading — Apps Script is warming up…');
  }, 5000);

  const changes = {};
  for (const e of ENTITIES) {
    const ids = Object.keys(state.pending[e] || {});
    if (ids.length) changes[e] = ids.map(id => byId(e, id)).filter(Boolean);
  }
  const sentSnapshot = {};
  for (const e of ENTITIES) {
    sentSnapshot[e] = {};
    for (const r of (changes[e] || [])) sentSnapshot[e][r.id] = r.updatedAt || 0;
  }

  // Pre-compute cohort index to avoid O(n²) in buildSummary
  const ctrl = new AbortController();
  const timeoutId = setTimeout(() => ctrl.abort(), SYNC_TIMEOUT_MS);
  try {
    const res = await fetch(state.meta.scriptUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(await _hmacSign({ since: state.meta.lastSync || 0, changes, summary: buildSummary(dirtyTrayIds()), key: (_apiKey || state.meta.scriptApiKey) || undefined }, (_apiKey || state.meta.scriptApiKey))),
      signal: ctrl.signal
    });
    clearTimeout(timeoutId);
    clearTimeout(coldStartTimer);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if (data.error) throw new Error(data.error);

    // Merge remote updates that arrived alongside the upload response.
    // Skip records we just uploaded — our local version is the truth.
    let mergedNewData = false;
    for (const e of ENTITIES) {
      for (const remote of (data.changes?.[e] || [])) {
        if (!remote.id) remote.id = 'sheet-' + btoa(JSON.stringify([e, remote.date||'', remote.trayId||'', remote.cohortId||'', remote.count||0, remote.reason||'', remote.stage||''])).replace(/[^a-zA-Z0-9]/g,'').slice(0,20);
        if (sentSnapshot[e]?.[remote.id]) continue;
        const local = byId(e, remote.id);
        if (!local || (remote.updatedAt||0) >= (local.updatedAt||0)) {
          upsertLocal(e, Object.assign({}, local || {}, remote));
          mergedNewData = true;
        }
      }
    }
    // Clear pending only for records that haven't been re-edited during the upload
    for (const e of ENTITIES) {
      for (const [id, sentAt] of Object.entries(sentSnapshot[e] || {})) {
        const current = byId(e, id);
        if (current && (current.updatedAt || 0) > sentAt) continue;
        if (state.pending[e]) delete state.pending[e][id];
      }
    }
    state.meta.lastSync = data.serverTime || now();
    state.meta.syncFailCount = 0;
    syncError = null;
    saveState();
    const uploaded = Object.values(sentSnapshot).reduce((sum, obj) => sum + Object.keys(obj).length, 0);
    syncing = false; renderSync();
    // Only re-render if remote sent back data we didn't already have
    if (mergedNewData) { markTabsDirty(); render(); } else { _tabDirty[activeTab] = true; render(); }
    toast(`✓ ${uploaded} change${uploaded !== 1 ? 's' : ''} uploaded to Google Sheets`);
    // Fix C5: honour server conflicts — pull the winning server version into local state
    // so both sides converge, rather than leaving local diverged silently.
    if (data.conflicts && Object.keys(data.conflicts).length > 0) {
      let conflictTotal = 0;
      for (const e of ENTITIES) {
        for (const conflictId of (data.conflicts[e] || [])) {
          conflictTotal++;
          // Keep the conflicting record pending so the next pull overwrites it with the server version
          markPending(e, conflictId);
        }
      }
      if (conflictTotal > 0) {
        saveState();
        setTimeout(() => toast(`⚠ ${conflictTotal} record${conflictTotal !== 1 ? 's' : ''} conflicted — pulling server version…`, true), 1200);
        // Trigger a pull so the winning server version lands immediately
        setTimeout(() => pullFromSheets(), 2500);
      }
    }
  } catch(err) {
    clearTimeout(timeoutId);
    clearTimeout(coldStartTimer);
    syncError = err.name === 'AbortError' ? 'Timed out — script took >25s' : err.message;
    state.meta.syncFailCount = (state.meta.syncFailCount || 0) + 1;
    state.meta.lastSyncFail = now();
    saveState();
    syncing = false; renderSync();
    toast('Upload failed: ' + syncError, true);
  }
}

function renderSync() {
  const dot = $('#sync-dot'), txt = $('#sync-text');
  if (!dot) return;
  const pc = pendingCount();
  let cls='dot', label;
  let syncEl = dot.closest('.sync') || (txt && txt.closest('.sync'));
  const failCount = state.meta.syncFailCount || 0;
  const paused    = failCount >= SYNC_FAIL_PAUSE && state.meta.scriptUrl;
  if (!state.meta.scriptUrl) { cls+=' pending'; label=t('local_only'); }
  else if (syncing)           { cls+=' syncing'; label=t('syncing'); }
  else if (!navigator.onLine) { cls+=' offline';  label=pc?t('offline_n_unsaved',pc):t('offline'); }
  else if (paused)            { cls+=' paused';   label='Sync paused · tap to retry'; }
  else if (syncError)         { cls+=' error';    label=t('sync_error'); }
  else if (pc > 0)            { cls+=' pending';  label=t('n_unsaved',pc); }
  else {
    cls+=' ok';
    const lastSync = state.meta.lastSync;
    label = lastSync ? ('Synced ' + _timeAgo(Date.now() - lastSync)) : t('up_to_date');
  }
  dot.className=cls;
  dot.title = label || '';
  if (txt) { txt.style.display = 'none'; }
  if (syncEl) {
    syncEl.classList.toggle('local-only', !state.meta.scriptUrl);
    // Make the sync row a tap-to-retry target when paused or errored
    const clickable = paused || !!syncError;
    syncEl.style.cursor  = clickable ? 'pointer' : '';
    syncEl.title         = clickable ? 'Tap to retry sync' : '';
    syncEl.dataset.act   = clickable ? 'sync-now' : '';
  }

  // Pending banner — visible whenever there are unsaved changes
  const banner = $('#pending-banner');
  const bannerTxt = $('#pending-banner-text');
  if (banner && bannerTxt) {
    const showBanner = pc > 0 && state.meta.scriptUrl;
    banner.hidden = !showBanner;
    if (showBanner) {
      bannerTxt.textContent = t('pending_banner', pc, pc !== 1 ? 's' : '');
    }
  }

  renderNotificationBell();
}

/* ------------------------------------------------------------------ *
 *  Reports
 * ------------------------------------------------------------------ */
let MONTH_NAMES = ['January','February','March','April','May','June','July','August','September','October','November','December'];
let MONTH_SHORT = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
let _reportHTML = '';

function renderReports() {
  const el  = $('#tab-reports');
  const now = new Date();
  const curYear  = now.getFullYear();
  const curMonth = now.getMonth();

  if (!live('cohorts').length) {
    el.innerHTML = `<h2 class="section-title" style="margin:4px 0 20px">${t('tab_reports')}</h2>` +
      emptyState('&#128202;', t('es_no_data'), t('es_no_data_sub'));
    return;
  }

  /* ── Time window keys ──────────────────────────────────────────── */
  const todayYMD     = toYMD(now);
  const weekStartYMD = toYMD(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6));
  const monthStartYMD= toYMD(new Date(curYear, curMonth, 1));
  const yearStartYMD = toYMD(new Date(curYear, 0, 1));
  const allStartYMD  = '00000101';

  /* ── Helpers ───────────────────────────────────────────────────── */
  const birthsIn = (spId, from, to) =>
    live('cohorts').filter(c => {
      if (spId && c.speciesId !== spId) return false;
      const d = normYMD(c.birthDate); return d >= from && d <= to;
    }).reduce((s,c) => s + (Number(c.initialCount)||0), 0);

  const feedingByStage = (spId, from, to) => {
    const map = {};
    live('removals').filter(r => {
      if (r.reason !== 'Feeding' && r.reason !== 'Harvest' && r.reason !== 'Harvested') return false;
      const d = normYMD(r.date); if (d < from || d > to) return false;
      if (spId) { const c = byId('cohorts', r.cohortId); if (!c || c.speciesId !== spId) return false; }
      return true;
    }).forEach(r => { const st = r.stage||'—'; map[st] = (map[st]||0) + (Number(r.count)||0); });
    return map;
  };

  const frozenByStageIn = (from, to) => {
    const map = {};
    live('removals').filter(r =>
      r.reason === 'Frozen' && r.stage && r.itemType !== 'chick' && r.stage !== 'Chick' &&
      normYMD(r.date) >= from && normYMD(r.date) <= to
    ).forEach(r => { map[r.stage] = (map[r.stage]||0) + (Number(r.count)||0); });
    return map;
  };

  const deathStats = (spId, from, to) => {
    const byCause = {}, byStage = {};
    live('removals').filter(r => {
      if (r.reason !== 'Dead') return false;
      const d = normYMD(r.date); if (d < from || d > to) return false;
      if (spId) { const c = byId('cohorts', r.cohortId); if (!c || c.speciesId !== spId) return false; }
      return true;
    }).forEach(r => {
      const cause = DEATH_CAUSES.includes(r.cause) ? r.cause : 'Unknown';
      const stage = r.stage || '—';
      const cnt   = Number(r.count)||0;
      byCause[cause] = (byCause[cause]||0) + cnt;
      if (!byStage[stage]) byStage[stage] = {};
      byStage[stage][cause] = (byStage[stage][cause]||0) + cnt;
    });
    return { byCause, byStage };
  };

  /* ── ① BREEDING ROOM — per species ──────────────────────────────── */
  const allSpecies = live('species').filter(sp => {
    const { total } = stageTotalsAt(now, c => speciesOf(c)?.id === sp.id);
    return total > 0;
  });

  const spSections = allSpecies.map(sp => {
    const { totals: spTot, total: spTotal } = stageTotalsAt(now, c => speciesOf(c)?.id === sp.id);
    const stages = [...(sp.stages||[])].sort((a,b) => (a.startDay||0)-(b.startDay||0));

    // Stage pills
    const spPills = stages.map((st,i) => {
      const cnt = spTot.get(st.name)||0;
      const col = STAGE_HEX[i%STAGE_HEX.length];
      return `<div class="rpt2-stage-pill" style="border-color:${col}55;background:${col}14">
        <span style="color:${col};font-size:22px;font-weight:700;line-height:1">${cnt}</span>
        <span style="color:var(--muted);font-size:11px;margin-top:2px">${esc(tStage(st.name))}</span>
      </div>`;
    }).join('');

    // Sex
    let spM=0, spF=0;
    for (const tray of live('trays').filter(t => t.speciesId === sp.id)) {
      const sex = trayAdultSex(tray.id, sp); if (!sex) continue;
      spM += sex.males; spF += sex.females;
    }
    const trayCount = live('trays').filter(t => t.speciesId === sp.id).length;
    const sexLine = (spM||spF) ? `<span>&#9794; ${spM} &nbsp;&#9792; ${spF}${spM&&spF?` <span class="muted">(1:${(spF/spM).toFixed(1)})</span>`:''}</span>` : '';

    // Births table
    const bW = birthsIn(sp.id, weekStartYMD, todayYMD);
    const bM = birthsIn(sp.id, monthStartYMD, todayYMD);
    const bY = birthsIn(sp.id, yearStartYMD, todayYMD);
    const bA = birthsIn(sp.id, allStartYMD, todayYMD);

    // Feeding used this month by stage
    const fedMap = feedingByStage(sp.id, monthStartYMD, todayYMD);
    const fedStages = stages.map(st => st.name).filter(n => fedMap[n]);
    const fedTotal  = Object.values(fedMap).reduce((s,v)=>s+v,0);
    const fedRows = fedStages.length
      ? fedStages.map((nm,i) => `<tr><td>${esc(tStage(nm))}</td><td class="rpt2-num" style="color:var(--accent)">${fedMap[nm]}</td></tr>`).join('')
        + `<tr style="border-top:1px solid var(--border);font-weight:700"><td>Total</td><td class="rpt2-num" style="color:var(--accent)">${fedTotal}</td></tr>`
      : `<tr><td colspan="2" class="small muted" style="padding:6px 0">None this month</td></tr>`;

    // Deaths this month
    const { byCause, byStage: dByStage } = deathStats(sp.id, monthStartYMD, todayYMD);
    const dTotal = Object.values(byCause).reduce((s,v)=>s+v,0);
    const causeKeys = Object.keys(byCause).sort();
    const stageKeys = Object.keys(dByStage).sort();
    let deathBlock = '';
    if (causeKeys.length) {
      const headerCols = causeKeys.map(c=>`<th>${esc(c)}</th>`).join('');
      const dataRows = stageKeys.map(st => {
        const cells = causeKeys.map(c=>`<td>${dByStage[st][c]||'—'}</td>`).join('');
        const rowTot = causeKeys.reduce((s,c)=>s+(dByStage[st][c]||0),0);
        return `<tr><td><b>${esc(st)}</b></td>${cells}<td class="rpt2-num" style="color:var(--danger)">${rowTot}</td></tr>`;
      }).join('');
      const totRow = `<tr style="font-weight:700;border-top:1px solid var(--border)"><td>Total</td>${causeKeys.map(c=>`<td>${byCause[c]}</td>`).join('')}<td class="rpt2-num" style="color:var(--danger)">${dTotal}</td></tr>`;
      deathBlock = `<div style="overflow-x:auto"><table class="rpt-rem-table"><thead><tr><th>Stage</th>${headerCols}<th>Total</th></tr></thead><tbody>${dataRows}${totRow}</tbody></table></div>`;
    } else {
      deathBlock = `<p class="small muted" style="margin:0">No deaths this month.</p>`;
    }

    // Chart
    const chart = renderPopulationForecast('all', 'all', c => speciesOf(c)?.id === sp.id);

    return `
    <div class="rpt2-sp-block">
      <div class="rpt2-sp-header">
        <div>
          <div class="rpt2-sp-name">${esc(sp.name).toUpperCase()}</div>
          <div class="rpt2-sp-meta">${trayCount} tray${trayCount!==1?'s':''} &nbsp;·&nbsp; ${sexLine||'sex not tracked'}</div>
        </div>
        <div class="rpt2-sp-total">${spTotal.toLocaleString()}<span class="rpt2-sp-total-l">alive</span></div>
      </div>

      <div class="rpt2-stage-row">${spPills}</div>

      <div class="rpt2-two-col">
        <!-- Births -->
        <div>
          <div class="rpt2-sub-title">Births</div>
          <table class="rpt-rem-table">
            <thead><tr><th>Period</th><th class="rpt2-num">Count</th></tr></thead>
            <tbody>
              <tr><td>This week</td><td class="rpt2-num ok">${bW}</td></tr>
              <tr><td>This month</td><td class="rpt2-num ok">${bM}</td></tr>
              <tr><td>${curYear}</td><td class="rpt2-num ok">${bY}</td></tr>
              <tr style="font-weight:700"><td>All time</td><td class="rpt2-num ok">${bA}</td></tr>
            </tbody>
          </table>
        </div>
        <!-- Fed this month by stage -->
        <div>
          <div class="rpt2-sub-title">Used for feeding <span class="muted">(this month)</span></div>
          <table class="rpt-rem-table">
            <thead><tr><th>Stage</th><th class="rpt2-num">Count</th></tr></thead>
            <tbody>${fedRows}</tbody>
          </table>
        </div>
      </div>

      <!-- Deaths this month -->
      <div class="rpt2-sub-title" style="margin-top:14px">Deaths this month</div>
      ${deathBlock}

      <!-- Forecast chart -->
      <div class="rpt2-sub-title" style="margin-top:14px">Population forecast (56 days)</div>
      <div class="rpt2-chart-wrap">${chart}</div>
    </div>`;
  }).join('');

  /* ── ② FREEZER STOCK ────────────────────────────────────────────── */
  const frozenNow    = frozenByStage();       // Map: current stock per stage
  const frozenMonth  = frozenByStageIn(monthStartYMD, todayYMD);
  const frozenAll    = frozenByStageIn(allStartYMD, todayYMD);
  const chickNow     = chicksInFreezer();
  const chickMonth   = live('removals').filter(r => r.itemType==='chick' && normYMD(r.date)>=monthStartYMD && normYMD(r.date)<=todayYMD).reduce((s,r)=>s+(Number(r.count)||0),0);
  const chickAll     = live('removals').filter(r => r.itemType==='chick').reduce((s,r)=>s+(Number(r.count)||0),0);

  const _frzOrd = ['Pinky','Fuzzy','Hopper','Adult','Juvenile','Sub-adult','Weaner','Pup'];
  const allFrozenStages = [...new Set([...frozenNow.keys(), ...Object.keys(frozenAll)])].sort((a,b)=>{
    const ia=_frzOrd.indexOf(a), ib=_frzOrd.indexOf(b);
    if (ia>=0&&ib>=0) return ia-ib; if (ia>=0) return -1; if (ib>=0) return 1; return a.localeCompare(b);
  });
  const frozenRows = allFrozenStages.map(st => {
    const cur = Math.max(0, frozenNow.get(st)||0);
    const mon = frozenMonth[st]||0;
    const all = frozenAll[st]||0;
    return `<tr>
      <td><b>${esc(tStage(st))}</b></td>
      <td class="rpt2-num" style="color:#2dd4bf;font-size:16px;font-weight:700">${cur}</td>
      <td class="rpt2-num">${mon}</td>
      <td class="rpt2-num muted">${all}</td>
    </tr>`;
  }).join('');

  const frozenTotNow   = allFrozenStages.reduce((s,st)=>s+Math.max(0,frozenNow.get(st)||0),0);
  const frozenTotMonth = Object.values(frozenMonth).reduce((s,v)=>s+v,0);
  const frozenTotAll   = Object.values(frozenAll).reduce((s,v)=>s+v,0);

  /* ── ② FREEZER USAGE ANALYSIS ───────────────────────────────────── */
  const FRZSTAGE_ORDER = ['Pinky','Fuzzy','Hopper','Adult','Juvenile','Sub-adult','Weaner','Pup'];
  const last30YMD  = toYMD(addDays(now, -30));
  const prior30YMD = toYMD(addDays(now, -60));
  const usesLast30 = {}, usesPrior30 = {};
  live('frozen_uses').filter(u => u.stage && u.itemType !== 'chick' && u.stage !== 'Chick').forEach(u => {
    const d = normYMD(u.date);
    if (d >= last30YMD && d <= todayYMD) usesLast30[u.stage]  = (usesLast30[u.stage] ||0) + (Number(u.count)||0);
    if (d >= prior30YMD && d < last30YMD) usesPrior30[u.stage] = (usesPrior30[u.stage]||0) + (Number(u.count)||0);
  });
  const sortByFrzOrder = arr => arr.sort((a,b)=>{
    const ia=FRZSTAGE_ORDER.indexOf(a), ib=FRZSTAGE_ORDER.indexOf(b);
    if (ia>=0&&ib>=0) return ia-ib; if (ia>=0) return -1; if (ib>=0) return 1; return a.localeCompare(b);
  });
  const analysisStages = sortByFrzOrder([...new Set([...allFrozenStages, ...Object.keys(usesLast30)])]);

  const usageRows = analysisStages.map(st => {
    const stock  = Math.max(0, frozenNow.get(st)||0);
    const u30    = usesLast30[st]  || 0;
    const u60    = usesPrior30[st] || 0;
    const dailyRate = u30 / 30;
    let daysLeft = '∞', daysColor = 'var(--muted)', daysLabel = '';
    if (dailyRate > 0) {
      const d = Math.round(stock / dailyRate);
      daysLeft = d;
      daysColor = d < 7 ? 'var(--danger)' : d < 30 ? '#f59e0b' : '#22c55e';
      daysLabel = d < 7 ? ' ⚠' : '';
    }
    let trend = '—';
    if (u30 > u60 * 1.1) trend = '↑';
    else if (u30 < u60 * 0.9 && u60 > 0) trend = '↓';
    const trendColor = trend === '↑' ? '#f59e0b' : trend === '↓' ? '#60a5fa' : 'var(--muted)';
    const rateLabel = dailyRate > 0 ? (dailyRate >= 1 ? Math.round(dailyRate) : dailyRate.toFixed(1)) + '/day' : '—';
    return `<tr>
      <td><b>${esc(tStage(st))}</b></td>
      <td class="rpt2-num" style="color:#2dd4bf;font-weight:700">${stock}</td>
      <td class="rpt2-num">${u30||'—'}</td>
      <td class="rpt2-num muted">${rateLabel}</td>
      <td class="rpt2-num" style="color:${daysColor};font-weight:700">${daysLeft}${daysLabel}</td>
      <td class="rpt2-num" style="color:${trendColor};font-weight:700">${trend}</td>
    </tr>`;
  }).join('');

  const lowStages = analysisStages.filter(st => {
    const stock = Math.max(0, frozenNow.get(st)||0);
    const u30 = usesLast30[st] || 0;
    if (!u30) return false;
    return Math.round(stock / (u30/30)) < 14;
  });
  const totalUsed30 = Object.values(usesLast30).reduce((s,v)=>s+v,0);
  const totalUsed60 = Object.values(usesPrior30).reduce((s,v)=>s+v,0);

  /* ── ③ REMOVAL SUMMARY ──────────────────────────────────────────── */
  // Build: spId → stage → reason → count  (all-time)
  const REM_REASONS = ['Feeding','Frozen','Dead','Other'];
  const remBySpStageReason = {}; // spId → { spObj, stages: Set, data: { stage→{reason→count} } }
  const deathsByCauseAllTime = {};
  const deathsByStageAllTime = {};

  live('removals').filter(r => r.count > 0 && r.reason !== 'Transfer').forEach(r => {
    const cohort = byId('cohorts', r.cohortId);
    const sp = cohort ? speciesOf(cohort) : null;
    const spKey = sp ? sp.id : '__none__';
    const spName = sp ? sp.name : 'Unknown';
    const stage = r.stage || '—';
    const reason = REM_REASONS.includes(r.reason) ? r.reason : 'Other';
    const cnt = Number(r.count) || 0;
    if (!remBySpStageReason[spKey]) remBySpStageReason[spKey] = { spName, stages: new Set(), data: {} };
    remBySpStageReason[spKey].stages.add(stage);
    if (!remBySpStageReason[spKey].data[stage]) remBySpStageReason[spKey].data[stage] = {};
    remBySpStageReason[spKey].data[stage][reason] = (remBySpStageReason[spKey].data[stage][reason]||0) + cnt;
    if (r.reason === 'Dead') {
      const cause = DEATH_CAUSES.includes(r.cause) ? r.cause : 'Unknown';
      deathsByCauseAllTime[cause] = (deathsByCauseAllTime[cause]||0) + cnt;
      if (!deathsByStageAllTime[stage]) deathsByStageAllTime[stage] = {};
      deathsByStageAllTime[stage][cause] = (deathsByStageAllTime[stage][cause]||0) + cnt;
    }
  });

  // Build summary cards per species
  const STAGE_ORDER = ['Pinky','Fuzzy','Hopper','Adult','Juvenile','Sub-adult','Weaner','Pup'];
  const remSummaryCards = Object.keys(remBySpStageReason).map(spKey => {
    const { spName, stages, data } = remBySpStageReason[spKey];
    const stageList = [...stages].sort((a,b) => {
      const ia = STAGE_ORDER.indexOf(a), ib = STAGE_ORDER.indexOf(b);
      if (ia >= 0 && ib >= 0) return ia - ib;
      if (ia >= 0) return -1; if (ib >= 0) return 1;
      return a.localeCompare(b);
    });
    const usedReasons = REM_REASONS.filter(rr => stageList.some(st => data[st]?.[rr]));
    const totals = {};
    usedReasons.forEach(rr => { totals[rr] = stageList.reduce((s,st)=>s+(data[st]?.[rr]||0),0); });
    const grandTotal = usedReasons.reduce((s,rr)=>s+totals[rr],0);
    const rCols = { Feeding: 'var(--accent)', Frozen: '#2dd4bf', Dead: 'var(--danger)', Other: 'var(--muted)' };
    const thCols = usedReasons.map(rr => `<th class="rpt2-num" style="color:${rCols[rr]}">${rr}</th>`).join('');
    const rows = stageList.map(st => {
      const cells = usedReasons.map(rr => `<td class="rpt2-num">${data[st]?.[rr]||'—'}</td>`).join('');
      const rowTot = usedReasons.reduce((s,rr)=>s+(data[st]?.[rr]||0),0);
      return `<tr><td><b>${esc(st)}</b></td>${cells}<td class="rpt2-num" style="font-weight:700">${rowTot}</td></tr>`;
    }).join('');
    const totRow = `<tr style="font-weight:700;border-top:2px solid var(--border)"><td>Total</td>${usedReasons.map(rr=>`<td class="rpt2-num" style="color:${rCols[rr]}">${totals[rr]}</td>`).join('')}<td class="rpt2-num">${grandTotal}</td></tr>`;
    return `<div style="margin-bottom:14px">
      <div style="font-size:11px;font-weight:700;letter-spacing:.06em;color:var(--muted);margin-bottom:6px;text-transform:uppercase">${esc(spName)}</div>
      <div style="overflow-x:auto"><table class="rpt-rem-table">
        <thead><tr><th>Stage</th>${thCols}<th class="rpt2-num">Total</th></tr></thead>
        <tbody>${rows}${totRow}</tbody>
      </table></div>
    </div>`;
  }).join('');

  // Deaths chart: horizontal bars by cause (all-time)
  const causeKeys = Object.keys(deathsByCauseAllTime).sort((a,b)=>deathsByCauseAllTime[b]-deathsByCauseAllTime[a]);
  const maxDeaths = causeKeys.length ? Math.max(...causeKeys.map(c=>deathsByCauseAllTime[c])) : 0;
  const deathChartRows = causeKeys.map((cause, i) => {
    const cnt = deathsByCauseAllTime[cause];
    const pct = maxDeaths > 0 ? Math.round(cnt / maxDeaths * 100) : 0;
    const col = `hsl(${0 + i*22},65%,55%)`;
    return `<div style="display:flex;align-items:center;gap:10px;margin-bottom:8px">
      <div style="width:90px;font-size:12px;color:var(--muted);text-align:right;flex-shrink:0">${esc(cause)}</div>
      <div style="flex:1;background:var(--border);border-radius:4px;height:18px;overflow:hidden">
        <div style="width:${pct}%;height:100%;background:${col};border-radius:4px;transition:width .3s"></div>
      </div>
      <div style="width:28px;font-size:13px;font-weight:700;color:var(--danger);flex-shrink:0">${cnt}</div>
    </div>`;
  }).join('');

  // Deaths by stage sub-table (all-time)
  const dStageKeys = Object.keys(deathsByStageAllTime).sort();
  const dCauseKeys = [...new Set(dStageKeys.flatMap(st=>Object.keys(deathsByStageAllTime[st])))].sort();
  const dStageRows = dStageKeys.map(st => {
    const cells = dCauseKeys.map(c=>`<td class="rpt2-num">${deathsByStageAllTime[st][c]||'—'}</td>`).join('');
    const tot = dCauseKeys.reduce((s,c)=>s+(deathsByStageAllTime[st][c]||0),0);
    return `<tr><td><b>${esc(st)}</b></td>${cells}<td class="rpt2-num" style="color:var(--danger);font-weight:700">${tot}</td></tr>`;
  }).join('');
  const dTotRow = dCauseKeys.length
    ? `<tr style="font-weight:700;border-top:2px solid var(--border)"><td>Total</td>${dCauseKeys.map(c=>`<td class="rpt2-num">${Object.values(deathsByStageAllTime).reduce((s,m)=>s+(m[c]||0),0)}</td>`).join('')}<td class="rpt2-num" style="color:var(--danger)">${Object.values(deathsByCauseAllTime).reduce((s,v)=>s+v,0)}</td></tr>`
    : '';

  /* ── ④ Email / Schedule ─────────────────────────────────────────── */
  const savedEmails   = state.meta.reportEmails   || '';
  const savedSchedule = state.meta.reportSchedule || 'off';
  const lastSentTs    = state.meta.reportLastSent;
  const lastSentLabel = lastSentTs
    ? new Date(lastSentTs).toLocaleDateString('en-GB',{day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})
    : 'Never';
  const nextDueLabel  = _reportNextDueLabel();

  /* ── Render ───────────────────────────────────────────────────────── */
  el.innerHTML = `

    <!-- ═══ BREEDING ROOM ═══ -->
    <div class="rpt2-section-head">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M9 21V9"/></svg>
      BREEDING ROOM
    </div>
    ${allSpecies.length ? spSections : `<div class="card"><p class="small muted" style="margin:0">No live animals recorded.</p></div>`}

    <!-- ═══ FREEZER ═══ -->
    <div class="rpt2-section-head" style="margin-top:28px">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#60a5fa" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="2" width="14" height="20" rx="2"/><line x1="12" y1="6" x2="12" y2="10"/><line x1="12" y1="6" x2="10" y2="8"/><line x1="12" y1="6" x2="14" y2="8"/></svg>
      <span style="color:#60a5fa">FREEZER STOCK</span>
    </div>
    <div class="card" style="margin-bottom:20px">
      <div style="overflow-x:auto"><table class="rpt-rem-table">
        <thead><tr><th>Stage</th><th class="rpt2-num">In Stock</th><th class="rpt2-num">This Month</th><th class="rpt2-num muted">All Time</th></tr></thead>
        <tbody>
          ${frozenRows}
          <tr>
            <td><b>Chick</b></td>
            <td class="rpt2-num" style="color:#f5c400;font-size:16px;font-weight:700">${chickNow}</td>
            <td class="rpt2-num">${chickMonth}</td>
            <td class="rpt2-num muted">${chickAll}</td>
          </tr>
          <tr style="font-weight:700;border-top:2px solid var(--border)">
            <td>Total</td>
            <td class="rpt2-num" style="color:#2dd4bf;font-size:18px">${frozenTotNow + chickNow}</td>
            <td class="rpt2-num">${frozenTotMonth + chickMonth}</td>
            <td class="rpt2-num muted">${frozenTotAll + chickAll}</td>
          </tr>
        </tbody>
      </table></div>

      ${analysisStages.length ? `
      <div style="margin-top:18px">
        <div class="rpt2-sub-title" style="margin-bottom:4px">Usage &amp; Forecast</div>
        ${lowStages.length ? `<div style="background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.3);border-radius:8px;padding:8px 12px;margin-bottom:10px;font-size:12px;color:var(--danger)">
          ⚠ <b>${lowStages.map(s=>tStage(s)).join(', ')}</b> — less than 2 weeks of stock at current usage rate.
        </div>` : ''}
        ${totalUsed30 > 0 ? `<div style="font-size:12px;color:var(--muted);margin-bottom:10px">
          Last 30 days: <b style="color:var(--fg)">${totalUsed30}</b> used${totalUsed60 > 0 ? ` · Prior 30 days: <b style="color:var(--fg)">${totalUsed60}</b>${totalUsed30 > totalUsed60*1.1 ? ' <span style="color:#f59e0b">↑ consumption rising</span>' : totalUsed30 < totalUsed60*0.9 ? ' <span style="color:#60a5fa">↓ consumption falling</span>' : ' <span style="color:var(--muted)">→ stable</span>'}` : ''}
        </div>` : ''}
        <div style="overflow-x:auto"><table class="rpt-rem-table">
          <thead><tr>
            <th>Stage</th>
            <th class="rpt2-num">Stock</th>
            <th class="rpt2-num">Used (30d)</th>
            <th class="rpt2-num muted">Rate</th>
            <th class="rpt2-num">Days Left</th>
            <th class="rpt2-num muted">Trend</th>
          </tr></thead>
          <tbody>${usageRows}</tbody>
        </table></div>
        <p class="small muted" style="margin:8px 0 0;font-size:11px">Days Left = current stock ÷ 30-day daily average. Trend: ↑ usage rising, ↓ falling vs prior 30 days.</p>
      </div>` : ''}
    </div>

    <!-- ═══ REMOVALS SUMMARY ═══ -->
    <div style="display:flex;align-items:center;justify-content:space-between;margin:0 0 10px">
      <div class="rpt2-section-head" style="margin:0">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>
        REMOVALS SUMMARY
      </div>
      ${state.meta.scriptUrl?`<button class="btn sm" data-act="pull-sheets">&#8635; Pull from sheet</button>`:''}
    </div>
    <div class="card" style="margin-bottom:20px">
      ${Object.keys(remBySpStageReason).length
        ? remSummaryCards
        : `<p class="small muted" style="margin:0">No removals recorded yet.</p>`}
    </div>

    <!-- ═══ DEATHS & CAUSES ═══ -->
    <div class="rpt2-section-head" style="margin-bottom:10px">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--danger)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>
      <span style="color:var(--danger)">DEATHS &amp; CAUSES</span>
    </div>
    <div class="card" style="margin-bottom:20px">
      ${causeKeys.length ? `
        <div class="rpt2-sub-title" style="margin-bottom:10px">All-time by cause</div>
        ${deathChartRows}
        ${dStageKeys.length ? `
          <div class="rpt2-sub-title" style="margin-top:16px;margin-bottom:8px">Deaths by stage &amp; cause</div>
          <div style="overflow-x:auto"><table class="rpt-rem-table">
            <thead><tr><th>Stage</th>${dCauseKeys.map(c=>`<th class="rpt2-num">${esc(c)}</th>`).join('')}<th class="rpt2-num">Total</th></tr></thead>
            <tbody>${dStageRows}${dTotRow}</tbody>
          </table></div>` : ''}
      ` : `<p class="small muted" style="margin:0">No deaths recorded.</p>`}
    </div>

    <!-- ═══ AUTO-REPORTS & EMAIL ═══ -->
    <div class="rpt2-section-head" style="margin-bottom:10px">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/></svg>
      AUTO-REPORTS &amp; EMAIL
    </div>
    <div class="card">
      <label class="field" style="margin-bottom:6px">
        <span>Email recipients</span>
        <input id="rpt-emails" type="text" placeholder="alice@example.com, bob@example.com" value="${esc(savedEmails)}" />
      </label>
      <p class="small muted" style="margin:0 0 14px">Comma-separated. Sent via the Apps Script URL in Settings.</p>
      <label class="field" style="margin-bottom:14px">
        <span>Auto-send schedule</span>
        <select id="rpt-schedule">
          <option value="off"     ${savedSchedule==='off'    ?'selected':''}>Off — manual only</option>
          <option value="weekly"  ${savedSchedule==='weekly' ?'selected':''}>Weekly (every 7 days)</option>
          <option value="monthly" ${savedSchedule==='monthly'?'selected':''}>Monthly (every 30 days)</option>
          <option value="yearly"  ${savedSchedule==='yearly' ?'selected':''}>Yearly (every 365 days)</option>
        </select>
      </label>
      <div class="rpt-schedule-info small muted" style="margin-bottom:16px">
        <div class="spread mt"><span>Last sent</span><span>${lastSentLabel}</span></div>
        ${nextDueLabel?`<div class="spread mt"><span>Next due</span><span>${nextDueLabel}</span></div>`:''}
      </div>
      <div class="gap">
        <button class="btn primary" data-act="rpt-save-emails">Save settings</button>
        <button class="btn" data-act="rpt-send-now">&#9993; Send now</button>
      </div>
    </div>`;
}

/* --- Data builders --- */

function buildMonthlyData(year, month) {
  const startDate = new Date(year, month - 1, 1);
  const endDate   = new Date(year, month, 0, 23, 59, 59);
  const startYMD  = toYMD(startDate);
  const endYMD    = toYMD(endDate);

  const { total: popStart } = stageTotalsAt(startDate);
  const { total: popEnd, totals: distEnd } = stageTotalsAt(endDate);

  // Births and intakes this month
  const newCohorts = live('cohorts').filter(c => {
    const d = normYMD(c.birthDate);
    return d >= startYMD && d <= endYMD;
  });
  const birthCohorts  = newCohorts.filter(c => !c.type ? !String(c.notes||'').startsWith('Intake') : c.type === 'birth');
  const intakeCohorts = newCohorts.filter(c => !c.type ? String(c.notes||'').startsWith('Intake')  : c.type === 'intake');
  const births  = birthCohorts.reduce((s, c)  => s + (Number(c.initialCount) || 0), 0);
  const intakes = intakeCohorts.reduce((s, c) => s + (Number(c.initialCount) || 0), 0);

  // Removals this month
  const monthRemovals = live('removals').filter(r => {
    const d = normYMD(r.date);
    return d >= startYMD && d <= endYMD;
  });
  const byReason = {};
  let totalRemoved = 0;
  for (const r of monthRemovals) {
    const reason = r.reason || 'Other';
    const cnt = Number(r.count) || 0;
    byReason[reason] = (byReason[reason] || 0) + cnt;
    totalRemoved += cnt;
  }
  const frozenCount  = byReason['Frozen'] || 0;
  const harvestCount = byReason['Harvest'] || byReason['Harvested'] || 0;

  // Deaths by cause and by stage
  const deathsByCause = {};
  const deathsByStage = {};
  for (const r of monthRemovals.filter(x => x.reason === 'Dead')) {
    const cause = r.cause || 'Unknown';
    const stage = r.stage || '—';
    const cnt   = Number(r.count) || 0;
    deathsByCause[cause] = (deathsByCause[cause] || 0) + cnt;
    if (!deathsByStage[stage]) deathsByStage[stage] = {};
    deathsByStage[stage][cause] = (deathsByStage[stage][cause] || 0) + cnt;
  }

  // Stage distribution at end of month
  const stageNames = orderedStageNames();
  const stageData  = stageNames.map((nm, i) => ({
    name:  nm,
    count: distEnd.get(nm) || 0,
    color: STAGE_HEX[i % STAGE_HEX.length]
  })).filter(x => x.count > 0);

  // Top 5 trays by removal count this month
  const trayAct = {};
  for (const r of monthRemovals) {
    if (!r.trayId) continue;
    const t = byId('trays', r.trayId);
    const nm = t ? t.name : r.trayId;
    if (!trayAct[r.trayId]) trayAct[r.trayId] = { name: nm, count: 0 };
    trayAct[r.trayId].count += Number(r.count) || 0;
  }
  const topTrays = Object.values(trayAct).sort((a, b) => b.count - a.count).slice(0, 5);

  // Species breakdown at end of month
  const speciesBreakdown = live('species').map(sp => {
    const { total } = stageTotalsAt(endDate, c => speciesOf(c)?.id === sp.id);
    return { name: sp.name, count: total };
  }).filter(x => x.count > 0).sort((a, b) => b.count - a.count);

  const growth    = popEnd - popStart;
  const growthPct = popStart > 0 ? Math.round((growth / popStart) * 100) : 0;

  return {
    type: 'monthly', year, month,
    monthName: MONTH_NAMES[month - 1],
    popStart, popEnd, births, intakes,
    totalRemoved, byReason, frozenCount, harvestCount,
    deathsByCause, deathsByStage,
    stageData, topTrays, speciesBreakdown,
    growth, growthPct
  };
}

function buildAnnualData(year) {
  const now = new Date();
  const lastMonth = (year === now.getFullYear()) ? now.getMonth() + 1 : 12;
  const months = [];
  let totalBirths = 0, totalRemoved = 0, totalFrozen = 0;

  for (let m = 1; m <= lastMonth; m++) {
    const d = buildMonthlyData(year, m);
    months.push(d);
    totalBirths   += d.births;
    totalRemoved  += d.totalRemoved;
    totalFrozen   += d.frozenCount;
  }

  const peakMonth       = months.reduce((a, b) => b.popEnd > a.popEnd ? b : a);
  const mostActiveMonth = months.reduce((a, b) => b.totalRemoved > a.totalRemoved ? b : a);
  const currentPop      = months[months.length - 1].popEnd;

  return {
    type: 'annual', year, months,
    totalBirths, totalRemoved, totalFrozen,
    peakMonth, mostActiveMonth, currentPop
  };
}

/* --- HTML generators --- */

function generateMonthlyReportHTML(d) {
  // ── Palette (4-color: navy bg, slate card, steel-blue accent, warm white text) ──
  const C = { bg:'#0b1220', card:'#131e30', border:'#1e3251', accent:'#4f9cf9',
              text:'#dde6f0', muted:'#6b7f99', pos:'#2ecc71', neg:'#e05252', warn:'#f0a500' };
  const growth = d.growth >= 0 ? `+${d.growth.toLocaleString()}` : d.growth.toLocaleString();
  const growthColor = d.growth > 0 ? C.pos : d.growth < 0 ? C.neg : C.muted;
  const litters = newCohortCount(d);

  // ── Breeding efficiency score (births ÷ (births+deaths) × 100) ──
  const totalDeaths = Object.values(d.deathsByCause||{}).reduce((s,v)=>s+v,0);
  const effScore = (d.births + totalDeaths) > 0
    ? Math.round(d.births / (d.births + totalDeaths) * 100) : null;
  const effColor = effScore === null ? C.muted : effScore >= 80 ? C.pos : effScore >= 50 ? C.warn : C.neg;

  // ── Turnover rate (removals ÷ avg population × 100) ──
  const avgPop = (d.popStart + d.popEnd) / 2 || 1;
  const turnover = Math.round(d.totalRemoved / avgPop * 100);

  // ── Stage distribution bars ──
  const maxStage = Math.max(...d.stageData.map(s => s.count), 1);
  const STAGE_COLORS = ['#f87171','#fbbf24','#60a5fa','#c084fc','#34d399','#fb923c'];
  const stageBars = d.stageData.map((s, i) => {
    const pct = Math.round(s.count / d.popEnd * 100);
    const barW = Math.round(s.count / maxStage * 100);
    const col  = STAGE_COLORS[i % STAGE_COLORS.length];
    return `<tr>
      <td style="padding:6px 10px 6px 0;color:${C.muted};font-size:12px;white-space:nowrap;width:66px;vertical-align:middle">${esc(s.name)}</td>
      <td style="padding:6px 0;width:100%;vertical-align:middle">
        <div style="background:${C.border};border-radius:4px;overflow:hidden;height:16px">
          <div class="bar" style="background:${col};height:100%;width:${barW}%;min-width:3px;border-radius:4px"></div>
        </div>
      </td>
      <td style="padding:6px 0 6px 10px;color:${C.text};font-size:12px;font-weight:700;white-space:nowrap;text-align:right;width:50px">${s.count.toLocaleString()}</td>
      <td style="padding:6px 0 6px 8px;color:${C.muted};font-size:11px;white-space:nowrap;text-align:right;width:36px">${pct}%</td>
    </tr>`;
  }).join('');

  // ── Removal breakdown bars ──
  const remEntries = Object.entries(d.byReason).sort((a,b) => b[1]-a[1]);
  const maxRem = Math.max(...remEntries.map(e => e[1]), 1);
  const remIcons = { Dead:'💀', Frozen:'❄️', Feeding:'🐍', Sold:'💰', Harvest:'🌾', Harvested:'🌾', Other:'📦', Transfer:'🔀' };
  const reasonRows = remEntries.map(([reason, count]) => {
    const barW = Math.round(count / maxRem * 100);
    const col  = reason === 'Dead' ? C.neg : reason === 'Frozen' ? '#38bdf8' : reason === 'Feeding' ? C.warn : C.accent;
    return `<tr>
      <td style="padding:7px 12px;font-size:13px;color:${C.muted};white-space:nowrap;width:110px;border-bottom:1px solid ${C.border}">${remIcons[reason]||'📦'} ${esc(reason)}</td>
      <td style="padding:7px 8px;border-bottom:1px solid ${C.border};width:100%">
        <div style="background:${C.border};border-radius:3px;overflow:hidden;height:12px">
          <div class="bar" style="background:${col};height:100%;width:${barW}%;min-width:2px;border-radius:3px"></div>
        </div>
      </td>
      <td style="padding:7px 12px;font-size:13px;font-weight:700;color:${C.text};text-align:right;white-space:nowrap;width:50px;border-bottom:1px solid ${C.border}">${count.toLocaleString()}</td>
    </tr>`;
  }).join('');

  // ── Deaths by stage ──
  const deathCauses = [...new Set(Object.values(d.deathsByStage||{}).flatMap(o => Object.keys(o)))];
  const deathStages = Object.keys(d.deathsByStage||{});
  const deathSection = deathStages.length ? `
    <table style="font-family:'Segoe UI',Arial,sans-serif" width="100%" cellpadding="0" cellspacing="0">
      <tr style="background:${C.border}">
        <td style="padding:7px 12px;color:${C.muted};font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.06em">Stage</td>
        ${deathCauses.map(c=>`<td style="padding:7px 12px;color:${C.muted};font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;text-align:center">${esc(c)}</td>`).join('')}
        <td style="padding:7px 12px;color:${C.muted};font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;text-align:right">Total</td>
      </tr>
      ${deathStages.map(st => {
        const cells = deathCauses.map(c=>`<td style="padding:7px 12px;color:${C.text};font-size:12px;font-weight:600;text-align:center;border-bottom:1px solid ${C.border}">${d.deathsByStage[st][c]||'—'}</td>`).join('');
        const tot = deathCauses.reduce((s,c)=>s+(d.deathsByStage[st][c]||0),0);
        return `<tr><td style="padding:7px 12px;color:${C.text};font-size:12px;border-bottom:1px solid ${C.border};white-space:nowrap">${esc(st)}</td>${cells}<td style="padding:7px 12px;color:${C.neg};font-size:12px;font-weight:700;text-align:right;border-bottom:1px solid ${C.border}">${tot}</td></tr>`;
      }).join('')}
    </table>` : '';

  // ── Top trays ──
  const trayRows = d.topTrays.map((t, i) => `<tr>
    <td style="padding:8px 12px;color:${C.muted};font-size:12px;border-bottom:1px solid ${C.border};width:30px">${i+1}</td>
    <td style="padding:8px 12px;color:${C.text};font-size:13px;font-weight:600;border-bottom:1px solid ${C.border}">${esc(t.name)}</td>
    <td style="padding:8px 12px;color:${C.accent};font-size:13px;font-weight:700;text-align:right;border-bottom:1px solid ${C.border}">${t.count.toLocaleString()}</td>
  </tr>`).join('');

  // ── Species breakdown ──
  const spTotal = d.speciesBreakdown.reduce((s,x)=>s+x.count,0)||1;
  const speciesRows = d.speciesBreakdown.map((s,i) => {
    const col = STAGE_COLORS[i % STAGE_COLORS.length];
    const pct = Math.round(s.count/spTotal*100);
    const bw  = Math.round(s.count/spTotal*100);
    return `<tr>
      <td style="padding:7px 0;color:${C.muted};font-size:13px;white-space:nowrap;width:80px">${esc(s.name)}</td>
      <td style="padding:7px 8px;width:100%">
        <div style="background:${C.border};border-radius:3px;overflow:hidden;height:14px">
          <div class="bar" style="background:${col};height:100%;width:${bw}%;min-width:2px;border-radius:3px"></div>
        </div>
      </td>
      <td style="padding:7px 0 7px 10px;color:${C.text};font-size:13px;font-weight:700;text-align:right;white-space:nowrap;width:50px">${s.count.toLocaleString()}</td>
      <td style="padding:7px 0 7px 6px;color:${C.muted};font-size:11px;white-space:nowrap;width:34px">${pct}%</td>
    </tr>`;
  }).join('');

  // ── Insights ──
  const insights = [];
  if (d.growthPct > 10)       insights.push({ icon:'📈', text:`Colony grew by <b style="color:${C.pos}">${d.growthPct}%</b> — strong breeding activity this month.` });
  else if (d.growthPct < -10) insights.push({ icon:'📉', text:`Colony contracted by <b style="color:${C.neg}">${Math.abs(d.growthPct)}%</b> — net removals exceeded additions.` });
  else                        insights.push({ icon:'📊', text:`Colony held steady: <b style="color:${C.accent}">${d.growthPct >= 0 ? '+' : ''}${d.growthPct}%</b> net change.` });
  if (d.births > 0)      insights.push({ icon:'🐣', text:`<b style="color:${C.pos}">${d.births.toLocaleString()} pinkies born</b> across ${litters} litter${litters!==1?'s':''} this month.` });
  if (d.intakes > 0)     insights.push({ icon:'📥', text:`<b style="color:${C.accent}">${d.intakes.toLocaleString()} animals added</b> via external intake.` });
  if (d.frozenCount > 0) insights.push({ icon:'❄️', text:`<b style="color:#38bdf8">${d.frozenCount.toLocaleString()} animals frozen</b> this month — stock replenished.` });
  if (d.harvestCount > 0) insights.push({ icon:'🌾', text:`<b style="color:${C.warn}">${d.harvestCount.toLocaleString()} animals harvested</b> for sale or use.` });
  if (effScore !== null && effScore < 70) insights.push({ icon:'⚠️', text:`Breeding efficiency at <b style="color:${effColor}">${effScore}%</b> — monitor mortality against birth rate.` });
  if (turnover > 20) insights.push({ icon:'🔄', text:`Turnover rate is <b style="color:${C.warn}">${turnover}%</b> — high removal activity relative to colony size.` });
  const insightRows = insights.map(it => `
    <tr><td style="padding:7px 0;vertical-align:top;font-size:16px;width:28px">${it.icon}</td>
        <td style="padding:7px 0;color:${C.text};font-size:14px;line-height:1.6">${it.text}</td></tr>`).join('');

  // ── Section header helper ──
  const sh = (icon, label) => `<div style="display:flex;align-items:center;gap:8px;margin:0 0 16px">
    <div style="font-size:15px">${icon}</div>
    <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.12em;color:${C.muted}">${label}</div>
    <div style="flex:1;height:1px;background:${C.border};margin-left:6px"></div>
  </div>`;

  // ── Population flow arrow row ──
  const inflow = d.births + d.intakes;
  const flowBar = (val, color, label) => `
    <td style="text-align:center;padding:0 4px">
      <div style="font-size:18px;font-weight:800;color:${color};font-variant-numeric:tabular-nums">${val >= 0 ? '+' : ''}${val.toLocaleString()}</div>
      <div style="font-size:10px;color:${C.muted};text-transform:uppercase;letter-spacing:.06em;margin-top:3px">${label}</div>
    </td>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>NestTrak Colony Report — ${d.monthName} ${d.year}</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;padding:0;background:${C.bg};font-family:'Segoe UI',system-ui,Arial,sans-serif;color:${C.text}}
  @keyframes barIn{from{width:0}to{width:var(--w,100%)}}
  .bar{animation:barIn .9s cubic-bezier(.4,0,.2,1) forwards}
  @keyframes fadeUp{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
  .fade{animation:fadeUp .6s ease both}
  .kpi-box{transition:box-shadow .2s}
  .kpi-box:hover{box-shadow:0 0 0 1px ${C.accent}40}
  a{color:${C.accent};text-decoration:none}
  @media(prefers-color-scheme:light){body{background:#f1f5f9;color:#1e293b}}
</style>
</head>
<body>
<table width="100%" cellpadding="0" cellspacing="0" style="background:${C.bg};min-height:100vh">
<tr><td align="center" style="padding:32px 16px">
<table width="640" cellpadding="0" cellspacing="0" style="max-width:640px;width:100%">

<!-- ═══ HEADER ═══ -->
<tr class="fade"><td style="background:${C.card};border-radius:14px 14px 0 0;border-bottom:3px solid ${C.accent};padding:36px 32px 28px;text-align:center">
  <div style="display:inline-flex;align-items:center;gap:10px;margin-bottom:14px">
    <div style="font-size:36px;line-height:1">🐀</div>
    <div style="text-align:left">
      <div style="font-size:22px;font-weight:800;letter-spacing:-.4px;color:${C.text}">NestTrak</div>
      <div style="font-size:11px;color:${C.muted};letter-spacing:.12em;text-transform:uppercase">Colony Management</div>
    </div>
  </div>
  <div style="margin-top:12px">
    <div style="font-size:17px;font-weight:700;color:${C.text}">${d.monthName} ${d.year} — Monthly Report</div>
    <div style="font-size:12px;color:${C.muted};margin-top:4px">Generated ${new Date().toLocaleDateString('en-GB',{weekday:'long',day:'2-digit',month:'long',year:'numeric'})}</div>
  </div>
</td></tr>

<!-- ═══ KPI STRIP ═══ -->
<tr class="fade"><td style="background:${C.card};border-top:1px solid ${C.border};padding:0">
  <table width="100%" cellpadding="0" cellspacing="0">
    <tr>
      <td class="kpi-box" width="25%" style="padding:20px 10px;text-align:center;border-right:1px solid ${C.border}">
        <div style="font-size:11px;color:${C.muted};text-transform:uppercase;letter-spacing:.08em;margin-bottom:8px">Live Animals</div>
        <div style="font-size:30px;font-weight:800;color:${C.accent};font-variant-numeric:tabular-nums;line-height:1">${d.popEnd.toLocaleString()}</div>
        <div style="font-size:11px;color:${C.muted};margin-top:6px">Month start: ${d.popStart.toLocaleString()}</div>
      </td>
      <td class="kpi-box" width="25%" style="padding:20px 10px;text-align:center;border-right:1px solid ${C.border}">
        <div style="font-size:11px;color:${C.muted};text-transform:uppercase;letter-spacing:.08em;margin-bottom:8px">Born</div>
        <div style="font-size:30px;font-weight:800;color:${C.pos};font-variant-numeric:tabular-nums;line-height:1">${d.births.toLocaleString()}</div>
        ${d.intakes > 0 ? `<div style="font-size:11px;color:${C.accent};margin-top:6px">+${d.intakes.toLocaleString()} intake</div>` : `<div style="font-size:11px;color:${C.muted};margin-top:6px">${litters} litter${litters!==1?'s':''}</div>`}
      </td>
      <td class="kpi-box" width="25%" style="padding:20px 10px;text-align:center;border-right:1px solid ${C.border}">
        <div style="font-size:11px;color:${C.muted};text-transform:uppercase;letter-spacing:.08em;margin-bottom:8px">Removed</div>
        <div style="font-size:30px;font-weight:800;color:${C.warn};font-variant-numeric:tabular-nums;line-height:1">${d.totalRemoved.toLocaleString()}</div>
        <div style="font-size:11px;color:${C.muted};margin-top:6px">${turnover}% turnover rate</div>
      </td>
      <td class="kpi-box" width="25%" style="padding:20px 10px;text-align:center">
        <div style="font-size:11px;color:${C.muted};text-transform:uppercase;letter-spacing:.08em;margin-bottom:8px">Net Change</div>
        <div style="font-size:30px;font-weight:800;color:${growthColor};font-variant-numeric:tabular-nums;line-height:1">${growth}</div>
        <div style="font-size:11px;color:${C.muted};margin-top:6px">${Math.abs(d.growthPct)}% ${d.growth >= 0 ? 'growth' : 'decline'}</div>
      </td>
    </tr>
  </table>
</td></tr>

<!-- ═══ POPULATION FLOW ═══ -->
<tr class="fade"><td style="background:${C.bg};padding:28px 32px">
  ${sh('🔄','Population Flow')}
  <table width="100%" cellpadding="0" cellspacing="0">
    <tr style="vertical-align:middle">
      <td style="text-align:center;padding:0 4px">
        <div style="font-size:11px;font-weight:700;color:${C.muted};text-transform:uppercase;letter-spacing:.07em;margin-bottom:6px">Month Start</div>
        <div style="background:${C.card};border:1px solid ${C.border};border-radius:10px;padding:14px 10px">
          <div style="font-size:24px;font-weight:800;color:${C.text}">${d.popStart.toLocaleString()}</div>
        </div>
      </td>
      <td style="text-align:center;color:${C.border};font-size:22px;padding:0 2px">→</td>
      ${flowBar(inflow, C.pos, 'Added')}
      <td style="text-align:center;color:${C.border};font-size:22px;padding:0 2px">→</td>
      ${flowBar(-d.totalRemoved, C.neg, 'Removed')}
      <td style="text-align:center;color:${C.border};font-size:22px;padding:0 2px">→</td>
      <td style="text-align:center;padding:0 4px">
        <div style="font-size:11px;font-weight:700;color:${C.muted};text-transform:uppercase;letter-spacing:.07em;margin-bottom:6px">Month End</div>
        <div style="background:${C.card};border:2px solid ${C.accent};border-radius:10px;padding:14px 10px">
          <div style="font-size:24px;font-weight:800;color:${C.accent}">${d.popEnd.toLocaleString()}</div>
        </div>
      </td>
    </tr>
  </table>
</td></tr>

<!-- ═══ STAGE DISTRIBUTION ═══ -->
${d.stageData.length ? `<tr class="fade"><td style="background:${C.card};border-top:1px solid ${C.border};border-bottom:1px solid ${C.border};padding:28px 32px">
  ${sh('📊','Stage Distribution')}
  <table width="100%" cellpadding="0" cellspacing="0">${stageBars}</table>
  <div style="margin-top:12px;font-size:11px;color:${C.muted}">Distribution of live animals by development stage at end of ${d.monthName}</div>
</td></tr>` : ''}

<!-- ═══ SPECIES BREAKDOWN ═══ -->
${d.speciesBreakdown.length > 1 ? `<tr class="fade"><td style="background:${C.bg};padding:28px 32px">
  ${sh('🧬','Species Breakdown')}
  <table width="100%" cellpadding="0" cellspacing="0">${speciesRows}</table>
</td></tr>` : ''}

<!-- ═══ REMOVAL BREAKDOWN ═══ -->
${d.totalRemoved > 0 ? `<tr class="fade"><td style="background:${C.card};border-top:1px solid ${C.border};border-bottom:1px solid ${C.border};padding:28px 32px">
  ${sh('📤','Removal Breakdown')}
  <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid ${C.border};border-radius:8px;overflow:hidden">${reasonRows}</table>
</td></tr>` : ''}

<!-- ═══ DEATHS ═══ -->
${deathStages.length ? `<tr class="fade"><td style="background:${C.bg};padding:28px 32px">
  ${sh('💀','Mortality by Stage &amp; Cause')}
  <div style="border:1px solid ${C.border};border-radius:8px;overflow:hidden">${deathSection}</div>
  <div style="margin-top:10px;font-size:11px;color:${C.muted}">Total deaths this month: <b style="color:${C.neg}">${totalDeaths.toLocaleString()}</b>${effScore !== null ? ` · Breeding efficiency: <b style="color:${effColor}">${effScore}%</b>` : ''}</div>
</td></tr>` : ''}

<!-- ═══ FROZEN STOCK ═══ -->
${d.frozenCount > 0 ? `<tr class="fade"><td style="background:${C.card};border-top:1px solid ${C.border};border-bottom:1px solid ${C.border};padding:28px 32px">
  ${sh('❄️','Frozen Stock Activity')}
  <table width="100%" cellpadding="0" cellspacing="0">
    <tr>
      <td width="50%" style="text-align:center;padding:16px;background:rgba(56,189,248,.07);border-radius:10px;border:1px solid rgba(56,189,248,.2)">
        <div style="font-size:28px;font-weight:800;color:#38bdf8">${d.frozenCount.toLocaleString()}</div>
        <div style="font-size:11px;color:${C.muted};margin-top:4px;text-transform:uppercase;letter-spacing:.06em">Frozen This Month</div>
      </td>
    </tr>
  </table>
</td></tr>` : ''}

<!-- ═══ TOP TRAYS ═══ -->
${d.topTrays.length ? `<tr class="fade"><td style="background:${C.bg};padding:28px 32px">
  ${sh('🏆','Most Active Trays')}
  <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid ${C.border};border-radius:8px;overflow:hidden">
    <tr style="background:${C.border}">
      <td style="padding:8px 12px;color:${C.muted};font-size:10px;text-transform:uppercase;letter-spacing:.07em;width:30px">#</td>
      <td style="padding:8px 12px;color:${C.muted};font-size:10px;text-transform:uppercase;letter-spacing:.07em">Tray</td>
      <td style="padding:8px 12px;color:${C.muted};font-size:10px;text-transform:uppercase;letter-spacing:.07em;text-align:right">Removals</td>
    </tr>
    ${trayRows}
  </table>
</td></tr>` : ''}

<!-- ═══ INSIGHTS ═══ -->
<tr class="fade"><td style="background:${C.card};border-top:1px solid ${C.border};border-bottom:1px solid ${C.border};padding:28px 32px">
  ${sh('💡','Monthly Insights')}
  <table width="100%" cellpadding="0" cellspacing="0">${insightRows}</table>
</td></tr>

<!-- ═══ FOOTER ═══ -->
<tr><td style="background:${C.card};border-radius:0 0 14px 14px;padding:20px 32px;text-align:center;border-top:1px solid ${C.border}">
  <div style="font-size:12px;color:${C.muted}">Generated by <span style="color:${C.accent};font-weight:700">NestTrak</span> · The Liana Trust Colony Management</div>
  <div style="font-size:11px;color:${C.border};margin-top:4px">${d.monthName} ${d.year} · Precision record-keeping for professional breeders</div>
</td></tr>

</table>
</td></tr>
</table>

<script>
// Animate bar widths via CSS custom properties (browser-only; ignored by email clients)
document.querySelectorAll('.bar').forEach(el => {
  const w = el.style.width;
  el.style.setProperty('--w', w);
  el.style.width = '0';
  requestAnimationFrame(() => { el.style.width = w; });
});
// Animated counter for KPI numbers
document.querySelectorAll('[data-count]').forEach(el => {
  const target = parseInt(el.dataset.count, 10);
  let start = 0; const dur = 1200; const t0 = performance.now();
  const tick = now => {
    const p = Math.min((now - t0) / dur, 1);
    el.textContent = Math.round(start + (target - start) * (1 - Math.pow(1-p,3))).toLocaleString();
    if (p < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
});
</script>
</body></html>`;
}

function newCohortCount(d) {
  const startYMD = toYMD(new Date(d.year, d.month - 1, 1));
  const endYMD   = toYMD(new Date(d.year, d.month, 0));
  return live('cohorts').filter(c => { const dt = normYMD(c.birthDate); return dt >= startYMD && dt <= endYMD; }).length;
}

function generateAnnualReportHTML(d) {
  const maxPop = Math.max(...d.months.map(m => m.popEnd), 1);

  const barCells = d.months.map((m, i) => {
    const h = Math.max(4, Math.round((m.popEnd / maxPop) * 80));
    const isPeak = m.popEnd === d.peakMonth.popEnd;
    return `
      <td style="vertical-align:bottom;text-align:center;padding:0 2px">
        <div style="background:${isPeak?'#a78bfa':'#312e81'};height:${h}px;border-radius:3px 3px 0 0;min-width:28px"></div>
        <div style="color:#64748b;font-size:9px;margin-top:4px;white-space:nowrap">${MONTH_SHORT[i]}</div>
        ${m.popEnd > 0 ? `<div style="color:${isPeak?'#a78bfa':'#475569'};font-size:9px;font-weight:700">${m.popEnd.toLocaleString()}</div>` : '<div style="font-size:9px">&nbsp;</div>'}
      </td>`;
  }).join('');

  const monthRows = d.months.map(m => {
    const netColor = m.growth > 0 ? '#22c55e' : m.growth < 0 ? '#ef4444' : '#94a3b8';
    return `
      <tr>
        <td style="padding:8px 12px;color:#94a3b8;font-size:12px;border-bottom:1px solid #1e2035;white-space:nowrap">${m.monthName}</td>
        <td style="padding:8px 12px;color:#34d399;font-size:12px;text-align:right;border-bottom:1px solid #1e2035;font-weight:600">${m.births||'—'}${m.intakes>0?`<span style="color:#60a5fa;font-size:10px;margin-left:4px">(+${m.intakes}i)</span>`:''}</td>
        <td style="padding:8px 12px;color:#fb923c;font-size:12px;text-align:right;border-bottom:1px solid #1e2035;font-weight:600">${m.totalRemoved||'—'}</td>
        <td style="padding:8px 12px;color:#2dd4bf;font-size:12px;text-align:right;border-bottom:1px solid #1e2035;font-weight:600">${m.frozenCount||'—'}</td>
        <td style="padding:8px 12px;font-size:12px;text-align:right;border-bottom:1px solid #1e2035;font-weight:700;color:${netColor}">${m.growth>=0?'+':''}${m.growth}</td>
      </tr>`;
  }).join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>NestTrak Annual Summary &mdash; ${d.year}</title>
</head>
<body style="margin:0;padding:0;background:#0a0a14;font-family:'Segoe UI',Arial,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#0a0a14">
  <tr><td align="center" style="padding:28px 16px">
    <table width="640" cellpadding="0" cellspacing="0" style="max-width:640px;width:100%">

      <!-- Header -->
      <tr><td style="background:linear-gradient(135deg,#1e40af 0%,#7c3aed 50%,#db2777 100%);border-radius:16px 16px 0 0;padding:44px 32px 36px;text-align:center">
        <div style="font-size:52px;line-height:1;margin-bottom:12px">&#x1F4CA;</div>
        <h1 style="margin:0 0 8px;color:#fff;font-size:26px;font-weight:800;letter-spacing:-0.5px">Annual Colony Summary</h1>
        <p style="margin:0;color:rgba(255,255,255,0.85);font-size:15px">${d.year} &middot; Full Year Overview</p>
      </td></tr>

      <!-- Annual totals -->
      <tr><td style="background:#111127;padding:0">
        <table width="100%" cellpadding="0" cellspacing="0">
          <tr>
            <td width="25%" style="padding:22px 10px;text-align:center;border-right:1px solid #1e2035">
              <div style="font-size:28px;font-weight:800;color:#a78bfa;font-variant-numeric:tabular-nums">${d.currentPop.toLocaleString()}</div>
              <div style="font-size:10px;color:#64748b;text-transform:uppercase;letter-spacing:.07em;margin-top:5px">Current Pop.</div>
            </td>
            <td width="25%" style="padding:22px 10px;text-align:center;border-right:1px solid #1e2035">
              <div style="font-size:28px;font-weight:800;color:#34d399;font-variant-numeric:tabular-nums">${d.totalBirths.toLocaleString()}</div>
              <div style="font-size:10px;color:#64748b;text-transform:uppercase;letter-spacing:.07em;margin-top:5px">Total Born</div>
            </td>
            <td width="25%" style="padding:22px 10px;text-align:center;border-right:1px solid #1e2035">
              <div style="font-size:28px;font-weight:800;color:#fb923c;font-variant-numeric:tabular-nums">${d.totalRemoved.toLocaleString()}</div>
              <div style="font-size:10px;color:#64748b;text-transform:uppercase;letter-spacing:.07em;margin-top:5px">Total Removed</div>
            </td>
            <td width="25%" style="padding:22px 10px;text-align:center">
              <div style="font-size:28px;font-weight:800;color:#2dd4bf;font-variant-numeric:tabular-nums">${d.totalFrozen.toLocaleString()}</div>
              <div style="font-size:10px;color:#64748b;text-transform:uppercase;letter-spacing:.07em;margin-top:5px">Frozen</div>
            </td>
          </tr>
        </table>
      </td></tr>

      <!-- Population chart -->
      <tr><td style="background:#0f0f1e;padding:24px 28px">
        <h2 style="margin:0 0 16px;color:#e2e8f0;font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:.1em">&#128200; Population by Month</h2>
        <div style="overflow-x:auto">
          <table cellpadding="0" cellspacing="0" style="min-width:100%">
            <tr style="vertical-align:bottom;height:92px">${barCells}</tr>
          </table>
        </div>
      </td></tr>

      <!-- Year highlights -->
      <tr><td style="background:#111127;padding:24px 28px">
        <h2 style="margin:0 0 12px;color:#e2e8f0;font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:.1em">&#127942; Year Highlights</h2>
        <ul style="margin:0;padding-left:18px">
          <li style="margin:7px 0;color:#cbd5e1;line-height:1.65;font-size:14px">Peak population of <b style="color:#a78bfa">${d.peakMonth.popEnd.toLocaleString()}</b> in <b>${d.peakMonth.monthName}</b></li>
          <li style="margin:7px 0;color:#cbd5e1;line-height:1.65;font-size:14px">Most active month: <b>${d.mostActiveMonth.monthName}</b> with <b style="color:#fb923c">${d.mostActiveMonth.totalRemoved.toLocaleString()}</b> removals</li>
          <li style="margin:7px 0;color:#cbd5e1;line-height:1.65;font-size:14px">Total throughput — <b style="color:#34d399">${d.totalBirths.toLocaleString()} born</b> &middot; <b style="color:#fb923c">${d.totalRemoved.toLocaleString()} removed</b></li>
          ${d.totalFrozen > 0 ? `<li style="margin:7px 0;color:#cbd5e1;line-height:1.65;font-size:14px"><b style="color:#2dd4bf">${d.totalFrozen.toLocaleString()}</b> animals added to freezer across the year</li>` : ''}
        </ul>
      </td></tr>

      <!-- Month-by-month table -->
      <tr><td style="background:#0f0f1e;padding:24px 28px">
        <h2 style="margin:0 0 12px;color:#e2e8f0;font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:.1em">&#128197; Month-by-Month</h2>
        <div style="overflow-x:auto">
          <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #1e2035;border-radius:8px;overflow:hidden;min-width:420px">
            <tr style="background:#1e2035">
              <th style="padding:9px 12px;color:#64748b;font-size:10px;text-align:left;text-transform:uppercase;letter-spacing:.07em">Month</th>
              <th style="padding:9px 12px;color:#64748b;font-size:10px;text-align:right;text-transform:uppercase;letter-spacing:.07em">Born</th>
              <th style="padding:9px 12px;color:#64748b;font-size:10px;text-align:right;text-transform:uppercase;letter-spacing:.07em">Removed</th>
              <th style="padding:9px 12px;color:#64748b;font-size:10px;text-align:right;text-transform:uppercase;letter-spacing:.07em">Frozen</th>
              <th style="padding:9px 12px;color:#64748b;font-size:10px;text-align:right;text-transform:uppercase;letter-spacing:.07em">Net</th>
            </tr>
            ${monthRows}
          </table>
        </div>
      </td></tr>

      <!-- Footer -->
      <tr><td style="background:#060610;border-radius:0 0 16px 16px;padding:22px 28px;text-align:center">
        <p style="margin:0 0 4px;color:#475569;font-size:12px">Generated by <b style="color:#7c3aed">NestTrak</b> &middot; ${new Date().toLocaleDateString('en-GB',{day:'2-digit',month:'short',year:'numeric'})}</p>
        <p style="margin:0;color:#334155;font-size:11px">Precision colony management for professional breeders</p>
      </td></tr>

    </table>
  </td></tr>
</table>
</body></html>`;
}

/* --- Actions --- */

function generateAndPreviewReport() {
  const type  = $('#rpt-type')?.value || 'monthly';
  const month = parseInt($('#rpt-month')?.value || new Date().getMonth() + 1, 10);
  const year  = parseInt(
    type === 'annual'
      ? ($('#rpt-year2')?.value || new Date().getFullYear())
      : ($('#rpt-year')?.value  || new Date().getFullYear()),
    10
  );

  const emailsVal = $('#rpt-emails')?.value?.trim();
  if (emailsVal) { state.meta.reportEmails = emailsVal; saveState(); }

  const data = type === 'annual' ? buildAnnualData(year) : buildMonthlyData(year, month);
  _reportHTML = type === 'annual' ? generateAnnualReportHTML(data) : generateMonthlyReportHTML(data);

  const frame = $('#rpt-frame');
  if (frame) {
    frame.srcdoc = _reportHTML;
  }
  $('#rpt-preview-wrap').style.display = '';

  const sb = $('#rpt-send-btn');
  if (sb) { sb.style.opacity = '1'; sb.style.pointerEvents = ''; }
  toast('Report generated');
}

function sendReportEmail(triggerEl) {
  if (!_reportHTML) return toast('Generate a report first', true);
  const emailsRaw = ($('#rpt-emails')?.value || '').trim();
  if (!emailsRaw) return toast('Enter at least one email address', true);
  const emails = emailsRaw.split(',').map(e => e.trim()).filter(Boolean);
  if (!emails.length) return toast('Enter valid email addresses', true);

  const type  = $('#rpt-type')?.value || 'monthly';
  const month = parseInt($('#rpt-month')?.value || new Date().getMonth() + 1, 10);
  const year  = parseInt(
    type === 'annual'
      ? ($('#rpt-year2')?.value || new Date().getFullYear())
      : ($('#rpt-year')?.value  || new Date().getFullYear()),
    10
  );
  const subject = type === 'annual'
    ? `NestTrak Annual Summary — ${year}`
    : `NestTrak Colony Report — ${MONTH_NAMES[month - 1]} ${year}`;

  if (!state.meta.scriptUrl) {
    const body = encodeURIComponent('This report is best viewed in HTML. Please use NestTrak to regenerate.');
    window.open(`mailto:${emails.join(',')}?subject=${encodeURIComponent(subject)}&body=${body}`);
    return toast('No Apps Script URL — opened mailto instead');
  }

  if (triggerEl) { triggerEl.textContent = 'Sending…'; triggerEl.style.pointerEvents = 'none'; }

  fetch(state.meta.scriptUrl, {
    method:  'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body:    JSON.stringify({ action: 'sendReport', to: emails, subject, html: _reportHTML })
  })
  .then(r => r.json())
  .then(resp => {
    if (resp.ok) toast(`&#9993; Report sent to ${emails.join(', ')}`);
    else throw new Error(resp.error || 'Unknown error');
  })
  .catch(err => toast(`Send failed: ${err.message}`, true))
  .finally(() => {
    if (triggerEl) { triggerEl.textContent = '✉ Send Report'; triggerEl.style.pointerEvents = ''; }
  });
}

/* ------------------------------------------------------------------ *
 *  Report schedule helpers
 * ------------------------------------------------------------------ */
const SCHEDULE_MS = { weekly: 7*86400000, monthly: 30*86400000, yearly: 365*86400000 };

function _reportNextDueLabel() {
  const s = state.meta.reportSchedule;
  if (!s || s === 'off') return null;
  const ms   = SCHEDULE_MS[s];
  const last = state.meta.reportLastSent || 0;
  const due  = new Date(last + ms);
  return due <= new Date() ? 'Overdue — will send on next open' : due.toLocaleDateString('en-GB', { day:'2-digit', month:'short', year:'numeric' });
}

function _rptSaveSettings() {
  const emails   = $('#rpt-emails')?.value?.trim()   || '';
  const schedule = $('#rpt-schedule')?.value          || 'off';
  state.meta.reportEmails   = emails;
  state.meta.reportSchedule = schedule;
  saveState();
  toast('Report settings saved');
  renderReports();
}

function _rptSendNow(btn) {
  const emailsRaw = ($('#rpt-emails')?.value || state.meta.reportEmails || '').trim();
  if (emailsRaw) { state.meta.reportEmails = emailsRaw; saveState(); }
  const emails = emailsRaw.split(',').map(e => e.trim()).filter(Boolean);
  if (!emails.length) return toast('Enter at least one email address', true);

  const now = new Date();
  const d   = buildMonthlyData(now.getFullYear(), now.getMonth() + 1);
  const html = generateMonthlyReportHTML(d);
  const subject = `NestTrak Colony Report — ${d.monthName} ${d.year}`;

  if (btn) { btn.textContent = 'Sending…'; btn.style.pointerEvents = 'none'; }

  _sendReportHtml(emails, subject, html)
    .then(() => {
      state.meta.reportLastSent = Date.now();
      saveState();
      toast(`Report sent to ${emails.join(', ')}`);
      renderReports();
    })
    .catch(err => toast(`Send failed: ${err.message}`, true))
    .finally(() => { if (btn) { btn.textContent = '✉ Send now'; btn.style.pointerEvents = ''; } });
}

function _sendReportHtml(emails, subject, html) {
  if (!state.meta.scriptUrl) {
    const body = encodeURIComponent('This report is best viewed in HTML. Please use NestTrak to regenerate.');
    window.open(`mailto:${emails.join(',')}?subject=${encodeURIComponent(subject)}&body=${body}`);
    return Promise.resolve();
  }
  return fetch(state.meta.scriptUrl, {
    method:  'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body:    JSON.stringify({ action: 'sendReport', to: emails, subject, html, key: (_apiKey || state.meta.scriptApiKey) || undefined })
  }).then(r => r.json()).then(resp => {
    if (!resp.ok) throw new Error(resp.error || 'Unknown error');
  });
}

function checkAutoReport() {
  const s = state.meta.reportSchedule;
  if (!s || s === 'off') return;
  const emails = (state.meta.reportEmails || '').split(',').map(e => e.trim()).filter(Boolean);
  if (!emails.length) return;
  const ms   = SCHEDULE_MS[s];
  const last = state.meta.reportLastSent || 0;
  if ((Date.now() - last) < ms) return;

  const now  = new Date();
  // Fix C2b/C11: always build the previous *complete* month, never the current partial month.
  // e.g. if today is 17 Dec, the auto-report covers November, not the incomplete December.
  const prevMonthDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const d    = buildMonthlyData(prevMonthDate.getFullYear(), prevMonthDate.getMonth() + 1);
  const html = generateMonthlyReportHTML(d);
  const subject = `NestTrak Auto-Report — ${d.monthName} ${d.year}`;

  _sendReportHtml(emails, subject, html).then(() => {
    state.meta.reportLastSent = Date.now();
    saveState();
    console.log('Auto-report sent');
  }).catch(err => console.warn('Auto-report failed:', err));
}

/* ------------------------------------------------------------------ *
 *  Boot
 * ------------------------------------------------------------------ */
/* ------------------------------------------------------------------ *
 *  i18n — apply current language to static DOM elements
 * ------------------------------------------------------------------ */
function applyTranslations() {
  // Tab buttons (nav bar)
  $$('[data-tab]').forEach(el => {
    const key = 'tab_' + el.dataset.tab;
    if (I18N[key]) el.textContent = t(key);
  });
  // "More ···" button
  const moreBtn = document.getElementById('tab-more-btn');
  if (moreBtn) moreBtn.textContent = t('tab_more');
  // More-sheet item labels
  $$('.more-item span').forEach(span => {
    const tab = span.closest('.more-item')?.dataset.tab;
    if (tab && I18N['tab_' + tab]) span.textContent = t('tab_' + tab);
  });
  // "More sections" heading
  const moreLabel = document.querySelector('.more-sheet-label');
  if (moreLabel) moreLabel.textContent = t('more_sections');
  // Pending-banner upload button
  $$('[data-act="upload-changes"]').forEach(btn => { btn.textContent = t('upload_changes'); });
  // Notifications panel title
  const notifTitle = document.querySelector('.notif-panel-title');
  if (notifTitle) notifTitle.textContent = t('tab_notifications');
  // Tray search placeholder
  const traySearch = document.getElementById('tray-search');
  if (traySearch) traySearch.placeholder = t('search_trays');
  // Update month arrays for reports/charts
  MONTH_NAMES = [t('mon_jan'),t('mon_feb'),t('mon_mar'),t('mon_apr'),t('mon_may'),t('mon_jun'),
                 t('mon_jul'),t('mon_aug'),t('mon_sep'),t('mon_oct'),t('mon_nov'),t('mon_dec')];
  MONTH_SHORT = [t('mon_jan_s'),t('mon_feb_s'),t('mon_mar_s'),t('mon_apr_s'),t('mon_may_s'),t('mon_jun_s'),
                 t('mon_jul_s'),t('mon_aug_s'),t('mon_sep_s'),t('mon_oct_s'),t('mon_nov_s'),t('mon_dec_s')];
  // Set html lang attribute for CSS font targeting
  document.documentElement.lang = getLang();
}

function init() {
  loadState();

  // One-time migration: move API key from localStorage state into IndexedDB.
  // Falls back gracefully — _apiKey stays '' until IDB resolves, and sync
  // functions use state.meta.scriptApiKey as a read-only fallback.
  (async () => {
    try {
      const migrated = state.meta.scriptApiKey;
      if (migrated) {
        await _idbSetKey(migrated);
        delete state.meta.scriptApiKey;
        saveState();
      }
      _apiKey = await _idbGetKey();
    } catch(e) {}
  })();

  migrateFrozenIntakeSpecies();
  migrateTraySexData();
  migrateTrayNamePrefixes();
  migrateTrayHRenumber();

  // Layer 2: session snapshot — save state at boot so mid-session corruption is recoverable
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) sessionStorage.setItem(LS_KEY + '.session', raw);
  } catch(e) {}

  // Run notification check shortly after boot (non-blocking)
  setTimeout(checkDueNotifications, 2000);
  initHistory();
  $$('.tab').forEach(t => t.onclick = () => switchTab(t.dataset.tab));
  document.addEventListener('click', onClick);

  // Notification bell
  const bellBtn  = $('#notif-bell');
  const notifClose = $('#notif-close');
  const notifBack  = $('#notif-backdrop');
  if (bellBtn)   bellBtn.addEventListener('click', () => {
    const panel = $('#notif-panel');
    if (panel && !panel.hidden) closeNotifPanel(); else openNotifPanel();
  });
  if (notifClose) notifClose.addEventListener('click', closeNotifPanel);
  if (notifBack)  notifBack.addEventListener('click',  closeNotifPanel);

  // Auto-sync triggers
  window.addEventListener('online',  () => { renderSync(); if (pendingCount() === 0) pullFromSheets(); });
  window.addEventListener('offline', renderSync);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && navigator.onLine && state.meta.scriptUrl) {
      // Returning to the app is a user signal to retry — clear the fail counter
      if ((state.meta.syncFailCount || 0) >= SYNC_FAIL_PAUSE) {
        state.meta.syncFailCount = 0;
        saveState();
        renderSync();
      }
      if (pendingCount() === 0) pullFromSheets();
    }
  });
  setInterval(() => {
    if (!navigator.onLine || !state.meta.scriptUrl || syncing || pendingCount() > 0) return;
    if ((state.meta.syncFailCount || 0) >= SYNC_FAIL_PAUSE) return; // back off after repeated failures
    pullFromSheets();
  }, AUTO_PULL_MS);

  render();
  applyTranslations();
  if (state.meta.scriptUrl && navigator.onLine) {
    if (!state.meta.lastSync) {
      toast(t('loading_sheets'));
      pullFromSheets(0); // fresh/wiped device — pull everything, never pushes
    } else {
      pullFromSheets(); // normal: pull changes since lastSync
    }
  }
  setTimeout(checkAutoReport, 5000); // check after initial sync settles

  // Floating action button — quick add
  const fab = document.createElement('button');
  fab.className = 'fab'; fab.title = 'Quick add'; fab.textContent = '+';
  fab.onclick = () => { showTrayFabMenu(); };
  fab.style.display = activeTab === 'trays' ? '' : 'none';
  document.body.appendChild(fab);

  // More sheet (H-02)
  const moreSheet = document.getElementById('more-sheet');
  const moreSheetBd = document.getElementById('more-sheet-bd');
  const moreBtn = document.getElementById('tab-more-btn');
  if (moreBtn) moreBtn.addEventListener('click', () => { if (moreSheet) moreSheet.hidden = false; });
  if (moreSheetBd) moreSheetBd.addEventListener('click', () => { moreSheet.hidden = true; });
  $$('.more-item').forEach(item => item.addEventListener('click', () => {
    switchTab(item.dataset.tab);
    if (moreSheet) moreSheet.hidden = true;
  }));

  // Swipe left/right to navigate primary tabs (M-06)
  (function initSwipe() {
    const primaryTabs = ['dashboard', 'trays', 'charts', 'freezer'];
    const appEl = document.getElementById('app');
    let tx = 0, ty = 0, swiping = false;
    appEl.addEventListener('touchstart', e => {
      if (e.touches.length !== 1) return;
      tx = e.touches[0].clientX; ty = e.touches[0].clientY; swiping = true;
    }, { passive: true });
    appEl.addEventListener('touchmove', e => {
      if (!swiping) return;
      if (Math.abs(e.touches[0].clientY - ty) > Math.abs(e.touches[0].clientX - tx) + 12) swiping = false;
    }, { passive: true });
    appEl.addEventListener('touchend', e => {
      if (!swiping) return;
      swiping = false;
      const dx = e.changedTouches[0].clientX - tx;
      const dy = e.changedTouches[0].clientY - ty;
      if (Math.abs(dx) > 60 && Math.abs(dy) < 40) {
        const i = primaryTabs.indexOf(activeTab);
        if (i === -1) return;
        if (dx < 0 && i < primaryTabs.length - 1) switchTab(primaryTabs[i + 1]);
        if (dx > 0 && i > 0) switchTab(primaryTabs[i - 1]);
      }
    }, { passive: true });
  })();

  // Pull-to-refresh (M-07)
  (function initPTR() {
    const appEl = document.getElementById('app');
    let startY = 0, pulling = false, ptr = null;
    function getPtr() {
      if (!ptr) { ptr = document.createElement('div'); ptr.className = 'ptr-indicator'; document.body.appendChild(ptr); }
      return ptr;
    }
    appEl.addEventListener('touchstart', e => {
      if (appEl.scrollTop === 0 && e.touches.length === 1) { startY = e.touches[0].clientY; pulling = true; }
    }, { passive: true });
    appEl.addEventListener('touchmove', e => {
      if (!pulling) return;
      const dy = e.touches[0].clientY - startY;
      if (dy > 10) {
        const ind = getPtr();
        ind.style.opacity = Math.min(dy / 72, 1);
        ind.textContent = dy > 72 ? t('ptr_release') : t('ptr_pull');
      }
    }, { passive: true });
    appEl.addEventListener('touchend', e => {
      if (!pulling) return;
      pulling = false;
      const dy = e.changedTouches[0].clientY - startY;
      if (ptr) ptr.style.opacity = '0';
      if (dy > 72) {
        if (state.meta.scriptUrl && navigator.onLine) {
          toast(t('syncing'));
          Promise.resolve(pullFromSheets()).then(() => toast(t('sync_ok')));
        } else if (pendingCount() > 0) {
          uploadChanges();
        } else {
          toast('Up to date');
        }
      }
    }, { passive: true });
  })();

  // Long-press on tray cards → quick-action sheet (L-02)
  (function initLongPress() {
    let lpt = null, lx = 0, ly = 0;
    function cancelLp() { clearTimeout(lpt); lpt = null; }
    document.addEventListener('touchstart', e => {
      const el = e.target.closest('[data-act="open-tray"]');
      if (!el) return;
      const trayId = el.dataset.id;
      lx = e.touches[0].clientX; ly = e.touches[0].clientY;
      lpt = setTimeout(() => {
        lpt = null;
        if (navigator.vibrate) navigator.vibrate(60);
        const tray = byId('trays', trayId);
        if (!tray) return;
        openModal(esc(tray.name) || t('tray'), `
          <div style="display:flex;flex-direction:column;gap:10px">
            <button class="btn primary" data-act="quick-tray-remove" data-id="${trayId}">Remove</button>
            <button class="btn secondary" data-act="edit-tray" data-id="${trayId}">${t('edit_tray_btn')}</button>
          </div>`);
      }, 500);
    }, { passive: true });
    document.addEventListener('touchend',   cancelLp, { passive: true });
    document.addEventListener('touchcancel', cancelLp, { passive: true });
    document.addEventListener('touchmove', e => {
      if (!lpt) return;
      const dx = e.touches[0].clientX - lx, dy = e.touches[0].clientY - ly;
      if (Math.abs(dx) > 8 || Math.abs(dy) > 8) cancelLp();
    }, { passive: true });
  })();

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(()=>{});
}

document.addEventListener('DOMContentLoaded', () => {
  if (!localStorage.getItem('rbm.lang')) {
    // First open — show language picker; init() fires inside selectLang()
    document.getElementById('lang-picker').hidden = false;
  } else {
    init();
  }
});
