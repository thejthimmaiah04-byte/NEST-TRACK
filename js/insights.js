/* ==================================================================
   insights.js — statistics, reports and exports. Numbers from core.js.
   ================================================================== */
'use strict';

/* ---------- small charts ---------- */
const CH = { w: 340, h: 190, l: 34, r: 10, t: 12, b: 26 };
function chart(o) { // { x:[labels], max, draw(px,py), alt, every }
  const { w, h, l, r, t: tp, b } = CH, n = o.x.length, max = o.max || 1, px = i => o.band ? l + (i + .5) * (w - l - r) / n : l + i * (w - l - r) / Math.max(1, n - 1), py = v => tp + (h - tp - b) * (1 - v / max);
  const step = Math.pow(10, Math.floor(Math.log10(max / 3))), tick = [1, 2, 5, 10].map(k => k * step).find(k => max / k <= 4.5) || max; let g = '';
  for (let v = 0; v <= max + 1e-9; v += tick) g += `<line x1="${l}" x2="${w - r}" y1="${py(v)}" y2="${py(v)}" class="grid"/><text x="${l - 5}" y="${py(v) + 4}" text-anchor="end">${o.pct ? Math.round(v * 100) + '%' : Math.round(v * 100) / 100}</text>`;
  o.x.forEach((s, i) => { if (i % (o.every || 1) === 0) g += `<text x="${px(i)}" y="${h - 8}" text-anchor="middle">${esc(s)}</text>`; });
  return `<svg class="chart" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(o.alt)}">${g}${o.draw(px, py, (w - l - r) / n)}</svg>`;
}
const line = (pts, col, dash) => `<polyline points="${pts.map(p => p.map(v => v.toFixed(1)).join(',')).join(' ')}" fill="none" stroke="${col}" stroke-width="2.5" ${dash ? 'stroke-dasharray="5 4"' : ''}/>`;
const keyRow = l => `<div class="legend">${l.map(([c, s]) => `<span><i style="background:${c}"></i>${s}</span>`).join('')}</div>`;
const f1 = v => v == null ? '—' : v.toFixed(1);
const C = { a: '#56b4e9', b: '#e69f00', c: '#f28cb1', g: '#00c495' };

let st = { open: new Set([1]), sp: '', inc: true, by: 'shelf', metric: 'frozen', diff: 1 };
function renderCharts() {
  const x = cx(), d = today(), el = $('#tab-charts');
  if (!x.cohorts.length) { el.innerHTML = emptyState('📊', L('No data yet', 'ದತ್ತಾಂಶ ಇಲ್ಲ'), L('Statistics appear once litters are recorded.', 'ಮರಿಗಳನ್ನು ದಾಖಲಿಸಿದ ನಂತರ ಕಾಣುತ್ತದೆ.')); return; }
  if (!st.sp || !x.sp[st.sp]) st.sp = (x.species[0] || {}).id;
  const un = Core.unreviewed(x).filter(c => c.spId === st.sp).length, all = Core.litters(x, { spId: st.sp, include: st.inc }), s = Core.litterStats(all), hist = []; all.forEach(l => { hist[l.n] = (hist[l.n] || 0) + 1; });
  const top = Math.max(16, hist.length), hx = Array.from({ length: top }, (_, i) => i + 1), hm = Math.max(1, ...hx.map(i => hist[i] || 0));
  const cmpL = st.by === 'shelf' ? all : all.map(l => Object.assign({}, l, { fem: l.females == null ? 'null' : l.females > 3 ? '4+' : String(l.females) })), cmp = Core.compare(cmpL, st.by === 'shelf' ? 'shelf' : 'fem');
  const fate = Core.fate(x, d, st.sp), end = fate[fate.length - 1], days = d - x.first, wkN = Math.max(4, Math.min(16, Math.floor(days / 7))), wk = Core.weekly(x, d, wkN, st.sp), v = wk.map(w => w[st.metric]), lim = Core.control(v), vm = Math.max(1, lim.hi, ...v) * 1.05;
  const fc = Core.forecast(x, d, { spId: st.sp, weeks: 8 }), bt = Core.backtest(state, d, 2), need = Core.traysNeeded(all, st.diff), weaned = all.filter(l => l.weaned != null);
  const opt = (id, list, cur) => `<select data-stat="${id}" class="stat-sel">${list.map(([a, b]) => `<option value="${a}" ${String(a) === String(cur) ? 'selected' : ''}>${b}</option>`).join('')}</select>`;
  const met = [['frozen', L('Frozen', 'ಫ್ರೀಜ್')], ['used', L('Fed or used', 'ಬಳಕೆ')], ['died', L('Died', 'ಸತ್ತದ್ದು')], ['added', L('Added', 'ಸೇರಿದ್ದು')]], odd = lim.flags.filter(Boolean).length;
  const errs = bt.filter(b => b.err != null), inside = bt.filter(b => b.inside).length;
  el.innerHTML = `<h2 class="page-title">${L('Statistics', 'ಅಂಕಿಅಂಶ')}</h2>${x.species.length > 1 ? `<label class="field"><span>${L('Species', 'ಪ್ರಭೇದ')}</span>${opt('sp', x.species.map(q => [q.id, esc(x.sp[q.id].name)]), st.sp)}</label>` : ''}
  <div class="card"><h3>${L('In short', 'ಸಂಕ್ಷಿಪ್ತವಾಗಿ')}</h3><ul class="brief">
    ${s.n > 1 ? `<li>${L(`<b>${f1(s.mean)} pups</b> per litter on average`, `ಪ್ರತಿ ಹೆರಿಗೆಗೆ ಸರಾಸರಿ <b>${f1(s.mean)} ಮರಿ</b>`)}</li>` : ''}
    <li>${L(`<b>${Math.round(end.Frozen * 100)}%</b> of pups are frozen by day 21, <b>${Math.round(end.Used * 100)}%</b> fed`, `21ನೇ ದಿನಕ್ಕೆ <b>${Math.round(end.Frozen * 100)}%</b> ಫ್ರೀಜ್, <b>${Math.round(end.Used * 100)}%</b> ಆಹಾರ`)}</li>
    ${fc ? `<li>${L(`About <b>${fc[4].mid} young</b> in 4 weeks (${fc[4].lo} to ${fc[4].hi})`, `4 ವಾರದಲ್ಲಿ ಸುಮಾರು <b>${fc[4].mid} ಮರಿ</b> (${fc[4].lo}–${fc[4].hi})`)}</li>` : ''}
    <li>${odd ? L(`<b>${plural(odd, 'unusual week', 'unusual weeks')}</b> to look at`, `<b>${odd} ಅಸಾಮಾನ್ಯ ವಾರ</b>`) : L('No unusual weeks', 'ಅಸಾಮಾನ್ಯ ವಾರ ಇಲ್ಲ')}</li></ul></div>
  <details class="card more-c" data-card="1" ${st.open.has(1) ? 'open' : ''}><summary>${L('Pups per litter', 'ಪ್ರತಿ ಹೆರಿಗೆಗೆ ಮರಿಗಳು')}</summary>
    ${s.n > 1 ? `<p><b class="stat-n">${f1(s.mean)}</b> ${L('on average', 'ಸರಾಸರಿ')}${s.lo != null ? L(`, likely between ${f1(s.lo)} and ${f1(s.hi)}`, `, ${f1(s.lo)}–${f1(s.hi)}`) : ''}</p>
    ${chart({ x: hx, max: hm, band: 1, every: 3, alt: `Litter sizes: mean ${f1(s.mean)}`, draw: (px, py, bw) => hx.map((i, k) => `<rect x="${px(k) - bw * .4}" y="${py(hist[i] || 0)}" width="${bw * .8}" height="${py(0) - py(hist[i] || 0)}" fill="${C.a}"/>`).join('') + `<line x1="${px(s.mean - 1)}" x2="${px(s.mean - 1)}" y1="${CH.t}" y2="${py(0)}" stroke="#fff" stroke-width="1.5" stroke-dasharray="4 3"/>` })}
    <p class="hint">${L(`${s.n} litters from ${s.trays} trays. Middle value ${s.median}, SD ${f1(s.sd)}. The dashed line is the average.`, `${s.n} ಹೆರಿಗೆ, ${s.trays} ಟ್ರೇ. ಮಧ್ಯ ${s.median}, SD ${f1(s.sd)}.`)}${s.large ? ' ' + L(`${s.large} have more than 16 pups; they are probably two litters saved as one.`, `${s.large} ರಲ್ಲಿ 16ಕ್ಕಿಂತ ಹೆಚ್ಚು ಮರಿ.`) : ''}</p>` : `<p class="muted">${L('Fewer than two litters recorded.', 'ಎರಡಕ್ಕಿಂತ ಕಡಿಮೆ.')}</p>`}
    ${un ? `<label class="tick"><input type="checkbox" data-stat="inc" ${st.inc ? 'checked' : ''}> ${L(`Include ${un} pinky entries not yet reviewed. Bought-in batches among them would make this wrong.`, `ಪರಿಶೀಲಿಸದ ${un} ಪಿಂಕಿ ದಾಖಲೆ ಸೇರಿಸಿ.`)}</label>` : ''}
    ${weaned.length ? `<p>${L(`At weaning: ${weaned.reduce((n, l) => n + l.weaned, 0)} of ${weaned.reduce((n, l) => n + l.n, 0)} pups alive, in ${weaned.length} litters checked. Pups frozen or fed before weaning are counted as not alive.`, `ಹಾಲು ಬಿಡಿಸುವಾಗ: ${weaned.reduce((n, l) => n + l.weaned, 0)} / ${weaned.reduce((n, l) => n + l.n, 0)}`)}</p>` : `<p class="hint">${L('Survival to weaning appears here once keepers use “Weaned” on a tray.', '“ಹಾಲು ಬಿಡಿಸಿದೆ” ಬಳಸಿದ ನಂತರ ಇಲ್ಲಿ ಕಾಣುತ್ತದೆ.')}</p>`}</details>
  <details class="card more-c" data-card="2" ${st.open.has(2) ? 'open' : ''}><summary>${L('Do groups differ?', 'ಗುಂಪುಗಳ ವ್ಯತ್ಯಾಸ')}</summary>${opt('by', [['shelf', L('Compare shelves', 'ಶೆಲ್ಫ್')], ['fem', L('Compare number of females in the tray', 'ಹೆಣ್ಣುಗಳ ಸಂಖ್ಯೆ')]], st.by)}
    ${cmp.rows.length > 1 ? `<table class="tbl plain"><thead><tr><th>${st.by === 'shelf' ? L('Shelf', 'ಶೆಲ್ಫ್') : L('Females', 'ಹೆಣ್ಣು')}</th><th>${L('Trays', 'ಟ್ರೇ')}</th><th>${L('Litters', 'ಹೆರಿಗೆ')}</th><th>${L('Pups per litter', 'ಮರಿ')}</th></tr></thead><tbody>${cmp.rows.map(r => `<tr><td>${esc(r.name)}</td><td>${r.trays}</td><td>${r.litters}</td><td>${f1(r.mean)}</td></tr>`).join('')}</tbody></table><p>${cmp.p < .05 ? L('The difference is larger than chance would usually give', 'ವ್ಯತ್ಯಾಸ ಆಕಸ್ಮಿಕಕ್ಕಿಂತ ಹೆಚ್ಚು') : L('No clear difference: chance alone could explain this', 'ಸ್ಪಷ್ಟ ವ್ಯತ್ಯಾಸ ಇಲ್ಲ')} (p = ${cmp.p < .001 ? '<0.001' : cmp.p.toFixed(2)}).</p><p class="hint">${L('Compares tray averages by shuffling trays between groups. Groups with fewer than 5 trays are left out. A difference here does not show the cause.', 'ಟ್ರೇ ಸರಾಸರಿಗಳ ಹೋಲಿಕೆ. 5ಕ್ಕಿಂತ ಕಡಿಮೆ ಟ್ರೇ ಇರುವ ಗುಂಪು ಇಲ್ಲ.')}</p>` : `<p class="muted">${st.by === 'fem' ? L('Not enough data. The app started recording this with version 200.', 'ಸಾಕಷ್ಟು ದತ್ತಾಂಶ ಇಲ್ಲ.') : L('Needs two groups with at least 5 trays each.', 'ಸಾಕಷ್ಟು ದತ್ತಾಂಶ ಇಲ್ಲ.')}</p>`}</details>
  <details class="card more-c" data-card="3" ${st.open.has(3) ? 'open' : ''}><summary>${L('What happens to pups, by age', 'ವಯಸ್ಸಿನ ಪ್ರಕಾರ ಮರಿಗಳು')}</summary><p>${L(`By day 21, about ${Math.round(end.Frozen * 100)}% are frozen, ${Math.round(end.Used * 100)}% fed, ${(end.Died * 100).toFixed(1)}% recorded as died.`, `21ನೇ ದಿನಕ್ಕೆ: ಫ್ರೀಜ್ ${Math.round(end.Frozen * 100)}%, ಆಹಾರ ${Math.round(end.Used * 100)}%, ಸತ್ತದ್ದು ${(end.Died * 100).toFixed(1)}%.`)}</p>
    ${chart({ x: fate.map(r => r.age), max: Math.max(.1, end.Frozen, end.Used) * 1.1, pct: 1, every: 7, alt: 'Cumulative share frozen, fed and died by age in days', draw: (px, py) => [['Frozen', C.a], ['Used', C.b], ['Died', C.c]].map(([k, c]) => line(fate.map((r, i) => [px(i), py(r[k])]), c)).join('') })}${keyRow([[C.a, L('Frozen', 'ಫ್ರೀಜ್')], [C.b, L('Fed', 'ಆಹಾರ')], [C.c, L('Died', 'ಸತ್ತದ್ದು')]])}
    <p class="hint">${L('Age in days. Ages of bought-in animals are estimates. A death share near zero means deaths are not being logged, not that none happen.', 'ವಯಸ್ಸು ದಿನಗಳಲ್ಲಿ. ಸಾವು ಶೂನ್ಯ ಎಂದರೆ ದಾಖಲಾಗಿಲ್ಲ ಎಂದರ್ಥ.')}</p></details>
  <details class="card more-c" data-card="4" ${st.open.has(4) ? 'open' : ''}><summary>${L('Unusual weeks', 'ಅಸಾಮಾನ್ಯ ವಾರಗಳು')}</summary>${opt('metric', met, st.metric)}
    ${chart({ x: wk.map(w => Core.nice(w.to)), max: vm, band: 1, every: Math.ceil(wkN / 4), alt: `Weekly ${st.metric}`, draw: (px, py, bw) => `<rect x="${CH.l}" width="${CH.w - CH.l - CH.r}" y="${py(lim.hi)}" height="${py(lim.lo) - py(lim.hi)}" fill="#fff" opacity=".07"/>` + v.map((n, i) => `<rect x="${px(i) - bw * .35}" y="${py(n)}" width="${bw * .7}" height="${py(0) - py(n)}" fill="${lim.flags[i] ? C.b : C.a}"/>`).join('') })}
    <p class="hint">${odd ? L(`${plural(odd, 'week falls', 'weeks fall')} outside the normal range (orange).`, `${odd} ವಾರ ಸಾಮಾನ್ಯ ಮಿತಿಯ ಹೊರಗೆ (ಕಿತ್ತಳೆ).`) : L('Every week is within the normal range (shaded).', 'ಎಲ್ಲಾ ವಾರ ಸಾಮಾನ್ಯ ಮಿತಿಯಲ್ಲಿ.')} ${L('Weeks are labelled by their last day.', '')}</p></details>
  <details class="card more-c" data-card="5" ${st.open.has(5) ? 'open' : ''}><summary>${L('Young stock, next 8 weeks', 'ಮುಂದಿನ 8 ವಾರ')}</summary>${fc ? `<p>${L(`In 4 weeks: about ${fc[4].mid}, likely between ${fc[4].lo} and ${fc[4].hi}.`, `4 ವಾರದಲ್ಲಿ: ಸುಮಾರು ${fc[4].mid} (${fc[4].lo}–${fc[4].hi}).`)}</p>${chart({ x: fc.map(p => p.week ? Core.nice(p.day) : L('now', 'ಈಗ')), max: Math.max(1, ...fc.map(p => p.hi)) * 1.05, every: 2, alt: 'Forecast of young stock with likely range', draw: (px, py) => `<polygon points="${fc.map((p, i) => `${px(i)},${py(p.hi)}`).concat(fc.slice().reverse().map((p, i) => `${px(fc.length - 1 - i)},${py(p.lo)}`)).join(' ')}" fill="${C.a}" opacity=".22"/>` + line(fc.map((p, i) => [px(i), py(p.mid)]), C.a) })}
    ${bt.length ? `<p class="hint">${L(`Checked against the past (all species): two weeks ahead, the real number fell inside the range ${inside} of ${bt.length} times and the middle was off by ${Math.round(errs.reduce((n, b) => n + b.err, 0) / Math.max(1, errs.length) * 100)}% on average.${inside < bt.length * .7 ? ' So far it is a rough guide only.' : ''}`, `ಹಿಂದಿನ ಪರೀಕ್ಷೆ: ${bt.length} ರಲ್ಲಿ ${inside} ಸರಿ.`)}</p>` : ''}` : `<p class="muted">${L('Needs at least 3 weeks of records.', 'ಕನಿಷ್ಠ 3 ವಾರ ಬೇಕು.')}</p>`}</details>
  <details class="card more-c" data-card="6" ${st.open.has(6) ? 'open' : ''}><summary>${L('Planning an experiment', 'ಪ್ರಯೋಗ ಯೋಜನೆ')}</summary><label class="field"><span>${L('Smallest difference worth finding, in pups per litter', 'ಕನಿಷ್ಠ ವ್ಯತ್ಯಾಸ, ಮರಿಗಳಲ್ಲಿ')}</span>${opt('diff', [[.5, '0.5'], [1, '1'], [1.5, '1.5'], [2, '2'], [3, '3']], st.diff)}</label><p>${need ? L(`You need about <b>${need.n} trays in each group</b>.`, `ಪ್ರತಿ ಗುಂಪಿಗೆ ಸುಮಾರು <b>${need.n} ಟ್ರೇ</b> ಬೇಕು.`) : L('Not enough litters to estimate this.', 'ಸಾಕಷ್ಟು ದತ್ತಾಂಶ ಇಲ್ಲ.')}</p><p class="hint">${need ? L(`Two groups, 80% power, 5% significance, tray averages with SD ${f1(need.sd)}.`, `80% ಶಕ್ತಿ, 5% ಮಟ್ಟ, SD ${f1(need.sd)}.`) : ''}</p></details>`;
  $$('[data-card]', el).forEach(q => { q.ontoggle = () => st.open[q.open ? 'add' : 'delete'](Number(q.dataset.card)); });
  $$('[data-stat]', el).forEach(i => { i.onchange = () => { const k = i.dataset.stat; st[k] = i.type === 'checkbox' ? i.checked : k === 'diff' ? Number(i.value) : i.value; const y = window.scrollY; renderCharts(); window.scrollTo(0, y); }; });
}

/* ---------- reports ---------- */
let rp = null;
function currentReport() { return rp.m ? Core.monthlyReport(state, rp.y, rp.m, today()) : Core.annualReport(state, rp.y, today()); }
function renderReports() {
  const x = cx(), now = todayISO(), el = $('#tab-reports'), opts = [], v8 = ready(), mgr = (state.meta.role || 'manager') === 'manager';
  if (!rp) rp = { y: Number(now.slice(0, 4)), m: Number(now.slice(5, 7)) };
  const firstY = x.first < 99999 ? Number(Core.fromDn(x.first).slice(0, 4)) : rp.y; let y = Number(now.slice(0, 4)), m = Number(now.slice(5, 7));
  while (opts.length < 24 && Core.monthRange(y, m)[1] >= Math.min(x.first, today())) { opts.push([y, m]); if (--m < 1) { m = 12; y--; } }
  for (let q = Number(now.slice(0, 4)); q >= firstY; q--) opts.push([q, 0]);
  const r = currentReport();
  el.innerHTML = `<h2 class="page-title">${L('Reports', 'ವರದಿಗಳು')}</h2><label class="field"><span>${L('Period', 'ಅವಧಿ')}</span><select id="rp">${opts.map(([a, b]) => `<option value="${a}-${b}" ${a === rp.y && b === rp.m ? 'selected' : ''}>${b ? `${MONTH_NAMES[b - 1]} ${a}` : L(`Whole of ${a}`, `${a} ಇಡೀ ವರ್ಷ`)}</option>`).join('')}</select></label>
    <iframe id="rp-frame" sandbox="" title="${L('Report preview', 'ವರದಿ')}"></iframe>
    <div class="acts-2"><button class="btn primary" data-act="rp-send" ${v8 && mgr && state.meta.scriptUrl ? '' : 'disabled'}>${L('Email this report', 'ಇಮೇಲ್ ಮಾಡಿ')}</button><button class="btn" data-act="rp-save">${L('Save as a file', 'ಫೈಲ್ ಉಳಿಸಿ')}</button></div>
    <p class="hint">${!state.meta.scriptUrl ? L('Connect the Google Sheet in Settings to email reports.', 'ಸೆಟ್ಟಿಂಗ್‌ನಲ್ಲಿ ಶೀಟ್ ಸೇರಿಸಿ.') : !v8 ? L('Email works again once the Google Sheet is updated.', 'ಶೀಟ್ ಅಪ್‌ಡೇಟ್ ನಂತರ ಇಮೇಲ್ ಆಗುತ್ತದೆ.') : L('The Google Sheet also sends last month’s report on the 1st, and a short summary every Monday. The owner of the Sheet chooses who gets them.', 'ಪ್ರತಿ ತಿಂಗಳ 1ರಂದು ಮತ್ತು ಸೋಮವಾರ ತಾನಾಗಿ ಕಳುಹಿಸುತ್ತದೆ.')}</p>
    <h2 class="section-title">${L('Data', 'ದತ್ತಾಂಶ')}</h2><button class="row-btn" data-act="todo-checks"><b>${L('Data checks', 'ದತ್ತಾಂಶ ಪರಿಶೀಲನೆ')}</b><span>${plural(Core.checks(x, today()).reduce((n, k) => n + k.items.length, 0), 'record', 'records')} ${L('to look at', 'ನೋಡಬೇಕು')}</span></button>
    <button class="row-btn" data-act="exp-list"><b>${L('Export spreadsheets', 'ಸ್ಪ್ರೆಡ್‌ಶೀಟ್')}</b><span>${L('Tables for Excel, R or Python, with a guide to every column', 'Excel, R, Python ಗಾಗಿ')}</span></button>`;
  $('#rp-frame').srcdoc = r.html;
  $('#rp').onchange = e => { const [a, b] = e.target.value.split('-').map(Number); rp = { y: a, m: b }; renderReports(); };
}
function saveFile(name, text, type) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); }
const EXPORTS = { groups: ['Litters and arrivals', 'ಮರಿಗಳು'], exits: ['Removals and deaths', 'ತೆಗೆದದ್ದು'], events: ['Counts, pregnancies, weights, room readings', 'ಘಟನೆಗಳು'], freezer_out: ['Taken from the freezer', 'ಫ್ರೀಜರ್ ಬಳಕೆ'], daily: ['Animals on each day', 'ದಿನವಾರು'], dictionary: ['What each column means', 'ಕಾಲಮ್ ಅರ್ಥ'] };
Object.assign(ACTIONS, {
  'rp-save': () => { saveFile(`colony-report-${rp.y}${rp.m ? '-' + String(rp.m).padStart(2, '0') : ''}.html`, currentReport().html, 'text/html'); toast(L('Report saved', 'ಉಳಿಸಲಾಗಿದೆ')); },
  'rp-send': el => openModal(L('Email this report?', 'ಇಮೇಲ್ ಮಾಡಬೇಕೆ?'), `<p>${L(`The report for ${rp.m ? MONTH_NAMES[rp.m - 1] + ' ' : ''}${rp.y} goes to the people the Sheet’s owner has chosen.${pendingCount() ? ' Entries still waiting to sync will not be in it.' : ''}`, 'ಶೀಟ್ ಮಾಲೀಕರು ಆರಿಸಿದವರಿಗೆ ಹೋಗುತ್ತದೆ.')}</p><button class="btn primary block big" data-act="rp-send-yes">${L('Send', 'ಕಳುಹಿಸಿ')}</button>`),
  'rp-send-yes': async el => { el.disabled = true; try { const d = await (await apiFetch({ action: 'sendReport', year: rp.y, month: rp.m || undefined })).json(); if (d.error) throw new Error(d.error); closeModal(); toast(L(`Sent to ${plural(d.sent, 'person', 'people')}`, 'ಕಳುಹಿಸಲಾಗಿದೆ')); } catch (e) { el.disabled = false; toast(L('Not sent: ', 'ಕಳುಹಿಸಲಿಲ್ಲ: ') + e.message, true); } },
  'exp-list': () => openModal(L('Export spreadsheets', 'ಸ್ಪ್ರೆಡ್‌ಶೀಟ್'), Object.keys(EXPORTS).map(k => `<button class="row-btn" data-act="exp" data-id="${k}"><b>${L(...EXPORTS[k])}</b><span>${k}.csv</span></button>`).join('')),
  'exp': (el, id) => { saveFile(`${id}-${todayISO()}.csv`, '\ufeff' + Core.csv(Core.research(state, today())[id]), 'text/csv'); toast(L('Saved', 'ಉಳಿಸಲಾಗಿದೆ')); }
});
