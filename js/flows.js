/* ==================================================================
   flows.js — home, trays and every form that records something.
   All counting comes from core.js. All saving goes through act(),
   which gives each action one Undo.
   ================================================================== */
'use strict';

const L = (en, kn) => getLang() === 'kn' ? kn : en;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/* ---------- counting, cached until something changes ---------- */
let _cx = null;
function dropIndex() { _cx = null; }
function cx() { return _cx || (_cx = Core.build(state)); }
const today = () => Core.dn(todayISO());
const sum = a => a.reduce((n, v) => n + v, 0);

// Kept for the older screens; both answer from core.js.
function cohortNet(c, date) { const o = c && cx().cohortById[c.id]; return o ? Core.cohortNet(o, Core.dn(date || new Date())) : 0; }
function trayAdultSex(trayId) {
  const t = byId('trays', trayId);
  return !t || (t.adultMales == null && t.adultFemales == null) ? null : { males: Number(t.adultMales) || 0, females: Number(t.adultFemales) || 0 };
}
function frozenMap() {
  const m = new Map(), s = Core.freezer(cx(), 0, 99999).stock;
  Object.keys(s).forEach(k => { const [sp, st] = k.split('|'); if (s[k]) { if (!m.has(sp)) m.set(sp, new Map()); m.get(sp).set(st, s[k]); } });
  return m;
}
const frozenBySpeciesStage = frozenMap;
function frozenByStage() { const m = new Map(); frozenMap().forEach(s => s.forEach((n, st) => m.set(st, (m.get(st) || 0) + n))); return m; }
const chicksInFreezer = () => Math.max(0, Core.freezer(cx(), 0, 99999).chicks);

// What is in a tray, by stage: { Pinky: {n, groups}, Adult: {n, adult:true}, sort: {n, groups} }
function buckets(trayId) {
  const x = cx(), tr = x.trays[trayId], out = [], by = {}; if (!tr) return out;
  const sp = x.sp[tr.speciesId], d = today();
  (x.byTray[trayId] || []).forEach(c => {
    if (c.left <= 0) return;
    const age = d - c.born, k = c.sp && age >= c.sp.adultDay ? 'sort' : Core.stageAt(c.sp, Math.max(0, age));
    (by[k] = by[k] || { key: k, n: 0, groups: [] }).groups.push(c); by[k].n += c.left;
  });
  (sp ? sp.stages : []).forEach(s => { if (by[s.name]) out.push(by[s.name]); });
  const ad = (Number(tr.adultMales) || 0) + (Number(tr.adultFemales) || 0);
  if (ad) out.push({ key: sp ? sp.last : 'Adult', n: ad, adult: true, groups: [] });
  if (by.sort) out.push(by.sort);
  return out;
}
const bucketName = k => k === 'sort' ? L('Older pups to sort', 'ವಿಂಗಡಿಸಬೇಕಾದ ದೊಡ್ಡ ಮರಿಗಳು') : tStage(k);

const REASONS = {
  Feeding: ['Fed', 'ಆಹಾರಕ್ಕೆ'], Frozen: ['Frozen', 'ಫ್ರೀಜ್'], FrozenBefore: ['Frozen earlier', 'ಮೊದಲೇ ಫ್ರೀಜ್'], Dead: ['Died', 'ಸತ್ತಿದೆ'], Sold: ['Sold', 'ಮಾರಾಟ'],
  Transfer: ['Moved out', 'ಬೇರೆ ಟ್ರೇಗೆ'], Unaccounted: ['Not found', 'ಸಿಗಲಿಲ್ಲ'], Matured: ['Kept as adults', 'ದೊಡ್ಡವುಗಳಾಗಿ ಇಟ್ಟದ್ದು'], AlreadyCounted: ['Already in the adult count', 'ಈಗಾಗಲೇ ಎಣಿಸಲಾಗಿದೆ'], Other: ['Other', 'ಇತರೆ']
};
const reasonName = r => REASONS[r] ? L(...REASONS[r]) : (r || '—');

/* ---------- saving: one action, one package, one toast, one Undo ---------- */
function act(msg, fn, o = {}) {
  if (_open) commit();
  dropIndex();
  try { fn(); } catch (e) { // half an entry is never kept
    if (_open) _open.keys.forEach(([en, id]) => { const was = _shadow[sk(en, id)], r = byId(en, id); if (!r) return; if (!was) state[en] = state[en].filter(x => x !== r); else { Object.keys(r).forEach(k => delete r[k]); Object.assign(r, copy(was)); } });
    _open = null; dropIndex(); console.error(e); return toast(L('Nothing was saved. Please try again.', 'ಉಳಿದಿಲ್ಲ. ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ.'), true);
  }
  const op = commit(Object.assign({ what: msg }, o));
  closeModal(); markTabsDirty(); render();
  if (op && !_onPhone) return; // the storage warning stays on the screen
  toast(msg, false, op && (() => { undoOp(op); markTabsDirty(); render(); toast(L('Undone', 'ಹಿಂತೆಗೆಯಲಾಗಿದೆ')); }));
}
function save(entity, fields) { const r = rec(entity, fields); upsertLocal(entity, r); touch(entity, r); return r; }
function changeAdults(trayId, m, f, reason, date, link, note) {
  const t = byId('trays', trayId);
  t.adultMales = Math.max(0, (Number(t.adultMales) || 0) + m); t.adultFemales = Math.max(0, (Number(t.adultFemales) || 0) + f); touch('trays', t);
  if (m || f) save('events', { type: 'adult', date, trayId, males: m, females: f, reason, note: note || '', transferId: link || '' });
}
// Takes n young out of a tray, oldest group first.
function takeYoung(trayId, groups, n, fields, sex) {
  let m = sex && sex.m || 0, f = sex && sex.f || 0; const known = !!sex && (sex.m != null || sex.f != null), taken = [];
  groups.slice().sort((a, b) => a.born - b.born).forEach(c => {
    const k = Math.min(n, c.left - (c.took || 0)); if (k <= 0) return;
    const km = Math.min(m, k), kf = Math.min(f, k - km); m -= km; f -= kf; n -= k; c.took = (c.took || 0) + k;
    save('removals', Object.assign({ cohortId: c.id, trayId, speciesId: c.spId, count: k, males: known ? km : null, females: known ? kf : null, cause: '', notes: '' }, fields, fields.stage ? {} : { stage: Core.stageAt(c.sp, Math.max(0, Core.dn(fields.date) - c.born)) }));
    taken.push({ c, n: k, m: known ? km : null, f: known ? kf : null });
  });
  return taken;
}
function takeAdults(trayId, m, f, fields) {
  const t = byId('trays', trayId), sp = cx().sp[t.speciesId];
  t.adultMales = Math.max(0, (Number(t.adultMales) || 0) - m); t.adultFemales = Math.max(0, (Number(t.adultFemales) || 0) - f); touch('trays', t);
  return save('removals', Object.assign({ cohortId: '', trayId, speciesId: t.speciesId, stage: sp ? sp.last : 'Adult', count: m + f, males: m, females: f, cause: '', notes: '' }, fields));
}

/* ---------- form pieces ---------- */
const fNum = (id, label, o = {}) => `<label class="field"><span>${label}</span><input id="${id}" type="number" inputmode="numeric" min="0" step="1" ${o.max != null ? `max="${o.max}"` : ''} value="${o.value ?? ''}" placeholder="${o.ph ?? ''}"></label>`;
const fText = (id, label, v = '', ph = '') => `<label class="field"><span>${label}</span><input id="${id}" type="text" maxlength="120" value="${esc(v)}" placeholder="${esc(ph)}"></label>`;
const fDate = (id, label, v) => `<label class="field"><span>${label}</span><input id="${id}" type="date" max="${todayISO()}" value="${v || todayISO()}"></label>`;
const fSeg = (name, opts, sel) => `<div class="seg" role="radiogroup" data-seg="${name}">${opts.map(([v, l]) => `<button type="button" role="radio" aria-checked="${v === sel}" class="seg-btn${v === sel ? ' on' : ''}" data-v="${esc(v)}">${l}</button>`).join('')}</div>`;
const fStep = (id, v, max, label) => `<div class="stepper"><button type="button" data-step="-1" data-for="${id}" aria-label="${L('Less', 'ಕಡಿಮೆ')}">−</button><input id="${id}" ${label ? `aria-label="${esc(label)}"` : ''} type="number" inputmode="numeric" min="0" ${max != null ? `max="${max}"` : ''} value="${v}"><button type="button" data-step="1" data-for="${id}" aria-label="${L('More', 'ಹೆಚ್ಚು')}">+</button></div>`;
const fSave = (label, id = 'save') => `<div class="form-foot"><button class="btn primary block big" id="${id}">${label}</button></div>`;
const more = (label, body) => `<details class="more-f"><summary>${label}</summary>${body}</details>`;
const val = id => ($('#' + id)?.value ?? '').trim();
// Whole number or null (blank). Returns NaN for anything else, so forms can refuse it.
const int = id => { const v = val(id); return v === '' ? null : /^\d{1,4}$/.test(v) ? Number(v) : NaN; };
const seg = n => $(`[data-seg="${n}"] .on`)?.dataset.v || '';
const bad = m => { toast(m, true); return false; };
const goodDate = id => { const d = Core.dn(val(id)); return d == null ? bad(L('Pick a date', 'ದಿನಾಂಕ ಆರಿಸಿ')) : d > today() ? bad(L('The date is in the future', 'ದಿನಾಂಕ ಮುಂದಿನದು')) : val(id); };
// What a tray looks like right now. If it differs when Save is pressed, another phone's entry arrived meanwhile.
const traySig = id => { const t = byId('trays', id); return t && !t.deleted ? [t.adultMales, t.adultFemales, t.gravidFemales].concat((cx().byTray[id] || []).filter(c => c.left > 0).map(c => c.id + ':' + c.left)).join() : 'gone'; };
function form(title, html, onSave, onChange, watch) { // watch: { trays: [ids], again: () => reopen }
  if (!state.meta.keeper && !form.asking && state.meta.scriptUrl) return askName(() => form(title, html, onSave, onChange, watch));
  const sig = watch && watch.trays.map(traySig).join('/');
  openModal(title, html, root => {
    root.onclick = e => {
      const b = e.target.closest('.seg-btn'), s = e.target.closest('[data-step]');
      if (b) { b.parentNode.querySelectorAll('.seg-btn').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-checked', x === b); }); if (onChange) onChange(root); }
      if (s) { const i = $('#' + s.dataset.for); i.value = Math.max(0, Math.min(i.max ? Number(i.max) : 9999, (Number(i.value) || 0) + Number(s.dataset.step))); if (onChange) onChange(root); }
    };
    root.oninput = () => onChange && onChange(root);
    if (onChange) onChange(root);
    const btn = $('#save', root); if (btn) btn.onclick = () => {
      if (watch && watch.trays.map(traySig).join('/') !== sig) { toast(L('Another phone just changed this tray. Check the new numbers, then save.', 'ಬೇರೆ ಫೋನ್ ಈ ಟ್ರೇ ಬದಲಾಯಿಸಿದೆ. ಹೊಸ ಸಂಖ್ಯೆ ನೋಡಿ.'), true); if (watch.trays.every(id => byId('trays', id) && !byId('trays', id).deleted)) watch.again(); else closeModal(); return; }
      onSave(root);
    };
    $('.modal').scrollTop = 0;
  });
}
function askName(then) {
  form.asking = true; const names = [...new Set(ENTITIES.flatMap(e => state[e].map(r => r.by)).filter(Boolean))].sort();
  form(L('Who uses this phone?', 'ಈ ಫೋನ್ ಯಾರದು?'), `<p class="hint">${L('Asked once. The name is saved with every entry.', 'ಒಮ್ಮೆ ಮಾತ್ರ. ಪ್ರತಿ ದಾಖಲೆಯೊಂದಿಗೆ ಉಳಿಯುತ್ತದೆ.')}</p>${names.length ? `<div class="chips">${names.slice(0, 12).map(n => `<button type="button" class="btn" data-name="${esc(n)}">${esc(n)}</button>`).join('')}</div>` : ''}${fText('kn', L('Name', 'ಹೆಸರು'))}${fSave(L('Save', 'ಉಳಿಸಿ'))}`, () => { if (!val('kn')) return bad(L('Enter a name', 'ಹೆಸರು ನಮೂದಿಸಿ')); state.meta.keeper = val('kn'); saveState(); markTabsDirty(); if (then) then(); else { closeModal(); render(); } });
  form.asking = false; $$('[data-name]').forEach(b => { b.onclick = () => { $('#kn').value = b.dataset.name; $('#save').click(); }; });
}
const trayName = id => byId('trays', id)?.name || id || '—';

/* ---------- choosing a tray ---------- */
let _recent = [];
function pickTray(title, cb, o = {}) {
  const x = cx(), d = today();
  const all = x.trayList.filter(t => !o.only || o.only(t)).map(t => ({ t, c: Core.trayCensus(x, t, d) })).filter(a => !o.withAnimals || a.c.onRecord > 0);
  const nm = a => String(a.t.name || ''), order = (a, b) => nm(a).localeCompare(nm(b), undefined, { numeric: true });
  const chip = a => `<button type="button" class="tray-chip" data-pick="${esc(a.t.id)}"><b>${esc(nm(a))}</b><span>${a.c.onRecord || L('empty', 'ಖಾಲಿ')}</span></button>`;
  openModal(title, `<label class="field"><span>${L('Tray', 'ಟ್ರೇ')}</span><input id="pick-q" type="text" autocomplete="off" autocapitalize="characters" placeholder="${L('Type a tray name, e.g. A12', 'ಟ್ರೇ ಹೆಸರು, ಉದಾ. A12')}"></label><div id="pick-list"></div>`, root => {
    const draw = () => {
      const q = val('pick-q').toUpperCase().replace(/[^A-Z0-9]/g, ''), key = a => nm(a).toUpperCase().replace(/[^A-Z0-9]/g, '');
      let html = '';
      if (q) { const hit = all.filter(a => key(a).startsWith(q)).sort((a, b) => key(a).length - key(b).length || order(a, b)); html = hit.length ? `<div class="chips">${hit.slice(0, 40).map(chip).join('')}</div>` : `<p class="muted">${L('No tray matches.', 'ಯಾವುದೇ ಟ್ರೇ ಇಲ್ಲ.')}</p>`; }
      else {
        const rec = _recent.map(id => all.find(a => a.t.id === id)).filter(Boolean);
        if (rec.length) html += `<h4 class="sub">${L('Recent', 'ಇತ್ತೀಚಿನ')}</h4><div class="chips">${rec.map(chip).join('')}</div>`;
        x.shelfList.slice().sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0)).forEach(s => { const l = all.filter(a => a.t.shelfId === s.id).sort(order); if (l.length) html += `<details class="more-f"><summary>${L('Shelf', 'ಶೆಲ್ಫ್')} ${esc(s.name)} · ${l.length}</summary><div class="chips">${l.map(chip).join('')}</div></details>`; });
      }
      $('#pick-list').innerHTML = html;
    };
    draw(); $('#pick-q').oninput = draw; if (window.innerWidth > 700) $('#pick-q').focus();
    root.oninput = null;
    root.onclick = e => { const b = e.target.closest('[data-pick]'); if (!b) return; const id = b.dataset.pick; _recent = [id, ..._recent.filter(r => r !== id)].slice(0, 6); cb(id); };
  });
}

/* ================================================================
   The four everyday actions
   ================================================================ */
function litterForm(trayId) {
  const tr = byId('trays', trayId), sp = cx().sp[tr.speciesId]; if (!sp) return toast(L('Set the species of this tray first', 'ಮೊದಲು ಪ್ರಭೇದ ಆರಿಸಿ'), true);
  const g = Number(tr.gravidFemales) || 0, fem = Number(tr.adultFemales) || 0;
  form(`${L('Litter born', 'ಮರಿ ಹುಟ್ಟಿದೆ')} · ${trayName(trayId)}`, `
    <div class="field"><span class="lab">${L('Live pups', 'ಜೀವಂತ ಮರಿಗಳು')}</span>${fStep('n', '', 30, L('Live pups', 'ಜೀವಂತ ಮರಿಗಳು'))}</div>
    ${fDate('d', L('Born on', 'ಹುಟ್ಟಿದ ದಿನ'))}
    ${more(L('Dead at birth, mother', 'ಹುಟ್ಟುವಾಗ ಸತ್ತದ್ದು, ತಾಯಿ'), fNum('dead', L('Found dead at birth', 'ಹುಟ್ಟುವಾಗ ಸತ್ತದ್ದು')) + fText('dam', L('Mother ID, if she is marked', 'ತಾಯಿ ಗುರುತು')) + fText('note', L('Note', 'ಟಿಪ್ಪಣಿ')))}
    ${g ? `<p class="hint">${L(`${g} marked pregnant here. This litter takes one off.`, `ಇಲ್ಲಿ ${g} ಗರ್ಭಿಣಿ. ಒಂದು ಕಡಿಮೆಯಾಗುತ್ತದೆ.`)}</p>` : ''}${fSave(L('Save litter', 'ಉಳಿಸಿ'))}`, () => {
    const n = int('n'), dead = int('dead') || 0, date = goodDate('d'); if (!date) return;
    if (n == null) return bad(L('Enter the number of live pups. Use 0 if none lived.', 'ಜೀವಂತ ಮರಿಗಳ ಸಂಖ್ಯೆ ನಮೂದಿಸಿ. ಇಲ್ಲದಿದ್ದರೆ 0.'));
    if (!(n + dead > 0)) return bad(L('Enter the number of pups', 'ಮರಿಗಳ ಸಂಖ್ಯೆ ನಮೂದಿಸಿ'));
    if (n + dead > 30) return bad(L('More than 30 pups: save each litter on its own', 'ಪ್ರತಿ ಹೆರಿಗೆಯನ್ನು ಬೇರೆ ಉಳಿಸಿ'));
    const note = val('note'), dam = val('dam'), store = sure => act(L(`${plural(n, 'pup', 'pups')} saved in ${tr.name}`, `${tr.name}: ${n} ಮರಿ ಉಳಿಸಲಾಗಿದೆ`), () => {
      const link = uid(), c = save('cohorts', { trayId, speciesId: sp.id, birthDate: date, initialCount: n + dead, males: null, females: null, notes: note, type: 'birth', entryDate: date, entryStage: sp.stages[0].name, dam, damsInTray: fem || null, reviewed: true, transferId: dead ? link : '' });
      if (dead) save('removals', { cohortId: c.id, trayId, speciesId: sp.id, date, stage: sp.stages[0].name, count: dead, males: null, females: null, reason: 'Dead', cause: 'Dead at birth', notes: '', transferId: link });
      if (g) { tr.gravidFemales = g - 1; if (g === 1) tr.gravidSince = ''; save('events', { type: 'preg', date, trayId, cohortId: c.id, count: 1, reason: 'born' }); }
      if (n) tr.lactatingFemales = Math.min(fem || 99, (Number(tr.lactatingFemales) || 0) + 1);
      touch('trays', tr);
    }, { sure });
    const twin = cx().cohorts.find(c => c.trayId === trayId && c.kind === 'birth' && Math.abs(c.born - Core.dn(date)) <= 1); if (!twin) return store();
    openModal(L('Is this the same litter?', 'ಇದು ಅದೇ ಹೆರಿಗೆಯೇ?'), `<p>${L(`${twin.n0} pups born ${Core.nice(twin.born)} are already saved in ${esc(tr.name)}${twin.r.by ? ' by ' + esc(twin.r.by) : ''}. You entered ${n}.`, `${esc(tr.name)}: ${Core.nice(twin.born)} ರಂದು ${twin.n0} ಮರಿ ಈಗಾಗಲೇ ಇದೆ. ನೀವು ನಮೂದಿಸಿದ್ದು ${n}.`)}</p><div class="form-foot two"><button class="btn big" id="tw-same">${L('Same litter', 'ಅದೇ ಹೆರಿಗೆ')}</button><button class="btn primary big" id="tw-new">${L('Another litter', 'ಬೇರೆ ಹೆರಿಗೆ')}</button></div>`, () => { $('#tw-same').onclick = () => { closeModal(); toast(L('Not saved again', 'ಮತ್ತೆ ಉಳಿಸಲಿಲ್ಲ')); }; $('#tw-new').onclick = () => store(['twin']); });
  });
}

function removeForm(trayId, pre) {
  const bs = buckets(trayId); if (!bs.length) return toast(L('This tray is empty on record. Count it first.', 'ದಾಖಲೆಯಲ್ಲಿ ಟ್ರೇ ಖಾಲಿ. ಮೊದಲು ಎಣಿಸಿ.'), true);
  const first = bs.find(b => b.key === pre) || bs.find(b => b.key !== 'sort') || bs[0], tr = byId('trays', trayId);
  form(`${L('Removed', 'ತೆಗೆದದ್ದು')} · ${trayName(trayId)}`, `
    ${fSeg('stage', bs.map(b => [b.key, `${esc(bucketName(b.key))} <i>${b.n}</i>`]), first.key)}
    <div id="amount"></div>
    <div class="field"><span class="lab">${L('What happened', 'ಏನಾಯಿತು')}</span>${fSeg('why', ['Feeding', 'Frozen', 'Dead', 'Sold', 'Other'].map(r => [r, reasonName(r)]), '')}</div>
    <div id="dead" hidden><label class="field"><span>${L('Cause', 'ಕಾರಣ')}</span><select id="cause">${DEATH_CAUSES.map(c => `<option>${c}</option>`).join('')}</select></label>
      ${state.meta.scriptUrl ? `<label class="field"><span>${L('Photo (optional)', 'ಫೋಟೋ')}</span><input id="photo" type="file" accept="image/*" capture="environment"></label>` : ''}</div>
    ${fDate('d', L('Date', 'ದಿನಾಂಕ'))}${more(L('Sex, note', 'ಲಿಂಗ, ಟಿಪ್ಪಣಿ'), `<div class="field-row" id="sexrow">${fNum('m', '♂')}${fNum('f', '♀')}</div>${fText('note', L('Note', 'ಟಿಪ್ಪಣಿ'))}`)}
    ${fSave(L('Save', 'ಉಳಿಸಿ'))}`, () => {
    const b = bs.find(x => x.key === seg('stage')), why = seg('why'), date = goodDate('d'); if (!date) return;
    if (!why) return bad(L('Choose what happened', 'ಏನಾಯಿತು ಆರಿಸಿ'));
    const base = { date, reason: why, cause: why === 'Dead' ? val('cause') : '', notes: val('note') };
    let n;
    if (b.adult) {
      const m = int('am') || 0, f = int('af') || 0; n = m + f;
      if (!(n > 0)) return bad(L('Enter how many ♂ and ♀', '♂ ಮತ್ತು ♀ ಸಂಖ್ಯೆ ನಮೂದಿಸಿ'));
      if (m > (Number(tr.adultMales) || 0) || f > (Number(tr.adultFemales) || 0)) return bad(L(`On record: ♂${tr.adultMales || 0} ♀${tr.adultFemales || 0}. If that is wrong, count the tray first.`, `ದಾಖಲೆ: ♂${tr.adultMales || 0} ♀${tr.adultFemales || 0}. ಮೊದಲು ಎಣಿಸಿ.`));
      act(L(`${n} removed from ${tr.name}`, `${tr.name}: ${n} ತೆಗೆಯಲಾಗಿದೆ`), () => takeAdults(trayId, m, f, base));
    } else {
      n = int('n'); const m = int('m'), f = int('f');
      if (!(n > 0)) return bad(L('Enter how many', 'ಎಷ್ಟು ಎಂದು ನಮೂದಿಸಿ'));
      if (n > b.n) return bad(L(`Only ${b.n} on record. If there are more, count the tray first.`, `ದಾಖಲೆಯಲ್ಲಿ ${b.n} ಮಾತ್ರ. ಮೊದಲು ಎಣಿಸಿ.`));
      if (Number.isNaN(m) || Number.isNaN(f) || (m || 0) + (f || 0) > n) return bad(L('♂ + ♀ is more than the number removed', '♂ + ♀ ಹೆಚ್ಚಾಗಿದೆ'));
      act(L(`${n} removed from ${tr.name}`, `${tr.name}: ${n} ತೆಗೆಯಲಾಗಿದೆ`), () => takeYoung(trayId, b.groups, n, Object.assign({ transferId: uid(), stage: b.key === 'sort' ? cx().sp[tr.speciesId].last : b.key }, base), { m, f }));
    }
    if (why === 'Dead' && _photo) sendPhoto(_photo, tr.name, date, base.cause);
    _photo = null;
  }, root => {
    const b = bs.find(x => x.key === seg('stage')), box = $('#amount');
    if (box.dataset.k !== b.key) {
      box.dataset.k = b.key;
      box.innerHTML = b.adult ? `<div class="field-row"><div class="field"><span class="lab">♂ (${tr.adultMales || 0})</span>${fStep('am', 0, tr.adultMales || 0, '♂')}</div><div class="field"><span class="lab">♀ (${tr.adultFemales || 0})</span>${fStep('af', 0, tr.adultFemales || 0, '♀')}</div></div>`
        : `<div class="field"><span class="lab">${L('How many', 'ಎಷ್ಟು')}</span>${fStep('n', b.n === 1 ? 1 : '', b.n, L('How many', 'ಎಷ್ಟು'))}<button type="button" class="btn sm" id="all">${L('All', 'ಎಲ್ಲಾ')} ${b.n}</button></div>`;
      const all = $('#all'); if (all) all.onclick = () => { $('#n').value = b.n; };
    }
    $('#sexrow').hidden = !!b.adult; $('#dead').hidden = seg('why') !== 'Dead';
    const p = $('#photo'); _photo = p && p.files[0] || null;
  }, { trays: [trayId], again: () => removeForm(trayId, seg('stage')) });
}
let _photo = null;
function sendPhoto(file, name, date, cause) {
  if (file.size > 9e6) return toast(L('The photo is over 9 MB and was not sent', 'ಫೋಟೋ ದೊಡ್ಡದು, ಕಳುಹಿಸಲಿಲ್ಲ'), true);
  const r = new FileReader();
  r.onload = async () => {
    try {
      const [h, b64] = r.result.split(','), res = await apiFetch({ action: 'uploadImage', imageBase64: b64, mimeType: (h.match(/:(.*?);/) || [])[1] || 'image/jpeg', fileName: name + '_' + date, cause: String(cause || 'unknown').toLowerCase() }), d = await res.json();
      if (d.error) throw new Error(d.error);
    } catch (e) { toast(L('The death is saved, but the photo was not sent: ', 'ಫೋಟೋ ಕಳುಹಿಸಲಿಲ್ಲ: ') + e.message, true); }
  };
  r.readAsDataURL(file);
}

function moveForm(from, pre = {}) {
  const go = to => {
    const bs = buckets(from).filter(b => b.key !== 'sort'), tr = byId('trays', from), dest = byId('trays', to);
    if (!bs.length) return toast(L('Nothing here to move. Sort the older pups first.', 'ಸ್ಥಳಾಂತರಿಸಲು ಏನೂ ಇಲ್ಲ.'), true);
    if (tr.speciesId !== dest.speciesId && buckets(to).length) return toast(L('That tray holds another species', 'ಆ ಟ್ರೇಯಲ್ಲಿ ಬೇರೆ ಪ್ರಭೇದ ಇದೆ'), true);
    const first = bs.find(b => pre.adult && b.adult) || bs[0];
    form(`${L('Moved', 'ಸ್ಥಳಾಂತರ')} · ${trayName(from)} → ${trayName(to)}`, `${fSeg('stage', bs.map(b => [b.key, `${esc(bucketName(b.key))} <i>${b.n}</i>`]), first.key)}<div id="amount"></div>${fDate('d', L('Date', 'ದಿನಾಂಕ'))}${fSave(L('Save move', 'ಉಳಿಸಿ'))}`, () => {
      const b = bs.find(x => x.key === seg('stage')), date = goodDate('d'), link = uid(); if (!date) return;
      const m = int('am') || 0, f = int('af') || 0, n = b.adult ? m + f : int('n');
      if (!(n > 0)) return bad(L('Enter how many', 'ಎಷ್ಟು ಎಂದು ನಮೂದಿಸಿ'));
      if (b.adult ? m > (Number(tr.adultMales) || 0) || f > (Number(tr.adultFemales) || 0) : n > b.n) return bad(L('More than this tray has on record', 'ದಾಖಲೆಗಿಂತ ಹೆಚ್ಚು'));
      act(L(`${n} moved from ${tr.name} to ${dest.name}`, `${tr.name} → ${dest.name}: ${n}`), () => {
        if (tr.speciesId !== dest.speciesId) { dest.speciesId = tr.speciesId; touch('trays', dest); }
        if (b.adult) { takeAdults(from, m, f, { date, reason: 'Transfer', notes: 'To ' + dest.name, transferId: link }); changeAdults(to, m, f, 'moved', date, link, 'From ' + tr.name); }
        else takeYoung(from, b.groups, n, { date, stage: b.key, reason: 'Transfer', notes: 'To ' + dest.name, transferId: link }).forEach(p =>
          save('cohorts', { trayId: to, speciesId: p.c.spId, birthDate: Core.d10(p.c.r.birthDate), initialCount: p.n, males: null, females: null, notes: 'Transfer from ' + tr.name, type: 'transfer', entryDate: date, entryStage: b.key, dam: p.c.r.dam || '', source: p.c.id, transferId: link }));
      });
    }, () => {
      const b = bs.find(x => x.key === seg('stage')), box = $('#amount'); if (box.dataset.k === b.key) return; box.dataset.k = b.key;
      box.innerHTML = b.adult ? `<div class="field-row"><div class="field"><span class="lab">♂ (${tr.adultMales || 0})</span>${fStep('am', pre.m || 0, tr.adultMales || 0, '♂')}</div><div class="field"><span class="lab">♀ (${tr.adultFemales || 0})</span>${fStep('af', pre.f || 0, tr.adultFemales || 0, '♀')}</div></div>` : `<div class="field"><span class="lab">${L('How many', 'ಎಷ್ಟು')}</span>${fStep('n', b.n, b.n, L('How many', 'ಎಷ್ಟು'))}</div>`;
    }, { trays: [from, to], again: () => go(to) });
  };
  if (pre.to) go(pre.to); else pickTray(`${L('Move from', 'ಇಲ್ಲಿಂದ')} ${trayName(from)} ${L('to', '→')}…`, go, { only: t => t.id !== from });
}

function intakeForm(trayId) {
  const tr = byId('trays', trayId), sp = cx().sp[tr.speciesId]; if (!sp) return toast(L('Set the species of this tray first', 'ಮೊದಲು ಪ್ರಭೇದ ಆರಿಸಿ'), true);
  form(`${L('Bought in', 'ಹೊರಗಿನಿಂದ ಬಂದದ್ದು')} · ${tr.name}`, `<p class="hint">${L('Only for animals from outside. For pups born here use “Litter born”.', 'ಹೊರಗಿನಿಂದ ಬಂದವುಗಳಿಗೆ ಮಾತ್ರ. ಇಲ್ಲಿ ಹುಟ್ಟಿದವುಗಳಿಗೆ “ಮರಿ ಹುಟ್ಟಿದೆ” ಬಳಸಿ.')}</p>
    ${fSeg('stage', sp.stages.map(s => [s.name, esc(tStage(s.name))]), sp.stages[0].name)}<div id="amount"></div>${fDate('d', L('Arrived on', 'ಬಂದ ದಿನ'))}${fText('src', L('From (supplier or place)', 'ಎಲ್ಲಿಂದ'))}${fSave(L('Save', 'ಉಳಿಸಿ'))}`, () => {
    const stage = seg('stage'), adult = stage === sp.last, date = goodDate('d'), m = int('am') || 0, f = int('af') || 0, n = adult ? m + f : int('n'); if (!date) return;
    if (!(n > 0)) return bad(L('Enter how many', 'ಎಷ್ಟು ಎಂದು ನಮೂದಿಸಿ'));
    act(L(`${n} added to ${tr.name}`, `${tr.name}: ${n} ಸೇರಿಸಲಾಗಿದೆ`), () => {
      const link = uid(), src = val('src'), start = Core.num(sp.stages.find(s => s.name === stage).startDay);
      const c = save('cohorts', { trayId, speciesId: sp.id, birthDate: Core.fromDn(Core.dn(date) - start), initialCount: n, males: adult ? m : null, females: adult ? f : null, notes: `Intake · ${stage} · ${date}${src ? ' — ' + src : ''}`, type: 'intake', entryDate: date, entryStage: stage, source: src, reviewed: true, transferId: adult ? link : '' });
      if (adult) { save('removals', { cohortId: c.id, trayId, speciesId: sp.id, date, stage, count: n, males: m, females: f, reason: 'Matured', cause: '', notes: 'Added to the adult count', transferId: link }); changeAdults(trayId, m, f, 'intake', date, link); }
    });
  }, () => { const a = seg('stage') === sp.last, box = $('#amount'); if (box.dataset.k === String(a)) return; box.dataset.k = String(a); box.innerHTML = a ? `<div class="field-row"><div class="field"><span class="lab">♂</span>${fStep('am', 0, null, '♂')}</div><div class="field"><span class="lab">♀</span>${fStep('af', 0, null, '♀')}</div></div>` : `<div class="field"><span class="lab">${L('How many', 'ಎಷ್ಟು')}</span>${fStep('n', '', null, L('How many', 'ಎಷ್ಟು'))}</div>`; });
}

/* ================================================================
   Catching up: sort, count, review, pregnancies
   ================================================================ */
function sortForm(trayId, next) {
  const tr = byId('trays', trayId), b = buckets(trayId).find(x => x.key === 'sort'); if (!b) return toast(L('Nothing to sort here', 'ಇಲ್ಲಿ ವಿಂಗಡಿಸಲು ಏನೂ ಇಲ್ಲ'));
  const F = [['km', L('Kept ♂ (add to adults)', 'ಇಟ್ಟದ್ದು ♂')], ['kf', L('Kept ♀ (add to adults)', 'ಇಟ್ಟದ್ದು ♀')], ['AlreadyCounted', L('Already in the adult count', 'ಈಗಾಗಲೇ ಎಣಿಸಲಾಗಿದೆ')], ['Feeding', L('Fed', 'ಆಹಾರಕ್ಕೆ')], ['Frozen', L('Frozen now (adds to freezer stock)', 'ಈಗ ಫ್ರೀಜ್ (ಸ್ಟಾಕ್‌ಗೆ ಸೇರುತ್ತದೆ)')], ['FrozenBefore', L('Frozen earlier (already in the freezer log)', 'ಮೊದಲೇ ಫ್ರೀಜ್ (ಈಗಾಗಲೇ ದಾಖಲಾಗಿದೆ)')], ['Dead', L('Died', 'ಸತ್ತಿದೆ')], ['Unaccounted', L('Not found', 'ಸಿಗಲಿಲ್ಲ')]];
  const got = () => sum(F.map(([k]) => int('s-' + k) || 0));
  form(`${L('Sort older pups', 'ದೊಡ್ಡ ಮರಿ ವಿಂಗಡಣೆ')} · ${tr.name}`, `
    <p class="hint">${L(`${b.n} pups here passed the adult age. The adult count is ♂${tr.adultMales || 0} ♀${tr.adultFemales || 0}. Look in the tray, then say where they went.`, `${b.n} ಮರಿಗಳು ದೊಡ್ಡದಾಗಿವೆ. ಈಗಿನ ಎಣಿಕೆ ♂${tr.adultMales || 0} ♀${tr.adultFemales || 0}. ಟ್ರೇ ನೋಡಿ ನಮೂದಿಸಿ.`)}</p>
    <ul class="mini">${b.groups.map(c => `<li>${c.left} · ${L('born', 'ಹುಟ್ಟಿದ್ದು')} ${Core.nice(c.born)} · ${today() - c.born} ${L('days old', 'ದಿನ')}</li>`).join('')}</ul>
    ${F.map(([k, l]) => `<div class="sort-row"><span>${l}</span>${fStep('s-' + k, 0, b.n, l)}<button type="button" class="btn sm" data-rest="s-${k}">${L('Rest', 'ಉಳಿದದ್ದು')}</button></div>`).join('')}
    <p id="left" class="left" role="status"></p>${fDate('d', L('Sorted on', 'ದಿನಾಂಕ'))}${fSave(L('Save', 'ಉಳಿಸಿ'))}`, () => {
    const date = goodDate('d'); if (!date) return; if (F.some(([k]) => Number.isNaN(int('s-' + k)))) return bad(L('Use whole numbers', 'ಪೂರ್ಣ ಸಂಖ್ಯೆ ಬಳಸಿ'));
    if (got() !== b.n) return bad(L(`These must add up to ${b.n}`, `ಒಟ್ಟು ${b.n} ಆಗಬೇಕು`));
    const v = {}; F.forEach(([k]) => { v[k] = int('s-' + k) || 0; });
    act(L(`${b.n} sorted in ${tr.name}`, `${tr.name}: ${b.n} ವಿಂಗಡಿಸಲಾಗಿದೆ`), () => {
      const link = uid(), base = { date, stage: cx().sp[tr.speciesId].last, notes: 'Sorted at review', transferId: link }, groups = b.groups.slice();
      if (v.km + v.kf) { takeYoung(trayId, groups, v.km + v.kf, Object.assign({ reason: 'Matured' }, base), { m: v.km, f: v.kf }); changeAdults(trayId, v.km, v.kf, 'matured', date, link); }
      ['AlreadyCounted', 'Feeding', 'Frozen', 'FrozenBefore', 'Dead', 'Unaccounted'].forEach(k => { if (v[k]) takeYoung(trayId, groups, v[k], Object.assign({ reason: k, cause: k === 'Dead' ? 'Unknown' : '' }, base)); });
    });
    if (next) setTimeout(() => sortList(), 250);
  }, root => {
    const l = b.n - got(), el = $('#left'); el.textContent = l === 0 ? L('All sorted ✓', 'ಎಲ್ಲಾ ಆಯಿತು ✓') : l > 0 ? L(`${l} left to place`, `${l} ಉಳಿದಿವೆ`) : L(`${-l} too many`, `${-l} ಹೆಚ್ಚು`); el.className = 'left ' + (l === 0 ? 'good' : 'todo');
    $$('[data-rest]', root).forEach(x => { x.onclick = ev => { ev.stopPropagation(); const i = $('#' + x.dataset.rest); i.value = Math.max(0, (int(x.dataset.rest) || 0) + b.n - got()); root.oninput(); }; });
  }, { trays: [trayId], again: () => sortForm(trayId, next) });
}
function traysToSort() { const x = cx(), d = today(); return x.trayList.map(t => ({ t, c: Core.trayCensus(x, t, d) })).filter(o => o.c.unsorted).sort((a, b) => b.c.unsorted - a.c.unsorted); }
function sortList() {
  const l = traysToSort();
  openModal(L('Older pups to sort', 'ವಿಂಗಡಿಸಬೇಕಾದ ದೊಡ್ಡ ಮರಿಗಳು'), l.length ? `<p class="hint">${L('Do a few trays at a time. The app works without finishing this.', 'ಒಂದೊಂದಾಗಿ ಮಾಡಿ. ಮುಗಿಸದಿದ್ದರೂ ಆ್ಯಪ್ ಕೆಲಸ ಮಾಡುತ್ತದೆ.')}</p>${l.map(o => `<button class="row-btn" data-act="tray-sort" data-id="${esc(o.t.id)}"><b>${esc(o.t.name)}</b><span>${plural(o.c.unsorted, 'pup', 'pups')} · ${o.c.oldest} ${L('days', 'ದಿನ')}</span></button>`).join('')}` : `<p>${L('All sorted.', 'ಎಲ್ಲಾ ವಿಂಗಡಿಸಲಾಗಿದೆ.')}</p>`);
}

function countForm(trayId) {
  const tr = byId('trays', trayId), x = cx(), sp = x.sp[tr.speciesId], bs = buckets(trayId), un = bs.find(b => b.key === 'sort'); if (!sp) return toast(L('Set the species of this tray first', 'ಮೊದಲು ಪ್ರಭೇದ ಆರಿಸಿ'), true);
  const young = sp.stages.slice(0, -1), have = s => bs.find(b => b.key === s && !b.adult)?.n || 0;
  form(`${L('Count', 'ಎಣಿಕೆ')} · ${tr.name}`, `<p class="hint">${L('Change only the numbers that are different.', 'ಬೇರೆಯಾಗಿರುವ ಸಂಖ್ಯೆ ಮಾತ್ರ ಬದಲಾಯಿಸಿ.')}${un ? ' ' + L(`${un.n} older pups are not included; sort them separately.`, `${un.n} ದೊಡ್ಡ ಮರಿಗಳನ್ನು ಬೇರೆ ವಿಂಗಡಿಸಿ.`) : ''}</p>
    <div class="field-row"><div class="field"><span class="lab">${L('Adult', 'ಅಡಲ್ಟ್')} ♂</span>${fStep('am', tr.adultMales || 0, null, L('Adult', 'ಅಡಲ್ಟ್') + ' ♂')}</div><div class="field"><span class="lab">${L('Adult', 'ಅಡಲ್ಟ್')} ♀</span>${fStep('af', tr.adultFemales || 0, null, L('Adult', 'ಅಡಲ್ಟ್') + ' ♀')}</div></div>
    ${young.map((s, i) => `<div class="sort-row"><span>${esc(tStage(s.name))}</span>${fStep('y' + i, have(s.name), null, tStage(s.name))}</div>`).join('')}
    <div class="field-row">${fNum('g', L('Pregnant ♀', 'ಗರ್ಭಿಣಿ ♀'), { value: tr.gravidFemales || 0 })}${fNum('lac', L('Nursing ♀', 'ಹಾಲುಣಿಸುವ ♀'), { value: tr.lactatingFemales || 0 })}</div>
    <label class="field"><span>${L('Pregnant since (about)', 'ಗರ್ಭಿಣಿ ಆದ ದಿನ (ಅಂದಾಜು)')}</span><input id="gs" type="date" max="${todayISO()}" value="${Core.d10(tr.gravidSince)}"></label>${fSave(L('Save count', 'ಉಳಿಸಿ'))}`, () => {
    const m = int('am') || 0, f = int('af') || 0, y = young.map((s, i) => int('y' + i) || 0), g = int('g') || 0, lac = int('lac') || 0, date = todayISO();
    if ([m, f, g, lac, ...y].some(Number.isNaN)) return bad(L('Use whole numbers', 'ಪೂರ್ಣ ಸಂಖ್ಯೆ ಬಳಸಿ'));
    if (g > f || lac > f) return bad(L('More pregnant or nursing females than females', 'ಹೆಣ್ಣುಗಳಿಗಿಂತ ಹೆಚ್ಚು'));
    if (g && !val('gs')) return bad(L('Add the date they were seen pregnant', 'ಗರ್ಭಿಣಿ ದಿನಾಂಕ ಹಾಕಿ'));
    const before = sum(bs.filter(b => b.key !== 'sort').map(b => b.n)), found = m + f + sum(y);
    const see = { trayId, m: Number(tr.adultMales) || 0, f: Number(tr.adultFemales) || 0, left: Object.fromEntries((cx().byTray[trayId] || []).filter(c => c.left > 0).map(c => [c.id, c.left])) };
    act(L(`${tr.name} counted`, `${tr.name} ಎಣಿಸಲಾಗಿದೆ`), () => {
      const link = uid(); changeAdults(trayId, m - (Number(tr.adultMales) || 0), f - (Number(tr.adultFemales) || 0), 'count', date, link);
      young.forEach((s, i) => {
        const h = have(s.name); if (y[i] < h) takeYoung(trayId, bs.find(b => b.key === s.name).groups, h - y[i], { date, stage: s.name, reason: 'Unaccounted', notes: 'Tray count', transferId: link });
        if (y[i] > h) save('cohorts', { trayId, speciesId: sp.id, birthDate: Core.fromDn(today() - Core.num(s.startDay)), initialCount: y[i] - h, males: null, females: null, notes: 'Found at a tray count', type: 'found', entryDate: date, entryStage: s.name, transferId: link });
      });
      if (g !== (Number(tr.gravidFemales) || 0)) save('events', { type: 'preg', date, trayId, count: g, reason: 'seen', transferId: link });
      tr.gravidFemales = g; tr.gravidSince = g ? val('gs') : ''; tr.lactatingFemales = lac; tr.lastChecked = date; tr.countedAt = now(); touch('trays', tr);
      save('events', { type: 'count', date, trayId, males: m, females: f, count: found, value: before, transferId: link });
    }, { count: true, see });
  }, null, { trays: [trayId], again: () => countForm(trayId) });
}

function reviewList() {
  const l = Core.unreviewed(cx()), by = {}; l.forEach(c => { const s = cx().shelves[(cx().trays[c.trayId] || {}).shelfId]; (by[s ? s.name : '—'] = by[s ? s.name : '—'] || []).push(c); });
  const names = Object.keys(by).sort();
  openModal(L('Born here or bought in?', 'ಇಲ್ಲಿ ಹುಟ್ಟಿದ್ದೋ, ತಂದದ್ದೋ?'), !l.length ? `<p>${L('Nothing to review.', 'ಏನೂ ಇಲ್ಲ.')}</p>` : `
    <p class="hint">${L('These pinkies were logged as an intake. If a mother in the tray had them, they were born here. Tick the entries that are alike, then choose.', 'ಇವು ಇಂಟೇಕ್ ಎಂದು ದಾಖಲಾಗಿವೆ. ಇಲ್ಲಿಯೇ ಹುಟ್ಟಿದ್ದರೆ ಆರಿಸಿ.')}</p>
    ${names.map(s => `<details class="more-f"><summary>${L('Shelf', 'ಶೆಲ್ಫ್')} ${esc(s)} · ${by[s].length}</summary><label class="tick"><input type="checkbox" data-allof="${esc(s)}"> <b>${L('All on this shelf', 'ಈ ಶೆಲ್ಫ್‌ನ ಎಲ್ಲಾ')}</b></label>${by[s].sort((a, b) => a.entry - b.entry).map(c => `<label class="tick"><input type="checkbox" data-c="${esc(c.id)}" data-s="${esc(s)}"> ${esc(trayName(c.trayId))} · ${c.n0} · ${Core.nice(c.entry)}</label>`).join('')}</details>`).join('')}
    <div class="form-foot two"><button class="btn primary big" id="born">${L('Born here', 'ಇಲ್ಲಿ ಹುಟ್ಟಿದ್ದು')}</button><button class="btn big" id="bought">${L('Bought in', 'ಹೊರಗಿನಿಂದ')}</button></div>`, root => {
    root.oninput = null;
    root.onclick = e => { const a = e.target.closest('[data-allof]'); if (a) $$('[data-c]', root).forEach(i => { if (i.dataset.s === a.dataset.allof) i.checked = a.checked; }); };
    const go = born => {
      const ids = $$('[data-c]:checked', root).map(i => i.dataset.c); if (!ids.length) return bad(L('Tick at least one entry', 'ಕನಿಷ್ಠ ಒಂದನ್ನು ಆರಿಸಿ'));
      act(L(`${plural(ids.length, 'entry', 'entries')} marked as ${born ? 'born here' : 'bought in'}`, `${ids.length} ದಾಖಲೆ ಉಳಿಸಲಾಗಿದೆ`), () => ids.forEach(id => {
        const o = cx().cohortById[id], c = o.r; c.entryDate = Core.fromDn(o.entry); c.entryStage = o.entryStage; c.type = born ? 'birth' : 'intake'; c.reviewed = true;
        if (born) c.notes = 'Born here (was: ' + c.notes + ')'; // also understood by older app versions
        touch('cohorts', c);
      }));
    };
    if ($('#born')) { $('#born').onclick = () => go(true); $('#bought').onclick = () => go(false); }
  });
}

function closePregnancy(tr, n, result) {
  save('events', { type: 'preg', date: todayISO(), trayId: tr.id, count: n, reason: result, note: tr.gravidSince ? 'Since ' + Core.d10(tr.gravidSince) : '' });
  tr.gravidFemales = Math.max(0, (Number(tr.gravidFemales) || 0) - n); if (!tr.gravidFemales) tr.gravidSince = ''; touch('trays', tr);
}
function pregList() {
  const l = Core.pregnancies(cx(), today()), late = l.filter(p => p.late > 4), soon = l.filter(p => p.late != null && p.late <= 4), none = l.filter(p => p.late == null);
  const row = p => `<div class="todo-row"><button class="link" data-act="open-tray" data-id="${esc(p.tray.id)}">${esc(p.tray.name)}</button><span>${p.n}♀ · ${p.due == null ? L('no date', 'ದಿನಾಂಕ ಇಲ್ಲ') : p.late > 0 ? L(`${plural(p.late, 'day', 'days')} late`, `${p.late} ದಿನ ತಡ`) : p.late === 0 ? L('due today', 'ಇಂದು') : L(`due ${Core.nice(p.due)}`, Core.nice(p.due))}</span><div class="row-actions"><button class="btn sm primary" data-act="tray-litter" data-id="${esc(p.tray.id)}">${L('Born', 'ಹುಟ್ಟಿದೆ')}</button><button class="btn sm" data-act="preg-no" data-id="${esc(p.tray.id)}">${L('Not pregnant', 'ಗರ್ಭಿಣಿ ಅಲ್ಲ')}</button><button class="btn sm" data-act="preg-lost" data-id="${esc(p.tray.id)}">${L('Lost', 'ನಷ್ಟ')}</button></div></div>`;
  openModal(L('Pregnancies', 'ಗರ್ಭಿಣಿಗಳು'), `${soon.length ? `<h4 class="sub">${L('Due', 'ನಿರೀಕ್ಷೆ')} · ${soon.length}</h4>${soon.map(row).join('')}` : ''}
    ${late.length ? `<h4 class="sub">${L('Past due', 'ಅವಧಿ ಮೀರಿದೆ')} · ${late.length}</h4><p class="hint">${L('If nobody remembers what happened, clear them together. They are saved as “result not recorded”.', 'ಏನಾಯಿತು ಎಂದು ನೆನಪಿಲ್ಲದಿದ್ದರೆ ಒಟ್ಟಿಗೆ ತೆರವುಗೊಳಿಸಿ.')}</p><button class="btn block" data-act="preg-clear">${L(`Clear all ${late.length} past due`, `ಎಲ್ಲಾ ${late.length} ತೆರವುಗೊಳಿಸಿ`)}</button>${late.map(row).join('')}` : ''}
    ${none.length ? `<h4 class="sub">${L('No date', 'ದಿನಾಂಕ ಇಲ್ಲ')} · ${none.length}</h4>${none.map(row).join('')}` : ''}${l.length ? '' : `<p>${L('No pregnancies on record.', 'ಯಾವುದೂ ಇಲ್ಲ.')}</p>`}`);
}
function weanForm(cohortId) {
  const c = cx().cohortById[cohortId], tr = byId('trays', c.trayId);
  form(`${L('Weaned', 'ಹಾಲು ಬಿಡಿಸಿದೆ')} · ${trayName(c.trayId)}`, `<p class="hint">${L(`${c.left} on record from ${Core.nice(c.born)}.`, `${Core.nice(c.born)}: ದಾಖಲೆಯಲ್ಲಿ ${c.left}.`)}</p><div class="field"><span class="lab">${L('Alive now', 'ಈಗ ಜೀವಂತ')}</span>${fStep('n', c.left, c.left, L('Alive now', 'ಈಗ ಜೀವಂತ'))}</div><div id="gone" class="field" hidden><span class="lab">${L('The missing ones', 'ಕಾಣೆಯಾದವು')}</span>${fSeg('why', [['Dead', reasonName('Dead')], ['Unaccounted', reasonName('Unaccounted')]], 'Unaccounted')}</div>${fDate('d', L('Weaned on', 'ದಿನಾಂಕ'))}${fSave(L('Save', 'ಉಳಿಸಿ'))}`, () => {
    const n = int('n'), date = goodDate('d'); if (!date) return; if (!(n >= 0) || n > c.left) return bad(L(`Enter 0 to ${c.left}`, `0 ರಿಂದ ${c.left}`)); if (Core.dn(date) < c.born) return bad(L('That is before they were born', 'ಹುಟ್ಟುವ ಮೊದಲಿನ ದಿನ'));
    act(L('Weaning saved', 'ಉಳಿಸಲಾಗಿದೆ'), () => { const why = seg('why'), link = uid(); if (n < c.left) takeYoung(c.trayId, [c], c.left - n, { date, reason: why, cause: why === 'Dead' ? 'Unknown' : '', notes: 'Weaning count', transferId: link }); c.r.weanedOn = date; c.r.weanedCount = n; touch('cohorts', c.r); tr.lactatingFemales = Math.max(0, (Number(tr.lactatingFemales) || 0) - 1); touch('trays', tr); save('events', { type: 'wean', date, trayId: tr.id, cohortId: c.id, count: n, transferId: link }); });
  }, () => { $('#gone').hidden = !(int('n') < c.left); }, { trays: [c.trayId], again: () => weanForm(cohortId) });
}
function weightForm(trayId) {
  const bs = buckets(trayId).filter(b => b.key !== 'sort'); if (!bs.length) return toast(L('This tray is empty on record', 'ದಾಖಲೆಯಲ್ಲಿ ಟ್ರೇ ಖಾಲಿ'), true);
  form(`${L('Weigh', 'ತೂಕ')} · ${trayName(trayId)}`, `${fSeg('stage', bs.map(b => [b.key, esc(bucketName(b.key))]), bs[0].key)}<div class="field"><span class="lab">${L('Animals weighed together', 'ಒಟ್ಟಿಗೆ ತೂಗಿದ ಸಂಖ್ಯೆ')}</span>${fStep('n', 1, null, L('Animals weighed together', 'ಒಟ್ಟಿಗೆ ತೂಗಿದ ಸಂಖ್ಯೆ'))}</div><label class="field"><span>${L('Total weight, grams', 'ಒಟ್ಟು ತೂಕ, ಗ್ರಾಂ')}</span><input id="w" type="number" inputmode="decimal" step="0.1" min="0"></label>${fDate('d', L('Date', 'ದಿನಾಂಕ'))}${fSave(L('Save', 'ಉಳಿಸಿ'))}`, () => { const n = int('n'), w = Number(val('w')), date = goodDate('d'); if (!date) return; if (!(n > 0) || !(w > 0) || w / n > 1000) return bad(L('Check the number and the weight', 'ಸಂಖ್ಯೆ ಮತ್ತು ತೂಕ ನೋಡಿ')); act(L('Weight saved', 'ಉಳಿಸಲಾಗಿದೆ'), () => save('events', { type: 'weight', date, trayId, count: n, value: w, reason: seg('stage') })); });
}
function roomForm() {
  form(L('Room reading', 'ಕೋಣೆಯ ತಾಪಮಾನ'), `<label class="field"><span>${L('Shelf', 'ಶೆಲ್ಫ್')}</span><select id="sh"><option value="">${L('Whole room', 'ಇಡೀ ಕೋಣೆ')}</option>${live('shelves').map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')}</select></label><div class="field-row"><label class="field"><span>°C</span><input id="tc" type="number" inputmode="decimal" step="0.1"></label><label class="field"><span>${L('Humidity %', 'ತೇವಾಂಶ %')}</span><input id="rh" type="number" inputmode="numeric" min="0" max="100"></label></div>${fSave(L('Save', 'ಉಳಿಸಿ'))}`, () => { const c = val('tc') === '' ? null : Number(val('tc')), h = val('rh') === '' ? null : Number(val('rh')); if (c == null && h == null) return bad(L('Enter a reading', 'ನಮೂದಿಸಿ')); if ((c != null && (c < 0 || c > 50)) || (h != null && (h < 0 || h > 100))) return bad(L('Check the reading', 'ಸಂಖ್ಯೆ ನೋಡಿ')); act(L('Reading saved', 'ಉಳಿಸಲಾಗಿದೆ'), () => save('events', { type: 'env', date: todayISO(), shelfId: val('sh'), value: c, value2: h })); });
}

/* ---------- data checks and repair ---------- */
function shiftedFix(r) { // values one column to the left of where they belong
  const day = Core.d10(r.stage), n = Number(r.males);
  if (Core.d10(r.date) || !day || !(r.count === 'Chick' || orderedStageNames().includes(r.count)) || !(n > 0) || !r.cause || r.reason || (r.date && !byId('species', r.date))) return null;
  return { speciesId: r.date || '', date: day, stage: r.count, count: n, males: null, females: null, reason: r.cause, cause: '' };
}
function checksList() {
  const l = Core.checks(cx(), today()), fixable = cx().badRows.filter(r => shiftedFix(r.r)).length;
  openModal(L('Data checks', 'ದತ್ತಾಂಶ ಪರಿಶೀಲನೆ'), l.length ? l.map(k => `<h4 class="sub">${k.sev === 'error' ? '⚠ ' : ''}${esc(k.label)} · ${k.items.length}</h4>${k.code === 'shifted' && fixable ? `<button class="btn primary block" data-act="fix-shifted">${L(`Repair ${fixable} rows`, `${fixable} ಸಾಲು ಸರಿಪಡಿಸಿ`)}</button>` : ''}${k.code === 'shifted' && fixable < k.items.length ? `<p class="hint">${L('These are repaired in the Google Sheet itself: NestTrak menu › 3. Run setup.', 'ಇವು ಗೂಗಲ್ ಶೀಟ್‌ನಲ್ಲಿ ಸರಿಯಾಗುತ್ತವೆ: NestTrak › 3.')}</p>` : ''}${k.code === 'nospecies' ? `<button class="btn block" data-act="fz-species">${L('Set the species', 'ಪ್ರಭೇದ ಆರಿಸಿ')}</button>` : ''}${k.code === 'twin' ? `<p class="hint">${L('Open the tray and take one back if it is the same event. If both really happened, say so and it will not be listed again.', 'ಒಂದೇ ಘಟನೆಯಾದರೆ ಟ್ರೇ ತೆರೆದು ಒಂದನ್ನು ಅಳಿಸಿ.')}</p>` : ''}${k.items.slice(0, 40).map(i => `<div class="todo-row"><span>${esc(i.text)}</span>${i.ids ? `<button class="btn sm" data-act="both-real" data-e="${i.entity}" data-ids="${esc(i.ids.join(' '))}">${L('Both are real', 'ಎರಡೂ ಸರಿ')}</button>` : ''}${i.trayId ? `<button class="btn sm" data-act="open-tray" data-id="${esc(i.trayId)}">${L('Open tray', 'ಟ್ರೇ ತೆರೆ')}</button>` : ''}</div>`).join('')}`).join('') : `<p>${L('No problems found.', 'ಯಾವುದೇ ಸಮಸ್ಯೆ ಇಲ್ಲ.')}</p>`);
}
function frozenSpeciesForm() {
  const x = cx(), rows = x.rem.filter(r => !r.spId && !Core.isChick(r.r)); if (!rows.length) return toast(L('Nothing to set', 'ಏನೂ ಇಲ್ಲ'));
  form(L('Which species were these?', 'ಇವು ಯಾವ ಪ್ರಭೇದ?'), `<p class="hint">${L('These freezer entries were saved without a species.', 'ಪ್ರಭೇದ ಇಲ್ಲದ ಫ್ರೀಜರ್ ದಾಖಲೆಗಳು.')}</p>${rows.map((r, i) => `<div class="field"><span class="lab">${Core.nice(r.day)} · ${r.n} ${esc(tStage(r.stage))}</span>${fSeg('r' + i, x.species.map(s => [s.id, esc(x.sp[s.id].name)]).concat([['', L('Leave', 'ಬಿಡಿ')]]), '')}</div>`).join('')}${fSave(L('Save', 'ಉಳಿಸಿ'))}`, () => { const v = rows.map((r, i) => seg('r' + i)); if (!v.some(Boolean)) return bad(L('Choose at least one', 'ಒಂದನ್ನು ಆರಿಸಿ')); act(L('Species saved', 'ಉಳಿಸಲಾಗಿದೆ'), () => rows.forEach((r, i) => { if (v[i]) { r.r.speciesId = v[i]; touch('removals', r.r); } })); });
}
function problemList() { // packages the Sheet refused, each with a plain question
  openModal(L('Your decision', 'ನಿಮ್ಮ ನಿರ್ಧಾರ'), state.held.length ? `<p class="hint">${L('These entries are not in the Sheet yet and are not in the numbers. Both versions are kept in its Log.', 'ಇವು ಇನ್ನೂ ಶೀಟ್‌ನಲ್ಲಿಲ್ಲ.')}</p>${state.held.map((h, n) => { const c = heldCard(h); return `<div class="card held"><b>${esc(h.op.what)}</b><span class="muted">${esc([h.op.by, fmtTimestamp(h.op.at)].filter(Boolean).join(' · '))}</span><p>${esc(c.q)}</p>${c.note ? `<p class="hint">${esc(c.note)}</p>` : ''}<div class="row-actions">${c.a.map(([k, l]) => `<button class="btn" data-act="held" data-n="${n}" data-how="${k}">${esc(l)}</button>`).join('')}</div></div>`; }).join('')}` : `<p>${L('Everything is saved.', 'ಎಲ್ಲಾ ಉಳಿದಿದೆ.')}</p>`);
}

/* ================================================================
   Home
   ================================================================ */
const ICON = {
  litter: '<path d="M12 21s-7-4.6-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 11c0 5.400-7 10-7 10z"/>', out: '<path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><path d="M8 17l-5-5 5-5M3 12h12"/>', died: '<path d="M18 6L6 18M6 6l12 12"/>', move: '<path d="M7 4L3 8l4 4M3 8h14M17 12l4 4-4 4M21 16H7"/>'
};
const svg = p => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
function stageTiles(c, x) {
  const order = Core.stageOrder(x), last = {}; x.species.forEach(s => { last[x.sp[s.id].last] = 1; });
  return order.map((s, i) => `<div class="tile"><i style="background:${stageColor(i)}"></i><b>${(c.stages[s] || 0) + (last[s] ? c.adults : 0)}</b><span>${esc(tStage(s))}${last[s] ? `<br>♂${c.males} ♀${c.females}` : ''}</span></div>`).join('');
}
const installed = () => navigator.standalone === true || !!window.matchMedia && matchMedia('(display-mode: standalone)').matches;
function stageStrip(c, x) { // one bar for the whole colony; the tiles below it name the colours
  const order = Core.stageOrder(x), last = {}; x.species.forEach(s => { last[x.sp[s.id].last] = 1; });
  const v = order.map((s, i) => [s, (c.stages[s] || 0) + (last[s] ? c.adults : 0), i]).filter(q => q[1] > 0); if (!v.length) return '';
  return `<div class="strip" role="img" aria-label="${esc(v.map(q => `${q[0]} ${q[1]}`).join(', '))}">${v.map(q => `<i style="flex-grow:${q[1]};background:${stageColor(q[2])}"></i>`).join('')}</div>`;
}
function renderDashboard() {
  const x = cx(), d = today(), c = Core.census(x, d), pr = Core.pregnancies(x, d), late = pr.filter(p => p.late > 4), due = pr.filter(p => p.late != null && p.late >= -3 && p.late <= 4), un = Core.unreviewed(x), ck = Core.checks(x, d).reduce((n, k) => n + k.items.length, 0), srt = traysToSort();
  const stale = x.trayList.filter(t => { const k = Core.dn(t.lastChecked); return k == null || d - k > 30; }).length, ref = state.held.length;
  const todo = [], later = []; // today's work, and catching up
  const add = (n, a, t1, t2, hot) => { if (n) (['todo-review', 'todo-checks', 'todo-count', 'todo-sort', 'install'].includes(a) ? later : todo).push(`<button class="row-btn${hot ? ' hot' : ''}" data-act="${a}"><b>${t1}</b><span>${t2}</span></button>`); };
  if (state.trays.length && state.meta.role !== 'viewer' && !Core.deathDays(cx(), d, d).checked) add(1, 'todo-deaths', L('Any deaths today?', 'ಇಂದು ಸಾವು ಆಗಿದೆಯೇ?'), L('Answer once a day, also when there were none', 'ದಿನಕ್ಕೊಮ್ಮೆ ಉತ್ತರಿಸಿ, ಇಲ್ಲದಿದ್ದರೂ'));
  if (!state.meta.keeper) add(1, 'set-keeper', L('Who uses this phone?', 'ಈ ಫೋನ್ ಯಾರದು?'), L('Your name is saved with each entry', 'ಪ್ರತಿ ದಾಖಲೆಯೊಂದಿಗೆ ಹೆಸರು'));
  add(ref, 'todo-problems', L(`${plural(ref, 'entry needs', 'entries need')} your decision`, `${ref} ದಾಖಲೆ ನೋಡಿ`), L('Not in the Sheet yet', 'ಶೀಟ್‌ಗೆ ಉಳಿದಿಲ್ಲ'), 1);
  if (state.meta.scriptUrl && state.meta.serverVersion && !ready()) add(1, 'server-help', L('The Google Sheet needs its update', 'ಗೂಗಲ್ ಶೀಟ್ ಅಪ್‌ಡೇಟ್ ಬೇಕು'), L('Until then entries wait safely on this phone', 'ಅಲ್ಲಿಯವರೆಗೆ ದಾಖಲೆಗಳು ಈ ಫೋನ್‌ನಲ್ಲೇ'), 1);
  else if (state.meta.scriptUrl && oldestWait() > 36e5) add(state.outbox.length, 'upload-changes', L(`${plural(state.outbox.length, 'entry has', 'entries have')} waited over an hour`, `${state.outbox.length} ದಾಖಲೆ ಕಾಯುತ್ತಿವೆ`), syncError ? esc(syncError) : L('Only on this phone. Tap to send', 'ಈ ಫೋನ್‌ನಲ್ಲಿ ಮಾತ್ರ. ಕಳುಹಿಸಲು ಒತ್ತಿ'), 1);
  if (Math.abs(state.meta.clock || 0) > 36e5) add(1, 'server-status', L('The clock on this phone is wrong', 'ಈ ಫೋನ್‌ನ ಸಮಯ ತಪ್ಪಾಗಿದೆ'), L('Set date and time to automatic, or entries get the wrong day', 'ದಿನಾಂಕ ಮತ್ತು ಸಮಯ ಸ್ವಯಂಚಾಲಿತ ಮಾಡಿ'), 1);
  if (state.meta.scriptUrl && ready() && (state.meta.role || 'manager') === 'manager' && state.meta.lastBackup !== undefined && !(d - (Core.dn(state.meta.lastBackup) || 0) <= 2)) add(1, 'server-status', L('No backup in the last two days', 'ಎರಡು ದಿನದಿಂದ ಬ್ಯಾಕಪ್ ಇಲ್ಲ'), L('Check it in the Google Sheet', 'ಗೂಗಲ್ ಶೀಟ್‌ನಲ್ಲಿ ಪರಿಶೀಲಿಸಿ'), 1);
  add(due.length, 'todo-preg', L(`${plural(due.length, 'tray', 'trays')} due about now`, `${due.length} ಟ್ರೇ ಹೆರಿಗೆ ಸಮೀಪ`), due.slice(0, 5).map(p => esc(p.tray.name)).join(', '), 1);
  add(late.length, 'todo-preg', L(`${plural(late.length, 'pregnancy', 'pregnancies')} past due`, `${late.length} ಅವಧಿ ಮೀರಿದ ಗರ್ಭಿಣಿ`), L('Born, not pregnant or lost?', 'ಏನಾಯಿತು?'));
  add(c.unsorted, 'todo-sort', L(`${Core.fmt(c.unsorted)} older pups to sort`, `${c.unsorted} ದೊಡ್ಡ ಮರಿ ವಿಂಗಡಿಸಿ`), L(`In ${plural(srt.length, 'tray', 'trays')}, a few at a time`, `${srt.length} ಟ್ರೇಗಳಲ್ಲಿ`));
  add(un.length, 'todo-review', L(`${plural(un.length, 'pinky entry', 'pinky entries')} to review`, `${un.length} ಪಿಂಕಿ ದಾಖಲೆ ನೋಡಿ`), L('Born here or bought in?', 'ಇಲ್ಲಿ ಹುಟ್ಟಿದ್ದೋ?'));
  add(ck, 'todo-checks', L(`${plural(ck, 'record', 'records')} to fix`, `${ck} ದಾಖಲೆ ಸರಿಪಡಿಸಿ`), L('Found by the data checks', 'ಪರಿಶೀಲನೆ'));
  add(stale, 'todo-count', L(`${plural(stale, 'tray', 'trays')} not counted in 30 days`, `${stale} ಟ್ರೇ 30 ದಿನದಿಂದ ಎಣಿಸಿಲ್ಲ`), L('Count one whenever you have time', 'ಸಮಯ ಸಿಕ್ಕಾಗ ಎಣಿಸಿ'));
  if (!installed() && navigator.maxTouchPoints > 0) add(1, 'install', L('Put the app on the home screen', 'ಆ್ಯಪ್ ಅನ್ನು ಹೋಮ್ ಸ್ಕ್ರೀನ್‌ಗೆ ಸೇರಿಸಿ'), L('Then the phone will not clear entries that are still waiting', 'ಆಗ ಕಾಯುತ್ತಿರುವ ದಾಖಲೆಗಳನ್ನು ಫೋನ್ ಅಳಿಸುವುದಿಲ್ಲ'));
  const trend = x.cohorts.length ? Core.history(x, d, 8) : [];
  const recs = computeShuffleRecommendations().filter(r => r.from && r.to).slice(0, 5);
  $('#tab-dashboard').innerHTML = `
    <section class="hero"><div><b class="big-n">${Core.fmt(c.confirmed)}</b><span>${L('animals', 'ಪ್ರಾಣಿಗಳು')}</span></div>${c.unsorted ? `<button class="hero-sub" data-act="todo-sort">+ ${Core.fmt(c.unsorted)} ${L('older pups to sort', 'ವಿಂಗಡಿಸಬೇಕು')}</button>` : ''}</section>
    <div class="acts">${[['go-litter', 'litter', L('Litter born', 'ಮರಿ ಹುಟ್ಟಿದೆ')], ['go-remove', 'out', L('Removed', 'ತೆಗೆದದ್ದು')], ['go-died', 'died', L('Died', 'ಸತ್ತಿದೆ')], ['go-move', 'move', L('Moved', 'ಸ್ಥಳಾಂತರ')]].map(([a, i, l]) => `<button class="act-btn" data-act="${a}">${svg(ICON[i])}<span>${l}</span></button>`).join('')}</div>
    <div class="acts-2"><button class="btn" data-act="go-intake">${L('Bought in', 'ಹೊರಗಿನಿಂದ')}</button><button class="btn" data-act="go-count">${L('Count a tray', 'ಟ್ರೇ ಎಣಿಸಿ')}</button><button class="btn" data-act="go-freezer">${L('Use from freezer', 'ಫ್ರೀಜರ್')}</button><button class="btn" data-act="go-room">${L('Room reading', 'ತಾಪಮಾನ')}</button></div>
    ${todo.length ? `<h2 class="section-title">${L('To do today', 'ಇಂದು ಮಾಡಬೇಕಾದ್ದು')}</h2>${todo.join('')}` : ''}
    ${later.length ? `<details class="more-f later" ${$('#tab-dashboard .later')?.open ? 'open' : ''}><summary>${L('Catching up, when there is time', 'ಸಮಯ ಸಿಕ್ಕಾಗ')} · ${later.length}</summary>${later.join('')}</details>` : ''}
    <h2 class="section-title">${L('In the trays', 'ಟ್ರೇಗಳಲ್ಲಿ')}</h2>${stageStrip(c, x)}<div class="tiles">${stageTiles(c, x)}</div>
    ${trend.length > 1 ? `<div class="card"><h3>${L(`Animals on record, last ${trend.length} weeks`, `ಕಳೆದ ${trend.length} ವಾರಗಳ ಪ್ರಾಣಿಗಳು`)}</h3>${sizeChart(trend, { h: 170 })}<button class="btn block" data-act="see-stats">${L('More charts', 'ಇನ್ನಷ್ಟು ಚಾರ್ಟ್')}</button></div>` : ''}
    ${x.species.length > 1 ? `<div class="card card-flush"><table class="tbl plain"><thead><tr><th>${L('Species', 'ಪ್ರಭೇದ')}</th><th>${L('Adults', 'ಅಡಲ್ಟ್')}</th><th>${L('Young', 'ಮರಿ')}</th><th>${L('To sort', 'ವಿಂಗಡಿಸಿ')}</th></tr></thead><tbody>${x.species.map(s => { const k = Core.census(x, d, t => t.speciesId === s.id); return `<tr><td>${esc(x.sp[s.id].name)}</td><td>${k.adults}</td><td>${k.young}</td><td>${k.unsorted}</td></tr>`; }).join('')}</tbody></table></div>` : ''}
    ${recs.length ? `<h2 class="section-title">${L('Suggested moves', 'ಸಲಹೆಗಳು')}</h2>${recs.map(r => `<button class="row-btn" data-act="rec-move" data-from="${esc(r.from.id)}" data-to="${esc(r.to.id)}" data-sex="${r.sex}" data-n="${r.count}"><b>${esc(r.from.name)} → ${esc(r.to.name)} · ${r.count}${r.sex}</b><span>${r.sex === '♂' ? L('That tray has no male', 'ಆ ಟ್ರೇಯಲ್ಲಿ ಗಂಡು ಇಲ್ಲ') : L('To even out the females', 'ಹೆಣ್ಣುಗಳ ಸಮತೋಲನ')}</span></button>`).join('')}` : ''}`;
}

/* ================================================================
   Trays
   ================================================================ */
let trayQuery = '';
function trayCard(t) {
  const x = cx(), c = Core.trayCensus(x, t, today()), order = Core.stageOrder(x);
  const g = Number(t.gravidFemales) || 0, lac = Number(t.lactatingFemales) || 0;
  return `<button class="tray-card" data-act="open-tray" data-id="${esc(t.id)}"><span class="tc-top"><b>${esc(t.name)}</b><em>${c.confirmed || (c.unsorted ? '' : L('empty', 'ಖಾಲಿ'))}</em></span>
    <span class="tc-line">${c.adults ? `♂${c.males} ♀${c.females}` : ''}${order.filter(s => c.stages[s]).map(s => ` <span class="nb"><i style="background:${stageColor(order.indexOf(s))}"></i>${c.stages[s]} ${esc(tStage(s))}</span>`).join('')}</span>
    ${g || lac || c.unsorted ? `<span class="tc-tags">${g ? `<u>${g} ${L('pregnant', 'ಗರ್ಭಿಣಿ')}</u>` : ''}${lac ? `<u>${lac} ${L('nursing', 'ಹಾಲುಣಿಸುವ')}</u>` : ''}${c.unsorted ? `<u class="w">${c.unsorted} ${L('to sort', 'ವಿಂಗಡಿಸಿ')}</u>` : ''}</span>` : ''}</button>`;
}
function renderTrays() {
  const el = $('#tab-trays'), x = cx(), d = today(), nameSort = (a, b) => String(a.name).localeCompare(String(b.name), undefined, { numeric: true });
  const shelf = selectedShelfId && x.shelves[selectedShelfId];
  let body;
  if (shelf) {
    const l = x.trayList.filter(t => t.shelfId === shelf.id).sort(nameSort);
    body = `<div class="spread"><button class="btn" data-act="back-shelves">← ${L('Shelves', 'ಶೆಲ್ಫ್‌ಗಳು')}</button><div class="row-actions"><button class="btn sm" data-act="edit-shelf" data-id="${esc(shelf.id)}">${L('Rename', 'ಹೆಸರು')}</button><button class="btn sm" data-act="shelf-add-trays" data-id="${esc(shelf.id)}">+ ${L('Trays', 'ಟ್ರೇ')}</button></div></div><h2 class="page-title">${L('Shelf', 'ಶೆಲ್ಫ್')} ${esc(shelf.name)}</h2>${l.length ? `<div class="tray-grid">${l.map(trayCard).join('')}</div>` : `<p class="muted">${L('No trays on this shelf.', 'ಟ್ರೇ ಇಲ್ಲ.')}</p><button class="btn danger" data-act="shelf-del" data-id="${esc(shelf.id)}">${L('Delete this shelf', 'ಶೆಲ್ಫ್ ಅಳಿಸಿ')}</button>`}`;
  } else {
    const row = s => { const c = Core.census(x, d, t => t.shelfId === s.id); return `<button class="row-btn" data-act="select-shelf" data-id="${esc(s.id)}"><b>${L('Shelf', 'ಶೆಲ್ಫ್')} ${esc(s.name)} <em>${c.confirmed}</em></b><span>${c.occupied} ${L('of', '/')} ${c.trays} ${L('trays in use', 'ಟ್ರೇ')} · ♂${c.males} ♀${c.females} · ${c.young} ${L('young', 'ಮರಿ')}${c.unsorted ? ` · <u class="w">${c.unsorted} ${L('to sort', 'ವಿಂಗಡಿಸಿ')}</u>` : ''}</span></button>`; };
    body = `<div class="spread"><h2 class="page-title">${L('Shelves', 'ಶೆಲ್ಫ್‌ಗಳು')}</h2><button class="btn sm" data-act="add-shelf">+ ${L('Shelf', 'ಶೆಲ್ಫ್')}</button></div>${x.shelfList.slice().sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0)).map(row).join('') || `<p class="muted">${L('Add a shelf to begin.', 'ಶೆಲ್ಫ್ ಸೇರಿಸಿ.')}</p>`}`;
  }
  el.innerHTML = `<label class="field"><span>${L('Find a tray', 'ಟ್ರೇ ಹುಡುಕಿ')}</span><input id="tray-q" type="search" autocomplete="off" autocapitalize="characters" placeholder="A12" value="${esc(trayQuery)}"></label><div id="tray-hits" class="tray-grid"></div><div id="tray-body">${body}</div>`;
  const find = () => { trayQuery = $('#tray-q').value; const q = trayQuery.toUpperCase().replace(/[^A-Z0-9]/g, ''), k = t => String(t.name).toUpperCase().replace(/[^A-Z0-9]/g, ''); $('#tray-body').hidden = !!q; $('#tray-hits').innerHTML = q ? x.trayList.filter(t => k(t).startsWith(q)).sort((a, b) => k(a).length - k(b).length || nameSort(a, b)).slice(0, 30).map(trayCard).join('') || `<p class="muted">${L('No tray matches.', 'ಟ್ರೇ ಇಲ್ಲ.')}</p>` : ''; };
  $('#tray-q').oninput = find; if (trayQuery) find();
}

function trayDetailModal(trayId) {
  const t = byId('trays', trayId), x = cx(); if (!t || t.deleted) return;
  _recent = [trayId, ..._recent.filter(r => r !== trayId)].slice(0, 6);
  const c = Core.trayCensus(x, t, today()), sp = x.sp[t.speciesId], a = (act, l, cls = '') => `<button class="btn ${cls}" data-act="${act}" data-id="${esc(trayId)}">${l}</button>`, p = Core.pregnancies(x, today()).find(q => q.tray.id === trayId);
  const groups = (x.byTray[trayId] || []).filter(g => g.left > 0).sort((g, h) => h.born - g.born);
  const kind = k => ({ birth: L('Litter', 'ಹೆರಿಗೆ'), intake: L('Brought in', 'ಹೊರಗಿನಿಂದ'), transfer: L('Moved in', 'ಸ್ಥಳಾಂತರ'), found: L('Found at count', 'ಎಣಿಕೆ') })[k];
  const H = [];
  (x.byTray[trayId] || []).forEach(g => H.push({ d: g.entry, by: g.r.by, e: 'cohorts', id: g.id, s: `${kind(g.kind)}: ${g.n0}${g.entryStage ? ' ' + esc(tStage(g.entryStage)) : ''}${g.r.dam ? ' · ' + L('mother', 'ತಾಯಿ') + ' ' + esc(g.r.dam) : ''}` }));
  x.rem.filter(r => r.r.trayId === trayId || (r.c && r.c.trayId === trayId)).forEach(r => H.push({ d: r.day, by: r.r.by, e: 'removals', id: r.r.id, s: `${esc(reasonName(r.reason))}: ${r.n} ${esc(tStage(r.stage))}${r.r.cause && r.reason === 'Dead' ? ' · ' + esc(r.r.cause) : ''}` }));
  const ev = { adult: e => `${L('Adult count', 'ಅಡಲ್ಟ್ ಎಣಿಕೆ')}: ♂${e.males > 0 ? '+' : ''}${e.males || 0} ♀${e.females > 0 ? '+' : ''}${e.females || 0}`, preg: e => `${L('Pregnancy', 'ಗರ್ಭಿಣಿ')}: ${esc({ born: L('born', 'ಹುಟ್ಟಿದೆ'), notpregnant: L('not pregnant', 'ಅಲ್ಲ'), lost: L('lost', 'ನಷ್ಟ'), notrecorded: L('result not recorded', 'ದಾಖಲಾಗಿಲ್ಲ'), seen: L('noted', 'ದಾಖಲು') }[e.reason] || e.reason)} (${e.count})`, count: e => `${L('Counted', 'ಎಣಿಸಲಾಗಿದೆ')}: ${e.count} (${L('expected', 'ನಿರೀಕ್ಷೆ')} ${e.value})`, wean: e => `${L('Weaned', 'ಹಾಲು ಬಿಡಿಸಿದೆ')}: ${e.count}`, weight: e => `${L('Weighed', 'ತೂಕ')}: ${e.count} × ${(e.value / (e.count || 1)).toFixed(1)} g`, env: () => '' };
  (x.evByTray[trayId] || []).forEach(o => { const f = ev[o.r.type]; if (f) H.push({ d: o.day, by: o.r.by, e: 'events', id: o.r.id, s: f(o.r) }); });
  const wait = new Set(state.outbox.flatMap(op => op.ch.map(q => q.id)));
  H.sort((q, r) => r.d - q.d);
  openModal(`${t.name}${sp ? ' · ' + sp.name : ''}`, `
    <div class="tray-sum"><b>${c.confirmed}</b> ${L('animals', 'ಪ್ರಾಣಿಗಳು')} · ♂${c.males} ♀${c.females}${Core.stageOrder(x).filter(s => c.stages[s]).map(s => ` · ${c.stages[s]} ${esc(tStage(s))}`).join('')}${c.unsorted ? `<button class="hero-sub" data-act="tray-sort" data-id="${esc(trayId)}">+ ${c.unsorted} ${L('older pups to sort', 'ವಿಂಗಡಿಸಬೇಕು')}</button>` : ''}
      ${p ? `<div class="hint">${p.n} ${L('pregnant', 'ಗರ್ಭಿಣಿ')}${p.due == null ? '' : ` · ${p.late > 0 ? L(`${plural(p.late, 'day', 'days')} past due`, `${p.late} ದಿನ ತಡ`) : L(`due ${Core.nice(p.due)}`, Core.nice(p.due))}`}<div class="row-actions">${a('preg-no', L('Not pregnant', 'ಗರ್ಭಿಣಿ ಅಲ್ಲ'), 'sm')}${a('preg-lost', L('Lost', 'ನಷ್ಟ'), 'sm')}</div></div>` : ''}</div>
    <div class="acts-2">${a('tray-litter', L('Litter born', 'ಮರಿ ಹುಟ್ಟಿದೆ'), 'primary')}${a('tray-remove', L('Removed', 'ತೆಗೆದದ್ದು'), 'primary')}${a('tray-move', L('Moved', 'ಸ್ಥಳಾಂತರ'))}${a('tray-count', L('Count', 'ಎಣಿಸಿ'))}${a('tray-intake', L('Bought in', 'ಹೊರಗಿನಿಂದ'))}${a('tray-weight', L('Weigh', 'ತೂಕ'))}</div>
    ${groups.length ? `<h4 class="sub">${L('Young here', 'ಇಲ್ಲಿರುವ ಮರಿಗಳು')}</h4>${groups.map(g => { const age = today() - g.born; return `<div class="todo-row"><div><b>${g.left}</b> ${esc(age >= (g.sp ? g.sp.adultDay : 21) ? bucketName('sort') : tStage(Core.stageAt(g.sp, age)))} · ${age} ${L('days', 'ದಿನ')}${g.r.weanedOn ? ' · ' + L('weaned', 'ಹಾಲು ಬಿಡಿಸಿದೆ') : ''}</div><div class="row-actions">${g.r.weanedOn || age < 14 || age > 35 ? '' : `<button class="btn sm" data-act="wean" data-id="${esc(g.id)}">${L('Weaned', 'ಹಾಲು ಬಿಡಿಸಿದೆ')}</button>`}<button class="btn sm" data-act="edit-cohort" data-id="${esc(g.id)}" data-trayid="${esc(trayId)}">${L('Edit', 'ತಿದ್ದು')}</button></div></div>`; }).join('')}` : ''}
    <h4 class="sub">${L('History', 'ಇತಿಹಾಸ')}</h4>${H.slice(0, 60).map(h => `<div class="todo-row hist"><span class="when">${Core.nice(h.d)}</span><span>${h.s}${h.by || (wait.has(h.id) && state.meta.scriptUrl) ? `<br><span class="muted">${esc(h.by || '')}${wait.has(h.id) && state.meta.scriptUrl ? ` <u class="w">${L('on this phone only', 'ಈ ಫೋನ್‌ನಲ್ಲಿ ಮಾತ್ರ')}</u>` : ''}</span>` : ''}</span><button class="btn sm" data-act="hist-del" data-e="${h.e}" data-id="${esc(h.id)}" data-tray="${esc(trayId)}" aria-label="${L('Take back this entry', 'ಈ ದಾಖಲೆ ಅಳಿಸಿ')}">${L('Take back', 'ಅಳಿಸಿ')}</button></div>`).join('') || `<p class="muted">${L('Nothing recorded yet.', 'ಏನೂ ದಾಖಲಾಗಿಲ್ಲ.')}</p>`}
    ${more(L('Tray settings', 'ಟ್ರೇ ಸೆಟ್ಟಿಂಗ್'), `${fText('tn', L('Notes', 'ಟಿಪ್ಪಣಿ'), t.notes || '')}<div class="row-actions">${a('tray-note', L('Save note', 'ಉಳಿಸಿ'))}${a('tray-edit', L('Name and species', 'ಹೆಸರು, ಪ್ರಭೇದ'))}${a('tray-link', L('Copy link', 'ಲಿಂಕ್ ನಕಲು'))}${a('tray-del', L('Delete tray', 'ಟ್ರೇ ಅಳಿಸಿ'), 'danger')}</div>`)}`);
  $('.modal').scrollTop = 0;
}

// Takes an entry back, together with everything saved in the same step.
function takeBack(entity, id, trayId) {
  const r = byId(entity, id); if (!r) return;
  const link = r.transferId, set = [];
  ['cohorts', 'removals', 'events'].forEach(e => live(e).forEach(q => { if (q.id === id || (link && q.transferId === link)) set.push([e, q]); }));
  const ids = new Set(set.map(s => s[1].id));
  for (const [e, q] of set) if (e === 'cohorts' && live('removals').some(m => m.cohortId === q.id && !ids.has(m.id))) return toast(L('Animals from this group were removed later. Take back those entries first.', 'ಮೊದಲು ನಂತರದ ದಾಖಲೆಗಳನ್ನು ಅಳಿಸಿ.'), true);
  form(L('Take back this entry?', 'ಈ ದಾಖಲೆ ಅಳಿಸಬೇಕೇ?'), `<p>${L(`${plural(set.length, 'record', 'linked records')} will be taken out of the numbers. The history is kept in the Sheet.`, `${set.length} ದಾಖಲೆ ತೆಗೆಯಲಾಗುತ್ತದೆ.`)}</p><div class="field"><span class="lab">${L('Why', 'ಏಕೆ')}</span>${fSeg('dr', [['Typed wrong', L('Typed wrong', 'ತಪ್ಪಾಗಿ ನಮೂದು')], ['Entered twice', L('Entered twice', 'ಎರಡು ಬಾರಿ')], ['Did not happen', L('Did not happen', 'ಆಗಿಲ್ಲ')], ['Other', L('Other', 'ಇತರೆ')]], '')}</div>${fSave(L('Take back', 'ಅಳಿಸಿ'))}`, () => { const why = seg('dr'); if (!why) return bad(L('Choose why', 'ಕಾರಣ ಆರಿಸಿ')); act(L(`${plural(set.length, 'entry', 'linked entries')} taken back`, `${set.length} ದಾಖಲೆ ಅಳಿಸಲಾಗಿದೆ`), () => {
    const tally = new Set(cx().rem.filter(q => q.tally).map(q => q.r.id));
    set.forEach(([e, q]) => {
      const t = byId('trays', q.trayId);
      if (t && e === 'removals' && tally.has(q.id)) { const m = Number(q.males) || 0; t.adultMales = (Number(t.adultMales) || 0) + m; t.adultFemales = (Number(t.adultFemales) || 0) + (Number(q.count) || 0) - m; touch('trays', t); }
      if (t && e === 'events' && q.type === 'adult') { t.adultMales = Math.max(0, (Number(t.adultMales) || 0) - (Number(q.males) || 0)); t.adultFemales = Math.max(0, (Number(t.adultFemales) || 0) - (Number(q.females) || 0)); touch('trays', t); }
      if (e === 'events' && q.type === 'wean') { const c = byId('cohorts', q.cohortId); if (c) { c.weanedOn = null; c.weanedCount = null; touch('cohorts', c); } }
      q.delReason = why; removeRecord(e, q.id);
    });
  }); }, null, { trays: [trayId], again: () => trayDetailModal(trayId) });
}
// The opposite of takeBack: everything that was taken back in the same step returns, and the tray numbers with it.
function bringBack(entity, id) {
  const r = byId(entity, id); if (!r || !r.deleted) return;
  const set = []; ['trays', 'shelves', 'species', 'cohorts', 'removals', 'events', 'frozen_uses'].forEach(e => state[e].forEach(q => { if (q.deleted && ((e === entity && q.id === id) || (r.transferId && q.transferId === r.transferId))) set.push([e, q]); }));
  act(L('Brought back', 'ಮರಳಿ ತರಲಾಗಿದೆ'), () => set.forEach(([e, q]) => {
    q.deleted = false; q.delReason = null; touch(e, q); const t = byId('trays', q.trayId), sp = t && cx().sp[t.speciesId]; if (!t) return;
    if (e === 'removals' && !q.cohortId && sp && q.stage === sp.last) { const m = Number(q.males) || 0; t.adultMales = Math.max(0, (Number(t.adultMales) || 0) - m); t.adultFemales = Math.max(0, (Number(t.adultFemales) || 0) - (Number(q.count) || 0) + m); touch('trays', t); }
    if (e === 'events' && q.type === 'adult') { t.adultMales = (Number(t.adultMales) || 0) + (Number(q.males) || 0); t.adultFemales = (Number(t.adultFemales) || 0) + (Number(q.females) || 0); touch('trays', t); }
  }));
}

/* ================================================================
   Freezer
   ================================================================ */
function renderFreezer() {
  const x = cx(), d = today(), fz = Core.freezer(x, d - 29, d), m = frozenMap(), order = Core.stageOrder(x), ids = [...m.keys()].sort((a, b) => (a === '') - (b === ''));
  const past = x.first < 99999 ? Core.history(x, d, 12) : [];
  $('#tab-freezer').innerHTML = `<section class="hero"><div><b class="big-n">${Core.fmt(fz.total)}</b><span>${L('in the freezer', 'ಫ್ರೀಜರ್‌ನಲ್ಲಿ')}</span></div><span class="hero-note">${fz.daysSupply == null ? L('None used in the last 30 days', '30 ದಿನದಲ್ಲಿ ಬಳಕೆ ಇಲ್ಲ') : L(`${fz.use30} used in 30 days · about ${Core.fmt(fz.daysSupply)} days left`, `30 ದಿನದಲ್ಲಿ ${fz.use30} · ಸುಮಾರು ${fz.daysSupply} ದಿನ`)}</span></section>
    ${fz.daysSupply > 180 ? `<p class="hint">${L('That is more than six months of supply. Freezing or breeding less would save space and animals.', 'ಆರು ತಿಂಗಳಿಗಿಂತ ಹೆಚ್ಚು ಸ್ಟಾಕ್ ಇದೆ.')}</p>` : ''}
    <div class="acts-2"><button class="btn" data-act="go-freeze">${L('Freeze from a tray', 'ಟ್ರೇಯಿಂದ ಫ್ರೀಜ್')}</button><button class="btn" data-act="fz-intake">${L('Add from elsewhere', 'ಬೇರೆಡೆಯಿಂದ')}</button></div>
    ${past.length > 1 ? `<div class="card"><h3>${L(`In the freezer, last ${past.length} weeks`, `ಕಳೆದ ${past.length} ವಾರ ಫ್ರೀಜರ್`)}</h3>${freezerChart(past)}</div>` : ''}
    ${ids.map(id => `<h2 class="section-title">${id ? esc((x.sp[id] || {}).name || id) : L('Species not recorded', 'ಪ್ರಭೇದ ದಾಖಲಾಗಿಲ್ಲ')}</h2><div class="card card-flush">${[...m.get(id)].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0])).map(([s, n]) => `<div class="fz-row"><i style="background:${stageColor(Math.max(0, order.indexOf(s)))}"></i><span>${esc(tStage(s))}</span><b>${n}</b>${id ? `<button class="btn sm" data-act="fz-edit" data-stage="${esc(s)}" data-spid="${esc(id)}" data-count="${n}">${L('Correct', 'ತಿದ್ದು')}</button><button class="btn sm primary" data-act="fz-use" data-stage="${esc(s)}" data-spid="${esc(id)}" ${n < 1 ? 'disabled' : ''}>${L('Use', 'ಬಳಸಿ')}</button>` : ''}</div>`).join('')}${id ? '' : `<div class="fz-row"><button class="btn block" data-act="fz-species">${L('Set the species', 'ಪ್ರಭೇದ ಆರಿಸಿ')}</button></div>`}</div>`).join('')}
    <h2 class="section-title">${L('Chicks', 'ಕೋಳಿಮರಿ')}</h2><div class="card card-flush"><div class="fz-row"><span>${L('Chicks', 'ಕೋಳಿಮರಿ')}</span><b>${chicksInFreezer()}</b><button class="btn sm" data-act="fz-chick-intake">+ ${L('Add', 'ಸೇರಿಸಿ')}</button><button class="btn sm primary" data-act="fz-chick-use" ${chicksInFreezer() < 1 ? 'disabled' : ''}>${L('Use', 'ಬಳಸಿ')}</button></div></div>`;
}

/* ================================================================
   Talking to the Google Sheet
   ================================================================ */
const SAFE_ID = /^[\w.\-]{1,64}$/;
const NUMERIC = ['initialCount', 'count', 'males', 'females', 'adultMales', 'adultFemales', 'gravidFemales', 'lactatingFemales', 'sortOrder', 'gestation', 'lifespan', 'damsInTray', 'weanedCount', 'value', 'value2', 'updatedAt', 'syncedAt'];
// A timestamp such as 2026-10-26T18:30Z means 27 October here. Keep the plain day, or it can slip by one when synced.
function plainDates(r) { ['date', 'birthDate', 'gravidSince', 'entryDate', 'weanedOn', 'lastChecked'].forEach(k => { if (typeof r[k] === 'string' && r[k].length > 10) r[k] = Core.d10(r[k]) || r[k]; }); }
// Everything from outside passes here before it can reach the page.
function cleanRemote(entity, r) {
  if (!r || typeof r !== 'object' || !SAFE_ID.test(String(r.id))) return false;
  r.id = String(r.id);
  ['shelfId', 'speciesId', 'trayId', 'cohortId', 'transferId'].forEach(k => { if (r[k] != null && r[k] !== '' && !SAFE_ID.test(String(r[k]))) r[k] = ''; });
  NUMERIC.forEach(k => { if (r[k] == null || r[k] === '') return; const n = Number(r[k]); r[k] = Number.isFinite(n) ? n : String(r[k]).replace(/[<>"'&]/g, ''); });
  ['date', 'birthDate', 'gravidSince', 'entryDate', 'weanedOn', 'lastChecked', 'stage', 'reason'].forEach(k => { if (typeof r[k] === 'string') r[k] = r[k].replace(/[<>"&]/g, ''); });
  plainDates(r);
  if (entity === 'species') r.stages = (Array.isArray(r.stages) ? r.stages : []).map(s => ({ name: String(s.name || '').replace(/[<>"&]/g, '').slice(0, 40), startDay: Number(s.startDay) || 0 }));
  return true;
}
function settingsExtra() {
  const v = state.meta.serverVersion || 0, on = !!state.meta.scriptUrl, ok = v >= NEED_V;
  return `<h2 class="section-title">${L('This phone', 'ಈ ಫೋನ್')}</h2><div class="card">${fText('keeper', L('Your name (saved with each entry)', 'ನಿಮ್ಮ ಹೆಸರು'), state.meta.keeper || '')}<button class="btn primary" data-act="save-keeper">${L('Save name', 'ಉಳಿಸಿ')}</button></div>
  ${on ? `<div class="card"><b>${ok ? L('The Google Sheet is up to date', 'ಗೂಗಲ್ ಶೀಟ್ ಅಪ್‌ಡೇಟ್ ಆಗಿದೆ') : L('The Google Sheet needs its update', 'ಗೂಗಲ್ ಶೀಟ್ ಅಪ್‌ಡೇಟ್ ಬೇಕು')}</b><p class="hint">${ok ? L(`Version ${v}. This phone is a ${esc(state.meta.role || 'manager')}.`, `ಆವೃತ್ತಿ ${v}.`) : L('Entries wait safely on this phone until then.', 'ಅಲ್ಲಿಯವರೆಗೆ ದಾಖಲೆಗಳು ಈ ಫೋನ್‌ನಲ್ಲೇ ಇರುತ್ತವೆ.')}</p><button class="btn" data-act="${ok ? 'server-status' : 'server-help'}">${ok ? L('Check backups and reports', 'ಬ್ಯಾಕಪ್ ಪರಿಶೀಲಿಸಿ') : L('How to update', 'ಹೇಗೆ')}</button></div>` : ''}`;
}
function serverHelp() {
  openModal(L('Update the Google Sheet', 'ಗೂಗಲ್ ಶೀಟ್ ಅಪ್‌ಡೇಟ್'), `<ol class="steps"><li>${L('In the Sheet open Extensions › Apps Script. Replace all the code with the new Code.gs and save.', 'Extensions › Apps Script ತೆರೆದು ಹೊಸ Code.gs ಹಾಕಿ.')}</li><li>${L('Deploy › Manage deployments › Edit › New version › Deploy.', 'Deploy › Manage deployments › Edit › New version.')}</li><li>${L('Reload the Sheet. In the NestTrak menu run items 1, 2 and 3.', 'ಶೀಟ್ ಮರುಲೋಡ್ ಮಾಡಿ, NestTrak ಮೆನು 1, 2, 3.')}</li></ol><button class="btn primary block" data-act="server-probe">${L('Check now', 'ಪರಿಶೀಲಿಸಿ')}</button>`);
}
const speedText = () => { const s = (state.meta.speed || []).slice().sort((a, b) => a - b); return s.length ? L(`${(s[s.length >> 1] / 1000).toFixed(1)} s, ${(s[s.length - 1] / 1000).toFixed(1)} s (last ${s.length})`, `${(s[s.length >> 1] / 1000).toFixed(1)} ಸೆ, ${(s[s.length - 1] / 1000).toFixed(1)} ಸೆ`) : '—'; };
async function serverStatus() {
  try {
    const d = await (await apiFetch({ action: 'status' })).json(); if (d.error) throw new Error(d.error);
    const tr = d.triggers || {}, yes = b => b ? L('on', 'ಆನ್') : L('off: run “3. Run setup”', 'ಆಫ್');
    const safe = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : false;
    openModal(L('Backups and reports', 'ಬ್ಯಾಕಪ್ ಮತ್ತು ವರದಿ'), `<table class="tbl plain"><tbody>${[[L('Only on this phone', 'ಈ ಫೋನ್‌ನಲ್ಲಿ ಮಾತ್ರ'), plural(state.outbox.length + state.held.length, 'entry', 'entries')], [L('Phone may clear the app’s data', 'ಫೋನ್ ದತ್ತಾಂಶ ಅಳಿಸಬಹುದೇ'), safe || installed() ? L('no', 'ಇಲ್ಲ') : L('yes: put the app on the home screen', 'ಹೌದು: ಹೋಮ್ ಸ್ಕ್ರೀನ್‌ಗೆ ಸೇರಿಸಿ')], [L('Time to save, usual and slowest', 'ಉಳಿಸುವ ಸಮಯ'), speedText()], [L('Last nightly backup', 'ರಾತ್ರಿ ಬ್ಯಾಕಪ್'), d.lastDailyBackup || L('none yet', 'ಇಲ್ಲ')], [L('Nightly backup', 'ರಾತ್ರಿ ಬ್ಯಾಕಪ್'), yes(tr.nightly)], [L('Last restore test', 'ಮರುಸ್ಥಾಪನೆ ಪರೀಕ್ಷೆ'), d.lastRestoreTest || L('not done yet', 'ಆಗಿಲ್ಲ')], [L('Sheet against its Log', 'ಲಾಗ್ ಪರಿಶೀಲನೆ'), d.logCheck || L('not done yet', 'ಆಗಿಲ್ಲ')], [L('Last monthly backup', 'ಮಾಸಿಕ ಬ್ಯಾಕಪ್'), d.lastMonthlyBackup || L('none yet', 'ಇಲ್ಲ')], [L('Monthly backup', 'ಮಾಸಿಕ ಬ್ಯಾಕಪ್'), yes(tr.monthlyBackup)], [L('Monthly report', 'ಮಾಸಿಕ ವರದಿ'), yes(tr.sendMonthlyReport)], [L('Weekly summary', 'ವಾರದ ಸಾರಾಂಶ'), yes(tr.sendWeeklyDigest)], [L('Research export', 'ಸಂಶೋಧನಾ ದತ್ತಾಂಶ'), yes(tr.freezeResearchExport)], [L('Reports go to', 'ವರದಿ ಯಾರಿಗೆ'), (d.recipients || []).join(', ') || '—'], [L('This device', 'ಈ ಫೋನ್'), `${d.device} · ${d.role}`]].map(r => `<tr><td>${r[0]}</td><td>${esc(r[1])}</td></tr>`).join('')}</tbody></table>`);
  } catch (e) { toast(e.message, true); }
}

/* ================================================================
   Buttons
   ================================================================ */
const from = (title, fn, o) => () => pickTray(title, fn, o);
const ACTIONS = {
  'go-trays': () => switchTab('trays'), 'lang': el => { localStorage.setItem('rbm.lang', el.dataset.lang); location.reload(); },
  'go-litter': from(L('Litter born', 'ಮರಿ ಹುಟ್ಟಿದೆ'), id => litterForm(id)), 'go-remove': from(L('Removed', 'ತೆಗೆದದ್ದು'), id => removeForm(id), { withAnimals: true }),
  'go-died': from(L('Died', 'ಸತ್ತಿದೆ'), id => { removeForm(id); $('[data-seg="why"] [data-v="Dead"]')?.click(); }, { withAnimals: true }), 'go-freeze': from(L('Freeze from a tray', 'ಫ್ರೀಜ್'), id => { removeForm(id); $('[data-seg="why"] [data-v="Frozen"]')?.click(); }, { withAnimals: true }),
  'go-move': from(L('Move from…', 'ಇಲ್ಲಿಂದ…'), id => moveForm(id), { withAnimals: true }), 'go-intake': from(L('Bought in', 'ಹೊರಗಿನಿಂದ'), id => intakeForm(id)), 'go-count': from(L('Count a tray', 'ಟ್ರೇ ಎಣಿಸಿ'), id => countForm(id)), 'go-room': () => roomForm(),
  'open-tray': (el, id) => trayDetailModal(id), 'tray-litter': (el, id) => litterForm(id), 'tray-remove': (el, id) => removeForm(id), 'tray-move': (el, id) => moveForm(id), 'tray-count': (el, id) => countForm(id), 'tray-intake': (el, id) => intakeForm(id), 'tray-weight': (el, id) => weightForm(id), 'tray-sort': (el, id) => sortForm(id, !!el.closest('#modal-body') && el.classList.contains('row-btn')),
  'wean': (el, id) => weanForm(id), 'hist-del': (el, id) => takeBack(el.dataset.e, id, el.dataset.tray),
  'tray-edit': (el, id) => trayModal(byId('trays', id).shelfId, byId('trays', id)), 'tray-note': (el, id) => { const v = val('tn'); act(L('Note saved', 'ಉಳಿಸಲಾಗಿದೆ'), () => { const t = byId('trays', id); t.notes = v; touch('trays', t); }); },
  'tray-link': async (el, id) => { const u = location.origin + location.pathname + '#tray=' + encodeURIComponent(id); try { await navigator.clipboard.writeText(u); toast(L('Link copied. It opens this tray.', 'ಲಿಂಕ್ ನಕಲಾಗಿದೆ')); } catch (e) { toast(u); } },
  'tray-del': (el, id) => { if (Core.trayCensus(cx(), byId('trays', id), today()).onRecord) return toast(L('This tray still has animals on record. Move, remove or sort them first.', 'ಟ್ರೇಯಲ್ಲಿ ಪ್ರಾಣಿಗಳಿವೆ.'), true); act(L(`${trayName(id)} deleted`, 'ಅಳಿಸಲಾಗಿದೆ'), () => removeRecord('trays', id)); },
  'shelf-add-trays': (el, id) => addTraysToShelfModal(id), 'shelf-del': (el, id) => { if (live('trays').some(t => t.shelfId === id)) return toast(L('Delete its trays first', 'ಮೊದಲು ಟ್ರೇ ಅಳಿಸಿ'), true); selectedShelfId = null; act(L('Shelf deleted', 'ಅಳಿಸಲಾಗಿದೆ'), () => removeRecord('shelves', id)); },
  'del-species': (el, id) => { if (live('trays').some(t => t.speciesId === id) || live('cohorts').some(c => c.speciesId === id) || live('removals').some(r => r.speciesId === id)) return toast(L('This species is used by trays or past records, so it cannot be deleted', 'ಬಳಕೆಯಲ್ಲಿದೆ, ಅಳಿಸಲಾಗದು'), true); act(L('Species deleted', 'ಅಳಿಸಲಾಗಿದೆ'), () => removeRecord('species', id)); },
  'todo-sort': sortList, 'todo-review': reviewList, 'todo-preg': pregList, 'todo-checks': checksList, 'todo-problems': problemList,
  'todo-count': () => { const l = cx().trayList.slice().sort((a, b) => (Core.dn(a.lastChecked) || 0) - (Core.dn(b.lastChecked) || 0) || String(a.name).localeCompare(String(b.name), undefined, { numeric: true })); openModal(L('Count trays', 'ಟ್ರೇ ಎಣಿಕೆ'), `<p class="hint">${L('Longest ago first. One tray at a time is fine.', 'ಹಳೆಯದು ಮೊದಲು.')}</p>${l.map(t => `<button class="row-btn" data-act="tray-count" data-id="${esc(t.id)}"><b>${esc(t.name)}</b><span>${t.lastChecked ? Core.nice(t.lastChecked) : L('never counted', 'ಎಣಿಸಿಲ್ಲ')}</span></button>`).join('')}`); },
  'preg-no': (el, id) => act(L('Saved', 'ಉಳಿಸಲಾಗಿದೆ'), () => { const t = byId('trays', id); closePregnancy(t, Number(t.gravidFemales) || 0, 'notpregnant'); }), 'preg-lost': (el, id) => act(L('Saved', 'ಉಳಿಸಲಾಗಿದೆ'), () => { const t = byId('trays', id); closePregnancy(t, Number(t.gravidFemales) || 0, 'lost'); }),
  'preg-clear': () => { const l = Core.pregnancies(cx(), today()).filter(p => p.late > 4); act(L(`${l.length} old pregnancies cleared`, `${l.length} ತೆರವು`), () => l.forEach(p => closePregnancy(p.tray, p.n, 'notrecorded'))); },
  'rec-move': el => moveForm(el.dataset.from, { to: el.dataset.to, adult: true, m: el.dataset.sex === '♂' ? Number(el.dataset.n) : 0, f: el.dataset.sex === '♀' ? Number(el.dataset.n) : 0 }),
  'fix-shifted': () => { const l = cx().badRows.filter(r => shiftedFix(r.r)); act(L(`${plural(l.length, 'row', 'rows')} repaired`, `${l.length} ಸರಿಪಡಿಸಲಾಗಿದೆ`), () => l.forEach(r => { Object.assign(r.r, shiftedFix(r.r)); touch('removals', r.r); })); }, 'fz-species': frozenSpeciesForm,
  'set-keeper': () => askName(), 'save-keeper': () => { state.meta.keeper = val('keeper'); saveState(); markTabsDirty(); toast(L('Saved', 'ಉಳಿಸಲಾಗಿದೆ')); },
  'todo-deaths': () => openModal(L('Any deaths today?', 'ಇಂದು ಸಾವು ಆಗಿದೆಯೇ?'), `<p>${L('Look in every tray first. “None” is saved too, so that days without deaths can be told apart from days nobody looked.', 'ಮೊದಲು ಎಲ್ಲಾ ಟ್ರೇ ನೋಡಿ. “ಇಲ್ಲ” ಕೂಡ ದಾಖಲಾಗುತ್ತದೆ.')}</p><div class="form-foot two"><button class="btn big" data-act="no-deaths">${L('None today', 'ಇಂದು ಇಲ್ಲ')}</button><button class="btn primary big" data-act="go-died">${L('Record a death', 'ಸಾವು ದಾಖಲಿಸಿ')}</button></div>`),
  'no-deaths': () => { const go = () => act(L('No deaths today, saved', 'ಇಂದು ಸಾವು ಇಲ್ಲ'), () => save('events', { type: 'nodeaths', date: todayISO() })); if (!state.meta.keeper && state.meta.scriptUrl) askName(go); else go(); },
  'install': async () => {
    if (_askInstall) { const e = _askInstall; _askInstall = null; e.prompt(); return; }
    openModal(L('Put the app on the home screen', 'ಹೋಮ್ ಸ್ಕ್ರೀನ್‌ಗೆ ಸೇರಿಸಿ'), `<ol class="steps"><li>${L('First make sure the top of the screen says “Up to date”.', 'ಮೊದಲು ಮೇಲೆ “ಅಪ್ ಟು ಡೇಟ್” ಎಂದು ಇರಬೇಕು.')}</li><li>${L('iPhone, in Safari: tap Share, then “Add to Home Screen”.', 'iPhone Safari: Share, ನಂತರ “Add to Home Screen”.')}</li><li>${L('Android, in Chrome: tap ⋮, then “Install app” or “Add to Home screen”.', 'Android Chrome: ⋮, ನಂತರ “Install app”.')}</li><li>${L('Open the app from the new icon from now on. An iPhone will ask for the Sheet address and key once more.', 'ಇನ್ನು ಮುಂದೆ ಹೊಸ ಐಕಾನ್‌ನಿಂದ ತೆರೆಯಿರಿ. iPhone ಮತ್ತೊಮ್ಮೆ ವಿಳಾಸ ಮತ್ತು ಕೀ ಕೇಳುತ್ತದೆ.')}</li></ol>`);
  }, 'see-stats': () => { switchTab('charts'); window.scrollTo(0, 0); }, 'server-help': serverHelp, 'server-status': serverStatus, 'server-probe': async () => { _probed = false; await sync(); if (ready()) { closeModal(); render(); toast(L('The Sheet is up to date', 'ಅಪ್‌ಡೇಟ್ ಆಗಿದೆ')); } else toast(syncError || L('Not updated yet', 'ಇನ್ನೂ ಆಗಿಲ್ಲ'), true); },
  'held': el => answerHeld(Number(el.dataset.n), el.dataset.how), 'use-here': () => oneTab.steal(),
  'both-real': el => act(L('Kept both', 'ಎರಡೂ ಉಳಿದಿವೆ'), () => el.dataset.ids.split(' ').forEach(id => { const r = byId(el.dataset.e, id); r.distinct = true; touch(el.dataset.e, r); })),
  'add-weaner': (el, id) => { const s = byId('species', id); act(L('Weaner stage added', 'ವೀನರ್ ಹಂತ ಸೇರಿಸಲಾಗಿದೆ'), () => { const st = s.stages.slice().sort((a, b) => a.startDay - b.startDay), last = st.pop(); s.stages = st.concat([{ name: 'Weaner', startDay: last.startDay }, { name: last.name, startDay: last.startDay + 21 }]); touch('species', s); }); }
};
function openTrayFromLink() { const m = location.hash.match(/^#tray=([\w.\-%]+)$/); if (!m) return; const id = decodeURIComponent(m[1]); history.replaceState({ tab: activeTab }, '', location.pathname + location.search); const t = byId('trays', id) || live('trays').find(q => q.name === id); if (t) trayDetailModal(t.id); else toast(L('That tray is not on this phone yet', 'ಟ್ರೇ ಸಿಗಲಿಲ್ಲ'), true); }
