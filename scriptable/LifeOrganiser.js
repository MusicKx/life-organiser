// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: deep-blue; icon-glyph: calendar-check;

/*
  LIFE ORGANISER — iPhone widget  v2.0  (for the free "Scriptable" app)

  Shows your next shift, special dates, reminders and checklist on your Lock Screen and
  sends your notifications. Everything is edited in the Life Organiser web app on your PC
  or phone; this script reads the same data from your cloud account.

  Widget parameter (optional): shift (default), checklist, anniversary, reminder
*/

// Filled in automatically when you copy this from the web app.
const SUPABASE_URL = "__SUPABASE_URL__";
const SUPABASE_KEY = "__SUPABASE_KEY__";
const APP_URL = "__APP_URL__";

const SCRIPT_BUILD = 12;           // matches the web app's build number when this script last changed
const NOTIF_PREFIX = "lifeorg-";
const NOTIF_WINDOW_DAYS = 14;    // how far ahead notifications are scheduled
const MAX_NOTIFS = 60;           // iOS keeps at most 64 pending notifications per app
const CHECKLIST_NOTIF_DAYS = 3;  // checklist / morning nudges are scheduled this many days ahead

// =====================================================================
// DATA SHAPE
// =====================================================================

function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

function defaultData() {
  return {
    version: 1,
    settings: { shiftReminderMins: 60, morningSummaryTime: "07:30", checklistCheckinTime: "19:00", anniversaryReminderTime: "09:00" },
    roster: { startDate: null, days: new Array(14).fill(null) },
    extraShifts: [], droppedShifts: [], anniversaries: [], reminders: [],
    checklist: { tasks: [{ id: uid(), title: "Make my bed", time: null }, { id: uid(), title: "Go for a walk", time: null }], done: {} },
  };
}

function normalise(d) {
  d = d && typeof d === "object" ? d : {};
  const out = Object.assign(defaultData(), d);
  out.settings = Object.assign(defaultData().settings, d.settings || {});
  out.roster = Object.assign({ startDate: null, days: [] }, d.roster || {});
  out.roster.days = (out.roster.days || []).slice(0, 14);
  while (out.roster.days.length < 14) out.roster.days.push(null);
  out.checklist = Object.assign({ tasks: [], done: {} }, d.checklist || {});
  for (const k of ["extraShifts", "droppedShifts", "anniversaries", "reminders"]) if (!Array.isArray(out[k])) out[k] = [];
  for (const a of out.anniversaries) if (!Array.isArray(a.remindDays)) a.remindDays = [7, 1, 0];
  delete out.lastSync;
  return out;
}

// =====================================================================
// CLOUD (Supabase) + local cache
// =====================================================================

const K_EMAIL = "lifeorg.email", K_PASS = "lifeorg.password", K_TOKEN = "lifeorg.token";
class NeedsSignIn extends Error {}

const fm = FileManager.local();
const DIR = fm.joinPath(fm.documentsDirectory(), "LifeOrganiserCloud");
const CACHE_FILE = fm.joinPath(DIR, "cache.json");
if (!fm.fileExists(DIR)) fm.createDirectory(DIR, true);

// Note: Scriptable's readString gives null (not an error) for a missing file.
function readJSONFile(path) {
  try { if (!fm.fileExists(path)) return null; const v = JSON.parse(fm.readString(path)); return v && typeof v === "object" ? v : null; }
  catch (e) { return null; }
}
function readCache() { return readJSONFile(CACHE_FILE) || { data: null, rev: 0, syncedRev: -1, syncedAt: 0 }; }
function writeCache(c) { try { fm.writeString(CACHE_FILE, JSON.stringify(c)); } catch (e) { /* phone locked */ } }

// The sign-in session is kept in a file, because Lock Screen widgets mostly refresh while the
// phone is locked, when iOS may block the Keychain. The password stays in the Keychain.
const AUTH_FILE = fm.joinPath(DIR, "session.json");
function readAuth() { return readJSONFile(AUTH_FILE); }
function writeAuth(t) { try { fm.writeString(AUTH_FILE, JSON.stringify(t)); } catch (e) { /* ignore */ } }
function kcGet(k) { try { return Keychain.contains(k) ? Keychain.get(k) : null; } catch (e) { return null; } }
function kcRemove(k) { try { if (Keychain.contains(k)) Keychain.remove(k); } catch (e) { /* ignore */ } }

async function authRequest(grant, body) {
  const r = new Request(`${SUPABASE_URL}/auth/v1/token?grant_type=${grant}`);
  r.method = "POST";
  r.timeoutInterval = 15;
  r.headers = { apikey: SUPABASE_KEY, "Content-Type": "application/json" };
  r.body = JSON.stringify(body);
  const j = await r.loadJSON();
  if (r.response.statusCode !== 200) throw new Error(j.error_description || j.msg || j.message || "Sign-in failed");
  const tok = { access: j.access_token, refresh: j.refresh_token, exp: Date.now() + (j.expires_in - 120) * 1000, email: j.user && j.user.email };
  writeAuth(tok);
  return tok;
}

async function getToken(forceNew) {
  let tok = readAuth();
  if (!tok) { try { tok = JSON.parse(kcGet(K_TOKEN) || "null"); } catch (e) { tok = null; } } // from the previous version
  if (tok && !forceNew && tok.exp > Date.now()) return tok;
  let refreshError = null;
  if (tok && tok.refresh) {
    try { return await authRequest("refresh_token", { refresh_token: tok.refresh }); }
    catch (e) { refreshError = e; }
  }
  const email = kcGet(K_EMAIL), pass = kcGet(K_PASS);
  if (email && pass) return authRequest("password", { email, password: pass });
  if (refreshError && config.runsInWidget) throw refreshError; // probably locked; try again later
  throw new NeedsSignIn("Not signed in");
}

async function rest(path, method, body, retried) {
  const tok = await getToken(retried);
  const r = new Request(`${SUPABASE_URL}/rest/v1/${path}`);
  r.method = method || "GET";
  r.timeoutInterval = 15;
  r.headers = { apikey: SUPABASE_KEY, Authorization: `Bearer ${tok.access}`, "Content-Type": "application/json", Prefer: "return=representation" };
  if (body) r.body = JSON.stringify(body);
  const j = await r.loadJSON();
  const code = r.response.statusCode;
  if (code === 401 && !retried) return rest(path, method, body, true);
  if (code >= 300) throw new Error((j && (j.message || j.msg)) || `Cloud error ${code}`);
  return j;
}

async function cloudLoad() {
  const rows = await rest("organiser?select=data,rev");
  return rows.length ? { data: normalise(rows[0].data), rev: rows[0].rev } : null;
}
async function cloudCreate(data) {
  const rows = await rest("organiser", "POST", { data, rev: 1 });
  return rows[0].rev;
}
async function cloudUpdate(data, rev) {
  const rows = await rest(`organiser?rev=eq.${rev}`, "PATCH", { data, rev: rev + 1, updated_at: new Date().toISOString() });
  return rows.length ? rows[0].rev : null;
}

// Fetch the latest data; falls back to the last copy on this phone when offline.
async function getData() {
  const cache = readCache();
  try {
    let row = await cloudLoad();
    if (!row) { const d = defaultData(); row = { data: d, rev: await cloudCreate(d) }; }
    Object.assign(cache, { data: row.data, rev: row.rev, fetchedAt: Date.now(), offline: false, lastError: null });
    writeCache(cache);
  } catch (e) {
    if (e instanceof NeedsSignIn) throw e;
    cache.offline = true;
    cache.lastError = { at: Date.now(), msg: String(e.message || e), where: config.runsInWidget ? "widget" : "app" };
    writeCache(cache);
    if (!cache.data) throw e;
  }
  return cache;
}

// Apply a change and save it; if the web app saved in between, re-apply on the newer data.
async function mutateCloud(cache, fn) {
  for (let i = 0; i < 5; i++) {
    const d = normalise(JSON.parse(JSON.stringify(cache.data)));
    fn(d);
    const nr = await cloudUpdate(d, cache.rev);
    if (nr != null) { cache.data = d; cache.rev = nr; writeCache(cache); return; }
    const row = await cloudLoad();
    cache.data = row.data; cache.rev = row.rev;
  }
  throw new Error("Couldn't save, please try again.");
}

async function maybeSyncNotifications(cache, force) {
  if (!force && cache.syncedRev === cache.rev && Date.now() - (cache.syncedAt || 0) < 6 * 3600000) return;
  const n = await syncNotifications(cache.data);
  cache.syncedRev = cache.rev; cache.syncedAt = Date.now();
  writeCache(cache);
  return n;
}

// One-time move of data from the first (phone-only) version of this script.
async function migrateOldData(cache) {
  let ofm;
  try { ofm = FileManager.iCloud(); ofm.documentsDirectory(); } catch (e) { ofm = FileManager.local(); }
  const oldFile = ofm.joinPath(ofm.joinPath(ofm.documentsDirectory(), "LifeOrganiser"), "data.json");
  if (cache.migrated || !ofm.fileExists(oldFile)) return;
  try { await ofm.downloadFileFromiCloud(oldFile); } catch (e) { /* local */ }
  let old;
  try { const raw = JSON.parse(ofm.readString(oldFile)); if (!raw || typeof raw !== "object") throw new Error("empty"); old = normalise(raw); }
  catch (e) { cache.migrated = true; writeCache(cache); return; }
  const d = cache.data;
  const cloudEmpty = !d.roster.startDate && !d.extraShifts.length && !d.anniversaries.length && !d.reminders.length;
  const oldHasStuff = old.roster.startDate || old.extraShifts.length || old.anniversaries.length || old.reminders.length;
  let copy = false;
  if (oldHasStuff && cloudEmpty) copy = true;
  else if (oldHasStuff) {
    const a = new Alert();
    a.title = "Move your old data?";
    a.message = "This phone has data from the first version of Life Organiser, and your cloud account already has data. Replace the cloud data with the data on this phone?";
    a.addAction("Keep cloud data");
    a.addDestructiveAction("Use this phone's data");
    copy = (await a.presentAlert()) === 1;
  }
  if (copy) await mutateCloud(cache, x => { for (const k of Object.keys(x)) delete x[k]; Object.assign(x, old); });
  cache.migrated = true;
  writeCache(cache);
}

// =====================================================================
// DATE HELPERS
// =====================================================================

const pad = n => String(n).padStart(2, "0");
const mod = (a, n) => ((a % n) + n) % n;
function ymd(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function parseYmd(s) { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); }
function startOfDay(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
function addDays(d, n) { const r = new Date(d.getTime()); r.setDate(r.getDate() + n); return r; }
function daysBetween(a, b) { return Math.round((startOfDay(b) - startOfDay(a)) / 86400000); }
function atTime(day, hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m);
}
function hhmmOf(d) { return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }

// Accepts 7, 7am, 7:30, 0730, 15:30, 3:30pm, 3.30 pm ...
function parseTime(s) {
  if (!s) return null;
  s = s.trim().toLowerCase().replace(/\s+/g, "").replace(/\./g, ":");
  const m = s.match(/^(\d{1,2})(?::?(\d{2}))?(am|pm|a|p)?$/);
  if (!m) return null;
  let h = Number(m[1]);
  const mi = m[2] ? Number(m[2]) : 0;
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    if (m[3][0] === "p" && h !== 12) h += 12;
    if (m[3][0] === "a" && h === 12) h = 0;
  }
  if (h > 23 || mi > 59) return null;
  return `${pad(h)}:${pad(mi)}`;
}

function fmtTime(d) {
  const f = new DateFormatter();
  f.useNoDateStyle();
  f.useShortTimeStyle();
  return f.string(d)
    .replace(/\s?([ap])\.?\s?m\.?/i, (x, p) => p.toLowerCase() + "m")
    .replace(/:00(?=[ap]m)/, "");
}
function fmtHHMM(hhmm) { return fmtTime(atTime(new Date(), hhmm)); }
function fmtDate(d, pattern) { const f = new DateFormatter(); f.dateFormat = pattern; return f.string(d); }
function dayName(d, ref, long) {
  const n = daysBetween(ref, d);
  if (n === 0) return "Today";
  if (n === 1) return "Tomorrow";
  if (n > 1 && n < 7) return fmtDate(d, long ? "EEEE" : "EEE");
  return fmtDate(d, "EEE d MMM");
}
function whenText(d, ref) { return `${dayName(d, ref)} ${fmtTime(d)}`; }
function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
function ordinal(n) { const s = ["th", "st", "nd", "rd"], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); }
function durationText(m) {
  if (m < 60) return `${m} min`;
  const h = m / 60;
  return `${Number.isInteger(h) ? h : h.toFixed(1)} hour${h === 1 ? "" : "s"}`;
}

// =====================================================================
// SHIFTS
// =====================================================================

function rosterShiftFor(data, day) {
  const r = data.roster;
  if (!r.startDate) return null;
  return r.days[mod(daysBetween(parseYmd(r.startDate), day), 14)] || null;
}
function makeShift(day, t, source, id) {
  const start = atTime(day, t.start);
  let end = atTime(day, t.end);
  if (end <= start) end = addDays(end, 1); // overnight shift
  return { start, end, label: t.label || "", source, id: id || null, dateKey: ymd(day) };
}
function shiftsOnDay(data, day) {
  const key = ymd(day);
  const out = [];
  const rs = rosterShiftFor(data, day);
  if (rs && !data.droppedShifts.includes(key)) out.push(makeShift(day, rs, "roster"));
  for (const e of data.extraShifts) if (e.date === key) out.push(makeShift(day, e, "extra", e.id));
  return out.sort((a, b) => a.start - b.start);
}
function upcomingShifts(data, now, days) {
  const out = [];
  const today = startOfDay(now);
  for (let i = -1; i <= days; i++) {
    for (const s of shiftsOnDay(data, addDays(today, i))) if (s.end > now) out.push(s);
  }
  return out.sort((a, b) => a.start - b.start);
}
function nextShift(data, now) { return upcomingShifts(data, now, 62)[0] || null; }
function shiftTimes(s) { return `${fmtTime(s.start)}–${fmtTime(s.end)}`; }
function timesOf(t) { return `${fmtHHMM(t.start)}–${fmtHHMM(t.end)}`; }

// =====================================================================
// ANNIVERSARIES
// =====================================================================

function anniversaryIn(orig, year) {
  const m = orig.getMonth();
  const last = new Date(year, m + 1, 0).getDate(); // 29 Feb -> 28 Feb in other years
  return new Date(year, m, Math.min(orig.getDate(), last));
}
function nextAnniversary(a, now) {
  const orig = parseYmd(a.date);
  const today = startOfDay(now);
  if (a.every === "month") {
    // Monthly: same day every month (31st → last day in shorter months). Count in months.
    const at = m => { const y = orig.getFullYear(), mo = orig.getMonth() + m, last = new Date(y, mo + 1, 0).getDate(); return new Date(y, mo, Math.min(orig.getDate(), last)); };
    let m = Math.max(0, (today.getFullYear() - orig.getFullYear()) * 12 + today.getMonth() - orig.getMonth());
    let date = at(m);
    if (date < today) date = at(++m);
    return { a, date, days: daysBetween(today, date), years: Math.floor(m / 12), months: m, monthly: true };
  }
  let date = anniversaryIn(orig, today.getFullYear());
  if (date < today) date = anniversaryIn(orig, today.getFullYear() + 1);
  if (date < orig) date = orig;
  const years = date.getFullYear() - orig.getFullYear();
  return { a, date, days: daysBetween(today, date), years, months: years * 12, monthly: false };
}
// "5th year", "14 months", "2 years" ("" for the very first day)
function annivLabel(x) {
  if (!x.months) return "";
  if (!x.monthly) return `${ordinal(x.years)} year`;
  if (x.months % 12 === 0) return `${x.years} year${x.years === 1 ? "" : "s"}`;
  return `${x.months} month${x.months === 1 ? "" : "s"}`;
}
function upcomingAnniversaries(data, now) {
  return data.anniversaries.map(a => nextAnniversary(a, now)).sort((x, y) => x.days - y.days);
}
function countdownText(days) {
  if (days === 0) return "today 🎉";
  if (days === 1) return "tomorrow";
  return `in ${days} days`;
}

// =====================================================================
// REMINDERS
// =====================================================================

const REPEATS = [["none", "Doesn't repeat"], ["daily", "Every day"], ["weekly", "Every week"],
                 ["monthly", "Every month"], ["yearly", "Every year"]];
function repeatLabel(k) { return (REPEATS.find(r => r[0] === k) || REPEATS[0])[1]; }

function addMonthsClamped(b, n) {
  const y = b.getFullYear(), m = b.getMonth() + n;
  const last = new Date(y, m + 1, 0).getDate();
  return new Date(y, m, Math.min(b.getDate(), last), b.getHours(), b.getMinutes());
}
function occurrence(r, n) {
  const b = new Date(r.when);
  switch (r.repeat) {
    case "daily": return addDays(b, n);
    case "weekly": return addDays(b, 7 * n);
    case "monthly": return addMonthsClamped(b, n);
    case "yearly": return addMonthsClamped(b, 12 * n);
    default: return n === 0 ? b : null;
  }
}
function firstIndexFrom(r, from) {
  const b = new Date(r.when);
  if (from <= b) return 0;
  const d = daysBetween(b, from);
  let n = 0;
  if (r.repeat === "daily") n = d - 1;
  else if (r.repeat === "weekly") n = Math.floor(d / 7) - 1;
  else if (r.repeat === "monthly") n = (from.getFullYear() - b.getFullYear()) * 12 + from.getMonth() - b.getMonth() - 1;
  else if (r.repeat === "yearly") n = from.getFullYear() - b.getFullYear() - 1;
  n = Math.max(0, n);
  for (let guard = 0; guard < 1000; guard++, n++) {
    const t = occurrence(r, n);
    if (!t) return null;
    if (t >= from) return n;
  }
  return null;
}
function nextOccurrence(r, from) { const n = firstIndexFrom(r, from); return n === null ? null : occurrence(r, n); }
function occurrencesBetween(r, from, to) {
  const out = [];
  let n = firstIndexFrom(r, from);
  while (n !== null) {
    const t = occurrence(r, n);
    if (!t || t > to) break;
    out.push(t);
    if (r.repeat === "none") break;
    n++;
  }
  return out;
}
function nextReminders(data, now, count) {
  return data.reminders.map(r => ({ r, t: nextOccurrence(r, now) }))
    .filter(x => x.t).sort((a, b) => a.t - b.t).slice(0, count);
}

// =====================================================================
// DAILY CHECKLIST
// =====================================================================

function isDone(data, task, day) { return (data.checklist.done[ymd(day)] || []).includes(task.id); }
function toggleTask(data, task, day) {
  const k = ymd(day);
  const list = data.checklist.done[k] || [];
  const i = list.indexOf(task.id);
  if (i >= 0) list.splice(i, 1); else list.push(task.id);
  data.checklist.done[k] = list;
}
function checklistStatus(data, day) {
  const tasks = data.checklist.tasks;
  const remaining = tasks.filter(t => !isDone(data, t, day));
  return { total: tasks.length, done: tasks.length - remaining.length, remaining };
}

// =====================================================================
// NOTIFICATIONS
// =====================================================================

function morningSummary(data, day) {
  const parts = [];
  const shifts = shiftsOnDay(data, day);
  parts.push(shifts.length ? `Work ${shifts.map(shiftTimes).join(" & ")}` : "No work today");
  for (const x of data.anniversaries.map(a => nextAnniversary(a, day))) {
    if (x.days === 0) parts.push(`♥ ${x.a.name} today`);
  }
  const rems = data.reminders.reduce((n, r) => n + occurrencesBetween(r, day, new Date(addDays(day, 1) - 1)).length, 0);
  if (rems) parts.push(`${rems} reminder${rems > 1 ? "s" : ""}`);
  const c = checklistStatus(data, day);
  if (c.remaining.length) parts.push(`${c.remaining.length} on your checklist`);
  return parts.join(" · ");
}

function plannedNotifications(data, now) {
  const end = addDays(now, NOTIF_WINDOW_DAYS);
  const st = data.settings;
  const today = startOfDay(now);
  const out = [];
  const add = (id, date, title, body) => {
    if (date > now && date <= end) out.push({ id: NOTIF_PREFIX + id, date, title, body });
  };

  if (st.shiftReminderMins != null) {
    for (const s of upcomingShifts(data, now, NOTIF_WINDOW_DAYS)) {
      if (s.start <= now) continue;
      const at = new Date(s.start.getTime() - st.shiftReminderMins * 60000);
      add(`shift-${s.dateKey}-${hhmmOf(s.start)}`, at, `💼 Work ${dayName(s.start, at).toLowerCase()} at ${fmtTime(s.start)}`,
        `${shiftTimes(s)}${s.label ? " · " + s.label : ""}`);
    }
  }

  for (const a of data.anniversaries) {
    const x = nextAnniversary(a, now);
    for (const before of a.remindDays || []) {
      const day = addDays(x.date, -before);
      const msg = before === 0 ? `Today!${annivLabel(x) ? ` ${annivLabel(x)} 🎉` : " 🎉"}`
        : before === 1 ? `Tomorrow (${fmtDate(x.date, "EEEE")})`
        : `In ${before} days, ${fmtDate(x.date, "EEEE d MMMM")}`;
      add(`anniv-${a.id}-${ymd(x.date)}-${before}`, atTime(day, st.anniversaryReminderTime), `♥ ${a.name}`, msg);
    }
  }

  for (const r of data.reminders) {
    const offsets = Array.isArray(r.alerts) ? r.alerts : [0];
    if (!offsets.length) continue;
    const reach = new Date(end.getTime() + Math.max(...offsets) * 60000);
    for (const t of occurrencesBetween(r, now, reach)) {
      for (const off of offsets) {
        const at = new Date(t.getTime() - off * 60000);
        const when = off === 0 ? `Now · ${fmtTime(t)}` : `In ${offsetText(off)} · ${whenText(t, at)}`;
        add(`rem-${r.id}-${t.getTime()}-${off}`, at, `🔔 ${r.title}`, r.note ? `${when}\n${r.note}` : when);
      }
    }
  }

  const tasks = data.checklist.tasks;
  for (let i = 0; i < CHECKLIST_NOTIF_DAYS; i++) {
    const day = addDays(today, i);
    const key = ymd(day);
    for (const task of tasks) {
      if (task.time && !isDone(data, task, day)) add(`task-${task.id}-${key}`, atTime(day, task.time), "✅ Daily checklist", task.title);
    }
    const c = checklistStatus(data, day);
    if (st.checklistCheckinTime && c.remaining.length) {
      add(`checkin-${key}`, atTime(day, st.checklistCheckinTime), `✅ Checklist: ${c.done}/${c.total} done`,
        `Still to do: ${c.remaining.map(t => t.title).join(", ")}`);
    }
    if (st.morningSummaryTime) add(`morning-${key}`, atTime(day, st.morningSummaryTime), "☀️ Good morning", morningSummary(data, day));
  }

  return out.sort((a, b) => a.date - b.date).slice(0, MAX_NOTIFS);
}

function offsetText(m) {
  const u = m % 10080 === 0 ? [m / 10080, "week"] : m % 1440 === 0 ? [m / 1440, "day"] : m % 60 === 0 ? [m / 60, "hour"] : [m, "min"];
  return u[1] === "min" ? `${u[0]} min` : `${u[0]} ${u[1]}${u[0] === 1 ? "" : "s"}`;
}

function appURL() { return `scriptable:///run/${encodeURIComponent(Script.name())}`; }

async function syncNotifications(data) {
  const planned = plannedNotifications(data, new Date());
  const pending = await Notification.allPending();
  const ours = pending.map(n => n.identifier).filter(id => id && id.startsWith(NOTIF_PREFIX));
  if (ours.length) await Notification.removePending(ours);
  for (const p of planned) {
    const n = new Notification();
    n.identifier = p.id;
    n.threadIdentifier = "lifeorg";
    n.title = p.title;
    n.body = p.body;
    n.sound = "default";
    n.openURL = appURL();
    n.setTriggerDate(p.date);
    await n.schedule();
  }
  return planned.length;
}

// =====================================================================
// WIDGETS
// =====================================================================

function txt(stack, str, size, o = {}) {
  const t = stack.addText(str);
  t.font = o.bold ? Font.boldSystemFont(size) : o.semibold ? Font.semiboldSystemFont(size) : Font.systemFont(size);
  t.textColor = o.color || Color.white();
  if (o.opacity != null) t.textOpacity = o.opacity;
  t.lineLimit = o.lines || 1;
  t.minimumScaleFactor = o.scale || 0.7;
  if (o.center) t.centerAlignText();
  return t;
}

function shiftLines(s, now) {
  if (!s) return { label: "SHIFTS", main: "None coming up", sub: "" };
  if (s.start <= now) return { label: "ON SHIFT", main: `Until ${fmtTime(s.end)}`, sub: s.label };
  return { label: "NEXT SHIFT", main: `${dayName(s.start, now)} ${shiftTimes(s)}`, day: dayName(s.start, now, true),
           times: shiftTimes(s), sub: s.label };
}

function buildWidget(data, family, param) {
  const now = new Date();
  const mode = (param || "shift").toLowerCase().trim();
  const s = nextShift(data, now);
  const w = new ListWidget();
  w.url = appURL();

  // Ask iOS to refresh when something changes (shift starts/ends, midnight), at most every 30 min.
  let refresh = new Date(now.getTime() + 30 * 60000);
  const points = [addDays(startOfDay(now), 1)];
  if (s) points.push(s.start > now ? s.start : s.end);
  for (const p of points) if (p < refresh) refresh = new Date(p.getTime() + 60000);
  w.refreshAfterDate = refresh;

  if (family === "accessoryInline") inlineWidget(w, data, mode, now, s);
  else if (family === "accessoryCircular") circularWidget(w, data, mode, now, s);
  else if (family === "accessoryRectangular") rectangularWidget(w, data, mode, now, s);
  else homeWidget(w, data, family || "medium", now, s);
  return w;
}

function inlineWidget(w, data, mode, now, s) {
  let text;
  if (mode === "checklist") {
    const c = checklistStatus(data, now);
    text = c.total ? `✓ ${c.done}/${c.total} checklist done` : "No checklist tasks";
  } else if (mode === "anniversary") {
    const x = upcomingAnniversaries(data, now)[0];
    text = x ? `♥ ${x.a.name} ${countdownText(x.days)}` : "No dates added";
  } else if (mode === "reminder") {
    const r = nextReminders(data, now, 1)[0];
    text = r ? `${r.r.title} · ${whenText(r.t, now)}` : "No reminders";
  } else if (!s) text = "No shifts coming up";
  else if (s.start <= now) text = `On shift until ${fmtTime(s.end)}`;
  else text = `Work ${dayName(s.start, now)} ${shiftTimes(s)}`;
  txt(w, text, 14);
}

function circularWidget(w, data, mode, now, s) {
  w.addAccessoryWidgetBackground = true;
  let top, big;
  if (mode === "checklist") {
    const c = checklistStatus(data, now);
    top = "✓"; big = `${c.done}/${c.total}`;
  } else if (mode === "anniversary") {
    const x = upcomingAnniversaries(data, now)[0];
    top = "♥"; big = !x ? "–" : x.days === 0 ? "🎉" : `${x.days}d`;
  } else if (!s) { top = "WORK"; big = "–"; }
  else if (s.start <= now) { top = "UNTIL"; big = fmtTime(s.end); }
  else {
    const d = daysBetween(now, s.start);
    top = d === 0 ? "TODAY" : d === 1 ? "TMRW" : fmtDate(s.start, "EEE").toUpperCase();
    big = fmtTime(s.start);
  }
  w.addSpacer();
  txt(w, top, 10, { semibold: true, center: true, opacity: 0.8 });
  txt(w, big, 15, { bold: true, center: true, scale: 0.5 });
  w.addSpacer();
}

function rectangularWidget(w, data, mode, now, s) {
  if (mode === "checklist") {
    const c = checklistStatus(data, now);
    txt(w, `CHECKLIST  ${c.done}/${c.total}`, 12, { semibold: true, opacity: 0.8 });
    if (!c.remaining.length) txt(w, c.total ? "All done ✓" : "No tasks yet", 15, { bold: true });
    for (const t of c.remaining.slice(0, 2)) txt(w, `○ ${t.title}`, 14);
    return;
  }
  if (mode === "anniversary") {
    txt(w, "COMING UP", 12, { semibold: true, opacity: 0.8 });
    const list = upcomingAnniversaries(data, now).slice(0, 2);
    if (!list.length) txt(w, "No dates added", 14);
    for (const x of list) txt(w, `♥ ${x.a.name} · ${x.days === 0 ? "today 🎉" : x.days + "d"}`, 14);
    return;
  }
  if (mode === "reminder") {
    txt(w, "REMINDERS", 12, { semibold: true, opacity: 0.8 });
    const list = nextReminders(data, now, 2);
    if (!list.length) txt(w, "Nothing coming up", 14);
    for (const y of list) txt(w, `${y.r.title} · ${whenText(y.t, now)}`, 14);
    return;
  }
  const L = shiftLines(s, now);
  txt(w, L.label, 12, { semibold: true, opacity: 0.8 });
  txt(w, L.main, 16, { bold: true, scale: 0.6 });
  const extra = [];
  if (L.sub) extra.push(L.sub);
  const x = upcomingAnniversaries(data, now)[0];
  if (x && x.days <= 60) extra.push(`♥ ${x.days === 0 ? "today" : x.days + "d"}`);
  const c = checklistStatus(data, now);
  if (c.total) extra.push(`✓ ${c.done}/${c.total}`);
  if (extra.length) txt(w, extra.join("  ·  "), 13, { opacity: 0.9 });
}

function homeWidget(w, data, family, now, s) {
  const g = new LinearGradient();
  g.colors = [new Color("#26355D"), new Color("#111827")];
  g.locations = [0, 1];
  w.backgroundGradient = g;
  w.setPadding(14, 14, 14, 14);

  const shiftBlock = (st) => {
    const L = shiftLines(s, now);
    txt(st, `💼 ${L.label}`, 11, { semibold: true, opacity: 0.7 });
    st.addSpacer(2);
    if (L.day) { txt(st, L.day, 20, { bold: true }); txt(st, L.times, 15, { semibold: true }); }
    else txt(st, L.main, 17, { bold: true, lines: 2 });
    if (L.sub) txt(st, L.sub, 11, { opacity: 0.7 });
  };
  const summaryLines = (st) => {
    const x = upcomingAnniversaries(data, now)[0];
    if (x) txt(st, `♥ ${x.a.name} ${x.days === 0 ? "today 🎉" : x.days + "d"}`, 12, { opacity: 0.9 });
    const r = nextReminders(data, now, 1)[0];
    if (r) txt(st, `🔔 ${r.r.title} · ${whenText(r.t, now)}`, 12, { opacity: 0.9 });
    const c = checklistStatus(data, now);
    if (c.total) txt(st, `✓ ${c.done}/${c.total} checklist done`, 12, { opacity: 0.9 });
  };
  const checklistBlock = (st, max) => {
    const c = checklistStatus(data, now);
    txt(st, `✅ TODAY  ${c.done}/${c.total}`, 11, { semibold: true, opacity: 0.7 });
    st.addSpacer(4);
    if (!c.total) txt(st, "Add tasks in the app", 13, { opacity: 0.8 });
    else if (!c.remaining.length) txt(st, "All done! 🎉", 14, { semibold: true });
    const tasks = data.checklist.tasks.slice().sort((a, b) => isDone(data, a, now) - isDone(data, b, now));
    for (const t of tasks.slice(0, max)) {
      const d = isDone(data, t, now);
      txt(st, `${d ? "●" : "○"} ${t.title}`, 13, { opacity: d ? 0.45 : 1 });
    }
  };

  if (family === "small") {
    shiftBlock(w);
    w.addSpacer();
    summaryLines(w);
    return;
  }

  const row = w.addStack();
  row.layoutHorizontally();
  const left = row.addStack(); left.layoutVertically();
  row.addSpacer(12);
  const right = row.addStack(); right.layoutVertically();
  shiftBlock(left);
  left.addSpacer(6);
  const x = upcomingAnniversaries(data, now)[0];
  if (x) txt(left, `♥ ${x.a.name} ${x.days === 0 ? "today 🎉" : x.days + "d"}`, 12, { opacity: 0.9 });
  const r = nextReminders(data, now, 1)[0];
  if (r) txt(left, `🔔 ${r.r.title}`, 12, { opacity: 0.9 });
  left.addSpacer();
  checklistBlock(right, family === "medium" ? 5 : 8);
  right.addSpacer();

  if (family === "large" || family === "extraLarge") {
    w.addSpacer(10);
    txt(w, "📅 UPCOMING SHIFTS", 11, { semibold: true, opacity: 0.7 });
    const list = upcomingShifts(data, now, 21).slice(0, 4);
    if (!list.length) txt(w, "None in the next 3 weeks", 13, { opacity: 0.8 });
    for (const sh of list) txt(w, `${fmtDate(sh.start, "EEE d MMM")}  ${shiftTimes(sh)}${sh.label ? " · " + sh.label : ""}`, 13);
    w.addSpacer(8);
    txt(w, "♥ COMING UP", 11, { semibold: true, opacity: 0.7 });
    const items = [
      ...upcomingAnniversaries(data, now).slice(0, 3).map(y => ({ d: y.days, s: `${y.a.name} · ${countdownText(y.days)}` })),
      ...nextReminders(data, now, 3).map(y => ({ d: daysBetween(now, y.t), s: `🔔 ${y.r.title} · ${whenText(y.t, now)}` })),
    ].sort((a, b) => a.d - b.d).slice(0, 3);
    if (!items.length) txt(w, "Nothing yet", 13, { opacity: 0.8 });
    for (const it of items) txt(w, it.s, 13);
  }
  w.addSpacer();
}

// =====================================================================
// IN-APP SCREEN (quick view; full editing happens in the web app)
// =====================================================================

async function message(title, msg) {
  const a = new Alert(); a.title = title; a.message = msg || ""; a.addAction("OK");
  await a.presentAlert();
}

async function signIn() {
  let email = kcGet(K_EMAIL) || "";
  while (true) {
    const a = new Alert();
    a.title = "Sign in to Life Organiser";
    a.message = "Use the same email and password as the web app.";
    a.addTextField("Email", email);
    a.addSecureTextField("Password");
    a.addAction("Sign in");
    a.addCancelAction("Cancel");
    if ((await a.presentAlert()) === -1) return false;
    email = a.textFieldValue(0).trim();
    const password = a.textFieldValue(1);
    try {
      await authRequest("password", { email, password });
      Keychain.set(K_EMAIL, email);
      Keychain.set(K_PASS, password);
      return true;
    } catch (e) {
      await message("Couldn't sign in", e.message === "Invalid login credentials" ? "That email and password don't match." : e.message);
    }
  }
}

function signOut() {
  for (const k of [K_EMAIL, K_PASS, K_TOKEN]) kcRemove(k);
  try { fm.remove(AUTH_FILE); } catch (e) { /* none */ }
  writeCache({ data: null, rev: 0, syncedRev: -1, syncedAt: 0, migrated: true });
}

function addRow(t, title, subtitle, onTap, o = {}) {
  const r = new UITableRow();
  const c = r.addText(title, subtitle || undefined);
  c.titleFont = o.bold ? Font.semiboldSystemFont(16) : Font.systemFont(16);
  if (o.muted) c.titleColor = Color.gray();
  c.subtitleColor = Color.gray();
  c.subtitleFont = Font.systemFont(13);
  r.height = subtitle ? 58 : 46;
  if (onTap) { r.dismissOnSelect = !!o.dismiss; r.onSelect = onTap; }
  t.addRow(r);
}
function header(t, text) {
  const r = new UITableRow(); r.isHeader = true; r.height = 40;
  r.addText(text).titleFont = Font.semiboldSystemFont(14);
  t.addRow(r);
}

async function appScreen(cache) {
  while (true) {
    let next = null;
    const t = new UITable();
    t.showSeparators = true;
    let busy = false;
    const build = () => {
      t.removeAllRows();
      const d = cache.data, now = new Date(), today = startOfDay(now);
      const top = new UITableRow(); top.height = 76;
      const tc = top.addText("Life Organiser", (cache.offline ? "Offline — showing the last copy on this phone" : fmtDate(now, "EEEE d MMMM")) + ` · build ${SCRIPT_BUILD}`);
      tc.titleFont = Font.boldSystemFont(28); tc.subtitleColor = Color.gray();
      t.addRow(top);

      header(t, "💼 WORK");
      const s = nextShift(d, now);
      if (!s) addRow(t, "No shifts coming up", "Add your roster in the web app");
      else if (s.start <= now) addRow(t, `On shift until ${fmtTime(s.end)}`, s.label || null, null, { bold: true });
      else addRow(t, `Next: ${dayName(s.start, now, true)}, ${shiftTimes(s)}`, s.label || fmtDate(s.start, "EEEE d MMMM"), null, { bold: true });

      const c = checklistStatus(d, today);
      header(t, `✅ TODAY'S CHECKLIST${c.total ? `   ${c.done}/${c.total}` : ""}`);
      for (const task of d.checklist.tasks) {
        const done = isDone(d, task, today);
        addRow(t, `${done ? "✅" : "⬜️"}  ${task.title}`, task.time ? `Nudge at ${fmtTime(atTime(today, task.time))}` : null, async () => {
          if (busy) return;
          busy = true;
          try { await mutateCloud(cache, x => toggleTask(x, task, today)); }
          catch (e) { await message("Not saved", "Couldn't reach the cloud. Check your connection and try again."); }
          busy = false;
          build(); t.reload();
        });
      }
      if (!d.checklist.tasks.length) addRow(t, "No tasks yet", "Add them in the web app", null, { muted: true });

      header(t, "📅 COMING UP");
      const ann = upcomingAnniversaries(d, now).slice(0, 3);
      for (const x of ann) addRow(t, `♥ ${x.a.name}`, `${countdownText(x.days)} · ${fmtDate(x.date, "EEE d MMM")}${annivLabel(x) ? ` · ${annivLabel(x)}` : ""}`);
      const rem = nextReminders(d, now, 3);
      for (const y of rem) addRow(t, `🔔 ${y.r.title}`, whenText(y.t, now) + (y.r.note ? ` · ${y.r.note}` : ""));
      if (!ann.length && !rem.length) addRow(t, "Nothing coming up", null, null, { muted: true });

      if (cache.lastError && Date.now() - cache.lastError.at < 2 * 86400000) {
        header(t, "⚠️ LAST PROBLEM");
        addRow(t, `${cache.lastError.where === "widget" ? "Widget" : "App"} couldn't load · ${fmtTime(new Date(cache.lastError.at))}`, cache.lastError.msg, null, { muted: true });
      }
      header(t, "⚙️ MORE");
      addRow(t, "Open the Life Organiser app", "Opens in Chrome to edit shifts, dates, reminders and tasks", () => { next = "open"; }, { dismiss: true });
      addRow(t, "Sync now", "Fetch the latest and re-plan notifications", () => { next = "sync"; }, { dismiss: true });
      addRow(t, "How to add the widget", null, () => { next = "help"; }, { dismiss: true });
      addRow(t, "Sign out of this phone", (kcGet(K_EMAIL) || ""), () => { next = "signout"; }, { dismiss: true, muted: true });
    };
    build();
    await t.present(false);
    if (!next) return;
    if (next === "open") { Safari.open(APP_URL.replace(/^https:\/\//, "googlechromes://")); return; }  // opens in Chrome
    if (next === "sync") {
      try { const fresh = await getData(); Object.assign(cache, fresh); const n = await maybeSyncNotifications(cache, true); await message("Up to date", `${n} notifications planned for the next ${NOTIF_WINDOW_DAYS} days.`); }
      catch (e) { await message("Couldn't sync", e.message); }
    }
    if (next === "help") await widgetHelp();
    if (next === "signout") { signOut(); await message("Signed out", "Run the script again to sign in."); return "signedout"; }
  }
}

async function widgetHelp() {
  await message("Adding the widget",
    "LOCK SCREEN\n" +
    "1. Press and hold the Lock Screen.\n" +
    "2. Tap Customize → Lock Screen, then tap the area under the clock.\n" +
    "3. Choose Scriptable and add the wide widget.\n" +
    "4. Tap the new widget → Script → Life Organiser.\n\n" +
    "HOME SCREEN\n" +
    "Press and hold the Home Screen → Edit → Add Widget → Scriptable. Pick a size, then press and hold it → Edit Widget → Script → Life Organiser.\n\n" +
    "Leave Parameter empty for your next shift, or type checklist, anniversary or reminder.\n\n" +
    "Changes you make in the web app reach the widget the next time iOS refreshes it, usually within 15–30 minutes. Open this script to update at once.");
}

function messageWidget(text) {
  const w = new ListWidget();
  const t = w.addText(text);
  t.font = Font.systemFont(13);
  t.minimumScaleFactor = 0.7;
  w.url = appURL();
  return w;
}

// =====================================================================
// MAIN
// =====================================================================

async function main() {
  if (SUPABASE_URL.startsWith("__")) {
    if (config.runsInWidget) Script.setWidget(messageWidget("Copy the script again from the web app's iPhone widget page."));
    else await message("Script not linked", "Copy this script from the web app (Settings → iPhone Lock Screen widget). That copy is linked to your account.");
    return;
  }

  if (config.runsInWidget) {
    let cache;
    try { cache = await getData(); }
    catch (e) {
      Script.setWidget(messageWidget(e instanceof NeedsSignIn ? "Life Organiser: tap to sign in"
        : `Life Organiser can't load yet. Tap to open.\n${String(e.message || e).slice(0, 80)}`));
      return;
    }
    Script.setWidget(buildWidget(cache.data, config.widgetFamily, args.widgetParameter));
    try { await maybeSyncNotifications(cache, false); } catch (e) { /* not allowed from widgets on some iOS versions */ }
    return;
  }

  let cache;
  while (true) {
    try { cache = await getData(); break; }
    catch (e) {
      if (e instanceof NeedsSignIn) { if (!(await signIn())) return; continue; }
      const a = new Alert();
      a.title = "Couldn't load your data";
      a.message = `${String(e.message || e)}\n\nIf this keeps happening, send this message to Claude.`;
      a.addAction("Try again");
      a.addAction("Sign in again");
      a.addCancelAction("Close");
      const i = await a.presentAlert();
      if (i === 0) continue;
      if (i === 1) { signOut(); if (!(await signIn())) return; continue; }
      return;
    }
  }
  if (!cache.offline) { try { await migrateOldData(cache); } catch (e) { console.error(e); } }
  const result = await appScreen(cache);
  if (result === "signedout") return;
  try { await maybeSyncNotifications(cache, true); } catch (e) { console.error(e); }
}

await main();
Script.complete();
