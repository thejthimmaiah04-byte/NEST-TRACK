/* =========================================================================
   Rodent Breeding Monitor — offline-first tracker with Google Sheets sync
   ========================================================================= */

'use strict';

/* ------------------------------------------------------------------ *
 *  Constants & helpers
 * ------------------------------------------------------------------ */
// A trial copy (a web address with "trial" in it) keeps its own storage, so it can never touch the live app's data on the same phone.
const TRIAL           = /trial/i.test(location.pathname) ? '.trial' : '';
const LS_KEY          = 'rbm.state.v1' + TRIAL;

/* ── IndexedDB mirror (Layer 1 redundancy) ────────────────────────────────── *
 * Writes alongside localStorage so either store can recover the other.
 * All calls are fire-and-forget; IDB errors never block the UI.            */
const IDB_NAME  = 'rattrack-v1' + TRIAL;
const IDB_STORE = 'state';
const IDB_KEYS  = 'keys';    // object store for API key — never touches localStorage
let _idb = null;
const IDB_HIST  = 'history'; // object store name for version snapshots
const HIST_MAX  = 10;        // rolling window — one slot per day, 10 days

// Runtime cache for the API key loaded from IndexedDB.
// Kept in memory only — never serialised into state or localStorage.
let _apiKey = '';
let _keyReady = Promise.resolve(); // resolves once the key has been read; syncing waits for it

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
  _snapshotTimer = setTimeout(() => _commitSnapshot(label), 5000);
}

function _commitSnapshot(label) {
  _snapshotTimer = null;
  const raw = JSON.stringify(state);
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
          <button class="btn sm" data-act="restore-version" data-datekey="${esc(e.dateKey || today)}">${state.meta.scriptUrl ? L('Save as a file','ಫೈಲ್ ಉಳಿಸಿ') : L('Restore','ಮರುಸ್ಥಾಪಿಸಿ')}</button>
        </div>`;
      }).join('');
    };
    req.onerror = () => { container.innerHTML = '<p class="small muted">Could not load history.</p>'; };
  }).catch(() => { container.innerHTML = '<p class="small muted">IndexedDB unavailable.</p>'; });
}
function idbPut(key, value, done) {
  _openIDB().then(db => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put(value, key);
    if (done) tx.oncomplete = done;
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
const STAGE_HEX       = ['#f28cb1','#f0e442','#56b4e9','#e69f00','#00c495'];
const SYNC_DEBOUNCE   = 4000;   // ms after last edit before auto-uploading
const AUTO_PULL_MS    = 300000; // background pull interval (5 min — visibilitychange handles freshness)
const SYNC_TIMEOUT_MS = 45000;  // Apps Script cold-start can take 30-40s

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
function fmtTimestamp(ms) { const d = new Date(ms); return Core.nice(Core.dn(d)) + ', ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); }


function stageColor(i) { return `var(${STAGE_COLORS[i % STAGE_COLORS.length]})`; }

/* ------------------------------------------------------------------ *
 *  State
 * ------------------------------------------------------------------ */
const ENTITIES = ['species','shelves','trays','cohorts','removals','frozen_uses','events'];
// Separate key so scriptUrl survives rbm.state.v1 wipes (browser clear-data, etc.)
const LS_SCRIPT_URL_KEY = 'rbm.scriptUrl' + TRIAL;

let state = {
  species:[], shelves:[], trays:[], cohorts:[], removals:[], frozen_uses:[], events:[],
  meta: { scriptUrl:'', lastSync:0, forecastWeeks:8 },
  pending: {},          // only what an app version before 201 had waiting
  outbox: [], held: []  // see sync.js
};

const _applyRaw = raw => _applyState(JSON.parse(raw));
function _applyState(p) {
  state = Object.assign(state, p);
  dropIndex();
  for (const e of ENTITIES) state[e] = state[e] || [];
  state.meta    = Object.assign({ scriptUrl:'', lastSync:0, forecastWeeks:8 }, state.meta);
  state.pending = state.pending || {}; state.outbox = state.outbox || []; state.held = state.held || [];
  resetShadow();
  // Restore scriptUrl from its dedicated key if the main state was wiped
  if (!state.meta.scriptUrl) {
    state.meta.scriptUrl = localStorage.getItem(LS_SCRIPT_URL_KEY) || '';
  }
}

/* ── How entries are kept on the phone ─────────────────────────────────────── *
 * LS_WAIT  small and written at once, before the screen says "saved": entries not yet in the Sheet.
 * IDB main the full copy, written a moment later (plenty of room).
 * LS_KEY   a second full copy while it is small enough to fit.
 * Each write raises state.n, so at start the newest readable copy wins and waiting entries go back on top. */
const LS_WAIT = 'rbm.wait' + TRIAL, LS_MAX = 2000000;
let _fullTimer = null, _idbGood = false;
const _parse = raw => { try { const p = JSON.parse(raw); return p && typeof p === 'object' ? p : null; } catch { return null; } };
const _lsGet = k => { try { return localStorage.getItem(k); } catch { return null; } };
const _lsPut = (k, v) => { try { localStorage.setItem(k, v); return true; } catch { return false; } };

async function loadState() {
  const raw = _lsGet(LS_KEY), a = _parse(raw), w = _parse(_lsGet(LS_WAIT)); let b = null;
  if (!a || (w && w.n > (a.n || 0))) b = _parse(await (a ? Promise.race([idbGet('main'), new Promise(r => setTimeout(r, 3000, null))]) : idbGet('main'))); // usually not needed, so the app opens at once. A database that does not answer must not hold up the start
  if (raw && !a) _lsPut(LS_KEY + '.damaged', raw);
  pickState(a, b, w);
  if (a || b) _saveFull(); // never write an empty copy over one that could not be read just now
}
function pickState(a, b, w) {
  const best = [a, b].filter(Boolean).sort((p, q) => (q.n || 0) - (p.n || 0))[0];
  if (best) _applyState(best);
  if (w && Array.isArray(w.outbox) && (!best || w.n > (best.n || 0))) { // stopped between the two writes: put the newest entries back
    const have = new Set(state.outbox.concat(state.held.map(h => h.op)).map(o => o.id));
    state.meta = Object.assign(state.meta, w.meta, { lastSync: 0 }); // and fetch the whole Sheet again, to be sure nothing is missing
    state.outbox = w.outbox; state.held = w.held || []; state.n = w.n;
    w.outbox.forEach(op => { if (!have.has(op.id)) op.ch.forEach(c => {
      let r = state[c.e].find(q => q.id === c.id); if (!r && c.isNew) state[c.e].push(r = { id: c.id, deleted: false, updatedAt: op.at });
      if (r) applyChange(r, c);
    }); });
    dropIndex(); resetShadow();
  }
  if (!state.meta.scriptUrl) state.meta.scriptUrl = _lsGet(LS_SCRIPT_URL_KEY) || '';
}

function _doSave() { // every entry is on the phone before the screen says "saved". Returns false if it is not
  if (_asleep) return true;
  state.n = (state.n || 0) + 1;
  const wait = JSON.stringify({ n: state.n, app: APP_V, meta: state.meta, outbox: state.outbox, held: state.held });
  let ok = _lsPut(LS_WAIT, wait);
  if (!ok) { // full: give up the spare copies, never the entries
    try { ['.pre-import', '.pre-restore', '.damaged'].forEach(k => localStorage.removeItem(LS_KEY + k)); if (_idbGood) localStorage.removeItem(LS_KEY); } catch {}
    ok = _lsPut(LS_WAIT, wait);
  }
  if (state.meta.scriptUrl) _lsPut(LS_SCRIPT_URL_KEY, state.meta.scriptUrl);
  idbPut('wait', wait); // the service worker sends from here when the app is closed
  if (ok) _later(); else { _saveFull(); toast(L('This phone’s storage is full. Keep the app open with signal until it says “Up to date”. Do not enter it again.', 'ಫೋನ್ ಸಂಗ್ರಹ ತುಂಬಿದೆ. “ಅಪ್ ಟು ಡೇಟ್” ಆಗುವವರೆಗೆ ಆ್ಯಪ್ ತೆರೆದಿಡಿ. ಮತ್ತೆ ನಮೂದಿಸಬೇಡಿ.'), true); }
  return ok;
}
function _later() { if (!_fullTimer) _fullTimer = setTimeout(_saveFull, 300); }
function _saveFull() {
  clearTimeout(_fullTimer); _fullTimer = null; if (_asleep) return;
  const raw = JSON.stringify(state);
  idbPut('main', raw, () => { _idbGood = true; if (raw.length >= LS_MAX) try { localStorage.removeItem(LS_KEY); } catch {} });
  if (raw.length < LS_MAX) _lsPut(LS_KEY, raw);
}
function saveState() { if (_open) commit(); _doSave(); }

function rec(entity, fields) {
  return Object.assign({ id:uid(), updatedAt:now(), deleted:false }, fields);
}

// Readable ID generators
// Fix C9: check ALL records (including deleted) so IDs from deleted trays/species
// are never reused — reuse would let a new record inherit an old record's history.
// Only a name. The ID is random, so two phones can never create the same one.
function nextTrayName(shelfId) {
  const shelf = byId('shelves', shelfId);
  const prefix = shelf ? shelf.name.trim()[0].toUpperCase() : 'T', used = new Set(state.trays.flatMap(t => [t.id, t.name]));
  let n = state.trays.filter(t => t.shelfId === shelfId).length + 1;
  while (used.has(`${prefix}-${n}`)) n++;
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

function upsertLocal(entity, record) {
  dropIndex();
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


function orderedStageNames() {
  const first = new Map();
  for (const sp of live('species')) {
    for (const st of (sp.stages || [])) {
      if (!first.has(st.name) || st.startDay < first.get(st.name)) first.set(st.name, st.startDay);
    }
  }
  return [...first.entries()].sort((a,b) => a[1]-b[1]).map(e => e[0]);
}


/* ------------------------------------------------------------------ *
 *  Navigation & history
 * ------------------------------------------------------------------ */
let activeTab = 'dashboard';
let _modalPushed = false;

function switchTab(name, pushHistory = true) {
  activeTab = name;
  const primaryTabs = ['dashboard', 'trays', 'freezer', 'reports'];
  const isSecondary = !primaryTabs.includes(name);
  $$('.tab').forEach(t => {
    if (t.id === 'tab-more-btn') {
      t.classList.remove('active');
      t.classList.toggle('secondary-active', isSecondary);
    } else {
      t.classList.toggle('active', t.dataset.tab === name);
    }
  });
  $$('.tab').forEach(t => t.setAttribute('aria-current', t.classList.contains('active') ? 'page' : 'false'));
  $$('.panel').forEach(p => p.classList.toggle('active', p.id === 'tab-' + name));
  if (pushHistory) window.scrollTo(0, 0);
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
  if (_backPending) {
    _backPending = false;
    if (!$('#modal-root').hidden) { history.pushState({ tab: activeTab, modal: true }, ''); _modalPushed = true; }
    return;
  }
  const more = $('#more-sheet'), bell = $('#notif-panel'); // Back closes what lies on top, and the page stays
  if ($('#modal-root').hidden && ((more && !more.hidden) || (bell && !bell.hidden))) {
    if (more) more.hidden = true; closeNotifPanel(); history.pushState({ tab: activeTab }, ''); return;
  }
  // Back pressed while modal is open → close modal (already popped by browser)
  if (!$('#modal-root').hidden) {
    _modalPushed = false; hideModal(); render();
    return;
  }
  const tab = e.state?.tab;
  if (tab && tab !== activeTab) switchTab(tab, false);
});

// A button that fails says so, instead of seeming frozen
window.addEventListener('error', e => { if (e.error && !_asleep) toast(L('That did not work. Close the app and open it again. Saved entries are safe.', 'ಅದು ಆಗಲಿಲ್ಲ. ಆ್ಯಪ್ ಮುಚ್ಚಿ ಮತ್ತೆ ತೆರೆಯಿರಿ. ಉಳಿಸಿದ ದಾಖಲೆಗಳು ಸುರಕ್ಷಿತ.'), true); });
// Tapping a save button again within 3 seconds must not save a second copy
const _savedAt = {};
function savedJustNow(name) { const n = Date.now(); if (n - (_savedAt[name] || 0) < 3000) return true; _savedAt[name] = n; return false; }
// A safety net: whatever went wrong, a screen without an open form always answers the next tap
document.addEventListener('pointerdown', () => { if (!_asleep && $('#modal-root').hidden && $('#app').inert) lockScreen(false); }, true);

/* ------------------------------------------------------------------ *
 *  Rendering
 * ------------------------------------------------------------------ */
let dashFilterSpecies  = 'all';
let chartFilterShelf   = 'all';
let chartFilterSpecies = 'all';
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

  const dismissedRecs = getDismissedRecIds();
  return recs.filter(r => !r.dismissable || !dismissedRecs.has(r.id));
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
    <label class="field"><span>Date</span><input id="frozen-use-date" type="date" max="${todayISO()}" value="${todayISO()}" /></label>
    <button class="btn primary block" style="margin-top:14px" data-save>Confirm</button>
  `, root => {
    $('#frozen-use-count', root).focus();
    $('[data-save]', root).onclick = () => {
      const n = Number($('#frozen-use-count', root).value);
      if (!n || n < 1) return toast(t('enter_count'), true);
      if (n > available) return toast(`Only ${available} frozen available`, true);
      const r = rec('frozen_uses', { speciesId: presetSpId || null, stage, date: $('#frozen-use-date', root).value || todayISO(), count: n });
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
        const r = rec('frozen_uses', { speciesId: spId || null, stage, date: todayISO(), count: Math.abs(diff), notes: 'Count correction' });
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


/* ---------- Freezer tab ---------- */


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
    if (!cx().cohortById[c.id] || cx().cohortById[c.id].entry == null) continue;
    const isBirth  = Core.kind(c) === 'birth';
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
      const stageName = cx().cohortById[c.id].entryStage || 'animal';
      if (Core.kind(c) !== 'intake') continue; // moved between trays, or found at a count
      add(Core.fromDn(cx().cohortById[c.id].entry), {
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
    const d = addDays(parseYMD(tray.gravidSince), sp.gestation);
    add(toYMD(d), {
      type: 'predicted-birth',
      label: `${tray.gravidFemales} ${Number(tray.gravidFemales) === 1 ? 'litter' : 'litters'} expected`,
      sub:   `${tray.name} · ${sp.name} · gestation ${sp.gestation}d`,
      color: '#a78bfa'
    });
  }

  for (const r of live('removals')) {
    if (Core.INTERNAL[r.reason] || !Core.d10(r.date)) continue;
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

  const STAGE_HEX_SOFT = STAGE_HEX.map(h => h + '2b');
  const STAGE_BORDER   = STAGE_HEX;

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
          ${stages.some(st => /wean/i.test(st.name)) || stages.length < 2 ? '' : `<button class="btn sm" data-act="add-weaner" data-id="${sp.id}">${L('Add Weaner stage','ವೀನರ್ ಹಂತ ಸೇರಿಸಿ')}</button>`}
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
  html += `<p class="hint">${L('A Weaner stage covers the 3 weeks after day 21, when pups are weaned but not yet breeding. Adding it moves “Adult” to day 42, so younger animals count as Weaners instead of “to sort”.','ವೀನರ್: 21ನೇ ದಿನದ ನಂತರ 3 ವಾರ. ಅಡಲ್ಟ್ 42ನೇ ದಿನಕ್ಕೆ ಬದಲಾಗುತ್ತದೆ.')}</p>`;
  el.innerHTML = html;
}

/* ---------- Settings ---------- */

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
    if (Core.kind(c) !== 'birth') continue;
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
    if (r.reason === 'Dead' || Core.INTERNAL[r.reason]) continue;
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
    const raw = localStorage.getItem('rbm.dismissed-recs' + TRIAL);
    if (!raw) return new Set();
    const { date, ids } = JSON.parse(raw);
    if (date !== toYMD(new Date())) return new Set();
    return new Set(ids);
  } catch { return new Set(); }
}

function dismissRec(id) {
  try {
    const today = toYMD(new Date());
    const raw = localStorage.getItem('rbm.dismissed-recs' + TRIAL);
    let ids = [];
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed.date === today) ids = parsed.ids || [];
    }
    if (!ids.includes(id)) ids.push(id);
    localStorage.setItem('rbm.dismissed-recs' + TRIAL, JSON.stringify({ date: today, ids }));
  } catch {}
}

function getDismissedNotifIds() {
  try {
    const raw = localStorage.getItem('rbm.dismissed-notifs' + TRIAL);
    if (!raw) return new Set();
    const { date, ids } = JSON.parse(raw);
    if (date !== toYMD(new Date())) return new Set(); // resets each day
    return new Set(ids);
  } catch { return new Set(); }
}

function dismissNotif(id) {
  try {
    const today = toYMD(new Date());
    const raw = localStorage.getItem('rbm.dismissed-notifs' + TRIAL);
    let ids = [];
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed.date === today) ids = parsed.ids || [];
    }
    if (!ids.includes(id)) ids.push(id);
    localStorage.setItem('rbm.dismissed-notifs' + TRIAL, JSON.stringify({ date: today, ids }));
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
  const last = state.meta.lastGood ? fmtTimestamp(state.meta.lastGood) : 'never';
  const pc   = pendingCount();

  el.innerHTML = `
    ${settingsExtra()}
    <h2 class="section-title" style="margin:4px 0 10px">${t('google_sync')}</h2>
    <div class="card">
      <label class="field">
        <span>Apps Script Web App URL</span>
        <input id="script-url" type="url" placeholder="https://script.google.com/macros/s/…/exec" value="${esc(url)}" />
      </label>
      <p class="small muted" style="margin:0 0 10px">Entries are saved on this phone first, then sent by themselves. Without signal they wait and are sent when it returns.</p>
      <label class="field" style="margin-bottom:10px">
        <span>API key <span class="muted" style="font-weight:400;font-size:13px">(your own key, from the Sheet: NestTrak menu › Add a device)</span></span>
        <input id="script-apikey" type="password" placeholder="leave blank if not set" value="${esc(_apiKey || state.meta.scriptApiKey || '')}" autocomplete="off" />
      </label>
      <div class="gap">
        <button class="btn primary" data-act="save-url">Save</button>
        ${url ? `<button class="btn" data-act="upload-changes">${L('Send and fetch now','ಈಗ ಸಿಂಕ್')}</button>` : ''}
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
        ${url ? '' : '<button class="btn" data-act="import">Import JSON</button>'}
        <button class="btn" data-act="recently-deleted">Recently deleted</button>
      </div>
      <p class="small muted mt">JSON is a full copy of this phone’s data. Spreadsheet files are under Reports › Export.</p>
    </div>

    <h2 class="section-title">${t('version_history')}</h2>
    <div class="card">
      <p class="small muted" style="margin:0 0 10px">${state.meta.scriptUrl ? L(`A copy of this phone for each of the last ${HIST_MAX} days. To go back to an earlier day for the whole team, a manager uses the Sheet: NestTrak menu › Restore a backup.`,`ಕಳೆದ ${HIST_MAX} ದಿನಗಳ ಪ್ರತಿ. ಮರುಸ್ಥಾಪನೆ ಶೀಟ್‌ನಲ್ಲಿ ಮಾತ್ರ.`) : `One copy per day, for the last ${HIST_MAX} days.`}</p>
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
        <button class="btn${getLang()==='en'?' primary':''}" data-act="lang" data-lang="en">English</button>
        <button class="btn kn${getLang()==='kn'?' primary':''}" data-act="lang" data-lang="kn">ಕನ್ನಡ</button>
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
let _backPending = false; // a close has asked the browser to go back, which happens a moment later
function openModal(title, bodyHtml, onMount) {
  const decode = document.createElement('textarea'); decode.innerHTML = title; // turns &amp; back into &, never runs markup
  $('#modal-title').textContent = decode.value;
  const host = $('#modal-body'); host.onclick = host.oninput = null;
  host.innerHTML = bodyHtml;
  if ($('#modal-root').hidden) {
    if (!_backPending) { history.pushState({ tab: activeTab, modal: true }, ''); _modalPushed = true; }
    openModal._focus = document.activeElement;
    // Attach Escape key handler on open; remove on close
    openModal._escHandler = e => { if (e.key === 'Escape') closeModal(); };
    document.addEventListener('keydown', openModal._escHandler);
  }
  $('#modal-root').hidden = false;
  lockScreen(true); // keyboard and screen readers stay inside the form
  $('.modal').tabIndex = -1; $('.modal').focus({ preventScroll: true });
  if (onMount) onMount($('#modal-body'));
}

const lockScreen = on => $$('#app, nav.tabs, .topbar').forEach(n => { n.inert = on; });
// Every way of closing a form comes through here, the phone's Back button too: the screen behind must be unlocked
function hideModal() {
  $('#modal-root').hidden    = true;
  $('#modal-body').innerHTML = '';
  lockScreen(false);
  if (openModal._escHandler) {
    document.removeEventListener('keydown', openModal._escHandler);
    openModal._escHandler = null;
  }
  if (openModal._focus && openModal._focus.isConnected) openModal._focus.focus({ preventScroll: true });
}
function closeModal() {
  if ($('#modal-root').hidden) return;
  hideModal();
  if (_modalPushed) {
    _modalPushed = false; _backPending = true;
    history.back(); clearTimeout(closeModal._t); closeModal._t = setTimeout(() => { _backPending = false; }, 1500); // some browsers never report it; the next Back must still work
  }
  render(); // news from other phones that arrived while the form was open
}

function toast(msg, isErr = false, undo = null) {
  const el = $('#toast');
  el.textContent = msg;
  el.className = 'toast' + (isErr ? ' err' : '');
  if (undo) {
    const b = document.createElement('button');
    b.className = 'toast-undo'; b.textContent = L('Undo', 'ಹಿಂತೆಗೆ');
    b.onclick = () => { el.hidden = true; undo(); };
    el.appendChild(b);
  }
  el.hidden = false;
  if (navigator.vibrate) navigator.vibrate(isErr ? [20, 60, 20, 60, 20] : 40);
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.hidden = true; }, undo ? 8000 : isErr ? 5000 : 2600);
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
        const tray = rec('trays', { shelfId: shelf.id, name: nextTrayName(shelf.id), speciesId });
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
        const tray = rec('trays', { shelfId, name: nextTrayName(shelfId), speciesId });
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
  const cur = existing || {};
  const suggested = existing ? existing.name : nextTrayName(shelfId); // e.g. "A-1"
  // If tray's speciesId doesn't match any live species, fall back to first
  const resolvedSpeciesId = speciesList.find(s => s.id === cur.speciesId)?.id || speciesList[0]?.id;
  const opts = speciesList.map(s =>
    `<option value="${s.id}" ${s.id===resolvedSpeciesId?'selected':''}>${esc(s.name)} [${esc(s.id)}]</option>`).join('');
  openModal(existing?t('edit_tray'):t('add_tray'), `
    <label class="field"><span>Tray name</span>
      <input id="f-name" value="${esc(cur.name || suggested)}" placeholder="e.g. A-1" /></label>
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
      else { const r=rec('trays',{shelfId, name, speciesId}); upsertLocal('trays',r); touch('trays',r); }
      closeModal(); render();
    };
  });
}


/* ----- Edit cohort ----- */
// Corrects a record typed wrongly.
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
      if (Core.dn(birthDate) > Core.dn(todayISO())) return toast(L('The date is in the future','ದಿನಾಂಕ ಮುಂದಿನದು'), true);
      if (Core.kind(c) === 'birth' && c.entryDate) c.entryDate = birthDate;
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
    <label class="field"><span>Species ID <span class="muted" style="font-weight:400;font-size:13px">(links trays to this species; fixed once created)</span></span>
      <input id="f-species-id" ${existing ? 'readonly' : ''} value="${esc(sp.id||'')}" placeholder="auto" style="font-family:monospace;font-size:13px" /></label>
    <label class="field"><span>Target sex ratio (adults) <span class="muted" style="font-weight:400;font-size:13px">♂ : ♀ per breeding group</span></span>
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
        existing.name = name; existing.stages = stages; existing.gestation = gestation; existing.lifespan = lifespan; existing.ratio = ratio;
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

  const el = e.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act;
  const id  = el.dataset.id;

  if (ACTIONS[act]) return ACTIONS[act](el, id, e);
  switch (act) {
    case 'select-shelf': selectedShelfId = id; renderTrays(); return;
    case 'back-shelves': selectedShelfId = null; renderTrays(); return;
    case 'add-shelf':   return newShelfModal();
    case 'edit-shelf':  return shelfModal(byId('shelves',id));
    case 'add-tray':    return trayModal(id);
    case 'del-cohort':  return confirmDelete('litter', () => {
      const trayId = byId('cohorts',id)?.trayId;
      live('removals').filter(r=>r.cohortId===id).forEach(r=>removeRecord('removals',r.id));
      removeRecord('cohorts',id);
      render(); if (trayId) trayDetailModal(trayId);
    });
    case 'edit-cohort':  return editCohortModal(id, el.dataset.trayid);
    case 'go-freezer':  return switchTab('freezer');
    case 'fz-use':      return useFrozenModal(el.dataset.stage, el.dataset.spid || null);
    case 'fz-edit':     return freezerEditModal(el.dataset.stage, el.dataset.spid || null, Number(el.dataset.count) || 0);
    case 'fz-intake':        return freezerIntakeModal();
    case 'fz-chick-intake':  return chickIntakeModal();
    case 'fz-chick-use':     return chickUseModal();
    case 'add-species': return speciesModal();
    case 'edit-species':return speciesModal(byId('species',id));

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
      if (v && !/^https:\/\/script\.google\.com\//.test(v) && !/^http:\/\/localhost/.test(v)) return toast('The address should start with https://script.google.com/', true);
      if (v !== state.meta.scriptUrl) { state.meta.serverVersion = 0; state.meta.lastSync = 0; }
      _probed = false;
      state.meta.scriptUrl = v;
      // API key lives in IndexedDB only — keep state.meta.scriptApiKey cleared
      delete state.meta.scriptApiKey;
      _apiKey = k;
      _idbSetKey(k); // fire-and-forget
      if (v) localStorage.setItem(LS_SCRIPT_URL_KEY, v); // persist separately from main state
      saveState(); render();
      if (v && navigator.onLine) sync(true); else toast(L('Saved','ಉಳಿಸಲಾಗಿದೆ'));
      return;
    }
    case 'rec-dismiss': {
      dismissRec(el.dataset.recId);
      const row = el.closest('.rec-row');
      if (row) row.remove();
      // Update badge or remove section if no rows left
      const rows = document.querySelectorAll('.rec-row');
      if (!rows.length) renderDashboard();
      
      return;
    }
    case 'open-tray-from-rec': { const tId = el.dataset.id || el.dataset.trayid; const t = byId('trays', tId); if (t) { closeNotifPanel(); switchTab('trays'); setTimeout(() => trayDetailModal(t.id), 120); } return; }
    case 'sync-now':
    case 'upload-changes': _fails = 0; if (!navigator.onLine) toast(L('No signal. Your entries are safe on this phone.','ಸಿಗ್ನಲ್ ಇಲ್ಲ. ದಾಖಲೆಗಳು ಫೋನ್‌ನಲ್ಲಿವೆ.')); else sync(true); return;
    case 'export': return exportJSON();
    case 'import': return importJSON();
    case 'recently-deleted': return renderRecentlyDeleted();
    case 'restore-record': return bringBack(el.dataset.entity, el.dataset.id);
    case 'restore-version': { // while connected to a Sheet this only saves a file: restoring is done in the Sheet, for everyone at once
      const dateKey = el.dataset.datekey;
      _openIDB().then(db => { const req = db.transaction(IDB_HIST, 'readonly').objectStore(IDB_HIST).get(dateKey); req.onsuccess = () => {
        const entry = req.result; if (!entry) return toast('Version not found', true);
        if (state.meta.scriptUrl) return saveFile(`phone-copy-${dateKey}.json`, entry.state, 'application/json');
        try { localStorage.setItem(LS_KEY + '.pre-restore', localStorage.getItem(LS_KEY)); } catch(e) {}
        _applyRaw(entry.state); saveState(); toast('Restored: ' + dateKey); markTabsDirty(); render(); renderSync();
      }; }).catch(() => toast('Restore failed', true));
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
    case 'wipe':   return confirmDelete(state.outbox.length + state.held.length ? L(`phone’s copy, INCLUDING ${state.outbox.length + state.held.length} entries that are not in the Sheet yet`,'ಶೀಟ್‌ಗೆ ಹೋಗದ ದಾಖಲೆಗಳ ಸಹಿತ ಎಲ್ಲಾ') : L('phone’s copy of the data','ಈ ಫೋನ್‌ನ ದತ್ತಾಂಶ'), () => {
      _asleep = true;
      clearTimeout(_fullTimer); clearTimeout(_snapshotTimer); [LS_KEY, LS_WAIT, LS_KEY + '.damaged'].forEach(k => localStorage.removeItem(k));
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
  }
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

/* ------------------------------------------------------------------ *
 *  Backup
 * ------------------------------------------------------------------ */
function exportJSON() {
  if (savedJustNow('backup')) return;
  const payload = { exportedAt: new Date().toISOString(), version: 2 };
  for (const e of ENTITIES) payload[e] = state[e] || [];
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
        try { localStorage.setItem(LS_KEY + '.pre-import', localStorage.getItem(LS_KEY)); } catch {}
        for (const e of ENTITIES) if (Array.isArray(data[e])) { state[e] = data[e].filter(r => cleanRemote(e, r)); state.pending[e] = Object.fromEntries(state[e].map(r => [r.id, true])); }
        state.outbox = []; state.held = []; state.meta.moved201 = false; state.meta.lastSync = 0; // sent as new entries if a Sheet is connected later
        dropIndex(); resetShadow(); saveState(); _saveFull(); toast('Imported — previous data saved as backup'); markTabsDirty(); render();
      } catch { toast('Invalid JSON file', true); }
    };
    reader.readAsText(file);
  };
  input.click();
}

function renderSync() {
  const dot = $('#sync-dot'), txt = $('#sync-text');
  if (!dot) return;
  const pc = pendingCount();
  let cls='dot', label;
  let syncEl = dot.closest('.sync') || (txt && txt.closest('.sync'));
  if (!state.meta.scriptUrl) { cls+=' pending'; label=t('local_only'); }
  else if (syncing)           { cls+=' syncing'; label=t('syncing'); }
  else if (!navigator.onLine) { cls+=' offline';  label=pc?t('offline_n_unsaved',pc):t('offline'); }
  else if (syncError)         { cls+=' error';    label=pc?t('n_unsaved',pc):t('sync_error'); }
  else if (pc > 0)            { cls+=' pending';  label=t('n_unsaved',pc); }
  else {
    cls+=' ok';
    label = t('up_to_date');
  }
  dot.className=cls;
  dot.title = label || '';
  if (txt) txt.textContent = label || '';
  if (syncEl) {
    syncEl.classList.toggle('local-only', !state.meta.scriptUrl);
    // Make the sync row a tap-to-retry target when paused or errored
    const clickable = !!state.meta.scriptUrl && !syncing;
    syncEl.style.cursor  = clickable ? 'pointer' : '';
    syncEl.title         = clickable ? L('Send and fetch now','ಈಗ ಸಿಂಕ್') : '';
    syncEl.dataset.act   = clickable ? 'sync-now' : '';
  }

  // Pending banner — visible whenever there are unsaved changes
  const banner = $('#pending-banner');
  const bannerTxt = $('#pending-banner-text');
  if (banner && bannerTxt) {
    const showBanner = pc > 0 && !syncing && state.meta.scriptUrl && (!navigator.onLine || syncError || oldestWait() > 60000);
    banner.hidden = !showBanner;
    if (showBanner) {
      bannerTxt.textContent = L(`${plural(pc,'entry is','entries are')} on this phone only. ${navigator.onLine ? 'Trying again by itself.' : 'They are sent when there is signal.'}`, `${pc} ದಾಖಲೆ ಈ ಫೋನ್‌ನಲ್ಲಿ ಮಾತ್ರ. ತಾನಾಗಿ ಕಳುಹಿಸುತ್ತದೆ.`);
    }
  }

  renderNotificationBell();
}

/* ------------------------------------------------------------------ *
 *  Reports
 * ------------------------------------------------------------------ */
let MONTH_NAMES = ['January','February','March','April','May','June','July','August','September','October','November','December'];
let MONTH_SHORT = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];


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
    const lab = el.querySelector('span') || el;
    if (I18N[key]) lab.textContent = t(key);
  });
  // "More ···" button
  const moreBtn = document.getElementById('tab-more-btn');
  if (moreBtn) moreBtn.querySelector('span').textContent = t('tab_more');
  // More-sheet item labels
  $$('.more-item span').forEach(span => {
    const tab = span.closest('.more-item')?.dataset.tab;
    if (tab && I18N['tab_' + tab]) span.textContent = t('tab_' + tab);
  });
  // "More sections" heading
  const moreLabel = document.querySelector('.more-sheet-label');
  if (moreLabel) moreLabel.textContent = t('more_sections');
  // Pending-banner upload button
  $$('[data-act="upload-changes"]').forEach(btn => { btn.textContent = t('send_now'); });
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

async function init() {
  await loadState();

  // One-time migration: move API key from localStorage state into IndexedDB.
  // Falls back gracefully — _apiKey stays '' until IDB resolves, and sync
  // functions use state.meta.scriptApiKey as a read-only fallback.
  _keyReady = (async () => {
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

  ENTITIES.forEach(e => (state[e] || []).forEach(plainDates));
  resetShadow();

  // Run notification check shortly after boot (non-blocking)
  if (tidyHeld()) _doSave();
  setTimeout(checkDueNotifications, 2000);
  initHistory();
  $$('.tab').forEach(t => t.onclick = () => switchTab(t.dataset.tab));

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
  window.addEventListener('online',  () => { _fails = 0; sync(); });
  window.addEventListener('offline', renderSync);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { _fails = 0; sync(); } else leaving(); });
  window.addEventListener('pagehide', _saveFull);
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); _askInstall = e; markTabsDirty('dashboard'); render(); });
  setInterval(() => { // a safety net: sending normally happens a few seconds after each entry
    if (_asleep || syncing || _timer || document.visibilityState !== 'visible') return;
    if (state.outbox.length || now() - (state.meta.lastGood || 0) > AUTO_PULL_MS) sync();
  }, 30000);

  render();
  applyTranslations();
  openTrayFromLink();
  window.addEventListener('hashchange', openTrayFromLink);
  if (state.meta.scriptUrl && navigator.onLine) { if (!state.meta.lastSync) toast(t('loading_sheets')); sync(); }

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
    const primaryTabs = ['dashboard', 'trays', 'freezer', 'reports'];
    const appEl = document.getElementById('app');
    let tx = 0, ty = 0, swiping = false;
    appEl.addEventListener('touchstart', e => {
      if (e.touches.length !== 1) return;
      if (e.target.closest('.scroll, .plot, input, select, textarea')) return; // moving inside a table or chart is not a page swipe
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
      if (window.scrollY <= 0 && e.touches.length === 1) { startY = e.touches[0].clientY; pulling = true; }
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
    appEl.addEventListener('touchcancel', () => { pulling = false; if (ptr) ptr.style.opacity = '0'; }, { passive: true });
    appEl.addEventListener('touchend', e => {
      if (!pulling) return;
      pulling = false;
      const dy = e.changedTouches[0].clientY - startY;
      if (ptr) ptr.style.opacity = '0';
      if (dy > 72) {
        if (!navigator.onLine) toast(L('No signal. Your entries are safe on this phone.','ಸಿಗ್ನಲ್ ಇಲ್ಲ. ದಾಖಲೆಗಳು ಫೋನ್‌ನಲ್ಲಿವೆ.')); else sync(true);
      }
    }, { passive: true });
  })();

  if ('serviceWorker' in navigator) {
    const had = !!navigator.serviceWorker.controller; let once = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (had && !once && $('#modal-root').hidden) { once = true; location.reload(); } }); // new version is ready
    navigator.serviceWorker.register('sw.js').catch(()=>{});
  }
}

document.addEventListener('DOMContentLoaded', () => {
  document.addEventListener('click', onClick); // before init, so the language buttons work
  if (!localStorage.getItem('rbm.lang')) {
    // First open — show language picker; init() fires inside selectLang()
    document.getElementById('lang-picker').hidden = false;
  } else {
    oneTab(init);
  }
});
