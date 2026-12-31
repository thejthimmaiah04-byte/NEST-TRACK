/* ==================================================================
   sync.js — how an entry gets from this phone into the Google Sheet.

   One thing a person does (a litter, a move, a count) becomes one PACKAGE.
   A package says "this field was X, now it is Y" or "2 fewer females".
   It waits in state.outbox until the Sheet confirms it, and is saved there
   whole or not at all. A refused package goes to state.held for a person to
   decide; it is never dropped silently.

   What the screen shows = the Sheet's last copy + the packages still waiting.
   ================================================================== */
'use strict';

const APP_V = 204, NEED_V = 9;
const COUNTERS = ['adultMales', 'adultFemales', 'gravidFemales', 'lactatingFemales'];
const NOT_SENT = new Set(['id', 'updatedAt', 'syncedAt', 'via', 'enteredAt']);
const copy = v => JSON.parse(JSON.stringify(v));

/* ---------- building packages ---------- */
let _shadow = {};      // every record as it was when the last package closed
let _open = null;      // the package being built
let _asleep = false;   // another tab is in use; this one must not save
const _flying = new Set();
const sk = (e, id) => e + '|' + id;
function resetShadow() { _shadow = {}; ENTITIES.forEach(e => state[e].forEach(r => { _shadow[sk(e, r.id)] = copy(r); })); }

function touch(entity, record) { // call after changing a record
  dropIndex();
  if (!_open) { _open = { keys: new Map() }; queueMicrotask(() => commit()); }
  _open.keys.set(sk(entity, record.id), [entity, record.id]);
  record.updatedAt = now();
}
// Closes the package. o: { what, count (numbers are a physical count, not a change), sure, see, at }
function commit(o = {}) {
  const pack = _open; _open = null; if (!pack) return null;
  const ch = [];
  pack.keys.forEach(([e, id]) => {
    const cur = byId(e, id), was = _shadow[sk(e, id)]; if (!cur) return;
    if (!was && cur.deleted) { state[e] = state[e].filter(r => r !== cur); dropIndex(); return; }
    if (!was && state.meta.keeper && !cur.by && !['species', 'shelves'].includes(e)) cur.by = state.meta.keeper;
    const c = { e, id, set: {} }; if (!was) c.isNew = true;
    new Set([...Object.keys(was || {}), ...Object.keys(cur)]).forEach(k => {
      if (NOT_SENT.has(k)) return; const a = was ? was[k] : undefined, b = cur[k];
      if (Core.same(a, b)) return;
      if (was && e === 'trays' && COUNTERS.includes(k) && !o.count) (c.inc = c.inc || {})[k] = Core.num(b) - Core.num(a);
      else c.set[k] = [a === undefined ? null : a, b === undefined ? null : b];
    });
    if (c.isNew || c.inc || Object.keys(c.set).length) { ch.push(c); _shadow[sk(e, id)] = copy(cur); }
  });
  if (!ch.length) return null;
  const op = { id: uid(), at: o.at || now(), what: String(o.what || describe(ch)).slice(0, 120), by: state.meta.keeper || '', phone: phoneId(), ch };
  if (o.sure && o.sure.length) op.sure = o.sure; if (o.see) op.see = o.see;
  state.outbox.push(op); scheduleVersionSnapshot('change'); _onPhone = _doSave(); markTabsDirty(); renderSync(); scheduleSync(SYNC_DEBOUNCE); keepStorage();
  return op;
}
const NAMES = () => ({ trays: L('tray', 'ಟ್ರೇ'), cohorts: L('pups', 'ಮರಿಗಳು'), removals: L('removal', 'ತೆಗೆದದ್ದು'), events: L('note', 'ಘಟನೆ'), frozen_uses: L('used from the freezer', 'ಫ್ರೀಜರ್ ಬಳಕೆ'), species: L('species', 'ಪ್ರಭೇದ'), shelves: L('shelf', 'ಶೆಲ್ಫ್') });
function describe(ch) { const c = ch[0], r = byId(c.e, c.id) || {}; return `${NAMES()[c.e]} ${r.name || (byId('trays', r.trayId) || {}).name || ''}${ch.length > 1 ? ` +${ch.length - 1}` : ''}`.trim(); }
function phoneId() { return state.meta.phone || (state.meta.phone = 'phone-' + uid().slice(-6)); }
let _kept = false;
function keepStorage() { if (_kept || !navigator.storage || !navigator.storage.persist) return; _kept = true; navigator.storage.persist().catch(() => {}); }

/* ---------- applying packages to the local copy ---------- */
function applyChange(r, c) {
  Object.keys(c.set || {}).forEach(k => { r[k] = c.set[k][1]; });
  Object.keys(c.inc || {}).forEach(k => { r[k] = Math.max(0, Core.num(r[k]) + c.inc[k]); });
  return r;
}
// Puts the Sheet's copy of a record in place, then re-applies what is still waiting.
function rebase(e, id, remote) {
  let r = remote ? Object.assign({}, remote) : null;
  state.outbox.forEach(op => op.ch.forEach(c => {
    if (c.e !== e || c.id !== id) return;
    if (c.isNew && !r) r = { id, deleted: false, updatedAt: op.at };
    if (r) applyChange(r, c);
  }));
  const i = state[e].findIndex(x => x.id === id);
  if (r) { if (i >= 0) { const t = state[e][i]; Object.keys(t).forEach(k => delete t[k]); Object.assign(t, r); } else state[e].push(r); _shadow[sk(e, id)] = copy(r); } // same object: an open form may be holding it
  else { if (i >= 0) state[e].splice(i, 1); delete _shadow[sk(e, id)]; }
}
function undoOp(op) {
  const held = state.held.findIndex(h => h.op.id === op.id);
  if (held >= 0) { state.held.splice(held, 1); saveState(); return; }
  const last = state.outbox[state.outbox.length - 1];
  if (last && last.id === op.id && !last.tried) { // never left the phone: simply forget it. Once sent, the Sheet may have it even if no answer came
    state.outbox.pop();
    op.ch.slice().reverse().forEach(c => {
      const r = byId(c.e, c.id); if (!r) return;
      if (c.isNew) { state[c.e] = state[c.e].filter(x => x !== r); delete _shadow[sk(c.e, c.id)]; return; }
      Object.keys(c.set).forEach(k => { r[k] = c.set[k][0]; }); Object.keys(c.inc || {}).forEach(k => { r[k] = Core.num(r[k]) - c.inc[k]; });
      _shadow[sk(c.e, c.id)] = copy(r);
    });
    dropIndex(); saveState(); renderSync(); return;
  }
  op.ch.forEach(c => { // already sent: undo is a new entry, and leaves other people's changes alone
    const r = byId(c.e, c.id); if (!r) return;
    if (c.isNew) { r.deleted = true; r.delReason = 'Undone'; }
    else { Object.keys(c.set).forEach(k => { if (Core.same(r[k], c.set[k][1])) r[k] = c.set[k][0]; }); Object.keys(c.inc || {}).forEach(k => { r[k] = Math.max(0, Core.num(r[k]) - c.inc[k]); }); }
    touch(c.e, r);
  });
  commit({ what: 'Undo: ' + op.what });
}

/* ---------- talking to the Sheet ---------- */
let syncing = false, syncError = null, _probed = false, _timer = null, _fails = 0;
const BACKOFF = [5, 15, 45, 120, 300, 600]; // seconds
const pendingCount = () => state.outbox.length;
const oldestWait = () => state.outbox.length ? now() - state.outbox[0].at : 0;
const ready = () => state.meta.serverVersion >= NEED_V;
function scheduleSync(ms) { clearTimeout(_timer); _timer = setTimeout(() => { _timer = null; sync(); }, ms); }

async function apiFetch(body, signal) { // the request is signed; the key itself is never sent
  await _keyReady;
  const key = _apiKey || state.meta.scriptApiKey || ''; if (!key) throw new Error(L('Add your key in Settings', 'ಸೆಟ್ಟಿಂಗ್‌ನಲ್ಲಿ ಕೀ ಹಾಕಿ'));
  return fetch(state.meta.scriptUrl, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, signal, body: await signed(key, Object.assign({ client: APP_V }, body), now() + (state.meta.clock || 0)) });
}
async function probe(signal) { // which version does the Sheet run? Sends no key and no data
  const d = await (await fetch(state.meta.scriptUrl + '?ping=1', { signal })).json();
  if (d.now) state.meta.clock = Math.abs(d.now - now()) > 60000 ? d.now - now() : 0; // a phone with a wrong clock can still send
  _probed = true; const v = Number(d.version) || 7; if (v !== state.meta.serverVersion) { state.meta.serverVersion = v; markTabsDirty(); }
}

// The screen went off or the app was left: write everything, send now instead of in a few seconds, and let the
// service worker finish if there is no signal (Android; iPhones send when the app is next opened).
let _askInstall = null, _onPhone = true;
async function leaving() {
  if (_asleep) return; if (_open) commit(); _saveFull();
  if (!state.outbox.length || !state.meta.scriptUrl || !ready()) return;
  try {
    const reg = 'serviceWorker' in navigator && await navigator.serviceWorker.getRegistration();
    if (reg && reg.sync) { state.outbox.forEach(o => { o.tried = true; }); _doSave(); _saveFull(); await reg.sync.register('send'); }
  } catch {}
  sync();
}
// Sends what is waiting and fetches what is new. Safe to call at any time, as often as you like.
async function sync(manual) {
  if (syncing || _asleep || !state.meta.scriptUrl) return false;
  if (!navigator.onLine) { renderSync(); return false; }
  syncing = true; syncError = null; renderSync();
  let got = false, saved = 0, refused = 0, again = 0, ok = false;
  const ctrl = new AbortController(); let cut = null;
  try {
    for (let round = 0; round < 200; round++) {
      clearTimeout(cut); cut = setTimeout(() => ctrl.abort(), SYNC_TIMEOUT_MS);
      if (!ready() || !_probed) await probe(ctrl.signal);
      if (!ready()) { syncError = L('The Google Sheet needs its update', 'ಗೂಗಲ್ ಶೀಟ್ ಅಪ್‌ಡೇಟ್ ಬೇಕು'); break; }
      const since = state.meta.lastSync || 0, full = !since || !state.meta.moved201, ops = full ? [] : state.outbox.slice(0, 50);
      ops.forEach(o => { _flying.add(o.id); o.tried = true; }); if (ops.length) _doSave();
      const t0 = now(), res = await apiFetch({ since: full ? 0 : since, gen: state.meta.gen || 0, now: now(), ops }, ctrl.signal);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const d = await res.json();
      if (d.error) throw new Error(d.error);
      if (ops.length && !d.busy) state.meta.speed = (state.meta.speed || []).concat(now() - t0).slice(-50);
      state.meta.serverVersion = Number(d.version) || 0; if (d.role) state.meta.role = String(d.role); state.meta.device = String(d.device || ''); state.meta.lastBackup = String(d.lastBackup || '');
      if (d.busy) { again = 4000 + Math.random() * 6000; break; }
      if (d.reload) { state.meta.lastSync = 0; state.meta.gen = d.gen; continue; }
      if (_open) commit();
      if (full) { takeAll(d); got = true; }
      else {
        const done = new Set((d.saved || []).map(String)), no = new Map((d.refused || []).map(r => [String(r.id), r])), fresh = [];
        state.outbox = state.outbox.filter(op => { if (done.has(op.id)) { saved++; return false; } if (no.has(op.id)) { fresh.push([op, no.get(op.id)]); return false; } return true; });
        const seen = new Set(), put = (e, r) => { if (cleanRemote(e, r)) { rebase(e, r.id, r); seen.add(sk(e, r.id)); got = true; } };
        fresh.forEach(([op, r]) => { // take this package back off the screen; keep it for a person to decide
          state.held.push({ op, code: String(r.code), why: String(r.why).slice(0, 200), info: r.info || {}, at: now() }); refused++;
          ENTITIES.forEach(e => ((r.now || {})[e] || []).forEach(q => put(e, q)));
          op.ch.forEach(c => { if (!seen.has(sk(c.e, c.id))) { rebase(c.e, c.id, null); got = true; } });
        });
        ENTITIES.forEach(e => ((d.changes || {})[e] || []).forEach(r => put(e, r)));
      }
      refused -= tidyHeld(); dropIndex(); state.meta.gen = d.gen; state.meta.lastSync = d.serverTime || since; ops.forEach(o => _flying.delete(o.id)); _doSave(); if (full) _saveFull(); ok = true;
      if (!state.outbox.length) break;
      if (ops.length && !saved && !refused) break;
    }
    if (ok) { _fails = 0; state.meta.lastGood = now(); }
  } catch (err) {
    _fails++; syncError = err.name === 'AbortError' ? L('The Sheet took too long to answer', 'ಶೀಟ್ ತಡವಾಗಿ ಉತ್ತರಿಸಿತು') : err.message === 'Failed to fetch' ? L('No connection to the Google Sheet', 'ಶೀಟ್ ಸಂಪರ್ಕ ಇಲ್ಲ') : err.message; const raw = syncError; syncError = inWords(raw);
    if (/not recognised|invalid API key|date and time/i.test(raw)) _probed = false;
  }
  clearTimeout(cut); _flying.clear(); syncing = false; if (!_asleep) _doSave();
  if (got) { markTabsDirty(); if ($('#modal-root').hidden) render(); else renderSync(); } else { markTabsDirty('dashboard', 'settings'); renderSync(); }
  if (refused) toast(L(`${plural(refused, 'entry needs', 'entries need')} your decision. See Home.`, `${refused} ದಾಖಲೆ ನೋಡಿ. ಮುಖಪುಟ ನೋಡಿ.`), true);
  else if (manual) toast(syncError || (again ? L('Another phone is saving. Trying again shortly.', 'ಬೇರೆ ಫೋನ್ ಉಳಿಸುತ್ತಿದೆ.') : L('Everything is in the Sheet', 'ಎಲ್ಲಾ ಶೀಟ್‌ನಲ್ಲಿದೆ')), !!syncError);
  if (again) scheduleSync(again);
  else if (syncError) scheduleSync(BACKOFF[Math.min(Math.max(_fails, 1), BACKOFF.length) - 1] * 1000 * (.8 + Math.random() * .4));
  else if (state.outbox.length) scheduleSync(SYNC_DEBOUNCE);
  return ok;
}

// The complete copy from the Sheet replaces this phone's, then waiting packages go back on top.
function takeAll(d) {
  const old = {}; ENTITIES.forEach(e => { old[e] = new Map(state[e].map(r => [r.id, r])); });
  const remote = {}; ENTITIES.forEach(e => { remote[e] = new Map(); ((d.changes || {})[e] || []).forEach(r => { if (cleanRemote(e, r)) remote[e].set(r.id, r); }); });
  if (!state.meta.moved201) firstMove(old, remote);
  _shadow = {}; ENTITIES.forEach(e => { state[e] = state[e].filter(r => remote[e].has(r.id)); remote[e].forEach((r, id) => rebase(e, id, r)); });
  state.outbox.forEach(op => op.ch.forEach(c => { if (c.isNew && !byId(c.e, c.id)) rebase(c.e, c.id, null); }));
  state.meta.moved201 = true; state.pending = {}; delete state.meta.refused; delete state.meta.conflictLog;
}
// Once per phone: turns what an older app version had waiting into packages.
function firstMove(old, remote) {
  const last = state.meta.lastSync || state.meta.oldSync || 0, fill = [], lost = [], blank = v => v == null || v === '' || v === false || v === 0;
  ENTITIES.forEach(e => old[e].forEach((r, id) => {
    const s = remote[e].get(id); if (s && s.deleted && !(state.pending[e] || {})[id]) return; // deleted in the Sheet: small details about it no longer matter
    const waiting = (state.pending[e] || {})[id] || (e === 'events' && !s), keys = Object.keys(r).filter(k => !NOT_SENT.has(k) && k !== 'by');
    if (state.outbox.some(op => op.ch.some(c => c.e === e && c.id === id))) return;
    if (!s) {
      if (r.deleted) return; const c = { e, id, isNew: true, set: {} }; keys.concat(r.by ? ['by'] : []).forEach(k => { if (!Core.same(r[k], null)) c.set[k] = [null, r[k]]; });
      if (waiting) state.outbox.push(oldOp(r, c)); else lost.push(c); return;
    }
    const set = {}, add = {};
    keys.forEach(k => { if (Core.same(r[k], s[k]) || (blank(r[k]) && blank(s[k]))) return; if (waiting) set[k] = [s[k] === undefined ? null : s[k], r[k]]; else if (blank(s[k])) add[k] = [null, r[k]]; });
    if (Object.keys(set).length) { const op = oldOp(r, { e, id, set }); if ((s.updatedAt || 0) > last) { const f = Object.keys(set)[0]; state.held.push({ op, code: 'clash', why: '', info: { e, id, f, mine: set[f][1], theirs: set[f][0] }, at: now() }); } else state.outbox.push(op); }
    if (Object.keys(add).length) fill.push({ e, id, set: add });
  }));
  for (let i = 0; i < fill.length; i += 100) state.outbox.push(Object.assign(oldOp({}, fill[i]), { ch: fill.slice(i, i + 100), fill: true, what: 'Details only this phone had' }));
  if (lost.length) state.held.push({ op: Object.assign(oldOp({}, lost[0]), { ch: lost, what: 'On this phone only' }), code: 'phoneonly', why: '', info: { n: lost.length }, at: now() });
}
// Details an older phone added in bulk are refused as a whole when one record was deleted meanwhile. Nobody needs to
// decide that: leave out the deleted records and send the rest again. Returns how many packages were settled.
function tidyHeld() {
  const list = state.held.filter(h => h.op.fill && h.code === 'gone'); if (!list.length) return 0;
  state.held = state.held.filter(h => !list.includes(h));
  list.forEach(h => {
    const ch = h.op.ch.filter(c => { const r = state[c.e].find(q => q.id === c.id); return r && !r.deleted && c.id !== (h.info || {}).id; }); if (!ch.length) return;
    state.outbox.push(Object.assign({}, h.op, { id: uid(), ch, tried: false })); ch.forEach(c => applyChange(state[c.e].find(q => q.id === c.id), c));
  });
  dropIndex(); resetShadow(); return list.length;
}
const oldOp = (r, c) => ({ id: uid(), at: r.updatedAt || now(), what: 'Saved by an older app version', by: r.by || state.meta.keeper || '', phone: phoneId(), sure: ['counted', 'twin'], ch: [c] });

/* ---------- entries that need a person ---------- */
const FIELD = k => ({ adultMales: L('male adults', 'ಗಂಡು'), adultFemales: L('female adults', 'ಹೆಣ್ಣು'), gravidFemales: L('pregnant females', 'ಗರ್ಭಿಣಿ'), lactatingFemales: L('nursing females', 'ಹಾಲುಣಿಸುವ ಹೆಣ್ಣು'), gravidSince: L('pregnant since', 'ಗರ್ಭಿಣಿ ಆದ ದಿನ'), notes: L('note', 'ಟಿಪ್ಪಣಿ'), name: L('name', 'ಹೆಸರು'), initialCount: L('number of pups', 'ಮರಿಗಳ ಸಂಖ್ಯೆ'), birthDate: L('birth date', 'ಹುಟ್ಟಿದ ದಿನ'), speciesId: L('species', 'ಪ್ರಭೇದ'), count: L('number', 'ಸಂಖ್ಯೆ'), type: L('born here or bought in', 'ಮೂಲ'), weanedCount: L('weaned', 'ಹಾಲು ಬಿಡಿಸಿದೆ'), males: '♂', females: '♀', deleted: L('deleted', 'ಅಳಿಸಲಾಗಿದೆ') })[k] || L('details', 'ವಿವರ');
const showVal = (k, v) => v == null || v === '' ? L('empty', 'ಖಾಲಿ') : v === true ? L('yes', 'ಹೌದು') : typeof v === 'object' ? L('changed', 'ಬದಲಾಗಿದೆ') : k === 'speciesId' ? (byId('species', v) || {}).name || v : /Date$|Since$/.test(k) ? Core.nice(v) : String(v).slice(0, 60);
// What to ask, and which answers fit. 'mine' saves it anyway; 'include' = already part of the later count; 'drop' = leave it out.
// The Sheet answers in English; these are its messages in Kannada. An unknown one is shown as it came.
const KN = [[/can only view/, 'ಈ ಫೋನ್‌ನಲ್ಲಿ ನೋಡಲು ಮಾತ್ರ ಸಾಧ್ಯ'], [/could not be read|ID is not valid/, 'ಈ ದಾಖಲೆ ಓದಲು ಆಗಲಿಲ್ಲ'], [/already in the Sheet/, 'ಇದು ಈಗಾಗಲೇ ಶೀಟ್‌ನಲ್ಲಿದೆ'], [/not in the Sheet/, 'ಇದು ಶೀಟ್‌ನಲ್ಲಿ ಇಲ್ಲದ ದಾಖಲೆಗೆ ಸೇರಿದೆ'], [/was deleted on another phone/, 'ಇದನ್ನು ಬೇರೆ ಫೋನ್‌ನಲ್ಲಿ ಅಳಿಸಲಾಗಿದೆ'],
  [/still has animals/, 'ಈ ಟ್ರೇಯಲ್ಲಿ ಇನ್ನೂ ಪ್ರಾಣಿಗಳಿವೆ'], [/were removed on another phone/, 'ಈ ಗುಂಪಿನಿಂದ ಬೇರೆ ಫೋನ್‌ನಲ್ಲಿ ಪ್ರಾಣಿ ತೆಗೆಯಲಾಗಿದೆ'], [/still has trays/, 'ಈ ಶೆಲ್ಫ್‌ನಲ್ಲಿ ಇನ್ನೂ ಟ್ರೇಗಳಿವೆ'], [/species is in use/, 'ಈ ಪ್ರಭೇದ ಬಳಕೆಯಲ್ಲಿದೆ'], [/Only a manager/, 'ಇದನ್ನು ಮ್ಯಾನೇಜರ್ ಮಾತ್ರ ಮಾಡಬಹುದು'],
  [/date is in the future/, 'ದಿನಾಂಕ ಮುಂದಿನದು'], [/date is missing/, 'ದಿನಾಂಕ ಸರಿಯಿಲ್ಲ'], [/at least 1/, 'ಸಂಖ್ಯೆ ಕನಿಷ್ಠ 1 ಇರಬೇಕು'], [/more than the count/, 'ಗಂಡು ಮತ್ತು ಹೆಣ್ಣು ಒಟ್ಟು ಸಂಖ್ಯೆಗಿಂತ ಹೆಚ್ಚು'], [/The number in/, 'ಸಂಖ್ಯೆ ಸರಿಯಿಲ್ಲ'], [/too old|update the app/, 'ಆ್ಯಪ್ ಮುಚ್ಚಿ ಮತ್ತೆ ತೆರೆಯಿರಿ'], [/date and time/, 'ಫೋನ್‌ನ ದಿನಾಂಕ ಮತ್ತು ಸಮಯ ಪರಿಶೀಲಿಸಿ'], [/repeated request/, 'ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಲಾಗುತ್ತದೆ'], [/not recognised|invalid API key|bad signature|no key/, 'ಕೀ ಸರಿಯಿಲ್ಲ. ಮ್ಯಾನೇಜರ್ ಕೇಳಿ']];
const inWords = why => { const k = KN.find(q => q[0].test(why)); return k ? L(why, k[1]) : why; };
function heldCard(h) {
  const i = h.info, mgr = (state.meta.role || 'manager') === 'manager', M = ['mine', L('Mine is right', 'ನನ್ನದು ಸರಿ')], D = ['drop', L('Leave mine out', 'ನನ್ನದು ಬಿಡಿ')];
  if (h.code === 'recount' || (h.code === 'clash' && h.op.see)) return { q: L('Someone else changed this tray while it was being counted.', 'ಎಣಿಸುವಾಗ ಬೇರೆಯವರು ಈ ಟ್ರೇ ಬದಲಾಯಿಸಿದರು.'), a: [['count', L('Count again', 'ಮತ್ತೆ ಎಣಿಸಿ')], D] };
  if (h.code === 'clash') return { q: L(`Two people changed: ${FIELD(i.f)}. You: ${showVal(i.f, i.mine)}. In the Sheet: ${showVal(i.f, i.theirs)}. Which is right?`, `${FIELD(i.f)}: ನೀವು ${showVal(i.f, i.mine)}, ಶೀಟ್ ${showVal(i.f, i.theirs)}. ಯಾವುದು ಸರಿ?`), a: mgr ? [M, ['drop', L('The Sheet is right', 'ಶೀಟ್ ಸರಿ')]] : [['drop', L('The Sheet is right', 'ಶೀಟ್ ಸರಿ')]], note: mgr ? '' : L('If yours is right, show this to a manager.', 'ನಿಮ್ಮದು ಸರಿಯಾದರೆ ಮ್ಯಾನೇಜರ್‌ಗೆ ತೋರಿಸಿ.') };
  if (h.code === 'twin') return { q: L(`${i.n} pups born ${Core.nice(i.date)} are already saved in ${trayName(i.trayId)}${i.by ? ' by ' + i.by : ''}. Is yours the same litter?`, `${trayName(i.trayId)}: ${Core.nice(i.date)} ರಂದು ${i.n} ಮರಿ ಈಗಾಗಲೇ ದಾಖಲಾಗಿದೆ. ಅದೇ ಹೆರಿಗೆಯೇ?`), a: [['drop', L('Same litter', 'ಅದೇ ಹೆರಿಗೆ')], ['mine', L('Another litter', 'ಬೇರೆ ಹೆರಿಗೆ')]] };
  if (h.code === 'counted') return { q: L(`${trayName(i.trayId)} was counted later, before this entry arrived. Had this already happened when the tray was counted?`, `${trayName(i.trayId)} ನಂತರ ಎಣಿಸಲಾಗಿದೆ. ಎಣಿಸುವ ಮೊದಲೇ ಇದು ಆಗಿತ್ತೇ?`), a: [['include', L('Yes, before the count', 'ಹೌದು, ಮೊದಲೇ')], ['mine', L('No, after the count', 'ಇಲ್ಲ, ನಂತರ')], D] };
  if (h.code === 'stock' && i.f === 'freezer') return { q: `${L(h.why, `ಫ್ರೀಜರ್‌ನಲ್ಲಿ ಉಳಿದಿರುವುದು ${i.have}`)}. ${L(`You took out ${i.want}. Someone else may have saved the same ones.`, `ನೀವು ತೆಗೆದದ್ದು ${i.want}.`)}`, a: [['drop', L('Already saved, leave out', 'ಈಗಾಗಲೇ ಇದೆ, ಬಿಡಿ')], ['retry', L('Try again', 'ಮತ್ತೆ')]] };
  if (h.code === 'stock') return { q: `${L(h.why, `${trayName(i.trayId || i.id)}: ಶೀಟ್‌ನಲ್ಲಿ ಉಳಿದಿರುವುದು ${i.have}`)}${i.want ? L(`. You entered ${i.want}`, `. ನೀವು ನಮೂದಿಸಿದ್ದು ${i.want}`) : ''}${i.by || i.what ? ` (${[i.by, i.what && reasonName(i.what), i.n].filter(Boolean).join(', ')})` : ''}. ${L('Did someone else already save the same animals?', 'ಅದೇ ಪ್ರಾಣಿಗಳನ್ನು ಬೇರೆಯವರು ಉಳಿಸಿದ್ದಾರೆಯೇ?')}`, a: [['drop', L('Yes, leave mine out', 'ಹೌದು, ಬಿಡಿ')], ['force', L('No, these were others', 'ಇಲ್ಲ, ಬೇರೆ ಪ್ರಾಣಿಗಳು')]], note: L('If you are not sure, count the tray first.', 'ಖಚಿತವಿಲ್ಲದಿದ್ದರೆ ಮೊದಲು ಎಣಿಸಿ.') };
  if (h.code === 'missing' && canForce(h.op)) return { q: L('This entry belongs to a count or litter that was not saved in the Sheet. Did it really happen?', 'ಇದು ಶೀಟ್‌ನಲ್ಲಿ ಉಳಿಯದ ಎಣಿಕೆಗೆ ಸೇರಿದೆ. ಇದು ನಿಜವಾಗಿ ಆಗಿದೆಯೇ?'), a: [['force', L('Yes, save it', 'ಹೌದು, ಉಳಿಸಿ')], D] };
  if (h.code === 'phoneonly') return { q: L(`${plural(i.n, 'record is', 'records are')} on this phone but not in the Sheet. They may have been deleted there on purpose.`, `${i.n} ದಾಖಲೆ ಈ ಫೋನ್‌ನಲ್ಲಿ ಮಾತ್ರ ಇದೆ.`), a: [['drop', L('They were deleted, leave out', 'ಬಿಡಿ')], ...(mgr ? [['retry', L('Add them to the Sheet', 'ಶೀಟ್‌ಗೆ ಸೇರಿಸಿ')]] : [])] };
  return { q: inWords(h.why), a: [['retry', L('Try again', 'ಮತ್ತೆ')], D] };
}
function answerHeld(n, how) {
  const h = state.held[n]; if (!h) return; const op = h.op, drop = () => { state.held.splice(n, 1); };
  if (how === 'count') { const id = op.see ? op.see.trayId : h.info.trayId || h.info.id; if (op.see) { drop(); saveState(); } closeModal(); return countForm(id); }
  drop();
  if (how !== 'drop') {
    const next = Object.assign(copy(op), { id: uid(), tried: false }); // keeps the time it really happened
    if (h.code === 'twin' || h.code === 'counted') next.sure = [...new Set((op.sure || []).concat(h.code === 'twin' ? 'twin' : 'counted:' + h.info.trayId))];
    if (how === 'force') reallyHappened(next);
    if (how === 'include') alreadyCounted(next, h.info.trayId);
    if (how === 'mine') next.ch.forEach(c => { const cur = byId(c.e, c.id); if (cur && !c.isNew) Object.keys(c.set).forEach(k => { c.set[k][0] = cur[k] === undefined ? null : cur[k]; }); });
    state.outbox.push(next);
    next.ch.forEach(c => { const cur = byId(c.e, c.id); if (!cur && !c.isNew) return; const r = cur || { id: c.id, deleted: false, updatedAt: next.at }; applyChange(r, c); if (!cur) state[c.e].push(r); _shadow[sk(c.e, c.id)] = copy(r); });
    dropIndex(); scheduleSync(500);
  }
  saveState(); markTabsDirty(); render(); renderSync(); if (state.held.length) problemList(); else closeModal();
}
const val1 = (c, k) => c.set && c.set[k] ? c.set[k][1] : null;
const newRec = (e, f, by) => { const c = { e, id: uid(), isNew: true, set: {} }; Object.keys(f).forEach(k => { if (!Core.same(f[k], null)) c.set[k] = [null, f[k]]; }); if (by) c.set.by = [null, by]; return c; };
const canForce = op => op.ch.some(c => c.isNew && c.e === 'removals' && val1(c, 'cohortId'));
// More animals left than the Sheet knew of: the extra ones are entered as found, so the event is kept and nothing goes below zero.
function reallyHappened(op) {
  const link = uid(), extra = [], x = cx(), mine = new Set(op.ch.filter(c => c.isNew).map(c => c.id)), used = {}, note = 'More than the Sheet had';
  op.ch.forEach(c => {
    if (c.e === 'trays' && c.inc) {
      const t = byId('trays', c.id) || {}, short = {}; COUNTERS.forEach(k => { const lack = -(c.inc[k] || 0) - Core.num(t[k]); if (lack > 0) { short[k] = lack; c.inc[k] += lack; if (!c.inc[k]) delete c.inc[k]; } });
      if (short.adultMales || short.adultFemales) extra.push(newRec('events', { type: 'adult', date: Core.fromDn(Core.dn(new Date(op.at))), trayId: c.id, males: short.adultMales || 0, females: short.adultFemales || 0, reason: 'count', note, transferId: link }, op.by));
    }
    const cid = val1(c, 'cohortId'); if (c.e !== 'removals' || !c.isNew || !cid || mine.has(cid)) return;
    const o = x.cohorts.find(q => q.id === cid), n = Core.num(val1(c, 'count')), tray = val1(c, 'trayId'), stage = val1(c, 'stage'), day = Core.dn(val1(c, 'date')), parts = []; let need = n;
    const take = q => { const k = Math.min(need, Math.max(0, q.left - (used[q.id] || 0))); if (k > 0) { parts.push([q.id, k]); used[q.id] = (used[q.id] || 0) + k; need -= k; } };
    if (o) take(o);
    (x.byTray[tray] || []).filter(q => q.id !== cid && q.sp && Core.stageAt(q.sp, day - q.born) === stage).sort((a, b) => a.born - b.born).forEach(take); // the same stage in the same tray: the same pups to a keeper
    if (need) {
      const st = ((x.sp[val1(c, 'speciesId')] || {}).stages || []).find(q => q.name === stage) || {};
      const found = newRec('cohorts', { trayId: tray, speciesId: val1(c, 'speciesId'), birthDate: Core.fromDn(o ? o.born : day - Core.num(st.startDay)), initialCount: need, notes: note, type: 'found', entryDate: val1(c, 'date'), entryStage: stage, transferId: link }, op.by);
      extra.push(found); parts.push([found.id, need]);
    }
    parts.forEach(([id, k], q) => { const r = q ? copy(c) : c; if (q) { r.id = uid(); extra.push(r); } r.set.cohortId = [null, id]; r.set.count = [null, k]; if (parts.length > 1) ['males', 'females'].forEach(f => { delete r.set[f]; }); });
  });
  op.ch = op.ch.filter(c => c.isNew || (c.inc && Object.keys(c.inc).length) || Object.keys(c.set || {}).length).concat(extra);
}
// The later count already saw the result, so the entry is kept for the record but must not change the numbers again.
function alreadyCounted(op, trayId) {
  const link = uid(), date = (op.ch.find(c => c.set && c.set.date) || { set: { date: [null, todayISO()] } }).set.date[1], note = 'Already in the later count', extra = [], own = new Set(op.ch.filter(c => c.isNew).map(c => c.id));
  const add = (e, f) => extra.push(newRec(e, f, op.by));
  op.ch.forEach(c => {
    if (c.e === 'trays' && c.id === trayId && c.inc) { const m = c.inc.adultMales || 0, f = c.inc.adultFemales || 0; delete c.inc.adultMales; delete c.inc.adultFemales; if (m || f) add('events', { type: 'adult', date, trayId, males: -m, females: -f, reason: 'count', note, transferId: link }); }
    const s = {}; Object.keys(c.set || {}).forEach(k => { s[k] = c.set[k][1]; });
    if (c.isNew && c.e === 'removals' && s.trayId === trayId && s.cohortId && !own.has(s.cohortId)) { const o = byId('cohorts', s.cohortId) || { speciesId: s.speciesId, birthDate: s.date }; add('cohorts', { trayId, speciesId: o.speciesId, birthDate: Core.d10(o.birthDate), initialCount: s.count, notes: note, type: 'found', entryDate: s.date, entryStage: s.stage, transferId: link }); c.set.cohortId = [null, extra[extra.length - 1].id]; } // taken from the group the count missed, so it can never be counted twice
    if (c.isNew && c.e === 'cohorts' && s.trayId === trayId) { const gone = Core.num(s.initialCount) - op.ch.filter(q => q.e === 'removals' && q.isNew && q.set.cohortId && q.set.cohortId[1] === c.id).reduce((n, q) => n + q.set.count[1], 0); if (gone > 0) add('removals', { cohortId: c.id, trayId, speciesId: s.speciesId, date: s.entryDate || s.birthDate, stage: s.entryStage, count: gone, reason: 'Unaccounted', notes: note, transferId: link }); }
  });
  op.ch = op.ch.filter(c => c.isNew || (c.inc && Object.keys(c.inc).length) || Object.keys(c.set || {}).length).concat(extra);
}

/* ---------- one tab at a time ---------- */
// Two open tabs would overwrite each other's storage, so only one may work.
function oneTab(start) {
  if (!navigator.locks) return start();
  const hold = opt => navigator.locks.request('rat-track' + TRIAL, opt, l => { if (!l) { sleepTab(start); return; } if (_asleep) return location.reload(); start(); return new Promise(() => {}); }).catch(() => sleepTab());
  if (TRIAL) document.body.insertAdjacentHTML('afterbegin', `<div class="trial-bar">${L('TRIAL COPY. Not the real records', 'ಪ್ರಯೋಗ ಪ್ರತಿ. ನಿಜವಾದ ದಾಖಲೆ ಅಲ್ಲ')}</div>`);
  hold({ ifAvailable: true });
  oneTab.steal = () => { _asleep = true; hold({ steal: true }); };
}
function sleepTab() {
  _asleep = true; clearTimeout(_timer);
  document.body.innerHTML = `<div class="asleep"><h1>${L('The app is open in another tab', 'ಆ್ಯಪ್ ಬೇರೆ ಟ್ಯಾಬ್‌ನಲ್ಲಿ ತೆರೆದಿದೆ')}</h1><p>${L('Only one tab can record at a time, so no entry gets lost.', 'ದಾಖಲೆ ಕಳೆದುಹೋಗದಂತೆ ಒಂದೇ ಟ್ಯಾಬ್ ಬಳಸಿ.')}</p><button class="btn primary big" data-act="use-here">${L('Use it here', 'ಇಲ್ಲಿ ಬಳಸಿ')}</button></div>`;
}
