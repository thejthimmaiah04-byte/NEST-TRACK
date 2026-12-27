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
