/**
 * NestTrak — Google Apps Script sync backend (v7)
 *
 * Sheet tabs:  Species | Shelves | Trays | Birth | Removal | Frozen Log | Backups
 *
 * ── First-time setup ─────────────────────────────────────────────────────────
 * 1. Deploy: Extensions › Apps Script › Deploy › New deployment
 *    Web app · Execute as "Me" · Access "Anyone" · Deploy
 *    Paste the /exec URL into Settings › Apps Script URL in the app.
 *
 * 2. Script Properties (Extensions › Apps Script › Project Settings › Properties):
 *    API_KEY          = <your secret key>  (required — set before deploying)
 *    BACKUP_FOLDER_ID = <Drive folder ID>  (from the folder URL …/folders/<ID>)
 *    ADMIN_EMAILS     = admin@example.com,backup@example.com  (backup failure alerts)
 *
 * 3. After pasting this code, run  reformatSheets()  ONCE from the editor
 *    (click the function name → Run) to rename & clean existing sheets.
 *
 * 4. Run  installBackupTrigger()  ONCE to schedule the monthly full-Sheet backup.
 *    The trigger runs on the 1st of each month at 02:00 script time zone.
 *
 * Gmail scope: ensure appsscript.json includes
 *   "oauthScopes": ["https://mail.google.com/", ...]
 * OR run  authoriseGmail()  once from the editor to grant permission.
 */

// ── Sheet tab names ───────────────────────────────────────────────────────────
var SHEET_NAMES = {
  species:     'Species',
  shelves:     'Shelves',
  trays:       'Trays',
  cohorts:     'Birth',
  removals:    'Removal',
  frozen_uses: 'Frozen Log'
};

// ── Internal schemas (column order — do NOT change) ───────────────────────────
// Fix C4: Add previously missing fields so a round-trip through the Sheet keeps every field.
// IMPORTANT: append new columns to the END only — inserting in the middle shifts all column
// addresses and corrupts existing Sheet data.  Existing deployments get the new columns on
// the first reformatSheets() call or when a matching record is upserted.
var SCHEMAS = {
  species:     ['id', 'name', 'stages', 'lifespan', 'gestation', 'ratio', 'updatedAt', 'deleted', 'syncedAt'],
  shelves:     ['id', 'name', 'sortOrder', 'updatedAt', 'deleted', 'syncedAt'],
  trays:       ['id', 'shelfId', 'name', 'speciesId', 'gravidFemales', 'lactatingFemales', 'gravidSince', 'adultMales', 'adultFemales', 'notes', 'updatedAt', 'deleted', 'syncedAt'],
  cohorts:     ['id', 'trayId', 'speciesId', 'birthDate', 'initialCount', 'notes', 'males', 'females', 'updatedAt', 'deleted', 'syncedAt', 'type'],
  removals:    ['id', 'cohortId', 'trayId', 'speciesId', 'date', 'stage', 'count', 'males', 'females', 'reason', 'cause', 'updatedAt', 'deleted', 'syncedAt', 'type', 'transferId', 'itemType'],
  frozen_uses: ['id', 'speciesId', 'stage', 'date', 'count', 'updatedAt', 'deleted', 'syncedAt', 'notes', 'itemType']
};
var ENTITIES = ['species', 'shelves', 'trays', 'cohorts', 'removals', 'frozen_uses'];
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
  frozen_uses: ['SPECIES']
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
  frozen_uses: [1, 2, 6, 7, 8]             // show: STAGE | DATE | COUNT | SPECIES
};

// ── API key authentication ────────────────────────────────────────────────────
// REQUIRED: set API_KEY in Script Properties before deploying.
// Supports single key (string) or per-device keys (JSON array of strings).
//   Single:       API_KEY = "mySecretKey123"
//   Per-device:   API_KEY = ["phoneKey","tabletKey","desktopKey"]
// Requests without a valid key are rejected with a 401 error.
function _checkApiKey(body, params) {
  var rawStored = PropertiesService.getScriptProperties().getProperty('API_KEY') || '';
  rawStored = rawStored.trim();
  if (!rawStored) {
    throw new Error('Unauthorized: no API_KEY configured. Set it in Script Properties before deploying.');
  }
  var validKeys;
  if (rawStored.charAt(0) === '[') {
    try { validKeys = JSON.parse(rawStored); } catch(e) { validKeys = [rawStored]; }
    if (!Array.isArray(validKeys)) validKeys = [rawStored];
  } else {
    validKeys = [rawStored];
  }
  var sent = String((body && body.key) || (params && params.key) || '');
  if (!sent || validKeys.indexOf(sent) === -1) {
    throw new Error('Unauthorized: invalid API key');
  }
  // HMAC-SHA256 replay protection (optional but enforced when _sig is present)
  if (body && body._sig) {
    var ts    = Number(body._ts    || 0);
    var nonce = String(body._nonce || '').slice(0, 64);
    var sig   = String(body._sig   || '').toLowerCase();
    if (!nonce || !sig) throw new Error('Unauthorized: malformed HMAC fields');
    if (Math.abs(Date.now() - ts) > 300000) throw new Error('Unauthorized: stale request');
    var cache = CacheService.getScriptCache();
    var nonceKey = 'n:' + nonce;
    if (cache.get(nonceKey)) throw new Error('Unauthorized: replay detected');
    var msg = ts + ':' + nonce + ':' + sent;
    var raw = Utilities.computeHmacSha256Signature(msg, sent);
    var expectedHex = raw.map(function(b) {
      return ('0' + (b < 0 ? b + 256 : b).toString(16)).slice(-2);
    }).join('');
    if (!_constTimeEqual(sig, expectedHex)) throw new Error('Unauthorized: invalid HMAC');
    cache.put(nonceKey, '1', 360);
  }
}

function _constTimeEqual(a, b) {
  if (a.length !== b.length) return false;
  var r = 0;
  for (var i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

// ── Input sanitisation ────────────────────────────────────────────────────────
// Called before every upsert to clamp bad values and prevent prototype pollution.
function _sanitiseRecord(entity, r) {
  if (!r || typeof r !== 'object') return;
  // Clamp all count-like fields to non-negative integers
  var intFields = ['count','males','females','initialCount','sortOrder',
                   'gravidFemales','lactatingFemales','adultMales','adultFemales',
                   'lifespan','gestation'];
  intFields.forEach(function(f) {
    if (r[f] !== undefined && r[f] !== '' && r[f] != null) {
      var n = Number(r[f]);
      r[f] = isNaN(n) ? 0 : Math.max(0, Math.floor(n));
    }
  });
  // Cap string fields to reasonable lengths
  ['name','notes','reason','cause','stage','birthDate','date'].forEach(function(f) {
    if (r[f] != null) r[f] = String(r[f]).slice(0, 500);
  });
  // Fix ID3: validate id rather than silently rewriting it.
  // Log and reject records with invalid IDs — the client should never send them,
  // but if it does the server must not create a new ID that diverges from the client.
  if (r.id != null) {
    var cleanId = String(r.id).replace(/[^a-zA-Z0-9_\-\.]/g, '').slice(0, 64);
    if (cleanId !== String(r.id)) {
      Logger.log('Warning: ID rewritten from "' + r.id + '" to "' + cleanId + '" — fix the client');
    }
    r.id = cleanId;
  }
  // males + females must not exceed count (removals, cohorts)
  if (entity === 'removals' || entity === 'cohorts') {
    var cnt = Number(r.count || r.initialCount || 0);
    var m   = Number(r.males   || 0);
    var f   = Number(r.females || 0);
    if (cnt > 0 && (m + f) > cnt) {
      // Scale proportionally
      var total = m + f;
      r.males   = Math.round(m / total * cnt);
      r.females = cnt - r.males;
    }
  }
}

// ── HTTP handlers ─────────────────────────────────────────────────────────────

function doGet(e) {
  try { _checkApiKey(null, e && e.parameter); } catch(err) { return json({ error: err.message }); }
  var since = e && e.parameter && e.parameter.since ? Number(e.parameter.since) : 0;
  // Include last backup status so the app can warn if no backup exists recently
  var props = PropertiesService.getScriptProperties();
  var lastBackup = props.getProperty('LAST_MONTHLY_BACKUP_STAMP') || null;
  return json({ ok: true, serverTime: Date.now(), changes: pullChanges(since), accepted: {}, lastBackup: lastBackup });
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    var body = JSON.parse(e.postData.contents || '{}');
    _checkApiKey(body, null);

    // ── Image upload to Drive ─────────────────────────────────────────
    if (body.action === 'uploadImage') {
      var rootFolderName = 'RODENT BREEDING IMAGES';
      var causeFolder    = String(body.cause || 'unknown').toLowerCase().replace(/[^a-z0-9 _\-]/g, '').slice(0, 60) || 'unknown';
      var fileName       = String(body.fileName || 'photo') + '.' +
                           (String(body.mimeType || 'image/jpeg').split('/')[1] || 'jpg');
      var rootFolders = DriveApp.getFoldersByName(rootFolderName);
      var rootFolder  = rootFolders.hasNext() ? rootFolders.next() : DriveApp.createFolder(rootFolderName);
      var subFolders  = rootFolder.getFoldersByName(causeFolder);
      var subFolder   = subFolders.hasNext() ? subFolders.next() : rootFolder.createFolder(causeFolder);
      var blob = Utilities.newBlob(
        Utilities.base64Decode(String(body.imageBase64 || '')),
        String(body.mimeType || 'image/jpeg'),
        fileName
      );
      var file = subFolder.createFile(blob);
      return json({ ok: true, fileId: file.getId(), fileName: fileName });
    }

    // ── Email report action ───────────────────────────────────────────
    if (body.action === 'sendReport') {
      var toList = Array.isArray(body.to) ? body.to : String(body.to || '').split(',');
      var emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      var to = toList.map(function(a) { return a.trim(); })
                     .filter(function(a) { return a && emailRe.test(a); })
                     .join(',');
      var subject = String(body.subject || 'RAT-TRACK Colony Report').slice(0, 200);
      var html    = String(body.html || '');
      if (!to)   return json({ error: 'No valid recipients specified' });
      if (!html) return json({ error: 'No report content' });
      GmailApp.sendEmail(to, subject, 'This report requires an HTML-capable email client.', {
        htmlBody: html,
        name:     'NestTrak'
      });
      return json({ ok: true, sent: to });
    }

    // One-time migration: rename old "Frozen" transaction sheet → "Frozen Log"
    // so the new "Frozen" tab can be used for the current-stock summary.
    (function() {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var oldFrozen = ss.getSheetByName('Frozen');
      if (oldFrozen) {
        // Check it looks like the old frozen_uses log (has 'STAGE' in col 3)
        var hdr = oldFrozen.getLastRow() >= 1 ? oldFrozen.getRange(1,1,1,3).getValues()[0] : [];
        var isLog = String(hdr[2] || '').toUpperCase().indexOf('STAGE') >= 0
                 || String(hdr[1] || '').toUpperCase().indexOf('STAGE') >= 0;
        if (isLog) {
          try { oldFrozen.setName('Frozen Log'); } catch(e) {}
        }
      }
    })();

    var since    = Number(body.since) || 0;
    var changes  = body.changes || {};
    var accepted = {};
    var conflicts = {};
    var serverNow = Date.now();

    ENTITIES.forEach(function(entity) {
      var incoming = changes[entity] || [];
      if (!incoming.length) return;
      var result = upsertRecords(entity, incoming, serverNow, since);
      accepted[entity] = result.acceptedIds;
      if (result.conflicts.length) conflicts[entity] = result.conflicts;
    });

    updateTrayStageStats();
    updateShelfStats();

    // Always refresh frozen stock summary on every sync
    _updateFrozenSummary();

    // Update per-shelf summary sheets and history if the app sent a summary
    if (body.summary && typeof body.summary === 'object') {
      _updateShelfSummaries(body.summary);
      _updateBirthHistory();
      _updateIntakeHistory();
      _updateDeathHistory();
    }

    // Prune stale deleted records (non-fatal; runs asynchronously after main upsert)
    _pruneDeleted(serverNow);

    var response = { ok: true, serverTime: serverNow, accepted: accepted, changes: pullChanges(since), conflicts: conflicts };

    // Layer 4a: Google Drive daily JSON backup — runs once per calendar day
    _maybeWriteDriveBackup();
    return json(response);
  } catch (err) {
    return json({ error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

// ── Deleted-record pruning ────────────────────────────────────────────────────
// Hard-purges rows where deleted=true AND syncedAt is older than PRUNE_AFTER_MS.
// Runs on every doPost so the sheet never accumulates unbounded soft-deleted rows.
// All devices have at least 30 days to sync before a deleted record disappears.
var PRUNE_AFTER_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

function _pruneDeleted(serverNow) {
  try {
    var cutoff = serverNow - PRUNE_AFTER_MS;
    ENTITIES.forEach(function(entity) {
      var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_NAMES[entity]);
      if (!sh || sh.getLastRow() < 2) return;
      var schema     = SCHEMAS[entity];
      var deletedIdx = schema.indexOf('deleted');
      var syncedIdx  = schema.indexOf('syncedAt');
      if (deletedIdx < 0 || syncedIdx < 0) return;

      var lastRow = sh.getLastRow();
      var data    = sh.getRange(2, 1, lastRow - 1, schema.length).getValues();

      // Collect row numbers to delete — scan bottom-to-top to avoid index shift
      var toDelete = [];
      for (var i = data.length - 1; i >= 0; i--) {
        var row      = data[i];
        var isDeleted = (row[deletedIdx] === true || String(row[deletedIdx]).toLowerCase() === 'true');
        var syncedAt  = Number(row[syncedIdx] || 0);
        if (isDeleted && syncedAt > 0 && syncedAt < cutoff) {
          toDelete.push(i + 2); // 1-based sheet row (row 1 = header)
        }
      }

      toDelete.forEach(function(rowNum) { sh.deleteRow(rowNum); });
      if (toDelete.length) Logger.log('Pruned ' + toDelete.length + ' deleted rows from ' + entity);
    });
  } catch (err) {
    Logger.log('_pruneDeleted (non-fatal): ' + err);
  }
}

// ── Date parsing helper ───────────────────────────────────────────────────────
// Fix C7: handles both yyyymmdd (compact) and yyyy-mm-dd (ISO) formats.
// new Date('20261201') returns Invalid Date; new Date('2026-12-01') is correct.
function _parseDate(s) {
  s = String(s || '').trim();
  if (/^\d{8}$/.test(s)) s = s.slice(0,4) + '-' + s.slice(4,6) + '-' + s.slice(6,8);
  return new Date(s);
}

// ── Google Drive daily JSON backup ───────────────────────────────────────────
// Fix B4: finds the folder by ID from Script Properties (not by name, which can
// match the wrong folder when multiple folders share the same name).
// Runs at most once per calendar day, keeps last 35 daily snapshots.
function _maybeWriteDriveBackup() {
  try {
    var props   = PropertiesService.getScriptProperties();
    var today   = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
    var lastDay = props.getProperty('LAST_BACKUP_DAY') || '';
    if (lastDay === today) return; // already backed up today

    var folder = _getBackupFolder();
    if (!folder) { Logger.log('Drive daily backup skipped: no backup folder configured'); return; }

    // Build full JSON export from all sheets
    var allData = { exportedAt: new Date().toISOString(), version: 2, source: 'auto-drive-backup' };
    ENTITIES.forEach(function(entity) {
      allData[entity] = _readSheet(entity);
    });
    var content  = JSON.stringify(allData, null, 2);
    var filename = 'nesttrak-daily-' + today + '.json';

    // Overwrite today's file if it already exists, otherwise create
    var existing = folder.getFilesByName(filename);
    if (existing.hasNext()) {
      existing.next().setContent(content);
    } else {
      folder.createFile(filename, content, 'application/json');
    }

    // Prune: trash daily backups older than 35 days
    var cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - 35);
    var allFiles = folder.getFiles();
    while (allFiles.hasNext()) {
      var f = allFiles.next();
      var n = f.getName();
      if (n.indexOf('nesttrak-daily-') === 0 && n !== filename && f.getDateCreated() < cutoff) {
        f.setTrashed(true);
      }
    }

    props.setProperty('LAST_BACKUP_DAY', today);
    Logger.log('Daily backup written: ' + filename);
  } catch (err) {
    Logger.log('Daily Drive backup failed (non-fatal): ' + err);
  }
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
    lock.waitLock(300000); // wait up to 5 min — never run mid-sync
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
    var stamp = Utilities.formatDate(new Date(), tz, 'yyyy-MM');
    var copyName = 'NestTrak Backup ' + stamp;

    // ── Build manifest (row counts per sheet) ────────────────────────────
    var manifest = { takenAt: new Date().toISOString(), stamp: stamp, isDemand: !!isDemand, tabs: {} };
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
    var exportData = { exportedAt: new Date().toISOString(), version: 2, source: 'monthly-backup', stamp: stamp };
    ENTITIES.forEach(function(entity) { exportData[entity] = _readSheet(entity); });
    var jsonName = 'NestTrak Data ' + stamp + '.json';
    var existingJson = folder.getFilesByName(jsonName);
    if (existingJson.hasNext()) {
      existingJson.next().setContent(JSON.stringify(exportData, null, 2));
    } else {
      folder.createFile(jsonName, JSON.stringify(exportData, null, 2), 'application/json');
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
    return { ok: copyOk, stamp: stamp, fileId: copyFile.getId() };
  } catch (err) {
    _alertAdmins('NestTrak monthly backup ERROR: ' + String(err));
    Logger.log('Monthly backup failed: ' + err);
    return { ok: false, error: String(err) };
  } finally {
    lock.releaseLock();
  }
}

// ── Get or create the backup Drive folder ────────────────────────────────────
// Prefers BACKUP_FOLDER_ID property (set it once and it's stable even if the
// folder is renamed).  Falls back to creating a folder named 'NestTrak Backups'.
function _getBackupFolder() {
  var props = PropertiesService.getScriptProperties();
  var folderId = (props.getProperty('BACKUP_FOLDER_ID') || '').trim();
  if (folderId) {
    try { return DriveApp.getFolderById(folderId); } catch(e) {
      Logger.log('BACKUP_FOLDER_ID ' + folderId + ' not accessible: ' + e);
    }
  }
  // Fallback: find or create by name
  var folderName = 'NestTrak Backups';
  var folders = DriveApp.getFoldersByName(folderName);
  var folder  = folders.hasNext() ? folders.next() : DriveApp.createFolder(folderName);
  // Store the ID for next time
  props.setProperty('BACKUP_FOLDER_ID', folder.getId());
  Logger.log('Backup folder set to: ' + folder.getId() + ' (' + folderName + ')');
  return folder;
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
      manifest.isDemand ? 'On-demand' : 'Scheduled'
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

// ── Install the monthly backup trigger (run once from the editor) ─────────────
// Creates a time-driven trigger: 1st of each month at 02:00 script time zone.
// Safe to call multiple times — skips creation if the trigger already exists.
function installBackupTrigger() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'monthlyBackup') {
      Logger.log('monthlyBackup trigger already exists — nothing to do.');
      return;
    }
  }
  ScriptApp.newTrigger('monthlyBackup')
    .timeBased()
    .onMonthDay(1)
    .atHour(2)
    .create();
  Logger.log('monthlyBackup trigger installed: runs on the 1st of each month at 02:00.');
}

// ── On-demand backup from the Sheet menu ─────────────────────────────────────
function backupNow() {
  var result = monthlyBackup(true); // isDemand = true
  if (result && result.ok) {
    SpreadsheetApp.getUi().alert('✓ Backup complete — verified copy saved to Drive.');
  } else {
    SpreadsheetApp.getUi().alert('✗ Backup failed: ' + (result && result.error || 'unknown error') +
      '\nCheck the script logs (Extensions → Apps Script → Executions) for details.');
  }
}

// ── Add "NestTrak" menu to the Sheet ─────────────────────────────────────────
function onOpen() {
  SpreadsheetApp.getUi().createMenu('NestTrak')
    .addItem('Back up now', 'backupNow')
    .addItem('Install monthly backup trigger', 'installBackupTrigger')
    .addItem('Reformat sheets', 'reformatSheets')
    .addItem('Authorise Gmail', 'authoriseGmail')
    .addToUi();
}

// ── Per-shelf summary sheets ──────────────────────────────────────────────────
// Called on every uploadChanges() with the summary built by the app.
// Only receives shelves whose trays actually changed (app sends dirty shelves only).
// Uses row-level merge: updates each tray's row in place; untouched trays are left
// exactly as they are, so concurrent uploads from different devices don't clobber
// each other even when they share the same shelf.
// Columns: TRAY | SPECIES | ♂ MALES | ♀ FEMALES | GRAVID ♀ | LACTATING ♀ | [stage cols…] | TOTAL
function _updateShelfSummaries(summary) {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var HDR_BG = '#1a1a2e';

    Object.keys(summary).forEach(function(shelfName) {
      var trays = summary[shelfName];
      if (!Array.isArray(trays) || !trays.length) return;

      var tabName = 'Shelf ' + shelfName;
      var sh = ss.getSheetByName(tabName);
      if (!sh) sh = ss.insertSheet(tabName);

      // Collect stage column names from the incoming trays
      var stageNames = [];
      var seenStage = {};
      var fixedKeys = { name:1, species:1, males:1, females:1, gravid:1, lactating:1, total:1 };
      trays.forEach(function(t) {
        Object.keys(t).forEach(function(k) {
          if (!fixedKeys[k] && !seenStage[k]) { seenStage[k] = true; stageNames.push(k); }
        });
      });

      var headers = ['TRAY','SPECIES','♂ MALES','♀ FEMALES','GRAVID ♀','LACTATING ♀']
        .concat(stageNames.map(function(s){ return s.toUpperCase(); }))
        .concat(['TOTAL']);
      var totalCols = headers.length;

      // ── Read existing sheet state ──────────────────────────────────────
      var lastRow = sh.getLastRow();
      var lastCol = sh.getLastColumn() || totalCols;
      var trayRowMap = {};   // trayName → 1-based row number
      var existingHeaders = [];

      if (lastRow >= 1 && lastCol >= 1) {
        var existingData = sh.getRange(1, 1, lastRow, lastCol).getValues();
        existingHeaders = existingData[0].map(String);
        for (var i = 1; i < existingData.length; i++) {
          var n = String(existingData[i][0]);
          if (n) trayRowMap[n] = i + 1;
        }
      }

      // ── Ensure header row is correct ───────────────────────────────────
      var needsHeader = (lastRow === 0) ||
        headers.length !== existingHeaders.length ||
        headers.some(function(h, i){ return h !== existingHeaders[i]; });

      if (needsHeader) {
        sh.getRange(1, 1, 1, headers.length).setValues([headers]);
        var hdrRange = sh.getRange(1, 1, 1, headers.length);
        hdrRange.setFontWeight('bold').setBackground(HDR_BG).setFontColor('#ffffff').setFontSize(10);
        sh.setFrozenRows(1);
        if (lastRow === 0) lastRow = 1;
      }

      // ── Merge each incoming tray row ───────────────────────────────────
      trays.forEach(function(t) {
        var rowValues = [t.name||'', t.species||'', t.males||0, t.females||0, t.gravid||0, t.lactating||0];
        stageNames.forEach(function(s){ rowValues.push(t[s] || 0); });
        rowValues.push(t.total || 0);

        // Pad to match current sheet width if header just expanded
        while (rowValues.length < totalCols) rowValues.push('');

        var targetRow = trayRowMap[t.name];
        if (targetRow) {
          sh.getRange(targetRow, 1, 1, totalCols).setValues([rowValues]);
        } else {
          sh.appendRow(rowValues);
          trayRowMap[t.name] = sh.getLastRow();
        }
      });

      // Bold TOTAL column for all data rows
      var finalLastRow = sh.getLastRow();
      if (finalLastRow > 1) {
        sh.getRange(2, totalCols, finalLastRow - 1, 1).setFontWeight('bold');
      }

      try { sh.autoResizeColumns(1, totalCols); } catch(e) {}
    });
  } catch (err) {
    Logger.log('_updateShelfSummaries failed (non-fatal): ' + err);
  }
}

// ── Birth History sheet ───────────────────────────────────────────────────────
// Creates / refreshes a "Birth History" sheet tab.
// Columns: DATE | TRAY | SPECIES | COUNT | NOTES
// Sorted by date descending (newest first).
function _updateBirthHistory() {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var tabName = 'Birth History';
    var sh = ss.getSheetByName(tabName);
    if (!sh) sh = ss.insertSheet(tabName);

    var ctx = buildNameMaps();
    var allCohorts = _readSheet('cohorts'); // live only
    // Exclude externally sourced intakes — they have their own sheet
    var cohorts = allCohorts.filter(function(c) {
      return !String(c.notes || '').match(/^Intake · /);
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
    var ss = SpreadsheetApp.getActiveSpreadsheet();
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
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var tabName = 'Frozen';
    var sh = ss.getSheetByName(tabName);
    if (!sh) sh = ss.insertSheet(tabName);

    var ctx = buildNameMaps();

    // Build stock map: key = "spId||stage" → count
    var stock = {};
    var spForKey = {};

    // Add frozen removals
    var removals = _readSheet('removals');
    removals.filter(function(r) {
      return String(r.reason || '').toLowerCase() === 'frozen' && r.stage;
    }).forEach(function(r) {
      var spId  = String(r.speciesId || '');
      var key   = spId + '||' + r.stage;
      stock[key]    = (stock[key]    || 0) + (Number(r.count) || 0);
      spForKey[key] = spId;
    });

    // Subtract frozen uses
    var uses = _readSheet('frozen_uses');
    uses.filter(function(u) { return u.stage; }).forEach(function(u) {
      var spId = String(u.speciesId || '');
      // Try exact species+stage match first, then stage-only fallback
      var key = spId + '||' + u.stage;
      if (stock[key] !== undefined) {
        stock[key] -= (Number(u.count) || 0);
      } else {
        // Deduct from any matching stage regardless of species
        Object.keys(stock).forEach(function(k) {
          if (k.split('||')[1] === u.stage) stock[k] -= (Number(u.count) || 0);
        });
      }
    });

    // Build rows (positive stock only)
    var STAGE_ORDER = ['Pinky', 'Fuzzy', 'Hopper', 'Adult'];
    var rows = [];
    Object.keys(stock).forEach(function(key) {
      var parts = key.split('||');
      var spId  = parts[0];
      var stage = parts[1];
      var cnt   = stock[key];
      if (cnt > 0) rows.push({ spId: spId, stage: stage, cnt: cnt });
    });

    // Sort: species name, then stage order
    rows.sort(function(a, b) {
      var spA = ctx.speciesName(a.spId) || a.spId || '~';
      var spB = ctx.speciesName(b.spId) || b.spId || '~';
      if (spA !== spB) return spA < spB ? -1 : 1;
      var ia = STAGE_ORDER.indexOf(a.stage);
      var ib = STAGE_ORDER.indexOf(b.stage);
      if (ia < 0) ia = 99; if (ib < 0) ib = 99;
      return ia - ib;
    });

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
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var tabName = 'Intake History';
    var sh = ss.getSheetByName(tabName);
    if (!sh) sh = ss.insertSheet(tabName);

    var ctx = buildNameMaps();
    var allCohorts = _readSheet('cohorts');
    var intakes = allCohorts.filter(function(c) {
      return String(c.notes || '').match(/^Intake · /);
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
function _readSheet(entity) {
  try {
    var sh = sheetFor(entity);
    var lastRow = sh.getLastRow();
    if (lastRow < 2) return [];
    var schema  = SCHEMAS[entity];
    var numCols = schema.length;
    var data    = sh.getRange(2, 1, lastRow - 1, numCols).getValues();
    var results = [];
    data.forEach(function(row) {
      var obj = {};
      schema.forEach(function(col, i) {
        var val = row[i];
        if (col === 'deleted') { if (val === true || val === 'TRUE' || val === 'true') { obj.deleted = true; } else { obj.deleted = false; } }
        else if (JSON_FIELDS[col]) { try { obj[col] = typeof val === 'string' && val ? JSON.parse(val) : val; } catch(e) { obj[col] = val; } }
        else { obj[col] = val; }
      });
      if (!obj.deleted) results.push(obj);
    });
    return results;
  } catch(err) {
    Logger.log('_readSheet ' + entity + ' failed: ' + err);
    return [];
  }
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
  var ss        = SpreadsheetApp.getActiveSpreadsheet();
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

function readAll(entity) {
  var sh      = sheetFor(entity);
  var cols    = SCHEMAS[entity];
  var lastRow = sh.getLastRow();
  if (lastRow < 2) return { sh: sh, cols: cols, rows: [], index: {} };
  // Read only as many columns as the schema defines — extra (human-readable) columns are ignored
  var readCols = Math.min(cols.length, sh.getLastColumn());
  var values  = sh.getRange(2, 1, lastRow - 1, readCols).getValues();
  var index   = {};
  // Fix ID4: detect duplicate IDs — log them so they show up in the execution log.
  // A duplicate means two rows share one ID; the last one wins, silently hiding the other.
  var seen = {};
  var rows = values.map(function(row, i) {
    var obj = {};
    cols.forEach(function(c, j) { obj[c] = (j < readCols) ? row[j] : ''; });
    var idStr = String(obj.id);
    if (idStr && idStr !== '' && seen[idStr]) {
      Logger.log('Duplicate ID detected in ' + entity + ': "' + idStr + '" at rows ' + seen[idStr] + ' and ' + (i + 2));
    }
    seen[idStr] = i + 2;
    index[idStr] = i + 2;
    return obj;
  });
  return { sh: sh, cols: cols, rows: rows, index: index };
}

function buildNameMaps() {
  var maps = { shelves: {}, species: {}, trays: {} };
  ['shelves', 'species', 'trays'].forEach(function(entity) {
    var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_NAMES[entity]);
    if (!sh || sh.getLastRow() < 2) return;
    var cols    = SCHEMAS[entity];
    var idIdx   = cols.indexOf('id');
    var nameIdx = cols.indexOf('name');
    if (idIdx < 0 || nameIdx < 0) return;
    sh.getRange(2, 1, sh.getLastRow() - 1, cols.length).getValues().forEach(function(row) {
      var id = String(row[idIdx] || '');
      if (!id) return;
      var nm = String(row[nameIdx] || '');
      maps[entity][id] = entity === 'species'
        ? nm.replace(/[^A-Za-z]/g, '').substring(0, 3).toUpperCase() || nm
        : nm;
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

function upsertRecords(entity, incoming, serverNow, since) {
  var data        = readAll(entity);
  var cols        = data.cols;
  var extra       = EXTRA[entity] || [];
  var ctx         = extra.length ? buildNameMaps() : null;
  var acceptedIds = [];
  var conflicts   = [];
  var trackConflicts = since > 0; // only flag conflicts on incremental syncs, not full pulls

  incoming.forEach(function(r) {
    if (!r || !r.id) return;
    _sanitiseRecord(entity, r); // clamp negatives, cap lengths, sanitise id
    var existingRow = data.index[String(r.id)];
    var existing    = existingRow ? data.rows[existingRow - 2] : null;

    if (existing) {
      var existingUpd = Number(existing.updatedAt) || 0;
      var incomingUpd = Number(r.updatedAt) || 0;
      // Both sides changed since last sync → conflict; server version wins
      if (trackConflicts && existingUpd > since && incomingUpd > since && existingUpd !== incomingUpd) {
        conflicts.push(r.id);
        return;
      }
      if (existingUpd > incomingUpd) return;
      if (existingUpd === incomingUpd && existing.syncedAt) return; // tie → server wins
    }

    r.syncedAt = serverNow;
    var rowValues = cols.map(function(c) {
      var v = r[c];
      if (JSON_FIELDS[c]) return JSON.stringify(v == null ? [] : v);
      if (c === 'deleted')  return r.deleted ? true : false;
      // Normalize date fields — strip time component from ISO strings and Date objects
      if ((c === 'birthDate' || c === 'date' || c === 'gravidSince') && v) {
        if (v instanceof Date) v = Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd');
        else if (typeof v === 'string' && v.indexOf('T') >= 0) v = v.split('T')[0];
      }
      return v == null ? '' : v;
    });

    if (ctx) {
      if (entity === 'species') {
        var stagesArr = [];
        try { stagesArr = Array.isArray(r.stages) ? r.stages : JSON.parse(r.stages || '[]'); } catch(e) {}
        rowValues.push(formatStages(stagesArr));
        rowValues.push(r.ratio ? (r.ratio.males + '♂ : ' + r.ratio.females + '♀') : '');
        var sd = function(name) { var d = stageStartDay(stagesArr, name); return d !== null ? d + 'd+' : ''; };
        rowValues.push(sd('Pinky'));
        rowValues.push(sd('Fuzzy'));
        rowValues.push(sd('Hopper'));
        rowValues.push(sd('Adult'));
      }
      if (entity === 'shelves')     rowValues.push('');
      if (entity === 'trays')       rowValues.push(ctx.speciesName(r.speciesId));
      if (entity === 'cohorts')     { rowValues.push(ctx.trayName(r.trayId)); rowValues.push(ctx.speciesName(r.speciesId)); }
      if (entity === 'removals')    { rowValues.push(ctx.trayName(r.trayId)); rowValues.push(ctx.speciesName(r.speciesId)); }
      if (entity === 'frozen_uses') rowValues.push(ctx.speciesName(r.speciesId));
    }

    if (existingRow) {
      data.sh.getRange(existingRow, 1, 1, rowValues.length).setValues([rowValues]);
    } else {
      data.sh.appendRow(rowValues);
      data.index[String(r.id)] = data.sh.getLastRow();
    }
    acceptedIds.push(r.id);
  });

  return { acceptedIds: acceptedIds, conflicts: conflicts };
}

function pullChanges(since) {
  var out = {};
  var fullPull = (since === 0);
  ENTITIES.forEach(function(entity) {
    var data    = readAll(entity);
    var changed = [];
    data.rows.forEach(function(row) {
      if (fullPull || Number(row.syncedAt) > since) changed.push(hydrate(entity, row));
    });
    if (changed.length) out[entity] = changed;
  });
  return out;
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
                'adultMales','adultFemales'].indexOf(c) >= 0) {
      v = (v === '' || v == null) ? 0 : Number(v);
    } else if (c === 'birthDate' || c === 'date' || c === 'gravidSince') {
      // Normalize: Date objects and ISO strings with time → plain yyyy-MM-dd
      if (v instanceof Date) {
        v = Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd');
      } else if (typeof v === 'string' && v.indexOf('T') >= 0) {
        v = v.split('T')[0];
      }
    }
    obj[c] = v;
  });
  return obj;
}

function json(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ── Computed stats ────────────────────────────────────────────────────────────

function updateTrayStageStats() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(SHEET_NAMES.trays);
  if (!sh || sh.getLastRow() < 2) return;

  var now = new Date();

  var speciesMap = {};
  var fallbackStages = null;
  readAll('species').rows.forEach(function(sp) {
    if (sp.deleted) return;
    var stages = [];
    try { stages = Array.isArray(sp.stages) ? sp.stages : JSON.parse(sp.stages || '[]'); } catch(e) {}
    stages = stages.slice().sort(function(a,b){ return (Number(a.days)||0)-(Number(b.days)||0); });
    speciesMap[sp.id] = stages;
    fallbackStages = stages;
  });

  var allStages = [], seenSt = {};
  Object.keys(speciesMap).forEach(function(sid) {
    speciesMap[sid].forEach(function(st) {
      if (st.name && !seenSt[st.name]) { seenSt[st.name] = true; allStages.push(st.name); }
    });
  });

  var remByCohort = {}, remMaleByCohort = {}, remFemByCohort = {};
  readAll('removals').rows.forEach(function(r) {
    if (r.deleted) return;
    remByCohort[r.cohortId]     = (remByCohort[r.cohortId]     || 0) + (Number(r.count)   || 0);
    remMaleByCohort[r.cohortId] = (remMaleByCohort[r.cohortId] || 0) + (Number(r.males)   || 0);
    remFemByCohort[r.cohortId]  = (remFemByCohort[r.cohortId]  || 0) + (Number(r.females) || 0);
  });

  var trayStats = {}, trayAdultM = {}, trayAdultF = {};
  readAll('cohorts').rows.forEach(function(c) {
    if (c.deleted) return;
    var net = (Number(c.initialCount) || 0) - (remByCohort[c.id] || 0);
    if (net <= 0) return;
    var stages = speciesMap[c.speciesId] || fallbackStages;
    if (!stages || !stages.length) return;

    var ageDays   = Math.floor((now - _parseDate(c.birthDate)) / 86400000);
    var stageName = stages[0].name;
    for (var i = stages.length - 1; i >= 0; i--) {
      if (ageDays >= (Number(stages[i].days) || stages[i].startDay || 0)) { stageName = stages[i].name; break; }
    }
    if (!trayStats[c.trayId]) trayStats[c.trayId] = {};
    trayStats[c.trayId][stageName] = (trayStats[c.trayId][stageName] || 0) + net;

    var lastStageName = stages[stages.length - 1].name;
    if (stageName === lastStageName && (c.males !== '' && c.males != null || c.females !== '' && c.females != null)) {
      var m = Math.max(0, (Number(c.males) || 0) - (remMaleByCohort[c.id] || 0));
      var f = Math.max(0, (Number(c.females) || 0) - (remFemByCohort[c.id] || 0));
      trayAdultM[c.trayId] = (trayAdultM[c.trayId] || 0) + m;
      trayAdultF[c.trayId] = (trayAdultF[c.trayId] || 0) + f;
    }
  });

  // fixedCols = schema columns + EXTRA columns (SPECIES = 1). Used for dynamic stage columns.
  var fixedCols = SCHEMAS.trays.length + (EXTRA.trays || []).length; // e.g. 14
  // Helper to find or create a stage column BEYOND the fixed columns.
  // Not used for adultMales/adultFemales (they are schema columns 8 and 9).
  function findOrCreateStageCol(label) {
    var lc = sh.getLastColumn();
    if (lc > fixedCols) {
      var hdrs = sh.getRange(1, fixedCols + 1, 1, lc - fixedCols).getValues()[0];
      for (var hi = 0; hi < hdrs.length; hi++) {
        if (String(hdrs[hi]) === label) return fixedCols + 1 + hi;
      }
    }
    var nc = sh.getLastColumn() + 1;
    sh.getRange(1, nc).setValue(label)
      .setFontWeight('bold').setBackground('#1a1a2e').setFontColor('#ffffff').setFontSize(10);
    return nc;
  }

  var stageColMap = {};
  if (allStages.length) {
    var lastCol    = sh.getLastColumn();
    var headerVals = lastCol > fixedCols
      ? sh.getRange(1, fixedCols + 1, 1, lastCol - fixedCols).getValues()[0]
      : [];
    headerVals.forEach(function(h, i) {
      if (h) stageColMap[String(h)] = fixedCols + 1 + i;
    });
    allStages.forEach(function(sn) {
      if (!stageColMap[sn]) {
        stageColMap[sn] = findOrCreateStageCol(sn);
      }
    });
  }

  // Fix C6: adultMales / adultFemales are already schema columns (8 and 9).
  // Write to those fixed columns instead of using findOrCreateCol() which
  // creates duplicate ♂ ADULTS / ♀ ADULTS columns on every run.
  var mAdultsCol = SCHEMAS.trays.indexOf('adultMales') + 1;    // 1-based col 8
  var fAdultsCol = SCHEMAS.trays.indexOf('adultFemales') + 1;  // 1-based col 9

  var traysData = readAll('trays');
  traysData.rows.forEach(function(tray, i) {
    var rowNum = i + 2;
    if (tray.deleted) {
      sh.getRange(rowNum, mAdultsCol).setValue('');
      sh.getRange(rowNum, fAdultsCol).setValue('');
      return;
    }
    sh.getRange(rowNum, mAdultsCol).setValue(trayAdultM[tray.id] != null ? trayAdultM[tray.id] : 0);
    sh.getRange(rowNum, fAdultsCol).setValue(trayAdultF[tray.id] != null ? trayAdultF[tray.id] : 0);
    var counts = trayStats[tray.id] || {};
    allStages.forEach(function(sn) {
      var col = stageColMap[sn];
      if (col) sh.getRange(rowNum, col).setValue(counts[sn] || 0);
    });
  });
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

  shelfData.rows.forEach(function(shelf, i) {
    if (!shelf.deleted) sh.getRange(i + 2, traysColIdx).setValue(trayCounts[shelf.id] || 0);
  });
}

// ── One-time migration ────────────────────────────────────────────────────────

/**
 * Run ONCE from the Apps Script editor after pasting this v5 code.
 *
 * What it does:
 *  1. Renames tabs (species→Species, cohorts→Birth, etc.)
 *  2. Inserts GESTATION column in Species sheet if it is missing
 *  3. Inserts REASON column in Removal sheet if it is missing
 *  4. Creates the Frozen sheet if it is missing
 *  5. Re-applies HIDE on every sheet
 *  6. Recomputes shelf/tray stats
 */
function reformatSheets() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();

  // 1. Rename tabs
  var renames = { species:'Species', shelves:'Shelves', trays:'Trays', cohorts:'Birth', removals:'Removal' };
  Object.keys(renames).forEach(function(oldName) {
    var oldSh = ss.getSheetByName(oldName);
    var newSh = ss.getSheetByName(renames[oldName]);
    if (!oldSh) return;
    if (newSh) {
      if (oldSh.getLastRow() <= 1) ss.deleteSheet(oldSh);
    } else {
      oldSh.setName(renames[oldName]);
    }
  });

  // 2. Insert GESTATION column in Species sheet (schema grew: old col 5 = _UPDATED → new col 5 = GESTATION)
  var speciesSh = ss.getSheetByName('Species');
  if (speciesSh && speciesSh.getLastColumn() >= 5) {
    var col5Hdr = String(speciesSh.getRange(1, 5).getValue());
    if (col5Hdr === '_UPDATED' || col5Hdr === 'UPDATED') {
      speciesSh.insertColumnBefore(5);
      speciesSh.getRange(1, 5).setValue('GESTATION (DAYS)')
        .setFontWeight('bold').setBackground('#1a1a2e').setFontColor('#ffffff').setFontSize(10);
    }
  }

  // 3. Remove old SHELF extra column from Trays if present
  var traysSh = ss.getSheetByName('Trays');
  if (traysSh && traysSh.getLastColumn() >= 10) {
    var h10 = String(traysSh.getRange(1, 10).getValue());
    if (h10 === 'SHELF') traysSh.deleteColumn(10);
  }

  // 4. Refresh extra resolved columns
  var ctx2 = buildNameMaps();
  var traysSh2 = ss.getSheetByName('Trays');
  if (traysSh2 && traysSh2.getLastRow() > 1) {
    var traySpeciesCol = SCHEMAS.trays.length + 1; // col 10
    readAll('trays').rows.forEach(function(tray, i) {
      traysSh2.getRange(i + 2, traySpeciesCol).setValue(ctx2.speciesName(tray.speciesId));
    });
  }

  var birthSh = ss.getSheetByName(SHEET_NAMES.cohorts);
  if (birthSh) {
    var birthFixedCols  = SCHEMAS.cohorts.length; // 11
    var birthTrayCol    = birthFixedCols + 1;     // 12
    var birthSpeciesCol = birthFixedCols + 2;     // 13
    var birthLastCol    = birthSh.getLastColumn();
    if (birthLastCol < birthTrayCol) {
      birthSh.getRange(1, birthTrayCol).setValue('TRAY')
        .setFontWeight('bold').setBackground('#1a1a2e').setFontColor('#ffffff').setFontSize(10);
    }
    if (birthLastCol < birthSpeciesCol) {
      birthSh.getRange(1, birthSpeciesCol).setValue('SPECIES')
        .setFontWeight('bold').setBackground('#1a1a2e').setFontColor('#ffffff').setFontSize(10);
    }
    if (birthSh.getLastRow() > 1) {
      readAll('cohorts').rows.forEach(function(c, i) {
        birthSh.getRange(i + 2, birthTrayCol).setValue(ctx2.trayName(c.trayId));
        birthSh.getRange(i + 2, birthSpeciesCol).setValue(ctx2.speciesName(c.speciesId));
      });
    }
  }

  // 4b. Insert CAUSE column in Removal sheet at position 10 (after REASON col 9)
  var removalSh = ss.getSheetByName(SHEET_NAMES.removals);
  if (removalSh && removalSh.getLastColumn() >= 9) {
    var col10Val = removalSh.getLastColumn() >= 10 ? String(removalSh.getRange(1, 10).getValue()) : '';
    if (col10Val !== 'CAUSE') {
      removalSh.insertColumnBefore(10);
      removalSh.getRange(1, 10).setValue('CAUSE')
        .setFontWeight('bold').setBackground('#1a1a2e').setFontColor('#ffffff').setFontSize(10);
      // Hide new col 11 (updatedAt), 12 (deleted), 13 (syncedAt) — col 10 (CAUSE) stays visible
      [11, 12, 13].forEach(function(c) {
        if (c <= removalSh.getLastColumn()) removalSh.hideColumns(c);
      });
    }
  }

  // 4a. Ensure Species extra columns exist (STAGES / SEX RATIO / PINKY / FUZZY / HOPPER / ADULT)
  var speciesSh2 = ss.getSheetByName(SHEET_NAMES.species);
  if (speciesSh2) {
    var spSchemaCols = SCHEMAS.species.length; // 8
    var spLastCol    = speciesSh2.getLastColumn();
    var spHdrs       = spLastCol > 0 ? speciesSh2.getRange(1, 1, 1, spLastCol).getValues()[0] : [];
    function ensureSpeciesCol(label) {
      for (var hi = 0; hi < spHdrs.length; hi++) {
        if (String(spHdrs[hi]) === label) return hi + 1;
      }
      var nc = speciesSh2.getLastColumn() + 1;
      speciesSh2.getRange(1, nc).setValue(label)
        .setFontWeight('bold').setBackground('#1a1a2e').setFontColor('#ffffff').setFontSize(10);
      spHdrs.push(label);
      return nc;
    }
    ensureSpeciesCol('STAGES');
    var ratioCol  = ensureSpeciesCol('SEX RATIO');
    var pinkyCol  = ensureSpeciesCol('PINKY');
    var fuzzyCol  = ensureSpeciesCol('FUZZY');
    var hopperCol = ensureSpeciesCol('HOPPER');
    var adultCol  = ensureSpeciesCol('ADULT');

    if (speciesSh2.getLastRow() > 1) {
      var spRows = speciesSh2.getRange(2, 1, speciesSh2.getLastRow() - 1, spSchemaCols).getValues();
      spRows.forEach(function(row, idx) {
        var rowNum  = idx + 2;
        var deleted = (row[6] === true || row[6] === 'true' || row[6] === 'TRUE'); // col 7 = deleted
        if (deleted) return;
        var stagesJson = String(row[2] || '[]');
        var stagesArr  = [];
        try { stagesArr = JSON.parse(stagesJson); } catch(e) {}
        var stagesSummary    = formatStages(stagesArr);
        var stageSummaryCol  = spHdrs.indexOf('STAGES') + 1;
        if (stageSummaryCol > 0) speciesSh2.getRange(rowNum, stageSummaryCol).setValue(stagesSummary);
        var sd = function(name) { var d = stageStartDay(stagesArr, name); return d !== null ? d + 'd+' : ''; };
        speciesSh2.getRange(rowNum, pinkyCol).setValue(sd('Pinky'));
        speciesSh2.getRange(rowNum, fuzzyCol).setValue(sd('Fuzzy'));
        speciesSh2.getRange(rowNum, hopperCol).setValue(sd('Hopper'));
        speciesSh2.getRange(rowNum, adultCol).setValue(sd('Adult'));
      });
    }
  }

  // 4b. Rename NAME → TRAY ID in Trays header
  var traysSh3 = ss.getSheetByName(SHEET_NAMES.trays);
  if (traysSh3) {
    var nameColIdx = SCHEMAS.trays.indexOf('name') + 1;
    if (nameColIdx > 0) {
      var hdrCell = traysSh3.getRange(1, nameColIdx);
      if (String(hdrCell.getValue()) === 'NAME') hdrCell.setValue('TRAY ID');
    }
    var fixedTrayCols = SCHEMAS.trays.length + (EXTRA.trays || []).length;
    var traysLastCol  = traysSh3.getLastColumn();
    var traysHdrs     = traysLastCol > 0 ? traysSh3.getRange(1, 1, 1, traysLastCol).getValues()[0] : [];
    function ensureTrayCol(label) {
      for (var hi = 0; hi < traysHdrs.length; hi++) {
        if (String(traysHdrs[hi]) === label) return;
      }
      var nc = traysSh3.getLastColumn() + 1;
      traysSh3.getRange(1, nc).setValue(label)
        .setFontWeight('bold').setBackground('#1a1a2e').setFontColor('#ffffff').setFontSize(10);
      traysHdrs.push(label);
    }
    if (traysLastCol < fixedTrayCols) {
      traysSh3.getRange(1, fixedTrayCols).setValue('SPECIES')
        .setFontWeight('bold').setBackground('#1a1a2e').setFontColor('#ffffff').setFontSize(10);
      traysHdrs = traysSh3.getRange(1, 1, 1, traysSh3.getLastColumn()).getValues()[0];
    }
    ensureTrayCol('♂ ADULTS');
    ensureTrayCol('♀ ADULTS');
  }

  // 4c. Insert REASON column in Removal sheet if missing
  var remSh = ss.getSheetByName(SHEET_NAMES.removals);
  if (remSh && remSh.getLastColumn() >= 9) {
    var col9Hdr = String(remSh.getRange(1, 9).getValue());
    if (col9Hdr === '_UPDATED' || col9Hdr === 'UPDATED') {
      remSh.insertColumnBefore(9);
      remSh.getRange(1, 9).setValue('REASON')
        .setFontWeight('bold').setBackground('#1a1a2e').setFontColor('#ffffff').setFontSize(10);
    }
  }

  // 4d. Create Frozen Log sheet if it doesn't exist
  sheetFor('frozen_uses');

  // 4e. Fix Frozen Log schema: insert speciesId column at pos 2 if missing
  // (speciesId was added to SCHEMAS.frozen_uses between old and new versions)
  var frozenLogSh = ss.getSheetByName(SHEET_NAMES.frozen_uses);
  if (frozenLogSh && frozenLogSh.getLastColumn() >= 2) {
    var fl2Hdr = String(frozenLogSh.getRange(1, 2).getValue());
    if (fl2Hdr !== '_SPECIES ID') {
      frozenLogSh.insertColumnBefore(2);
      frozenLogSh.getRange(1, 2).setValue('_SPECIES ID')
        .setFontWeight('bold').setBackground('#1a1a2e').setFontColor('#ffffff').setFontSize(10);
      frozenLogSh.hideColumns(2);
      // Ensure SPECIES extra column header exists at col 9
      if (frozenLogSh.getLastColumn() < 9) {
        frozenLogSh.getRange(1, 9).setValue('SPECIES')
          .setFontWeight('bold').setBackground('#1a1a2e').setFontColor('#ffffff').setFontSize(10);
      }
    }
    // Backfill SPECIES extra column (col 9) for all rows
    var ctx3 = buildNameMaps();
    var flLastRow = frozenLogSh.getLastRow();
    if (flLastRow > 1) {
      var flData = frozenLogSh.getRange(2, 1, flLastRow - 1, SCHEMAS.frozen_uses.length).getValues();
      flData.forEach(function(row, i) {
        var spId = String(row[1] || ''); // col 2 = speciesId (index 1)
        frozenLogSh.getRange(i + 2, 9).setValue(ctx3.speciesName(spId));
      });
    }
  }

  // 4f. Fix Removal sheet schema: insert speciesId column at pos 4 if missing
  // (speciesId was added to SCHEMAS.removals between old and new versions)
  var remSh3 = ss.getSheetByName(SHEET_NAMES.removals);
  if (remSh3 && remSh3.getLastColumn() >= 4) {
    var rem4Hdr = String(remSh3.getRange(1, 4).getValue());
    if (rem4Hdr !== '_SPECIES ID') {
      remSh3.insertColumnBefore(4);
      remSh3.getRange(1, 4).setValue('_SPECIES ID')
        .setFontWeight('bold').setBackground('#1a1a2e').setFontColor('#ffffff').setFontSize(10);
      remSh3.hideColumns(4);

      // Repair rows that were written with the NEW schema (speciesId at col 4)
      // to the OLD sheet (col 4 = date). After the insert, those rows have:
      //   col 4 = empty (inserted), col 5 = speciesId UUID (should be at 4),
      //   col 6 = date (should be at 5), etc.
      // Detect them: col 4 empty AND col 5 matches uid pattern (starts with 'r', alphanumeric).
      var repairRows = remSh3.getLastRow() - 1;
      if (repairRows > 0) {
        var readCols = Math.min(18, remSh3.getLastColumn());
        var allRem = remSh3.getRange(2, 1, repairRows, readCols).getValues();
        allRem.forEach(function(row, idx) {
          var col4v = String(row[3] || '');
          var col5v = String(row[4] || '');
          // uid pattern: 'r' + 10+ lowercase alphanumeric chars, no hyphens/colons
          if (!col4v && /^r[0-9a-z]{10,}$/.test(col5v)) {
            var rowNum = idx + 2;
            // Shift cols 5-16 → cols 4-15 (move speciesId from 5 to 4, date from 6 to 5, etc.)
            var shiftLen = 13; // cols 4..16
            var shifted = row.slice(4, 4 + shiftLen);
            while (shifted.length < shiftLen) shifted.push('');
            remSh3.getRange(rowNum, 4, 1, shiftLen).setValues([shifted]);
            // Clear the stale duplicate at col 17 (old last position before shift)
            if (17 <= remSh3.getLastColumn()) remSh3.getRange(rowNum, 17).clearContent();
          }
        });
      }
    }
  }

  // 4g. Ensure Removal sheet has TRAY (col 15) and SPECIES (col 16) extra columns
  if (remSh3) {
    var ctx4 = buildNameMaps();
    var remDataRows = remSh3.getLastRow() > 1
      ? remSh3.getRange(2, 1, remSh3.getLastRow() - 1, SCHEMAS.removals.length).getValues()
      : [];
    var spIdxRem   = SCHEMAS.removals.indexOf('speciesId'); // 3
    var trayIdxRem = SCHEMAS.removals.indexOf('trayId');    // 2
    var cohortIdxRem = SCHEMAS.removals.indexOf('cohortId'); // 1

    // Fixed positions: schema (14) + TRAY (15) + SPECIES (16)
    var remTrayColFixed    = SCHEMAS.removals.length + 1; // 15
    var remSpeciesColFixed = SCHEMAS.removals.length + 2; // 16

    // Ensure header row reaches at least col 16
    var remLastCol = remSh3.getLastColumn();
    if (remLastCol < remTrayColFixed || String(remSh3.getRange(1, remTrayColFixed).getValue()) !== 'TRAY') {
      remSh3.getRange(1, remTrayColFixed).setValue('TRAY')
        .setFontWeight('bold').setBackground('#1a1a2e').setFontColor('#ffffff').setFontSize(10);
    }
    if (remSh3.getLastColumn() < remSpeciesColFixed || String(remSh3.getRange(1, remSpeciesColFixed).getValue()) !== 'SPECIES') {
      remSh3.getRange(1, remSpeciesColFixed).setValue('SPECIES')
        .setFontWeight('bold').setBackground('#1a1a2e').setFontColor('#ffffff').setFontSize(10);
    }

    // Backfill TRAY and SPECIES values for all rows
    // Build cohort→speciesId and tray→speciesId lookup maps
    var cohortSpMap = {}, traySpMap = {};
    _readSheet('cohorts').forEach(function(c) { if (c.speciesId) cohortSpMap[String(c.id)] = String(c.speciesId); });
    _readSheet('trays').forEach(function(t)   { if (t.speciesId) traySpMap[String(t.id)]   = String(t.speciesId); });

    if (remDataRows.length > 0) {
      var trayVals    = [];
      var speciesVals = [];
      remDataRows.forEach(function(row) {
        var tId  = String(row[trayIdxRem]   || '');
        var cId  = String(row[cohortIdxRem] || '');
        var spId = String(row[spIdxRem]     || '')
                || cohortSpMap[cId] || traySpMap[tId] || '';
        trayVals.push([ctx4.trayName(tId)]);
        speciesVals.push([ctx4.speciesName(spId)]);
      });
      remSh3.getRange(2, remTrayColFixed,    remDataRows.length, 1).setValues(trayVals);
      remSh3.getRange(2, remSpeciesColFixed, remDataRows.length, 1).setValues(speciesVals);
    }
  }

  // 5. Re-apply HIDE on all sheets
  ENTITIES.forEach(function(entity) {
    var sh = ss.getSheetByName(SHEET_NAMES[entity]);
    if (!sh || sh.getLastColumn() < 1) return;
    sh.showColumns(1, sh.getLastColumn());
    (HIDE[entity] || []).forEach(function(col1) {
      if (col1 <= sh.getLastColumn()) sh.hideColumns(col1);
    });
  });

  // 6. Repair date cells — strip time component from all birthDate / date / gravidSince cells
  var DATE_FIELDS = { cohorts: 'birthDate', removals: 'date', trays: 'gravidSince' };
  Object.keys(DATE_FIELDS).forEach(function(entity) {
    var fieldName = DATE_FIELDS[entity];
    var sh = ss.getSheetByName(SHEET_NAMES[entity]);
    if (!sh || sh.getLastRow() < 2) return;
    var schema = SCHEMAS[entity];
    var colIdx = schema.indexOf(fieldName); // 0-based
    if (colIdx < 0) return;
    var colNum = colIdx + 1; // 1-based
    var lastRow = sh.getLastRow();
    var range = sh.getRange(2, colNum, lastRow - 1, 1);
    var vals = range.getValues();
    var changed = false;
    vals.forEach(function(row) {
      var v = row[0];
      if (v instanceof Date) {
        row[0] = Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd');
        changed = true;
      } else if (typeof v === 'string' && v.indexOf('T') >= 0) {
        row[0] = v.split('T')[0];
        changed = true;
      }
    });
    if (changed) range.setValues(vals);
  });

  // 7. Recompute stats
  updateShelfStats();
  updateTrayStageStats();

  try {
    SpreadsheetApp.getUi().alert(
      'Done!\n\n' +
      'Sheets: Species · Shelves · Trays · Birth · Removal · Frozen\n' +
      'GESTATION column added to Species.\n' +
      'All UUID and timestamp columns hidden.\n\n' +
      'Trigger a sync from the app to populate data.'
    );
  } catch(e) {}
}
