// Tests the real app code and the real Code.gs together, on a simulated Sheet. Nothing real is touched.
//   node tools/test.js            all checks on an invented colony
//   node tools/test.js file.json  the same on a private backup file
const fs = require('fs'), path = require('path'), { server, phone, worker } = require('./mock-sheet.js'), Core = require('../js/core.js');
const back = n => Core.fromDn(Core.dn(new Date()) - n), T0 = Date.now() - 864e5;
function invented() {
  const D = { species: [{ id: 'MOU', name: 'Mouse', stages: [{ name: 'Pinky', startDay: 0 }, { name: 'Fuzzy', startDay: 5 }, { name: 'Hopper', startDay: 10 }, { name: 'Adult', startDay: 21 }], lifespan: 730, gestation: 21, ratio: { males: 1, females: 3 } }], shelves: [{ id: 's1', name: 'A', sortOrder: 0 }, { id: 's2', name: '2', sortOrder: 1 }], trays: [], cohorts: [], removals: [], frozen_uses: [], events: [] };
  for (let i = 1; i <= 30; i++) D.trays.push({ id: 'A-' + i, shelfId: i > 20 ? 's2' : 's1', name: i > 20 ? '2-' + (i - 20) : 'A-' + i, speciesId: 'MOU', gravidFemales: i % 5 ? 0 : 1, gravidSince: i % 5 ? '' : back(15), lactatingFemales: 0, adultMales: 2, adultFemales: 5, notes: '' });
  for (let i = 1; i <= 30; i++) D.cohorts.push({ id: 'c' + i, trayId: 'A-' + i, speciesId: 'MOU', birthDate: back(3 + i % 25), initialCount: 8, notes: i % 3 ? 'Intake · Pinky · ' + back(3 + i % 25) : '', males: null, females: null });
  for (let i = 1; i <= 10; i++) D.removals.push({ id: 'r' + i, cohortId: 'c' + i, trayId: 'A-' + i, speciesId: 'MOU', date: back(2), stage: 'Pinky', count: 2, males: null, females: null, reason: 'Frozen', cause: '' });
  Object.values(D).forEach(l => l.forEach(r => { r.updatedAt = r.syncedAt = T0; r.deleted = false; }));
  return D;
}
const seed = () => process.argv[2] ? JSON.parse(fs.readFileSync(process.argv[2], 'utf8')) : invented();
let bad = 0, good = 0; const ok = (n, c, x) => { if (c) good++; else { bad++; console.log('FAIL', n, x === undefined ? '' : JSON.stringify(x).slice(0, 500)); } };
const sum = a => a.reduce((n, v) => n + v, 0), adults = s => sum(s.trays.filter(t => !t.deleted).map(t => Core.num(t.adultMales) + Core.num(t.adultFemales)));
const totals = D => { const l = {}; Object.keys(D).forEach(e => { if (Array.isArray(D[e])) l[e] = D[e].filter(r => !r.deleted); }); const x = Core.build(l), d = Core.dn(new Date()), c = Core.census(x, d); return JSON.stringify([c.adults, c.young, c.unsorted, Core.freezer(x, 0, 99999).total, x.cohorts.length, x.rem.length]); };
const fresh = () => { const s = server(); s.seed(seed()); s.G.setup(); return s; };
const two = async () => { const s = fresh(), a = phone(s, 'Asha'), b = phone(s, 'Babu'); await a.sync(); await b.sync(); return [s, a, b]; };
const S = (s, e, id) => s.state()[e].find(r => r.id === id);
// Trays with adults, young that are not yet adults, and no litter born in the last days
const pick = s => { const x = Core.build(s.state()), d = Core.dn(new Date()); return x.trayList.filter(t => t.adultMales >= 1 && t.adultFemales >= 3 && x.sp[t.speciesId] && !(x.byTray[t.id] || []).some(c => c.kind === 'birth' && d - c.born < 4)); };
const young = s => { const x = Core.build(s.state()), d = Core.dn(new Date()); return x.cohorts.find(c => c.sp && c.left >= 4 && d - c.born < c.sp.adultDay && x.trays[c.trayId] && x.byTray[c.trayId].filter(q => q.left > 0).length === 1); };

const PART = process.env.PART, N = Number(process.env.RUNS || 60), KIDS = Math.min(6, require('os').cpus().length - 1 || 1);
(async () => {
  if (PART === undefined) { // the checks and the trial run side by side
    const kids = await Promise.all(Array.from({ length: KIDS + 1 }, (_, i) => new Promise(r => require('child_process').execFile(process.execPath, [__filename, ...process.argv.slice(2)], { env: { ...process.env, PART: i }, maxBuffer: 1e8 }, (e, out, err) => r([e ? 1 : 0, out + err])))));
    console.log(kids.map(k => k[1].trim()).join('\n')); console.log(kids.some(k => k[0]) ? 'SOMETHING FAILED' : 'ALL PASSED'); process.exit(kids.some(k => k[0]) ? 1 : 0);
  }
  if (PART === '0') {
  { // ---------- starting state ----------
    const s = server(), D = seed(); s.seed(D); const before = totals(s.state()), ad = adults(s.state()); s.G.setup();
    ok('setup keeps the adults', adults(s.state()) === ad); if (!process.argv[2]) ok('setup keeps every total', totals(s.state()) === before);
    { const q = server({}); q.files['nesttrak-owner.txt'] = { c: 'another-sheet', at: 0 }; q.G.setup(); ok('a trial copy cannot use the real backup folder', /belongs to another Sheet/.test(q.logs.join()) && !q.trig.length && Object.keys(q.files).length === 1, q.logs); q.files = {}; q.props.BACKUP_FOLDER_ID = ''; q.G.setup(); ok('setup needs a chosen folder', !q.trig.length); }
    const n = s.trig.length; s.G.setup(); ok('setup twice adds no timers', s.trig.length === n, s.trig);
    ok('the log explains the Sheet', s.G.checkLog(true).length === 0); ok('names that look like dates stay names', process.argv[2] || S(s, 'trays', 'A-21').name === '2-1', S(s, 'trays', 'A-21'));
    const a = phone(s, 'Asha'); await a.sync(); ok('a new phone shows the same totals', totals(a.state) === totals(s.state()), [totals(a.state), totals(s.state())]);
    s.cnt.r = s.cnt.w = 0; await a.sync(); ok('"anything new?" reads and writes nothing', s.cnt.r === 0 && s.cnt.w === 0, s.cnt);
  }
  { // ---------- 1, 5, 13, 14 ----------
    const [s, a, b] = await two(), [t] = pick(s), F = t.adultFemales, M = t.adultMales;
    a.net.on = b.net.on = false; a.remove(t.id, 'Adult', 'Feeding', { am: 0, af: 1 }); b.remove(t.id, 'Adult', 'Feeding', { am: 0, af: 1 });
    await a.sync(); ok('offline: nothing sent, nothing lost', a.state.outbox.length === 1 && a.rec('trays', t.id).adultFemales === F - 1);
    a.net.on = b.net.on = true; await a.sync(); await b.sync(); await a.sync();
    ok('1 both remove one female: two fewer', S(s, 'trays', t.id).adultFemales === F - 2 && a.rec('trays', t.id).adultFemales === F - 2 && b.rec('trays', t.id).adultFemales === F - 2);
    ok('1 nobody is bothered', !a.state.held.length && !b.state.held.length && S(s, 'trays', t.id).adultMales === M);
    b.net.on = false; b.remove(t.id, 'Adult', 'Dead', { am: 0, af: 1 }); a.fill({}); a.run('act')('Note', () => { const q = a.rec('trays', t.id); q.notes = 'from Asha'; a.run('touch')('trays', q); }); await a.sync(); b.net.on = true; await b.sync();
    ok('14 news arrives while an entry waits, both kept', b.rec('trays', t.id).notes === 'from Asha' && S(s, 'trays', t.id).adultFemales === F - 3);
    const c = young(s), n = c.left, st = Core.stageAt(c.sp, Core.dn(new Date()) - c.born); a.remove(c.trayId, st, 'Frozen', { n }); b.remove(c.trayId, st, 'Frozen', { n }); await a.sync(); await b.sync();
    ok('5 the last pups are frozen once', sum(s.state().removals.filter(r => r.cohortId === c.id && !r.deleted).map(r => r.count)) === c.n0 && b.state.held[0]?.code === 'stock', b.state.held.map(h => h.why));
    ok('5 the phone says why and shows the Sheet’s number', /None of these pups/.test(b.state.held[0].why) && !b.buckets(c.trayId).some(q => q.key === st) && b.run('heldCard(state.held[0])').a.length === 2, b.run('heldCard(state.held[0])'));
    ok('5 the refused entry is in the log', s.rows('Log').some(r => /^refused/.test(r[4]))); b.answer(0, 'drop'); ok('5 decided', !b.state.held.length && s.G.checkLog(true).length === 0);
  }
  { // ---------- 2, 3, 4, 9 ----------
    const [s, a] = await two(), ts = pick(s), slow = phone(s, 'Slow', { skew: -36e5 * 5 }); await slow.sync(); const b = phone(s, 'Babu'); await b.sync();
    const note = (p, id, v) => p.run('act')('Note', () => { const q = p.rec('trays', id); q.notes = v; p.run('touch')('trays', q); });
    const t = ts[0]; a.net.on = false; a.remove(t.id, 'Adult', 'Sold', { am: 1, af: 0 }); note(b, t.id, 'B note'); await b.sync(); b.remove(t.id, 'Adult', 'Sold', { am: 0, af: 1 }); await b.sync(); a.net.on = true; await a.sync();
    let z = S(s, 'trays', t.id); ok('2 late offline entry and newer edits all kept', z.adultMales === t.adultMales - 1 && z.adultFemales === t.adultFemales - 1 && z.notes === 'B note', z);
    slow.remove(ts[1].id, 'Adult', 'Dead', { am: 0, af: 1 }); await slow.sync(); ok('3 a slow clock makes no difference', S(s, 'trays', ts[1].id).adultFemales === ts[1].adultFemales - 1 && !slow.state.outbox.length);
    a.remove(ts[2].id, 'Adult', 'Dead', { am: 0, af: 1 }); a.net.beforeReply = async () => { a.net.beforeReply = null; note(a, ts[2].id, 'typed during upload'); }; await a.sync(); await a.sync();
    z = S(s, 'trays', ts[2].id); ok('4 an edit made during an upload is kept', z.notes === 'typed during upload' && z.adultFemales === ts[2].adultFemales - 1, z);
    await b.sync(); await a.sync(); note(a, ts[3].id, 'mine'); b.run('act')('Preg', () => { const q = b.rec('trays', ts[3].id); q.gravidFemales = Core.num(q.gravidFemales) + 1; q.gravidSince = a.today(); b.run('touch')('trays', q); }); await a.sync(); await b.sync();
    z = S(s, 'trays', ts[3].id); ok('9 different fields combine', z.notes === 'mine' && z.gravidFemales === Core.num(ts[3].gravidFemales) + 1 && !b.state.held.length, z);
    await a.sync(); note(a, ts[4].id, 'A says'); note(b, ts[4].id, 'B says'); await a.sync(); await b.sync(); const h = b.run('state.held[0]'); ok('9 same field: a person decides', h && h.code === 'clash' && b.rec('trays', ts[4].id).notes === 'A says' && /You: B says. In the Sheet: A says/.test(b.run('heldCard(state.held[0])').q));
    b.answer(0, 'mine'); await b.sync(); ok('9 “mine is right” is saved', S(s, 'trays', ts[4].id).notes === 'B says' && !b.state.outbox.length && !b.state.held.length);
  }
  { // ---------- 6, 7, 8, 10 ----------
    const [s, a, b] = await two(), ts = pick(s), sh = ts[0].shelfId, sp = ts[0].speciesId;
    const add = p => p.run('act')('Tray', () => { const r = p.run('rec')('trays', { shelfId: sh, name: p.run('nextTrayName')(sh), speciesId: sp }); p.run('upsertLocal')('trays', r); p.run('touch')('trays', r); p.new = r.id; });
    add(a); add(b); b.litter(b.new, 7); await a.sync(); await b.sync(); ok('6 two new trays with the same name are both kept', S(s, 'trays', a.new) && S(s, 'trays', b.new) && s.state().cohorts.some(c => c.trayId === b.new) && Core.checks(Core.build(s.state()), Core.dn(new Date())).some(k => k.code === 'dup'));
    const t = ts[0]; await a.sync(); await b.sync(); a.litter(t.id, 9); b.litter(t.id, 9); await a.sync(); await b.sync();
    ok('7 the same litter is asked about', b.state.held[0]?.code === 'twin' && s.state().cohorts.filter(c => c.trayId === t.id && c.initialCount === 9 && c.type === 'birth').length === 1, b.state.held);
    b.answer(0, 'mine'); await b.sync(); ok('7 “another litter” saves it', s.state().cohorts.filter(c => c.trayId === t.id && c.initialCount === 9 && c.type === 'birth').length === 2);
    a.litter(t.id, 4); ok('7 the same phone is asked before saving', a.title().includes('same litter') && !a.state.outbox.length); a.el('#tw-new').onclick(); await a.sync(); ok('7 and can say it is another one', !a.state.held.length && !a.state.outbox.length);
    a.fill({ d: a.today(), n: '' }); a.run('litterForm')(ts[1].id); a.save(); ok('a blank litter is not saved', !a.state.outbox.length && a.last().e);
    a.run('act')('Del', () => a.run('removeRecord')('trays', a.new)); b.sync && await b.sync(); b.litter(a.new, 5); await a.sync(); await b.sync(); ok('8 a litter in a deleted tray is not saved silently', b.state.held[0]?.code === 'gone' && !s.state().cohorts.some(c => c.trayId === a.new && !c.deleted), b.state.held);
    b.answer(0, 'drop'); a.run('act')('Del', () => a.run('removeRecord')('trays', ts[2].id)); await a.sync(); ok('8 a tray with animals cannot be deleted', a.state.held[0]?.code === 'notempty' && !S(s, 'trays', ts[2].id).deleted && !a.rec('trays', ts[2].id).deleted); a.answer(0, 'drop');
    const F = () => adults(s.state()); let was = F(); await a.sync(); await b.sync(); b.remove(ts[3].id, 'Adult', 'Sold', { am: 0, af: ts[3].adultFemales }); a.move(ts[3].id, ts[4].id, 'Adult', { am: 0, af: 1 }); await b.sync(); await a.sync();
    ok('10 a move is saved whole or not at all', a.state.held[0]?.code === 'stock' && F() === was - ts[3].adultFemales && S(s, 'trays', ts[4].id).adultFemales === ts[4].adultFemales, a.state.held); a.answer(0, 'drop');
    was = F(); a.move(ts[4].id, ts[5].id, 'Adult', { am: 1, af: 1 }); await a.sync(); ok('10 a normal move keeps the number of animals', F() === was); ok('log still explains the Sheet', s.G.checkLog(true).length === 0);
  }
  { // ---------- counts and late entries ----------
    const [s, a, b] = await two(), ts = pick(s), t = ts[0], F = t.adultFemales;
    a.net.on = false; a.remove(t.id, 'Adult', 'Feeding', { am: 0, af: 1 }); a.state.outbox[0].at -= 6e5; b.count(t.id, { af: F - 1 }); await b.sync(); a.net.on = true; await a.sync();
    ok('late entry after a count asks first', a.state.held[0]?.code === 'counted' && S(s, 'trays', t.id).adultFemales === F - 1); a.answer(0, 'include'); await a.sync();
    ok('“before the count”: kept, number unchanged', S(s, 'trays', t.id).adultFemales === F - 1 && !a.state.held.length && !a.state.outbox.length, a.state.held);
    const x = Core.build(s.state()), d = Core.dn(new Date()); ok('and the month still balances', Core.ledger(x, d, d).balanced, Core.ledger(x, d, d).gap);
    await b.sync(); b.openCount(ts[1].id); a.remove(ts[1].id, 'Adult', 'Sold', { am: 0, af: 1 }); await a.sync(); await b.sync(); b.inp.af = 1; b.save(); ok('a tray that changed under an open form must be looked at again', b.last().e && b.state.outbox.length === 0 && b.title().startsWith('Count'));
    b.net.on = false; b.count(ts[2].id, { af: ts[2].adultFemales - 1 }); a.remove(ts[2].id, 'Adult', 'Sold', { am: 0, af: 1 }); await a.sync(); b.net.on = true; await b.sync(); ok('an offline count of a changed tray asks for a recount', b.state.held[0]?.code === 'recount' && S(s, 'trays', ts[2].id).adultFemales === ts[2].adultFemales - 1);
  }
  { // ---------- 11, 12, 16: the Sheet itself ----------
    const [s, a, b] = await two(), t = pick(s)[0], tab = s.book.getSheetByName('Trays'), col = s.G.SCHEMAS.trays.indexOf('adultFemales') + 1, row = s.rows('Trays').findIndex(r => r[0] === t.id) + 1;
    tab.getRange(row, col).setValue(9); s.G.onHandEdit({ range: tab.getRange(row, col), user: { getEmail: () => 'x@y' } }); await a.sync(); ok('11 a number typed in the Sheet reaches the phones', a.rec('trays', t.id).adultFemales === 9);
    a.run('act')('n', () => { const q = a.rec('trays', t.id); q.notes = 'z'; a.run('touch')('trays', q); }); await a.sync(); ok('11 and later edits keep it', S(s, 'trays', t.id).adultFemales === 9);
    s.rows('Birth').splice(1, 1); const f = s.G.checkLog(true); ok('a row deleted by hand is noticed and kept as deleted', f.length === 1 && /row deleted/.test(f[0]) && s.G.checkLog(true).length === 0, f); ok('and an alert is sent', s.mails.some(m => /directly in the Google Sheet/.test(m[2])));
    s.G.dailyBackup(); const good0 = totals(s.state()), name = 'nesttrak-daily-' + s.props.LAST_BACKUP_DAY + '.json'; await b.sync();
    b.net.on = false; b.remove(t.id, 'Adult', 'Sold', { am: 0, af: 2 }); a.litter(t.id, 6); await a.sync(); a.run('act')('n', () => { const q = a.rec('trays', t.id); q.notes = 'bad'; a.run('touch')('trays', q); }); await a.sync();
    ok('restore test passes', s.G.restoreTest() === true, s.props.RESTORE_TEST);
    s.uiAnswers.push(name, 'no'); s.G.restoreBackup(); ok('nothing is restored without RESTORE', S(s, 'trays', t.id).notes === 'bad'); s.uiAnswers.push(name, 'RESTORE'); s.G.restoreBackup();
    ok('12 restore brings back the exact totals', totals(s.state()) === good0 && /totals match/.test(s.logs.join()), s.logs.slice(-2)); await a.sync(); ok('12 phones take the restored Sheet', a.rec('trays', t.id).notes !== 'bad' && totals(a.state) === good0);
    b.net.on = true; await b.sync(); ok('12 a waiting entry survives the restore', S(s, 'trays', t.id).adultFemales === 7 && !b.state.outbox.length, [S(s, 'trays', t.id).adultFemales, b.state.held]); ok('log explains the restored Sheet', s.G.checkLog(true).length === 0);
    s.files[name].c = s.files[name].c.replace('"adultFemales":9', '"adultFemales":8'); s.uiAnswers.push(name, 'RESTORE'); s.G.restoreBackup(); ok('a changed backup file is refused', /fingerprint does not match/.test(s.logs.slice(-1)[0]), s.logs.slice(-1)); ok('and fails the restore test', s.G.restoreTest() === false);
    const snap = JSON.stringify(s.book.l.map(q => [q.getName(), q._s.a])); a.remove(t.id, 'Adult', 'Sold', { am: 0, af: 1 }); await a.sync(); JSON.parse(snap, (k, v) => typeof v === 'string' && /^\d{4}-\d\d-\d\dT.*Z$/.test(v) && v.length === 24 ? new Date(v) : v).forEach(([n, d]) => { s.book.getSheetByName(n)._s.a = d; });
    s.G.refreshSummaries(); await a.sync(); ok('12 Google “version history” is noticed, phones reload', a.rec('trays', t.id).adultFemales === 7 && s.mails.some(m => /earlier version/.test(m[2])));
  }
  { // ---------- bulk details about records that were deleted meanwhile ----------
    const [s, a, b] = await two(), ts = pick(s).slice(0, 3), note = t => ({ e: 'trays', id: t.id, set: { notes: [S(s, 'trays', t.id).notes, 'kept ' + t.id] } });
    const R = S(s, 'trays', ts[0].id), op = { id: 'fill1', at: Date.now(), what: 'Details only this phone had', by: '', phone: 'p', sure: ['counted', 'twin'], fill: true, ch: ts.map(note) };
    a.state.held.push({ op, code: 'gone', why: '', info: { e: 'trays', id: ts[0].id }, at: Date.now() }); a.C.tidyHeld ? a.C.tidyHeld() : a.run('tidyHeld()'); await a.sync();
    ok('bulk details: no decision asked, the rest is saved', !a.state.held.length && !a.state.outbox.length && [1, 2].every(i => S(s, 'trays', ts[i].id).notes === 'kept ' + ts[i].id) && S(s, 'trays', ts[0].id).notes === R.notes, [a.state.held.length, a.state.outbox.length]);
  }
  { // ---------- forms that once crashed when opened; repeated taps on a save button ----------
    const [s, a] = await two(), t = pick(s)[0], got = []; a.C.__got = got; a.run('__open = openModal; openModal = (q, h) => { __got.push([q, h]); }');
    let e1 = ''; try { a.run(`trayModal('${t.shelfId}', byId('trays', '${t.id}')); trayModal('${t.shelfId}')`); } catch (e) { e1 = e.message; } a.run('openModal = __open');
    ok('add and edit tray open, with the name filled in', !e1 && got.length === 2 && got.every(g => g[0]) && got[0][1].includes(`value="${t.name}"`), [e1, got.length]);
    ok('five quick taps save one file', a.run(`[1, 2, 3, 4, 5].filter(() => !savedJustNow('r.html')).length`) === 1);
  }
  { // ---------- the phone itself fails ----------
    const [s, a] = await two(), t = pick(s)[0], F = t.adultFemales, full = 'rbm.state.v1', copyOf = p => ({ store: { ...p.store }, idb: { ...p.idb } }), adultsOf = p => p.rec('trays', t.id).adultFemales, die = p => p.remove(t.id, 'Adult', 'Dead', { am: 0, af: 1 });
    a.net.on = false; const before = copyOf(a); die(a); const cut = { store: { ...a.store, [full]: before.store[full] }, idb: { ...a.idb, main: before.idb.main } };
    let b = phone(s, 'Asha', cut); ok('killed between the two writes: the entry is there', b.state.outbox.length === 1 && adultsOf(b) === F - 1, [b.state.outbox.length, adultsOf(b), F]);
    const hurt = copyOf(a); hurt.store[full] = hurt.store[full].slice(0, 4000); b = phone(s, 'Asha', hurt); ok('a damaged copy: the other one is used', b.state.outbox.length === 1 && adultsOf(b) === F - 1 && b.state.trays.length === a.state.trays.length);
    const none = copyOf(a); delete none.store[full]; none.idb = {}; b = phone(s, 'Asha', none); await b.sync(); ok('both full copies gone: the waiting entry still reaches the Sheet', !b.state.outbox.length && S(s, 'trays', t.id).adultFemales === F - 1 && totals(b.state) === totals(s.state()));
    await (a.net.on = true, a.sync()); ok('and only once', S(s, 'trays', t.id).adultFemales === F - 1 && !a.state.outbox.length && !a.state.held.length);
    a.net.on = false; const put = a.C.localStorage.setItem; a.C.localStorage.setItem = () => { throw new Error('QuotaExceededError'); }; die(a); ok('storage full: says so, and does not say “saved”', /storage is full/.test(a.last().m) && a.state.outbox.length === 1, a.last());
    b = phone(s, 'Asha', copyOf(a)); ok('storage full: still there after a restart', b.state.outbox.length === 1 && adultsOf(b) === F - 2); a.C.localStorage.setItem = put; a.net.on = true; await a.sync(); ok('storage full: sent once there is signal', S(s, 'trays', t.id).adultFemales === F - 2);
    a.net.on = false; die(a); a.net.on = true; const sent = await worker(s, a)(); ok('sent while the app is closed', sent === 1 && S(s, 'trays', t.id).adultFemales === F - 3); await a.sync(); ok('and settled, not doubled, when it opens', !a.state.outbox.length && S(s, 'trays', t.id).adultFemales === F - 3 && adultsOf(a) === F - 3);
  }
  for (let R = 0; R < 4; R++) { // ---------- bad signal and an app that keeps getting killed: every entry arrives, once ----------
    const s = fresh(), rnd = (z => () => (z = z * 16807 % 2147483647) / 2147483647)(77 + R), ts = pick(s), made = new Set(); let p = phone(s, 'Asha', { store: {}, idb: {} }), olds = []; await p.sync(); let kills = 0;
    for (let i = 0; i < 120; i++) {
      const t = ts[Math.floor(rnd() * ts.length)]; p.net.on = rnd() < .45; if (rnd() < .15) p.net.dropReply = true;
      olds.push([p.store['rbm.state.v1'], p.idb.main]); if (olds.length > 3) olds.shift();
      if (rnd() < .5) p.litter(t.id, 3 + i % 9, { d: p.today() }); else p.remove(t.id, 'Adult', 'Dead', { am: 0, af: 1 }); if (p.title().includes('same litter') && p.el('#tw-new') && p.el('#tw-new').onclick) { p.el('#tw-new').onclick(); p.el('#tw-new').onclick = null; }
      p.state.outbox.forEach(o => made.add(o.id));
      if (rnd() < .4) await p.sync(); if (rnd() < .2 && p.idb.wait) await worker(s, p)().catch(() => {});
      if (rnd() < .25) { kills++; const o = olds[Math.floor(rnd() * olds.length)], store = { ...p.store }, idb = { ...p.idb }; if (rnd() < .7) { store['rbm.state.v1'] = o[0]; idb.main = o[1]; } if (rnd() < .2) store['rbm.state.v1'] = '{"n":9'; p = phone(s, 'Asha', { store, idb }); }
    }
    p.net.on = true; p.net.dropReply = false; for (let i = 0; i < 4; i++) await p.sync();
    const saved = {}; s.rows('Log').filter(r => r[4] === 'saved').forEach(r => { (saved[r[11]] ||= new Set()).add(r[12]); }); const held = new Set(p.state.held.map(h => h.op.id)), lost = [...made].filter(id => !saved[id] && !held.has(id)), twice = Object.keys(saved).filter(id => made.has(id) && saved[id].size > 1);
    ok(`killed ${kills} times, ${made.size} entries: none lost, none twice`, made.size > 80 && !lost.length && !twice.length && !p.state.outbox.length, [made.size, lost.length, twice.length, p.state.outbox.length]);
    ok('and the phone shows what the Sheet has', totals(p.state) === totals(s.state()), [totals(p.state), totals(s.state())]); if (process.env.SAY) console.log('entries', made.size, 'kills', kills, 'held', held.size);
  }
  { // ---------- answers that get lost, crashes, busy ----------
    const [s, a] = await two(), ts = pick(s), t = ts[0]; a.net.dropReply = true; a.remove(t.id, 'Adult', 'Sold', { am: 0, af: 1 }); await a.sync(); ok('a lost answer keeps the entry waiting', a.state.outbox.length === 1); await a.sync(); ok('and it is saved once', S(s, 'trays', t.id).adultFemales === t.adultFemales - 1 && !a.state.outbox.length);
    for (const at of ['Log', 'Trays', 'Removal', 'Events']) { const q = pick(s)[1], F = q.adultFemales, dest = pick(s)[2], G0 = dest.adultFemales; let hit = 0; s.crash = n => n === at && ++hit === 1; a.move(q.id, dest.id, 'Adult', { am: 0, af: 1 }); await a.sync(); s.crash = null; ok('crash while writing ' + at + ': still on the phone', a.state.outbox.length === 1); await a.sync(); ok('crash while writing ' + at + ': finished, once', S(s, 'trays', q.id).adultFemales === F - 1 && S(s, 'trays', dest.id).adultFemales === G0 + 1 && !a.state.outbox.length && s.G.checkLog(true).length === 0, [S(s, 'trays', q.id).adultFemales, F]); }
    s.busy = true; a.remove(t.id, 'Adult', 'Sold', { am: 0, af: 1 }); await a.sync(); ok('a busy Sheet is not an error', a.state.outbox.length === 1 && !a.run('syncError')); s.busy = false; await a.sync(); ok('and is retried', !a.state.outbox.length);
    a.remove(t.id, 'Adult', 'Sold', { am: 1, af: 0 }); const m = a.rec('trays', t.id).adultMales; a.undo(); ok('undo before sending leaves no trace', a.rec('trays', t.id).adultMales === m + 1 && !a.state.outbox.length);
    a.remove(t.id, 'Adult', 'Sold', { am: 1, af: 0 }); await a.sync(); a.undo(); await a.sync(); ok('undo after sending', S(s, 'trays', t.id).adultMales === m + 1 && totals(a.state) === totals(s.state()));
    a.net.dropReply = true; a.remove(t.id, 'Adult', 'Sold', { am: 1, af: 0 }); await a.sync(); a.undo(); await a.sync(); await a.sync(); ok('undo after a lost answer', S(s, 'trays', t.id).adultMales === m + 1 && a.rec('trays', t.id).adultMales === m + 1 && !a.state.outbox.length, [S(s, 'trays', t.id).adultMales, m + 1]);
    const c = young(s), st = Core.stageAt(c.sp, Core.dn(new Date()) - c.born), z0 = totals(s.state()); a.remove(c.trayId, st, 'Feeding', { n: 2 }); await a.sync(); const r = a.state.removals.slice(-1)[0]; a.fill({ dr: 'Typed wrong' }); a.run('takeBack')('removals', r.id, c.trayId); a.save(); await a.sync(); ok('take back, with a reason', totals(s.state()) === z0 && S(s, 'removals', r.id).delReason === 'Typed wrong', S(s, 'removals', r.id));
    a.run('ACTIONS')['no-deaths'](); await a.sync(); a.run('ACTIONS')['no-deaths'](); await a.sync(); { const x = Core.build(s.state()), d = Core.dn(new Date()); ok('“no deaths today” is saved, counted once, changes no numbers', s.state().events.some(e => e.type === 'nodeaths') && Core.deathDays(x, d - 6, d).checked === 1 && totals(s.state()) === z0 && Core.ledger(x, d, d).balanced); ok('and is in both reports', /checked on \d+ of/.test(Core.monthlyReport(s.state(), new Date().getFullYear(), new Date().getMonth() + 1, d).html) && /Days checked for deaths/.test(Core.weeklyDigest(s.state(), d).html)); }
    { const D = s.state(), x = Core.build(D), d = Core.dn(new Date()), h = Core.history(x, d, 8), w = h[h.length - 1], c = Core.census(x, d), k = Core.ledger(x, d - 6, d);
      ok('the charts end on the same numbers as Home and the freezer', w.onRecord === c.onRecord && w.adults + w.young + w.unsorted === c.onRecord && w.freezer === Core.freezer(x, 0, d).total, w);
      ok('freezer history equals the full count', Core.history(x, d, 8).every(q => q.freezer === Core.freezer(x, 0, q.day).total));
      ok('and the week adds up like the ledger', w.frozen === k.frozen && w.used === k.used && w.died === k.died && w.added === k.births + k.intakes, [w, k.births, k.intakes, k.frozen, k.used, k.died]);
      const m = Core.monthlyReport(D, new Date().getFullYear(), new Date().getMonth() + 1, d).html; ok('emails have bars made of tables, no SVG or NaN', /bgcolor="#257de0"/.test(m) && !/<svg|NaN|undefined/.test(m + Core.weeklyDigest(D, d).html + Core.annualReport(D, new Date().getFullYear(), d).html)); }
    ok('saving time is measured', a.state.meta.speed.length > 3);
    { const sh = s.book.getSheetByName(s.G.SHEET_NAMES.trays), h = sh.getRange(1, 2).getValue(), before = totals(s.state()); sh.getRange(1, 2).setValue(''); s.props.TABS_FOR = '8'; a.litter(t.id, 2); const z = totals(a.state); await a.sync();
      ok('a new Code.gs repairs missing headings at the first save', h !== '' && sh.getRange(1, 2).getValue() === h && s.props.TABS_FOR === String(s.G.SERVER_VERSION) && !a.state.outbox.length && totals(s.state()) === z && z !== before, [h, sh.getRange(1, 2).getValue(), s.props.TABS_FOR]);
      s.G._begin(); s.G.buildNameMaps(); const n = s.cnt.r; s.G.buildNameMaps(); s.G.buildNameMaps(); ok('names are read from the Sheet once per run', s.cnt.r === n, s.cnt.r - n); }
    s.G.nightly(); s.mails.length = 0; a.litter(t.id, 3); await a.sync(); s.G.nightly(); ok('a normal day keeps the Log seal', !s.mails.length, s.mails); s.rows('Log')[3][1] = 'someone else'; s.G.nightly(); ok('an edited Log line is noticed', s.mails.some(m => /Older lines of the Log/.test(m[2])));
    a.run('bringBack')('removals', r.id); await a.sync(); ok('bring back', !S(s, 'removals', r.id).deleted);
    a.remove(t.id, 'Adult', 'Sold', { am: 0, af: 1 }); await a.sync(); const z1 = totals(s.state()), rr = a.state.removals.slice(-1)[0]; a.fill({ dr: 'Other' }); a.run('takeBack')('removals', rr.id, t.id); a.save(); await a.sync(); a.run('bringBack')('removals', rr.id); await a.sync(); ok('take back and bring back an adult', totals(s.state()) === z1);
    const again = phone(s, 'Asha', { store: a.store }); ok('restarting the app keeps everything', totals(again.state) === totals(s.state()));
  }
  { // ---------- moving from the old app ----------
    const s = server(), D = seed(); s.seed(D); s.G.setup(); const t = pick(s)[0], u = pick(s)[1], old = JSON.parse(JSON.stringify(D)), id = 'offline1'; const last = Number(s.props.STAMP) - 0;
    old.trays.find(q => q.id === t.id).adultMales = 7; old.trays.find(q => q.id === u.id).notes = 'old phone'; old.removals.push({ id, trayId: t.id, cohortId: '', speciesId: t.speciesId, date: back(1), stage: 'Adult', count: 1, males: 1, females: 0, reason: 'Sold', updatedAt: Date.now(), deleted: false });
    const b = phone(s, 'Babu'); await b.sync(); b.run('act')('x', () => { const q = b.rec('trays', u.id); q.notes = 'newer'; b.run('touch')('trays', q); }); 
    const a = phone(s, 'Asha', { store: { 'rbm.state.v1': JSON.stringify({ ...old, meta: { lastSync: last }, pending: { trays: { [t.id]: true, [u.id]: true }, removals: { [id]: true } } }) } }); await b.sync(); await a.sync(); await a.sync();
    ok('old waiting entries are sent', S(s, 'trays', t.id).adultMales === 7 && S(s, 'removals', id) && !a.state.outbox.length, a.state.outbox.length); ok('old edits that clash are asked about, not forced', a.state.held.some(h => h.code === 'clash' && h.info.id === u.id) && S(s, 'trays', u.id).notes === 'newer', a.state.held.map(h => h.info));
    const r = JSON.parse(s.raw(JSON.stringify({ key: 'k', since: 5, changes: { trays: [{ id: t.id }] } }))); ok('the old app version cannot overwrite any more', /too old/.test(r.error)); ok('but can still read', !JSON.parse(s.raw(JSON.stringify({ key: 'k', since: 0 }))).error);
  }
  { // ---------- who may do what ----------
    const s = fresh(), t = pick(s)[0]; s.props.DEVICES = JSON.stringify({ K: { key: 'keep', role: 'keeper' }, V: { key: 'view', role: 'viewer' } });
    const op = (ch, x = {}) => ({ id: 'o' + Math.random().toString(36).slice(2), at: Date.now(), what: 'x', ch, ...x }), send = (ch, key, x) => s.post({ since: 1, gen: Number(s.props.GEN) || 1, ops: [op(ch, x)] }, key), rm = o => ({ e: 'removals', id: 'n' + Math.random().toString(36).slice(2), isNew: true, set: Object.fromEntries(Object.entries({ trayId: t.id, date: back(1), stage: 'Pinky', count: 1, reason: 'Dead', ...o }).map(([k, v]) => [k, [null, v]])) });
    ok('viewer cannot save', send([rm({})], 'view').refused.length === 1); ok('keeper can', send([rm({})], 'keep').saved.length === 1); ok('keeper cannot delete a tray', send([{ e: 'trays', id: t.id, set: { deleted: [false, true] } }], 'keep').refused.length === 1); ok('keeper cannot email', /manager/.test(s.post({ action: 'sendReport', year: 2026, month: 12 }, 'keep').error));
    for (const [n, o] of Object.entries({ negative: { count: -3 }, zero: { count: 0 }, future: { date: '2031-01-01' }, 'no date': { date: 'RAT' }, 'sexes over count': { males: 2, females: 2 }, 'unknown tray': { trayId: 'nope' }, 'unknown litter': { cohortId: 'nope' } })) ok('refused: ' + n, send([rm(o)]).refused.length === 1);
    ok('a package is all or nothing', (() => { const good1 = rm({}), r = send([good1, rm({ count: -1 })]); return r.refused.length === 1 && !S(s, 'removals', good1.id); })());
    ok('formulas are stored as text', send([rm({ notes: '=HYPERLINK("http://x")', cause: '+1' })], 'k', { by: '=1+1', what: '=2+2' }).saved.length === 1); ok('hidden fields cannot be set', (() => { const q = rm({ via: 'forged' }); send([q]); return S(s, 'removals', q.id).via === 'Shared key'; })());
    ok('wrong key', /not recognised/.test(s.post({ since: 0 }, 'zzz').error)); s.busy = true; ok('a stranger cannot make phones wait', /not recognised/.test(s.post({ since: 0 }, 'zzz').error)); s.busy = false;
    const q = s.sign({ since: 1 }); s.raw(q); ok('a repeated request is refused', /repeated/.test(JSON.parse(s.raw(q)).error)); ok('a changed request is refused', /bad signature/.test(s.post({ since: 0 }, 'k', { payload: '{"client":201}' }).error)); ok('an old request is refused', /date and time/.test(s.post({ since: 0 }, 'k', { ts: Date.now() - 9e5 }).error));
    s.props.REPORT_EMAILS = 'a@b.org'; s.mails.length = 0; ok('a report goes only to the chosen list', s.post({ action: 'sendReport', year: 2026, month: 11, to: ['evil@x'] }).ok && s.mails[0][0] === 'a@b.org'); s.G.sendMonthlyReport(); s.G.sendWeeklyDigest(); ok('timed mails', s.mails.length === 3);
    s.G.freezeResearchExport(); ok('numbered dataset', Object.keys(s.files).some(f => /^Dataset 001/.test(f))); s.props.LAST_BACKUP_AT = String(Date.now() - 50 * 36e5); s.G.refreshSummaries(); s.G.refreshSummaries(); ok('one warning if there is no backup for 48 hours', s.mails.filter(m => /no good backup/.test(m[2])).length === 1);
    s.G.refreshNow(); const sh = s.rows('Shelf ' + S(s, 'shelves', t.shelfId).name), i = sh[0].indexOf('TOTAL'); const x = Core.build(s.state()); ok('shelf tabs agree with the app', sum(sh.slice(1).map(r => r[i])) === Core.census(x, Core.dn(new Date()), k => k.shelfId === t.shelfId).onRecord);
    const many = []; for (let k = 0; k < 400; k++) many.push(rm({ freezer: 1 })); s.cnt.w = 0; const r = send(many); ok('400 records in one package: few writes', r.saved.length === 1 && s.cnt.w < 15, s.cnt); ok('the grid grows when it is full', s.rows('Removal').length > 400);
  }
  }
  // ---------- trial: phones, bad signal, crashes, counts, against a hand-kept list ----------
  const runs = PART === '0' ? 0 : N; let asked = {}, events = 0;
  for (let R = process.env.ONLY ? +process.env.ONLY : Math.max(0, PART - 1); R < (process.env.ONLY ? +process.env.ONLY + 1 : runs); R += KIDS) {
    let z = R * 7919 + 1; const rnd = () => { z = (z * 1103515245 + 12345) % 2147483648; return z / 2147483648; }, int = n => Math.floor(rnd() * n), one = a => a[int(a.length)];
    const s = fresh(), ph = ['Asha', 'Babu', 'Chitra'].map((n, i) => phone(s, n, { skew: [0, -4e6, 9e5][i] })); for (const p of ph) await p.sync();
    const trays = pick(s).slice(0, 4).map(t => t.id), x0 = Core.build(s.state()), d = Core.dn(new Date()), truth = {};
    trays.forEach(id => { const t = x0.trays[id], y = {}; (x0.byTray[id] || []).forEach(c => { if (c.left > 0) { const k = d - c.born >= c.sp.adultDay ? 'sort' : Core.stageAt(c.sp, d - c.born); y[k] = (y[k] || 0) + c.left; } }); truth[id] = { m: t.adultMales, f: t.adultFemales, y }; });
    let clock = Date.now() - 3e6; const stamp = p => { const o = p.state.outbox; o.forEach(q => { if (!q._t) { clock += 1000; q._t = clock; q.at = clock + p.skew; } }); };
    const settle = async p => { // the keeper answers truthfully
      for (let k = 0; k < 30 && p.state.held.length; k++) { const h = p.state.held[0]; asked[h.code] = (asked[h.code] || 0) + 1; if (h.code === 'twin') p.answer(0, 'mine'); else if (h.code === 'counted') { const at = h.op._t; p.answer(0, at < h.info.at + 1 ? 'include' : 'mine'); } else if (h.code === 'recount' || (h.code === 'clash' && h.op.see)) { const id = h.op.see.trayId; p.answer(0, 'drop'); redo.add(id); } else p.answer(0, p.run('heldCard(state.held[0])').a.some(q => q[0] === 'force') ? 'force' : (asked['?' + h.code + ' ' + h.why] = 1, 'retry')); await p.sync(); }
    }, redo = new Set();
    const count = (p, id) => { const w = truth[id]; p.openCount(id); const v = { am: w.m, af: w.f, g: 0, lac: 0 }; p.run('cx()').sp[p.rec('trays', id).speciesId].stages.slice(0, -1).forEach((q, i) => { v['y' + i] = w.y[q.name] || 0; }); Object.assign(p.inp, v); p.save(); p.toasts.length = 0; };
    for (let step = 0; step < 40; step++) {
      const p = one(ph), id = one(trays), w = truth[id], t = p.rec('trays', id); p.net.on = rnd() < .5; if (rnd() < .08) p.net.dropReply = true; if (rnd() < .06) { const tab = one(['Log', 'Trays', 'Removal', 'Birth', 'Events']); let hit = 0; s.crash = n => n === tab && ++hit === 1; }
      const n0 = p.state.outbox.length, done = () => p.state.outbox.length > n0, act = int(6); events++;
      if (act === 0 && Math.min(w.f, t.adultFemales) > 0) { p.remove(id, 'Adult', 'Feeding', { am: 0, af: 1 }); if (done()) w.f--; }
      else if (act === 1) { const k = one(p.buckets(id).filter(b => !b.adult && b.key !== 'sort' && (w.y[b.key] || 0) > 0)); if (k) { const n = 1 + int(Math.min(k.n, w.y[k.key])); p.remove(id, k.key, 'Frozen', { n }); if (done()) w.y[k.key] -= n; } }
      else if (act === 2) { const n = 1 + int(11); p.litter(id, n); if (!done() && p.title().includes('same litter')) p.el('#tw-new').onclick(); if (done()) w.y.Pinky = (w.y.Pinky || 0) + n; }
      else if (act === 3) { const to = one(trays.filter(q => q !== id)); if (Math.min(w.m, t.adultMales) > 0) { p.move(id, to, 'Adult', { am: 1, af: 0 }); if (done()) { w.m--; truth[to].m++; } } }
      else if (act === 4) { const to = one(trays.filter(q => q !== id)), k = one(p.buckets(id).filter(b => !b.adult && b.key !== 'sort' && (w.y[b.key] || 0) > 0)); if (k) { const n = 1 + int(Math.min(k.n, w.y[k.key])); p.move(id, to, k.key, { n }); if (done()) { w.y[k.key] -= n; truth[to].y[k.key] = (truth[to].y[k.key] || 0) + n; } } }
      else count(p, id);
      stamp(p); if (rnd() < .1 && done() && act !== 5) { p.undo(); stamp(p); if (act === 0) w.f++; else { p._u = 1; } if (act !== 0) { count(p, id); stamp(p); trays.forEach(q => { if (q !== id) redo.add(q); }); redo.add(id); } }
      await p.sync(); s.crash = null; await settle(p); stamp(p);
    }
    for (let k = 0; k < 6; k++) for (const p of ph) { p.net.on = true; p.net.dropReply = false; await p.sync(); await settle(p); }
    if (redo.size) { for (const id of redo) { await ph[0].sync(); count(ph[0], id); stamp(ph[0]); await ph[0].sync(); await settle(ph[0]); } for (const p of ph) await p.sync(); }
    if (process.env.ONLY) s.rows('Log').filter(r => r[11] !== 'baseline').forEach(r => console.log(r.slice(1, 7).join(' | '), r[9], r[10]));
    const x = Core.build(s.state()), wrong = trays.filter(id => { const c = Core.trayCensus(x, x.trays[id], d), w = truth[id]; return c.males !== w.m || c.females !== w.f || Object.keys({ ...c.stages, ...w.y }).some(k => k !== 'sort' && (c.stages[k] || 0) !== (w.y[k] || 0)); });
    ok(`trial ${R}: the Sheet equals the hand-kept list`, !wrong.length, wrong.map(id => [truth[id], Core.trayCensus(x, x.trays[id], d)])); ok(`trial ${R}: all phones agree`, ph.every(p => totals(p.state) === totals(s.state()) && !p.state.outbox.length && !p.state.held.length), ph.map(p => [totals(p.state), p.state.outbox.length, p.state.held.length]));
    ok(`trial ${R}: the log explains the Sheet`, s.G.checkLog(true).length === 0); ok(`trial ${R}: the day balances`, Core.ledger(x, d, d).balanced, Core.ledger(x, d, d).gap); ok(`trial ${R}: no litter gives more than it had`, !x.cohorts.some(c => c.over > 0 && !x0.cohortById[c.id]?.over));
  }
  console.log(`${good} passed, ${bad} failed. ${events} random actions; questions asked: ${JSON.stringify(asked)}`); process.exit(bad ? 1 : 0);
})();
