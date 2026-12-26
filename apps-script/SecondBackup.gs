/* A second copy of the backups, kept by a DIFFERENT Google account.
 *
 * Why: if the main account is locked, deleted or makes a mistake, the Sheet AND its backups can go together.
 *
 * Set up (once, signed in as the second account):
 *   1. The main account shares its backup folder with this account as VIEWER.
 *   2. script.google.com › New project › paste this file.
 *   3. Project Settings › Script Properties › add SOURCE_FOLDER = the ID of that folder.
 *   4. Choose setupSecondBackup and press Run. Allow the permissions.
 * It then copies new files every night into this account's own folder "NestTrak second copy",
 * checks each nightly backup against its fingerprint, and emails this account if something is wrong.
 */
var OWN_FOLDER = 'NestTrak second copy';

function setupSecondBackup() {
  if (!ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'copyBackups'; })) ScriptApp.newTrigger('copyBackups').timeBased().everyDays(1).atHour(5).create();
  copyBackups();
}
function copyBackups() {
  var props = PropertiesService.getScriptProperties(), bad = [], n = 0, newest = '', start = Date.now(), later = false;
  try {
    var from = DriveApp.getFolderById(props.getProperty('SOURCE_FOLDER') || ''), it = DriveApp.getFoldersByName(OWN_FOLDER), own = it.hasNext() ? it.next() : DriveApp.createFolder(OWN_FOLDER);
    var have = {}, mine = own.getFiles(); while (mine.hasNext()) have[mine.next().getName()] = 1;
    // This month's monthly copy may still change, so it is taken once the month is over.
    var files = from.getFiles(), open = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM'), all = {};
    while (files.hasNext()) { var f = files.next(); all[f.getName()] = f; }
    Object.keys(all).sort().reverse().forEach(function (name) {
      var d = (name.match(/^nesttrak-daily-(\d{4}-\d\d-\d\d)\.json$/) || [])[1]; if (d && d > newest) newest = d;
      if (have[name] || (!/^nesttrak-daily-/.test(name) && name.indexOf(open) >= 0)) return;
      if (Date.now() - start > 240000) { later = true; return; } // the rest follows tomorrow
      if (d) {
        var c = all[name.replace('.json', '.check.json')], text = all[name].getBlob().getDataAsString('UTF-8');
        if (!c) return; // still being written
        if (JSON.parse(c.getBlob().getDataAsString('UTF-8')).sha256 !== fingerprint(text)) { bad.push(name + ' does not match its fingerprint and was not copied'); return; }
      }
      all[name].makeCopy(name, own); n++;
    });
    if (!newest || Date.now() - new Date(newest + 'T00:00:00').getTime() > 72 * 36e5) bad.push('The newest nightly backup is from ' + (newest || 'never') + '. The main account may have a problem.');
  } catch (e) { bad.push('The backup folder could not be read: ' + e); }
  props.setProperty('LAST_RUN', new Date().toISOString() + ': ' + n + ' new files' + (later ? ', more to follow' : ''));
  if (bad.length) MailApp.sendEmail(Session.getEffectiveUser().getEmail(), 'NestTrak second backup needs attention', bad.join('\n') + '\n\nNothing was deleted. Copies already in "' + OWN_FOLDER + '" are safe.');
  return { copied: n, problems: bad };
}
function fingerprint(s) { return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8).map(function (b) { return ('0' + ((b + 256) % 256).toString(16)).slice(-2); }).join(''); }
