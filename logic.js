// Shared planning logic: dates, shifts, special dates, reminders, checklist.
// The data shape matches the Scriptable widget script, so both read the same cloud data.

export const pad = n => String(n).padStart(2, "0");
export const mod = (a, n) => ((a % n) + n) % n;
export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

export function defaultData() {
  return {
    version: 1,
    settings: { shiftReminderMins: 60, morningSummaryTime: "07:30", checklistCheckinTime: "19:00", anniversaryReminderTime: "09:00" },
    roster: { startDate: null, days: new Array(14).fill(null) },
    extraShifts: [], droppedShifts: [], anniversaries: [], reminders: [],
    checklist: {
      tasks: [{ id: uid(), title: "Make my bed", time: null }, { id: uid(), title: "Go for a walk", time: null }],
      done: {},
    },
  };
}

export function normalise(d) {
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

export function prune(data, now) {
  const cutoff = ymd(addDays(startOfDay(now), -31));
  data.extraShifts = data.extraShifts.filter(e => e.date >= cutoff);
  data.droppedShifts = data.droppedShifts.filter(k => k >= cutoff);
  for (const k of Object.keys(data.checklist.done)) if (k < cutoff) delete data.checklist.done[k];
  data.reminders = data.reminders.filter(r => r.repeat !== "none" || r.when > now.getTime() - 7 * 86400000);
}

// ---------- dates ----------
export function ymd(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
export function parseYmd(s) { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); }
export function startOfDay(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
export function addDays(d, n) { const r = new Date(d.getTime()); r.setDate(r.getDate() + n); return r; }
export function daysBetween(a, b) { return Math.round((startOfDay(b) - startOfDay(a)) / 86400000); }
export function atTime(day, hhmm) { const [h, m] = hhmm.split(":").map(Number); return new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m); }
export function hhmmOf(d) { return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }

const tf = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
export function fmtTime(d) {
  return tf.format(d).replace(/\s?([ap])\.?\s?m\.?/i, (x, p) => p.toLowerCase() + "m").replace(/:00(?=[ap]m)/, "");
}
export function fmtHHMM(hhmm) { return fmtTime(atTime(new Date(), hhmm)); }
const fmts = {};
export function fmtDate(d, opts) {
  const k = JSON.stringify(opts);
  return (fmts[k] ||= new Intl.DateTimeFormat(undefined, opts)).format(d);
}
export const F = {
  wd: { weekday: "short" }, wdLong: { weekday: "long" },
  short: { weekday: "short", day: "numeric", month: "short" },
  long: { weekday: "long", day: "numeric", month: "long" },
  full: { weekday: "short", day: "numeric", month: "short", year: "numeric" },
  dm: { day: "numeric", month: "short" },
};
export function dayName(d, ref, long) {
  const n = daysBetween(ref, d);
  if (n === 0) return "Today";
  if (n === 1) return "Tomorrow";
  if (n > 1 && n < 7) return fmtDate(d, long ? F.wdLong : F.wd);
  return fmtDate(d, F.short);
}
export function whenText(d, ref) { return `${dayName(d, ref)} ${fmtTime(d)}`; }
export function ordinal(n) { const s = ["th", "st", "nd", "rd"], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); }
export function countdownText(days) { return days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`; }

// ---------- shifts ----------
export function rosterShiftFor(data, day) {
  const r = data.roster;
  if (!r.startDate) return null;
  return r.days[mod(daysBetween(parseYmd(r.startDate), day), 14)] || null;
}
export function makeShift(day, t, source, id) {
  const start = atTime(day, t.start);
  let end = atTime(day, t.end);
  if (end <= start) end = addDays(end, 1);
  return { start, end, label: t.label || "", source, id: id || null, dateKey: ymd(day) };
}
export function shiftsOnDay(data, day) {
  const key = ymd(day), out = [];
  const rs = rosterShiftFor(data, day);
  if (rs && !data.droppedShifts.includes(key)) out.push(makeShift(day, rs, "roster"));
  for (const e of data.extraShifts) if (e.date === key) out.push(makeShift(day, e, "extra", e.id));
  return out.sort((a, b) => a.start - b.start);
}
export function upcomingShifts(data, now, days) {
  const out = [], today = startOfDay(now);
  for (let i = -1; i <= days; i++) for (const s of shiftsOnDay(data, addDays(today, i))) if (s.end > now) out.push(s);
  return out.sort((a, b) => a.start - b.start);
}
export function nextShift(data, now) { return upcomingShifts(data, now, 62)[0] || null; }
export function shiftTimes(s) { return `${fmtTime(s.start)}–${fmtTime(s.end)}`; }
export function timesOf(t) { return `${fmtHHMM(t.start)}–${fmtHHMM(t.end)}`; }
export function shiftHours(t) { let m = (atTime(new Date(2000, 0, 1), t.end) - atTime(new Date(2000, 0, 1), t.start)) / 60000; if (m <= 0) m += 1440; return m / 60; }

// ---------- special dates ----------
function anniversaryIn(orig, year) {
  const m = orig.getMonth(), last = new Date(year, m + 1, 0).getDate();
  return new Date(year, m, Math.min(orig.getDate(), last));
}
export function nextAnniversary(a, now) {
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
export function annivLabel(x) {
  if (!x.months) return "";
  if (!x.monthly) return `${ordinal(x.years)} year`;
  if (x.months % 12 === 0) return `${x.years} year${x.years === 1 ? "" : "s"}`;
  return `${x.months} month${x.months === 1 ? "" : "s"}`;
}
// Time since a date, as years, months and days, plus the total number of days.
export function elapsedSince(dateStr, now) {
  const o = parseYmd(dateStr), t = startOfDay(now);
  const total = daysBetween(o, t);
  if (total < 0) return { future: true, total: -total };
  // Whole months first (the 31st counts as the last day of shorter months), then the days left over.
  const addM = n => { const mo = o.getMonth() + n, last = new Date(o.getFullYear(), mo + 1, 0).getDate(); return new Date(o.getFullYear(), mo, Math.min(o.getDate(), last)); };
  let months = (t.getFullYear() - o.getFullYear()) * 12 + t.getMonth() - o.getMonth();
  while (months > 0 && addM(months) > t) months--;
  const d = daysBetween(addM(months), t);
  return { y: Math.floor(months / 12), m: months % 12, d, total };
}
export function elapsedText(e) {
  if (e.future) return `Starts in ${e.total} day${e.total === 1 ? "" : "s"}`;
  if (!e.total) return "Starts today";
  const parts = [[e.y, "year"], [e.m, "month"], [e.d, "day"]].filter(p => p[0]).map(([n, w]) => `${n} ${w}${n === 1 ? "" : "s"}`);
  const words = parts.length > 1 ? parts.slice(0, -1).join(", ") + " and " + parts[parts.length - 1] : parts[0];
  return `It's been ${words}` + (e.y || e.m ? ` · ${e.total.toLocaleString()} days` : "");
}
export function upcomingAnniversaries(data, now) {
  return data.anniversaries.map(a => nextAnniversary(a, now)).sort((x, y) => x.days - y.days);
}

// ---------- reminders ----------
export const REPEATS = [["none", "Doesn't repeat"], ["daily", "Every day"], ["weekly", "Every week"], ["monthly", "Every month"], ["yearly", "Every year"]];
export function repeatLabel(k) { return (REPEATS.find(r => r[0] === k) || REPEATS[0])[1]; }
function addMonthsClamped(b, n) {
  const y = b.getFullYear(), m = b.getMonth() + n, last = new Date(y, m + 1, 0).getDate();
  return new Date(y, m, Math.min(b.getDate(), last), b.getHours(), b.getMinutes());
}
export function occurrence(r, n) {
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
  for (let g = 0; g < 1000; g++, n++) { const t = occurrence(r, n); if (!t) return null; if (t >= from) return n; }
  return null;
}
export function nextOccurrence(r, from) { const n = firstIndexFrom(r, from); return n === null ? null : occurrence(r, n); }
export function nextReminders(data, now, count) {
  return data.reminders.map(r => ({ r, t: nextOccurrence(r, now) })).filter(x => x.t).sort((a, b) => a.t - b.t).slice(0, count);
}

// ---------- checklist ----------
export function isDone(data, task, day) { return (data.checklist.done[ymd(day)] || []).includes(task.id); }
export function toggleTask(data, taskId, day) {
  const k = ymd(day), list = data.checklist.done[k] || [];
  const i = list.indexOf(taskId);
  if (i >= 0) list.splice(i, 1); else list.push(taskId);
  data.checklist.done[k] = list;
}
export function checklistStatus(data, day) {
  const tasks = data.checklist.tasks;
  const remaining = tasks.filter(t => !isDone(data, t, day));
  return { total: tasks.length, done: tasks.length - remaining.length, remaining };
}

// Accepts 7, 7am, 7:30, 0730, 15:30, 3:30pm
export function parseTime(s) {
  if (!s) return null;
  s = s.trim().toLowerCase().replace(/\s+/g, "").replace(/\./g, ":");
  const m = s.match(/^(\d{1,2})(?::?(\d{2}))?(am|pm|a|p)?$/);
  if (!m) return null;
  let h = Number(m[1]); const mi = m[2] ? Number(m[2]) : 0;
  if (m[3]) { if (h < 1 || h > 12) return null; if (m[3][0] === "p" && h !== 12) h += 12; if (m[3][0] === "a" && h === 12) h = 0; }
  if (h > 23 || mi > 59) return null;
  return `${pad(h)}:${pad(mi)}`;
}
