'use strict';
/* ================================================================
   RAT-TRACK  — Internationalisation dictionary (English + ಕನ್ನಡ)
   Add new keys here; call t('key') anywhere in app.js.
   ================================================================ */
const I18N = {

  // ── Navigation tabs ──────────────────────────────────────────
  tab_dashboard:    { en: 'Home', kn: 'ಮುಖಪುಟ' },
  tab_trays:        { en: 'Trays',      kn: 'ಟ್ರೇಗಳು' },
  tab_charts:       { en: 'Statistics', kn: 'ಅಂಕಿಅಂಶ' },
  tab_reports:      { en: 'Reports',    kn: 'ವರದಿಗಳು' },
  tab_freezer:      { en: 'Freezer',    kn: 'ಫ್ರೀಜರ್' },
  tab_calendar:     { en: 'Calendar',   kn: 'ಕ್ಯಾಲೆಂಡರ್' },
  tab_maturity:     { en: 'Maturity',   kn: 'ಪ್ರೌಢಾವಸ್ಥೆ' },
  tab_species:      { en: 'Species',    kn: 'ಪ್ರಭೇದಗಳು' },
  tab_settings:     { en: 'Settings',   kn: 'ಸೆಟ್ಟಿಂಗ್‌ಗಳು' },
  tab_more:         { en: 'More', kn: 'ಇನ್ನಷ್ಟು' },
  more_sections:    { en: 'More sections', kn: 'ಹೆಚ್ಚಿನ ವಿಭಾಗಗಳು' },
  tab_notifications:{ en: 'Notifications', kn: 'ಅಧಿಸೂಚನೆಗಳು' },

  // ── Common actions ──────────────────────────────────────────
  save:             { en: 'Save',       kn: 'ಉಳಿಸು' },
  cancel:           { en: 'Cancel',     kn: 'ರದ್ದು' },
  delete:           { en: 'Delete',     kn: 'ಅಳಿಸು' },
  sync:             { en: 'Sync',       kn: 'ಸಿಂಕ್' },
  export:           { en: 'Export',     kn: 'ರಫ್ತು' },
  search:           { en: 'Search',     kn: 'ಹುಡುಕು' },

  // ── Domain terms ────────────────────────────────────────────
  tray:             { en: 'Tray',       kn: 'ತಟ್ಟೆ' },
  trays:            { en: 'Trays',      kn: 'ತಟ್ಟೆಗಳು' },
  shelf:            { en: 'Shelf',      kn: 'ಕಪಾಟು' },
  shelves:          { en: 'Shelves',    kn: 'ಕಪಾಟುಗಳು' },
  litter:           { en: 'Litter',     kn: 'ಮರಿಗಳ ಗುಂಪು' },
  stage:            { en: 'Stage',      kn: 'ಹಂತ' },
  species:          { en: 'Species',    kn: 'ಪ್ರಭೇದ' },
  removal:          { en: 'Removal',    kn: 'ತೆಗೆದ' },
  males_opt_lbl:    { en: '♂ Males (optional)',      kn: '♂ ಗಂಡುಗಳು (ಐಚ್ಛಿಕ)' },
  females_opt_lbl:  { en: '♀ Females (optional)',    kn: '♀ ಹೆಣ್ಣುಗಳು (ಐಚ್ಛಿಕ)' },
  count:            { en: 'Count',      kn: 'ಸಂಖ್ಯೆ' },
  dead:             { en: 'Dead',       kn: 'ಮೃತ' },
  birth:            { en: 'Birth',      kn: 'ಜನನ' },
  death:            { en: 'Death',      kn: 'ಮರಣ' },

  // ── Field labels ────────────────────────────────────────────
  birth_date:       { en: 'Birth date',        kn: 'ಹುಟ್ಟಿದ ದಿನಾಂಕ' },
  date:             { en: 'Date',              kn: 'ದಿನಾಂಕ' },
  reason:           { en: 'Reason',            kn: 'ಕಾರಣ' },

  // ── Tray / shelf actions ─────────────────────────────────────
  add_tray:         { en: 'Add tray',          kn: 'ತಟ್ಟೆ ಸೇರಿಸಿ' },
  edit_tray:        { en: 'Edit tray',         kn: 'ತಟ್ಟೆ ತಿದ್ದಿ' },
  add_shelf:        { en: 'Add shelf',         kn: 'ಕಪಾಟು ಸೇರಿಸಿ' },
  rename_shelf:     { en: 'Rename shelf',      kn: 'ಕಪಾಟು ಮರುಹೆಸರಿಸಿ' },
  edit_litter:      { en: 'Edit litter',       kn: 'ಮರಿ ತಿದ್ದು' },
  search_trays:     { en: 'Search trays…',     kn: 'ತಟ್ಟೆ ಹುಡುಕಿ…' },

  // ── Species ──────────────────────────────────────────────────
  add_species:      { en: 'Add species',       kn: 'ಪ್ರಭೇದ ಸೇರಿಸಿ' },
  edit_species:     { en: 'Edit species',      kn: 'ಪ್ರಭೇದ ತಿದ್ದಿ' },

  // ── Modal titles ─────────────────────────────────────────────
  confirm_del:      { en: 'Confirm delete',    kn: 'ಅಳಿಸುವಿಕೆ ದೃಢಪಡಿಸಿ' },
  recently_deleted: { en: 'Recently deleted',  kn: 'ಇತ್ತೀಚೆಗೆ ಅಳಿಸಲಾದವು' },

  // ── Sync / status ────────────────────────────────────────────
  local_only:       { en: 'Local only',        kn: 'ಸ್ಥಳೀಯ ಮಾತ್ರ' },
  syncing:          { en: 'Syncing…',          kn: 'ಸಿಂಕ್ ಆಗುತ್ತಿದೆ…' },
  up_to_date:       { en: 'Up to date',        kn: 'ನವೀಕೃತವಾಗಿದೆ' },
  offline:          { en: 'Offline',           kn: 'ಆಫ್‌ಲೈನ್' },
  sync_error:       { en: 'Sync error',        kn: 'ಸಿಂಕ್ ದೋಷ' },
  no_url_set:       { en: 'No URL set',        kn: 'URL ಹೊಂದಿಸಿಲ್ಲ' },
  offline_n_unsaved:{ en: 'Offline · {0} on this phone', kn: 'ಆಫ್‌ಲೈನ್ · {0} ಈ ಫೋನ್‌ನಲ್ಲಿ' },
  n_unsaved:        { en: '{0} to send',       kn: '{0} ಕಳುಹಿಸಬೇಕು' },

  // ── Toast messages ───────────────────────────────────────────
  saved:            { en: 'Saved',             kn: 'ಉಳಿಸಲಾಯಿತು' },
  deleted:          { en: 'Deleted',           kn: 'ಅಳಿಸಲಾಯಿತು' },
  loading_sheets:   { en: 'Loading data from Google Sheets…', kn: 'Google Sheets ನಿಂದ ಮಾಹಿತಿ ಲೋಡ್ ಆಗುತ್ತಿದೆ…' },
  enter_name:       { en: 'Enter a name',      kn: 'ಹೆಸರು ನಮೂದಿಸಿ' },
  enter_count:      { en: 'Enter a count',     kn: 'ಸಂಖ್ಯೆ ನಮೂದಿಸಿ' },
  enter_shelf_name: { en: 'Enter a shelf name', kn: 'ಕಪಾಟು ಹೆಸರು ನಮೂದಿಸಿ' },
  pick_birth_date:  { en: 'Pick a birth date', kn: 'ಹುಟ್ಟಿದ ದಿನಾಂಕ ಆಯ್ಕೆ ಮಾಡಿ' },
  notif_enabled:    { en: 'Notifications enabled', kn: 'ಅಧಿಸೂಚನೆಗಳು ಸಕ್ರಿಯ' },
  notif_blocked:    { en: 'Notifications blocked — enable in browser settings', kn: 'ಅಧಿಸೂಚನೆಗಳು ನಿರ್ಬಂಧಿಸಲಾಗಿದೆ — ಬ್ರೌಸರ್ ಸೆಟ್ಟಿಂಗ್‌ನಲ್ಲಿ ಸಕ್ರಿಯಗೊಳಿಸಿ' },
  notif_dismissed:  { en: 'Notification permission dismissed', kn: 'ಅಧಿಸೂಚನೆ ಅನುಮತಿ ತಿರಸ್ಕರಿಸಲಾಯಿತು' },
  enter_1_100:      { en: 'Enter 1–100 trays', kn: '1–100 ತಟ್ಟೆಗಳ ಸಂಖ್ಯೆ ನಮೂದಿಸಿ' },
  enter_1_100_b:    { en: 'Enter 1–100',       kn: '1–100 ನಮೂದಿಸಿ' },
  no_species_first: { en: 'Add a species first', kn: 'ಮೊದಲು ಪ್ರಭೇದ ಸೇರಿಸಿ' },
  select_shelf:     { en: 'Select a shelf first', kn: 'ಮೊದಲು ಕಪಾಟು ಆಯ್ಕೆ ಮಾಡಿ' },

  // ── Pending banner ───────────────────────────────────────────
  send_now:         { en: 'Send now',          kn: 'ಈಗ ಕಳುಹಿಸಿ' },

  // ── Empty states ─────────────────────────────────────────────
  es_no_species:    { en: 'No species defined', kn: 'ಯಾವುದೇ ಪ್ರಭೇದ ಇಲ್ಲ' },
  es_no_species_sub:{ en: 'Add a species under the Species tab to see its maturity timeline.', kn: 'ಪ್ರಭೇದ ಟ್ಯಾಬ್‌ನಲ್ಲಿ ಪ್ರಭೇದ ಸೇರಿಸಿ ಅದರ ಪ್ರೌಢಾವಸ್ಥೆ ಟೈಮ್‌ಲೈನ್ ನೋಡಿ.' },
  es_no_species2_sub:{ en: 'Add a species and its stage day-thresholds.', kn: 'ಪ್ರಭೇದ ಮತ್ತು ಅದರ ಹಂತ ದಿನಾಂಕಗಳನ್ನು ಸೇರಿಸಿ.' },

  // ── Pull-to-refresh ──────────────────────────────────────────
  ptr_pull:         { en: '↻ Pull to sync',    kn: '↻ ಸಿಂಕ್‌ಗಾಗಿ ಎಳೆಯಿರಿ' },
  ptr_release:      { en: '↻ Release to sync', kn: '↻ ಸಿಂಕ್‌ಗೆ ಬಿಡಿ' },

  // ── Month names (full) ───────────────────────────────────────
  mon_jan:  { en: 'January',   kn: 'ಜನವರಿ' },
  mon_feb:  { en: 'February',  kn: 'ಫೆಬ್ರವರಿ' },
  mon_mar:  { en: 'March',     kn: 'ಮಾರ್ಚ್' },
  mon_apr:  { en: 'April',     kn: 'ಏಪ್ರಿಲ್' },
  mon_may:  { en: 'May',       kn: 'ಮೇ' },
  mon_jun:  { en: 'June',      kn: 'ಜೂನ್' },
  mon_jul:  { en: 'July',      kn: 'ಜುಲೈ' },
  mon_aug:  { en: 'August',    kn: 'ಆಗಸ್ಟ್' },
  mon_sep:  { en: 'September', kn: 'ಸೆಪ್ಟೆಂಬರ್' },
  mon_oct:  { en: 'October',   kn: 'ಅಕ್ಟೋಬರ್' },
  mon_nov:  { en: 'November',  kn: 'ನವೆಂಬರ್' },
  mon_dec:  { en: 'December',  kn: 'ಡಿಸೆಂಬರ್' },

  // ── Month names (short) ──────────────────────────────────────
  mon_jan_s:{ en: 'Jan', kn: 'ಜನ' },
  mon_feb_s:{ en: 'Feb', kn: 'ಫೆಬ್' },
  mon_mar_s:{ en: 'Mar', kn: 'ಮಾರ್' },
  mon_apr_s:{ en: 'Apr', kn: 'ಏಪ್ರ್' },
  mon_may_s:{ en: 'May', kn: 'ಮೇ' },
  mon_jun_s:{ en: 'Jun', kn: 'ಜೂನ್' },
  mon_jul_s:{ en: 'Jul', kn: 'ಜುಲ್' },
  mon_aug_s:{ en: 'Aug', kn: 'ಆಗ' },
  mon_sep_s:{ en: 'Sep', kn: 'ಸೆಪ್' },
  mon_oct_s:{ en: 'Oct', kn: 'ಅಕ್ಟ್' },
  mon_nov_s:{ en: 'Nov', kn: 'ನವ' },
  mon_dec_s:{ en: 'Dec', kn: 'ಡಿಸ್' },

  // ── Dashboard ────────────────────────────────────────────────
  move:               { en: 'Move',            kn: 'ಸ್ಥಳಾಂತರ' },
  one_word:           { en: 'one',             kn: 'ಒಂದು' },
  rec_move_female:    { en: 'Move {n} female from {from} to {to} to stabilize sex ratio', kn: '{from} ನಿಂದ {to} ಗೆ {n} ಹೆಣ್ಣನ್ನು ಸ್ಥಳಾಂತರಿಸಿ — ಲಿಂಗ ಅನುಪಾತ ಸರಿಪಡಿಸಲು' },
  rec_move_male:      { en: 'Move one male from {from} to {to} — {to} has females but no male', kn: '{from} ನಿಂದ {to} ಗೆ ಒಂದು ಗಂಡನ್ನು ಸ್ಥಳಾಂತರಿಸಿ — {to} ಗೆ ಗಂಡಿಲ್ಲ' },

  // ── Charts ────────────────────────────────────────────────────
  stage_distribution:   { en: 'Stage distribution',   kn: 'ಹಂತ ವಿತರಣೆ' },

  // ── Trays / Freezer ───────────────────────────────────────────
  stage_opt:          { en: 'Stage…',          kn: 'ಹಂತ…' },

  // ── Maturity / Species ─────────────────────────────────────────
  maturity_timeline:      { en: 'Maturity timeline',      kn: 'ಪ್ರೌಢಾವಸ್ಥೆ ಟೈಮ್‌ಲೈನ್' },
  maturity_subtitle:      { en: 'How long each stage lasts and when animals born today will reach each stage.', kn: 'ಪ್ರತಿ ಹಂತ ಎಷ್ಟು ಕಾಲ ಮತ್ತು ಇಂದು ಜನಿಸಿದ ಪ್ರಾಣಿ ಯಾವಾಗ ಆ ಹಂತ ತಲುಪುತ್ತದೆ.' },
  species_stage_timing:   { en: 'Species & stage timing',  kn: 'ಪ್ರಭೇದ & ಹಂತ ಸಮಯ' },
  species_stage_subtitle: { en: 'The age (in days) at which an animal <b>enters</b> each stage. All counts and forecasts are calculated from this.', kn: 'ಪ್ರಾಣಿ ಯಾವ ವಯಸ್ಸಿನಲ್ಲಿ ಆ ಹಂತ <b>ಪ್ರವೇಶಿಸುತ್ತದೆ</b> (ದಿನಗಳಲ್ಲಿ). ಎಲ್ಲ ಎಣಿಕೆ ಮತ್ತು ಮುನ್ಸೂಚನೆ ಇದರಿಂದ ಲೆಕ್ಕ.' },

  // ── Settings ──────────────────────────────────────────────────
  google_sync:     { en: 'Google Sheet sync',    kn: 'Google Sheet ಸಿಂಕ್' },
  backup_export:   { en: 'Backup & Export',      kn: 'ಬ್ಯಾಕಪ್ & ರಫ್ತು' },
  version_history: { en: 'Version history',      kn: 'ಆವೃತ್ತಿ ಇತಿಹಾಸ' },
  pop_target:      { en: 'Population Target',    kn: 'ಜನಸಂಖ್ಯಾ ಗುರಿ' },
  danger_zone:     { en: 'Danger zone',          kn: 'ಅಪಾಯದ ವಲಯ' },
  notif_section:   { en: 'Notifications',        kn: 'ಅಧಿಸೂಚನೆಗಳು' },
  sync_status:     { en: 'Sync status',          kn: 'ಸಿಂಕ್ ಸ್ಥಿತಿ' },
  last_sync:       { en: 'Last sync',            kn: 'ಕೊನೆಯ ಸಿಂಕ್' },
  network:         { en: 'Network',              kn: 'ನೆಟ್‌ವರ್ಕ್' },
  online:          { en: 'Online',               kn: 'ಆನ್‌ಲೈನ್' },
  target_count:    { en: 'Target count',         kn: 'ಗುರಿ ಸಂಖ್ಯೆ' },
  any_stage:       { en: 'Any stage',            kn: 'ಯಾವ ಹಂತವಾದರೂ' },
  target_date:     { en: 'Target date',          kn: 'ಗುರಿ ದಿನಾಂಕ' },
  save_target:     { en: 'Save target',          kn: 'ಗುರಿ ಉಳಿಸಿ' },
  clear_target:    { en: 'Clear target',         kn: 'ಗುರಿ ತೆರವು' },
  erase_all:       { en: 'Erase all local data', kn: 'ಎಲ್ಲ ಸ್ಥಳೀಯ ಮಾಹಿತಿ ಅಳಿಸಿ' },

  // ── Reports ───────────────────────────────────────────────────
  no_events_day:     { en: 'No events on this day.',    kn: 'ಈ ದಿನ ಯಾವ ಘಟನೆಗಳಿಲ್ಲ.' },
  births_label:      { en: 'Births',                    kn: 'ಜನನ' },
  deaths_label:      { en: 'Deaths',                    kn: 'ಮರಣ' },
  intake_label:      { en: 'Intake',                    kn: 'ಸೇರ್ಪಡೆ' },
  removed_label:     { en: 'Removed',                   kn: 'ತೆಗೆದ' },
  expected_birth:    { en: 'Expected birth',            kn: 'ನಿರೀಕ್ಷಿತ ಜನನ' },

  // ── Settings ─────────────────────────────────────────────────
  change_language:  { en: 'Change language',   kn: 'ಭಾಷೆ ಬದಲಾಯಿಸಿ' },

  // ── Language picker ──────────────────────────────────────────

  // ── Stage name transliterations ──────────────────────────────
  stage_Pinky:   { en: 'Pinky',  kn: 'ಪಿಂಕಿ' },
  stage_Fuzzy:   { en: 'Fuzzy',  kn: 'ಫಜ್ಜಿ' },
  stage_Hopper:  { en: 'Hopper', kn: 'ಹಾಪರ್' },
  stage_Adult:   { en: 'Adult',  kn: 'ಅಡಲ್ಟ್' },
};

/* ── Public helpers ──────────────────────────────────────────── */
function getLang() {
  return localStorage.getItem('rbm.lang') || 'en';
}

/**
 * Translate a key, optionally substituting {0}, {1}, … placeholders.
 * Falls back to English, then to the bare key if nothing matches.
 */
function t(key, ...subs) {
  const l = getLang();
  const row = I18N[key];
  let s = (row && (row[l] || row.en)) || key;
  subs.forEach((v, i) => { s = s.replace('{' + i + '}', v); });
  return s;
}

/**
 * Translate a known stage name (Pinky/Fuzzy/Hopper/Adult) to the current
 * language. Passes unknown / custom stage names through unchanged.
 */
function tStage(name) {
  const key = 'stage_' + name;
  return I18N[key] ? t(key) : name;
}

/**
 * Called by the language-picker buttons in index.html.
 * Stores the choice, hides the overlay, then boots the app.
 */
function selectLang(lang) {
  localStorage.setItem('rbm.lang', lang);
  const picker = document.getElementById('lang-picker');
  if (picker) picker.hidden = true;
  if (typeof oneTab === 'function') oneTab(init);
}
