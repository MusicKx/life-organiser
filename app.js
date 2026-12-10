import * as L from "./logic.js";
import { makeStore, configured } from "./store.js";
import { SUPABASE_URL, SUPABASE_KEY } from "./config.js";
import { BUILD, BUILD_DATE } from "./version.js";

const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const clone = o => JSON.parse(JSON.stringify(o));
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

const S = { latest: null, data: null, rev: 0, user: null, queue: [], syncing: false, status: "loading", shiftSpan: 28, deferred: false };
let store;

// ===================================================================== sync

const CACHE = "lo-cache";
function writeCache() {
  try { localStorage.setItem(CACHE, JSON.stringify({ uid: S.user.id, data: S.data, rev: S.rev, dirty: S.queue.length > 0 })); } catch (e) { /* ignore */ }
}
function readCache() { try { return JSON.parse(localStorage.getItem(CACHE)); } catch (e) { return null; } }

function setStatus(s, err) {
  S.status = s;
  const box = $("#err-banner");
  if (box) {
    if (s === "offline" && err) {
      const msg = err.message || err.error_description || String(err);
      const net = /fetch|network|load failed/i.test(msg);
      box.innerHTML = `<p class="banner">${net ? "Can't reach the internet right now. Your changes are kept and will sync." : "Couldn't load or save your data. Send Claude this message:"}<br><code>${esc(msg)}${err.code ? " (" + esc(err.code) + ")" : ""}</code></p>`;
    } else if (s !== "offline") box.innerHTML = "";
  }
  const el = $("#sync");
  if (!el) return;
  const t = { ok: "Synced", saving: "Saving…", offline: "Offline · will sync", demo: "Demo mode", loading: "Loading…" }[s];
  el.textContent = t;
  el.dataset.s = s;
}

async function refresh() {
  if (S.queue.length) return kick();
  try {
    let row = await store.load();
    if (!row) {
      const fresh = L.defaultData();
      try { row = { data: fresh, rev: await store.create(fresh) }; }
      catch (e) { row = await store.load(); if (!row) throw e; }
    }
    if (row.rev !== S.rev || !S.data) { S.data = L.normalise(row.data); S.rev = row.rev; writeCache(); render(); }
    setStatus(store.demo ? "demo" : "ok");
  } catch (e) {
    console.error(e);
    setStatus("offline", e);
  }
}

// Every change goes through mutate(): applied here at once, then saved. If another device
// saved in between, the change is re-applied on top of the newer data, so nothing is lost.
function mutate(fn, toastText) {
  const before = clone(S.data);
  fn(S.data);
  S.queue.push(fn);
  writeCache();
  render();
  if (toastText) toast(toastText, () => mutate(d => { for (const k of Object.keys(d)) delete d[k]; Object.assign(d, clone(before)); }));
  kick();
}

async function kick() {
  if (S.syncing) return;
  S.syncing = true;
  setStatus("saving");
  try {
    for (let attempt = 0; S.queue.length && attempt < 6; attempt++) {
      const n = S.queue.length;
      const payload = clone(S.data);
      const newRev = await store.update(payload, S.rev);
      if (newRev != null) { S.rev = newRev; S.queue.splice(0, n); writeCache(); continue; }
      const row = await store.load();
      const d = L.normalise(row.data);
      for (const fn of S.queue) fn(d);
      S.data = d; S.rev = row.rev;
      render();
    }
    setStatus(S.queue.length ? "offline" : store.demo ? "demo" : "ok");
  } catch (e) {
    console.error(e);
    setStatus("offline", e);
  } finally {
    S.syncing = false;
  }
}

function onRemote(row) {
  if (!row || S.queue.length || row.rev <= S.rev) return;
  S.data = L.normalise(row.data); S.rev = row.rev;
  writeCache(); render();
}

// ===================================================================== shell

const NAV = [
  ["today", "Today", '<path d="M4 11.5 12 5l8 6.5V20h-5v-5H9v5H4z"/>'],
  ["shifts", "Shifts", '<rect x="3.5" y="7" width="17" height="12" rx="2"/><path d="M9 7V5h6v2M3.5 12h17"/>'],
  ["dates", "Dates", '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>'],
  ["reminders", "Reminders", '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20.5h4"/>'],
  ["checklist", "Checklist", '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="m8 12 3 3 5-6"/>'],
  ["settings", "Settings", '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1"/>'],
];
const VIEWS = {
  today: vToday, shifts: vShifts, roster: vRoster, dates: vDates, reminders: vReminders,
  checklist: vChecklist, settings: vSettings, widget: vWidget,
};
const PARENT = { roster: "shifts", widget: "settings" };
const icon = p => `<svg viewBox="0 0 24 24" aria-hidden="true">${p}</svg>`;

function view() { const v = location.hash.slice(1); return VIEWS[v] ? v : "today"; }

function shell() {
  document.body.innerHTML = `
  <div class="app">
    <nav class="side" aria-label="Sections">
      <div class="brand"><span class="logo"></span>Life Organiser</div>
      ${NAV.map(([k, t, p]) => `<a href="#${k}" data-nav="${k}">${icon(p)}<span>${t}</span></a>`).join("")}
      <p class="who" id="who"></p>
    </nav>
    <div class="main-col">
      <header class="top">
        <div><p class="today-date" id="todayDate"></p><h1 id="title">Today</h1></div>
        <div class="top-r"><span class="sync" id="sync"></span><a class="gear" href="#settings" aria-label="Settings">${icon(NAV[5][2])}</a></div>
      </header>
      <div id="demo"></div><div id="err-banner"></div>
      <main id="main" tabindex="-1"></main>
    </div>
    <nav class="tabs" aria-label="Sections">
      ${NAV.slice(0, 5).map(([k, t, p]) => `<a href="#${k}" data-nav="${k}">${icon(p)}<span>${t}</span></a>`).join("")}
    </nav>
  </div>
  <dialog id="dlg"></dialog>
  <div class="toast" id="toast" role="status" aria-live="polite"></div>`;
  if (store.demo) $("#demo").innerHTML = `<p class="banner">Demo mode: changes are saved in this browser only, until the cloud is connected.</p>`;
  $("#who").textContent = store.demo ? "" : S.user.email;
  setStatus(S.status);
}

function isEditing() {
  const a = document.activeElement;
  return a && $("#main")?.contains(a) && /INPUT|TEXTAREA|SELECT/.test(a.tagName);
}

function render(force) {
  if (!S.data || !$("#main")) return;
  if (!force && isEditing()) { S.deferred = true; return; }
  S.deferred = false;
  const v = view(), active = PARENT[v] || v;
  const titles = { today: "Today", shifts: "Shifts", roster: "Fortnightly roster", dates: "Special dates", reminders: "Reminders", checklist: "Daily checklist", settings: "Settings", widget: "iPhone widget" };
  $("#title").textContent = titles[v];
  document.title = `${titles[v]} · Life Organiser`;
  $("#todayDate").textContent = L.fmtDate(new Date(), L.F.long);
  document.querySelectorAll("[data-nav]").forEach(a => a.toggleAttribute("aria-current", a.dataset.nav === active));
  $("#main").innerHTML = VIEWS[v]();
  if (v === "widget") fillWidgetScript();
}

function buildLine() {
  const when = L.fmtDate(L.parseYmd(BUILD_DATE), L.F.dm);
  if (S.latest && S.latest > BUILD) {
    return `<p class="build update">Build ${BUILD} · build ${S.latest} is available <button type="button" class="btn sm" data-act="forceUpdate">Update now</button></p>`;
  }
  return `<p class="build">Build ${BUILD} · ${when}${S.latest === BUILD ? " · latest" : ""}</p>`;
}
// Throws away the saved app files and reloads, so the newest build loads.
async function forceUpdate() {
  try { const reg = await navigator.serviceWorker?.getRegistration(); await reg?.update(); } catch (e) { /* ignore */ }
  try { for (const k of await caches.keys()) await caches.delete(k); } catch (e) { /* ignore */ }
  location.reload();
}
async function checkLatest() {
  try {
    const v = await (await fetch(`version.json?t=${Date.now()}`, { cache: "no-store" })).json();
    if (!v || !v.build) return;
    if (v.build !== S.latest) { S.latest = v.build; render(); }
    // A newer build is out: switch to it straight away, unless you're in the middle of something.
    const key = "lo-auto-update-" + v.build;
    if (v.build > BUILD && !S.queue.length && !$("#dlg")?.open && !isEditing() && !sessionStorage.getItem(key)) {
      sessionStorage.setItem(key, "1");
      forceUpdate();
    }
  } catch (e) { /* offline */ }
}

let toastTimer;
function toast(text, undo) {
  const t = $("#toast");
  t.innerHTML = `<span>${esc(text)}</span>${undo ? '<button type="button" id="undo">Undo</button>' : ""}`;
  t.classList.add("show");
  if (undo) $("#undo").onclick = () => { t.classList.remove("show"); undo(); };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 5000);
}

// ===================================================================== dialogs

function dialog(title, body, { onSubmit, submit = "Save", extra = "" } = {}) {
  const dlg = $("#dlg");
  dlg.innerHTML = `<form class="dlg" novalidate>
      <header><h2>${esc(title)}</h2><button type="button" class="x" data-close aria-label="Close">×</button></header>
      <div class="dlg-body">${body}</div>
      ${onSubmit || extra ? `<footer>${extra}<span class="sp"></span>${onSubmit ? `<button type="button" class="btn ghost" data-close>Cancel</button><button class="btn">${submit}</button>` : ""}</footer>` : ""}
    </form>`;
  const form = dlg.querySelector("form");
  form.onsubmit = e => {
    e.preventDefault();
    if (!form.checkValidity()) { form.reportValidity(); return; }
    if (onSubmit && onSubmit(new FormData(form), form) === false) return;
    dlg.close();
  };
  dlg.querySelectorAll("[data-close]").forEach(b => b.onclick = () => dlg.close());
  dlg.showModal();
  const first = dlg.querySelector("[autofocus]");
  if (first) first.focus();
  return dlg;
}
const closeDialog = () => $("#dlg").open && $("#dlg").close();

function shiftFields(init = {}) {
  return `<div class="row2">
      <label>Start<input type="time" name="start" required value="${esc(init.start || "")}"></label>
      <label>Finish<input type="time" name="end" required value="${esc(init.end || "")}"></label>
    </div>
    <label>Note <span class="opt">optional</span><input name="label" maxlength="40" placeholder="e.g. Overtime, Nights" value="${esc(init.label || "")}"></label>
    <p class="hint">A finish time earlier than the start counts as an overnight shift.</p>`;
}
const readShift = f => ({ start: f.get("start"), end: f.get("end"), label: (f.get("label") || "").trim() });
// New shifts start with the times of the last shift you added or edited (synced across devices).
function lastShiftTimes() {
  const e = S.data.extraShifts[S.data.extraShifts.length - 1];
  const t = S.data.settings.lastShift || e || S.data.roster.days.find(Boolean) || { start: "09:00", end: "17:00" };
  return { start: t.start, end: t.end };
}
function rememberTimes(d, v) { d.settings.lastShift = { start: v.start, end: v.end }; }

// ===================================================================== TODAY

function dur(mins) {
  if (mins < 60) return plural(mins, "min");
  const h = Math.floor(mins / 60), m = mins % 60;
  return m ? `${h} h ${m} min` : plural(h, "hour");
}

function vToday() {
  const d = S.data, now = new Date(), today = L.startOfDay(now);
  const s = L.nextShift(d, now);
  let hero;
  if (!d.roster.startDate && !d.extraShifts.length) {
    hero = `<section class="hero"><p class="eyebrow">Work</p><h2>Add your roster</h2>
      <p class="hero-sub">Enter your fortnightly pattern once and it repeats by itself.</p>
      <a class="btn light" href="#roster">Set up roster</a></section>`;
  } else if (!s) {
    hero = `<section class="hero"><p class="eyebrow">Work</p><h2>No shifts coming up</h2><p class="hero-sub">Nothing in the next two months.</p><a class="btn light" href="#shifts">See shifts</a></section>`;
  } else {
    const on = s.start <= now;
    const mins = Math.max(1, Math.round(((on ? s.end : s.start) - now) / 60000));
    const rel = on ? `Finishes in ${dur(mins)}` : mins < 1440 ? `Starts in ${dur(mins)}` : L.fmtDate(s.start, L.F.long);
    hero = `<section class="hero"><p class="eyebrow">${on ? "On shift now" : "Next shift"}</p>
      <h2>${on ? `Until ${L.fmtTime(s.end)}` : esc(L.dayName(s.start, now, true))}</h2>
      ${on ? "" : `<p class="hero-times">${L.shiftTimes(s)}</p>`}
      <p class="hero-sub">${rel}${s.label ? ` · ${esc(s.label)}` : ""}</p>
      <a class="btn light" href="#shifts">All shifts</a></section>`;
  }

  const strip = Array.from({ length: 7 }, (_, i) => {
    const day = L.addDays(today, i), sh = L.shiftsOnDay(d, day);
    return `<button type="button" class="sday ${sh.length ? "work" : ""} ${i === 0 ? "is-today" : ""}" data-act="day" data-date="${L.ymd(day)}">
      <span>${i === 0 ? "Today" : L.fmtDate(day, L.F.wd)}</span><b>${day.getDate()}</b>
      <small>${sh.length ? L.fmtTime(sh[0].start) : "Off"}</small></button>`;
  }).join("");

  const c = L.checklistStatus(d, today);
  const checks = d.checklist.tasks.map(t => checkItem(t, today)).join("");
  const pct = c.total ? Math.round(c.done / c.total * 100) : 0;

  const items = [
    ...L.upcomingAnniversaries(d, now).filter(x => x.days <= 60).map(x => ({ days: x.days, html: upRow("heart", x.a.name, `${L.fmtDate(x.date, L.F.short)}${L.annivLabel(x) ? ` · ${L.annivLabel(x)}` : ""}`, x.days === 0 ? "Today" : `${x.days} d`, "editDate", x.a.id) })),
    ...L.nextReminders(d, now, 6).filter(x => L.daysBetween(now, x.t) <= 30).map(x => ({ days: L.daysBetween(now, x.t), html: upRow("bell", x.r.title, L.whenText(x.t, now), L.daysBetween(now, x.t) === 0 ? L.fmtTime(x.t) : `${L.daysBetween(now, x.t)} d`, "editReminder", x.r.id) })),
  ].sort((a, b) => a.days - b.days).slice(0, 6);

  return `<div class="today-grid">
    ${hero}
    <section class="card checklist-card">
      <div class="card-h"><h2>Today's checklist</h2><span class="count">${c.done}/${c.total}</span></div>
      <div class="bar" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><i style="width:${pct}%"></i></div>
      ${c.total && !c.remaining.length ? `<p class="all-done">All done for today. Nice work.</p>` : ""}
      <div class="checks">${checks || `<p class="muted">No tasks yet.</p>`}</div>
      <a class="link" href="#checklist">Edit tasks</a>
    </section>
    <section class="card week-card">
      <div class="card-h"><h2>Next 7 days</h2><a class="link" href="#shifts">Shifts</a></div>
      <div class="strip">${strip}</div>
    </section>
    <section class="card up-card">
      <div class="card-h"><h2>Coming up</h2></div>
      ${items.length ? `<ul class="uplist">${items.map(i => i.html).join("")}</ul>` : `<p class="muted">No special dates or reminders in the next month.</p>`}
      <div class="btnrow"><button type="button" class="btn ghost sm" data-act="addDate">Add a date</button><button type="button" class="btn ghost sm" data-act="addReminder">Add a reminder</button></div>
    </section>
  </div>${buildLine()}`;
}

function checkItem(t, day) {
  const done = L.isDone(S.data, t, day);
  return `<label class="check ${done ? "done" : ""}"><input type="checkbox" data-change="tick" data-id="${esc(t.id)}" data-date="${L.ymd(day)}" ${done ? "checked" : ""}>
    <span class="box"></span><span class="ct">${esc(t.title)}</span>${t.time ? `<small>${L.fmtHHMM(t.time)}</small>` : ""}</label>`;
}
const IC = { heart: NAV[2][2], bell: NAV[3][2] };
function upRow(kind, title, sub, pill, act, id) {
  return `<li><button type="button" class="uprow" data-act="${act}" data-id="${esc(id)}"><span class="ic ${kind}">${icon(IC[kind])}</span>
    <span class="ut"><b>${esc(title)}</b><small>${esc(sub)}</small></span><span class="pill">${esc(pill)}</span></button></li>`;
}

// ===================================================================== SHIFTS

function vShifts() {
  const d = S.data, now = new Date(), today = L.startOfDay(now);
  const top = `<div class="toolbar"><button type="button" class="btn" data-act="addShift">Add a shift</button><a class="btn ghost" href="#roster">Fortnightly roster</a></div>`;
  if (!d.roster.startDate && !d.extraShifts.length) {
    return top + `<section class="card empty"><h2>No shifts yet</h2><p>Start with your fortnightly roster. You can still add, drop or change single shifts after that.</p><a class="btn" href="#roster">Set up roster</a></section>`;
  }
  let html = top, group = null;
  const groups = [];
  for (let i = 0; i < S.shiftSpan; i++) {
    const day = L.addDays(today, i);
    if (i === 0 || day.getDay() === 1) { group = { start: day, rows: [], mins: 0 }; groups.push(group); }
    const key = L.ymd(day), sh = L.shiftsOnDay(d, day);
    const rs = L.rosterShiftFor(d, day), dropped = rs && d.droppedShifts.includes(key);
    sh.forEach(x => group.mins += (x.end - x.start) / 60000);
    const chips = sh.map(x => `<span class="chip ${x.source}">${L.shiftTimes(x)}${x.label ? ` · ${esc(x.label)}` : ""}${x.source === "extra" ? `<em>extra</em>` : ""}</span>`).join("")
      + (dropped ? `<span class="chip dropped">${L.timesOf(rs)}<em>dropped</em></span>` : "");
    group.rows.push(`<button type="button" class="dayrow ${sh.length ? "work" : ""} ${i === 0 ? "is-today" : ""}" data-act="day" data-date="${key}">
      <span class="dn"><b>${i === 0 ? "Today" : i === 1 ? "Tomorrow" : L.fmtDate(day, L.F.wd)}</b><small>${L.fmtDate(day, L.F.dm)}</small></span>
      <span class="chips">${chips || `<span class="off">Off</span>`}</span><span class="chev">›</span></button>`);
  }
  groups.forEach((g, gi) => {
    const label = gi === 0 ? "This week" : gi === 1 ? "Next week" : `Week of ${L.fmtDate(g.start, L.F.dm)}`;
    html += `<section class="week"><div class="week-h"><h2>${label}</h2><span>${g.mins ? `${+(g.mins / 60).toFixed(1)} hours` : "No shifts"}</span></div>${g.rows.join("")}</section>`;
  });
  html += `<button type="button" class="btn ghost wide" data-act="moreShifts">${S.shiftSpan < 84 ? "Show 2 more weeks" : "Show fewer"}</button>`;
  return html;
}

function dayDialog(key) {
  const d = S.data, day = L.parseYmd(key);
  const rs = L.rosterShiftFor(d, day), dropped = d.droppedShifts.includes(key);
  const extras = d.extraShifts.filter(e => e.date === key);
  let body = "";
  if (rs) {
    body += `<div class="dshift ${dropped ? "is-dropped" : ""}"><div><small>From your roster</small><b>${L.timesOf(rs)}</b>${rs.label ? `<span>${esc(rs.label)}</span>` : ""}${dropped ? `<span class="tag">Dropped</span>` : ""}</div>
      <div class="acts">${dropped ? `<button type="button" class="btn sm" data-act="restoreShift" data-date="${key}">Restore</button>`
        : `<button type="button" class="btn ghost sm" data-act="changeRostered" data-date="${key}">Change times</button><button type="button" class="btn danger sm" data-act="dropShift" data-date="${key}">Drop</button>`}</div></div>`;
  }
  for (const e of extras) {
    body += `<div class="dshift"><div><small>Extra shift</small><b>${L.timesOf(e)}</b>${e.label ? `<span>${esc(e.label)}</span>` : ""}</div>
      <div class="acts"><button type="button" class="btn ghost sm" data-act="editExtra" data-id="${esc(e.id)}">Edit</button><button type="button" class="btn danger sm" data-act="removeExtra" data-id="${esc(e.id)}">Remove</button></div></div>`;
  }
  if (!rs && !extras.length) body += `<p class="muted">Day off.</p>`;
  body += `<h3 class="sub">Add a shift on this day</h3>${shiftFields(lastShiftTimes())}`;
  dialog(L.fmtDate(day, L.F.long), body, {
    submit: "Add shift",
    onSubmit: f => { const v = readShift(f); mutate(x => { x.extraShifts.push({ id: L.uid(), date: key, ...v }); rememberTimes(x, v); }, "Shift added"); },
  });
}

// ===================================================================== ROSTER

function vRoster() {
  const r = S.data.roster, today = L.startOfDay(new Date());
  let html = `<a class="back" href="#shifts">‹ Shifts</a>
    <section class="card"><h2>When does Week 1 start?</h2>
      <p class="muted">Pick the first day of any Week 1 of your roster, past or future. For example, the Monday your current fortnight began.</p>
      <label class="inline">First day of Week 1<input type="date" data-change="rosterStart" value="${esc(r.startDate || "")}"></label>`;
  if (!r.startDate) return html + `</section>`;
  const start = L.parseYmd(r.startDate);
  const pos = L.mod(L.daysBetween(start, today), 14);
  const cycle = L.addDays(today, -pos);
  html += `<p class="now-week">Right now you're in <b>Week ${pos < 7 ? 1 : 2}</b>.</p></section>`;
  for (let w = 0; w < 2; w++) {
    let mins = 0;
    const rows = Array.from({ length: 7 }, (_, j) => {
      const i = w * 7 + j, sh = r.days[i], date = L.addDays(cycle, i);
      if (sh) mins += L.shiftHours(sh) * 60;
      return `<div class="rrow ${sh ? "on" : ""}">
        <label class="switch"><input type="checkbox" data-change="rosterOn" data-idx="${i}" ${sh ? "checked" : ""}><span class="knob"></span>
          <span class="rd"><b>${L.fmtDate(date, L.F.wdLong)}</b><small>${L.fmtDate(date, L.F.dm)}</small></span></label>
        ${sh ? `<span class="rt"><input type="time" aria-label="Start" data-change="rosterField" data-f="start" data-idx="${i}" value="${sh.start}">
          <span>–</span><input type="time" aria-label="Finish" data-change="rosterField" data-f="end" data-idx="${i}" value="${sh.end}"></span>
          <input class="rn" aria-label="Note" placeholder="Note" maxlength="40" data-change="rosterField" data-f="label" data-idx="${i}" value="${esc(sh.label || "")}">`
          : `<span class="off">Day off</span>`}
      </div>`;
    }).join("");
    html += `<section class="card roster-week"><div class="card-h"><h2>Week ${w + 1}${(pos < 7 ? 0 : 1) === w ? `<span class="tag now">This week</span>` : ""}</h2><span class="count">${+(mins / 60).toFixed(1)} h</span></div>${rows}</section>`;
  }
  html += `<div class="toolbar"><button type="button" class="btn ghost" data-act="copyWeek">Copy Week 1 to Week 2</button><button type="button" class="btn ghost danger-t" data-act="clearRoster">Clear roster</button></div>`;
  return html;
}

// ===================================================================== SPECIAL DATES

function vDates() {
  const list = L.upcomingAnniversaries(S.data, new Date());
  const cards = list.map(x => `<button type="button" class="dcard" data-act="editDate" data-id="${esc(x.a.id)}">
      <span class="dnum">${x.days === 0 ? "<b>Today</b>" : `<b>${x.days}</b><small>${x.days === 1 ? "day" : "days"}</small>`}</span>
      <span class="dtext"><b>${esc(x.a.name)}</b><small>${L.fmtDate(x.date, L.F.full)}${L.annivLabel(x) ? ` · ${L.annivLabel(x)}` : ""}</small>${x.monthly ? `<span class="tag every">Every month</span>` : ""}
      <small class="since">${L.elapsedText(L.elapsedSince(x.a.date, new Date()))}</small>
      <small class="muted">${x.a.remindDays.length ? "Reminders " + x.a.remindDays.map(n => n === 0 ? "on the day" : `${n} d before`).join(", ") : "No reminders"}</small></span></button>`).join("");
  return `<div class="toolbar"><button type="button" class="btn" data-act="addDate">Add a date</button></div>
    ${cards ? `<div class="dgrid">${cards}</div>` : `<section class="card empty"><h2>No special dates yet</h2><p>Add anniversaries and birthdays. You'll see a countdown and get reminders before each one.</p></section>`}`;
}

const REMIND_OPTS = [30, 14, 7, 3, 1, 0];
function dateDialog(a) {
  const isNew = !a;
  a = a || { name: "", date: L.ymd(new Date()), remindDays: [7, 1, 0] };
  const opts = [...new Set([...REMIND_OPTS, ...a.remindDays])].sort((x, y) => y - x);
  dialog(isNew ? "Add a special date" : "Edit special date", `
    <label>Name<input name="name" required maxlength="60" autofocus placeholder="e.g. Our anniversary" value="${esc(a.name)}"></label>
    <label>Original date<input type="date" name="date" required value="${esc(a.date)}"></label>
    <fieldset><legend>Celebrate</legend><div class="chipsel">
      <label><input type="radio" name="every" value="year" ${a.every !== "month" ? "checked" : ""}><span>Every year</span></label>
      <label><input type="radio" name="every" value="month" ${a.every === "month" ? "checked" : ""}><span>Every month</span></label>
    </div></fieldset>
    <p class="hint">Use the date it first happened so the app can count the years or months. Every month includes the yearly ones too.</p>
    <fieldset><legend>Remind me</legend><div class="chipsel">
      ${opts.map(n => `<label><input type="checkbox" name="rd" value="${n}" ${a.remindDays.includes(n) ? "checked" : ""}><span>${n === 0 ? "On the day" : n === 1 ? "Day before" : `${n} days before`}</span></label>`).join("")}
    </div></fieldset>`, {
    extra: isNew ? "" : `<button type="button" class="btn danger-t" data-act="deleteDate" data-id="${esc(a.id)}">Delete</button>`,
    onSubmit: f => {
      const v = { name: f.get("name").trim(), date: f.get("date"), every: f.get("every") === "month" ? "month" : "year", remindDays: f.getAll("rd").map(Number).sort((x, y) => y - x) };
      if (isNew) mutate(d => d.anniversaries.push({ id: L.uid(), ...v }), "Date added");
      else mutate(d => { const t = d.anniversaries.find(x => x.id === a.id); if (t) Object.assign(t, v); }, "Saved");
    },
  });
}

// ===================================================================== REMINDERS

function toLocalInput(d) { return `${L.ymd(d)}T${L.hhmmOf(d)}`; }
function fromLocalInput(s) { const [a, b] = s.split("T"); const d = L.parseYmd(a); return L.atTime(d, b.slice(0, 5)); }

function vReminders() {
  const now = new Date();
  const list = S.data.reminders.map(r => ({ r, t: L.nextOccurrence(r, now) }));
  const up = list.filter(x => x.t).sort((a, b) => a.t - b.t), done = list.filter(x => !x.t);
  const row = x => `<li><button type="button" class="uprow" data-act="editReminder" data-id="${esc(x.r.id)}"><span class="ic bell">${icon(IC.bell)}</span>
      <span class="ut"><b>${esc(x.r.title)}</b><small>${x.t ? esc(L.whenText(x.t, now)) : "Finished"} · ${L.repeatLabel(x.r.repeat)} · ${alertsSummary(x.r)}</small>${x.r.note ? `<small class="note">${esc(x.r.note)}</small>` : ""}</span>${x.t ? `<span class="pill">${L.daysBetween(now, x.t) === 0 ? "Today" : L.daysBetween(now, x.t) + " d"}</span>` : ""}</button></li>`;
  return `<div class="toolbar"><button type="button" class="btn" data-act="addReminder">Add a reminder</button></div>
    ${up.length ? `<section class="card"><ul class="uplist">${up.map(row).join("")}</ul></section>` : `<section class="card empty"><h2>No reminders</h2><p>Add one-off or repeating reminders. Your iPhone widget turns them into notifications.</p></section>`}
    ${done.length ? `<section class="card faded"><div class="card-h"><h2>Finished</h2></div><ul class="uplist">${done.map(row).join("")}</ul></section>` : ""}`;
}

const ALERT_PRESETS = [0, 5, 15, 30, 60, 120, 1440, 2880, 10080];
function alertLabel(m) {
  if (m === 0) return "At the time";
  const u = m % 10080 === 0 ? [m / 10080, "week"] : m % 1440 === 0 ? [m / 1440, "day"] : m % 60 === 0 ? [m / 60, "hour"] : [m, "min"];
  return `${u[1] === "min" ? `${u[0]} min` : plural(u[0], u[1])} before`;
}
const alertsOf = r => Array.isArray(r.alerts) ? r.alerts : [0];
function alertsSummary(r) {
  const a = alertsOf(r);
  if (!a.length) return "No notifications";
  return a.length === 1 ? alertLabel(a[0]).replace("At the time", "Notify at the time") : `${a.length} notifications`;
}
const alertChip = (m, on) => `<label><input type="checkbox" name="alert" value="${m}" ${on ? "checked" : ""}><span>${alertLabel(m)}</span></label>`;

function reminderDialog(r) {
  const isNew = !r;
  const when = r ? new Date(r.when) : new Date(Math.ceil((Date.now() + 3600000) / 900000) * 900000);
  r = r || { title: "", repeat: "none", note: "", alerts: [0] };
  const chosen = alertsOf(r);
  const opts = [...new Set([...ALERT_PRESETS, ...chosen])].sort((a, b) => a - b);
  dialog(isNew ? "Add a reminder" : "Edit reminder", `
    <label>Remind me to<input name="title" required maxlength="80" autofocus placeholder="e.g. Pay rent" value="${esc(r.title)}"></label>
    <label>Message <span class="opt">optional, shown in the notification</span><textarea name="note" rows="3" maxlength="500" placeholder="e.g. Account 1234, due by 5pm">${esc(r.note || "")}</textarea></label>
    <div class="row2">
      <label>${r.repeat === "none" ? "When" : "First time"}<input type="datetime-local" name="when" required value="${toLocalInput(when)}"></label>
      <label>Repeat<select name="repeat">${L.REPEATS.map(([k, t]) => `<option value="${k}" ${k === r.repeat ? "selected" : ""}>${t}</option>`).join("")}</select></label>
    </div>
    <fieldset><legend>Notify me <span class="opt">pick as many as you like</span></legend>
      <div class="chipsel" id="alertChips">${opts.map(m => alertChip(m, chosen.includes(m))).join("")}</div>
      <div class="addalert"><span>Other:</span><input type="number" id="alertNum" min="1" max="999" value="3" aria-label="Amount">
        <select id="alertUnit" aria-label="Unit"><option value="1">minutes</option><option value="60">hours</option><option value="1440" selected>days</option><option value="10080">weeks</option></select>
        <span>before</span><button type="button" class="btn ghost sm" data-act="addAlert">Add</button></div>
    </fieldset>`, {
    extra: isNew ? "" : `<button type="button" class="btn danger-t" data-act="deleteReminder" data-id="${esc(r.id)}">Delete</button>`,
    onSubmit: f => {
      const v = {
        title: f.get("title").trim(), note: (f.get("note") || "").trim(),
        when: fromLocalInput(f.get("when")).getTime(), repeat: f.get("repeat"),
        alerts: [...new Set(f.getAll("alert").map(Number))].sort((a, b) => a - b),
      };
      if (isNew) mutate(d => d.reminders.push({ id: L.uid(), ...v }), "Reminder added");
      else mutate(d => { const t = d.reminders.find(x => x.id === r.id); if (t) Object.assign(t, v); }, "Saved");
    },
  });
}

// ===================================================================== CHECKLIST

function vChecklist() {
  const d = S.data, today = L.startOfDay(new Date());
  const days = Array.from({ length: 7 }, (_, i) => L.addDays(today, i - 6));
  const c = L.checklistStatus(d, today);
  const hist = d.checklist.tasks.map(t => `<tr><th scope="row">${esc(t.title)}</th>${days.map(day => {
      const done = L.isDone(d, t, day);
      return `<td><button type="button" class="dot ${done ? "on" : ""}" data-act="tickDay" data-id="${esc(t.id)}" data-date="${L.ymd(day)}" aria-pressed="${done}" aria-label="${esc(t.title)}, ${L.fmtDate(day, L.F.long)}"></button></td>`;
    }).join("")}</tr>`).join("");
  const manage = d.checklist.tasks.map((t, i, arr) => `<li class="task">
      <span class="tt"><b>${esc(t.title)}</b><small>${t.time ? `Nudge at ${L.fmtHHMM(t.time)} if not ticked` : "No nudge"}</small></span>
      <button type="button" class="ib" data-act="moveTask" data-id="${esc(t.id)}" data-dir="-1" ${i === 0 ? "disabled" : ""} aria-label="Move up">↑</button>
      <button type="button" class="ib" data-act="moveTask" data-id="${esc(t.id)}" data-dir="1" ${i === arr.length - 1 ? "disabled" : ""} aria-label="Move down">↓</button>
      <button type="button" class="btn ghost sm" data-act="editTask" data-id="${esc(t.id)}">Edit</button></li>`).join("");
  return `<div class="cl-grid">
    <section class="card checklist-card"><div class="card-h"><h2>Today</h2><span class="count">${c.done}/${c.total}</span></div>
      <div class="checks">${d.checklist.tasks.map(t => checkItem(t, today)).join("") || `<p class="muted">Add your first task below.</p>`}</div></section>
    <section class="card"><div class="card-h"><h2>Your tasks</h2></div>
      <form class="addrow" data-form="addTask"><input name="title" required maxlength="60" placeholder="New daily task, e.g. Drink 2L of water" aria-label="New task"><button class="btn">Add</button></form>
      <ul class="tasks">${manage}</ul>
      <p class="hint">Evening check-in: ${d.settings.checklistCheckinTime ? `${L.fmtHHMM(d.settings.checklistCheckinTime)}, only if something's unticked` : "off"}. <a href="#settings">Change</a></p></section>
    ${d.checklist.tasks.length ? `<section class="card hist"><div class="card-h"><h2>Last 7 days</h2></div><div class="scroll"><table>
      <thead><tr><th></th>${days.map(day => `<th scope="col">${L.fmtDate(day, L.F.wd).slice(0, 2)}<small>${day.getDate()}</small></th>`).join("")}</tr></thead>
      <tbody>${hist}</tbody></table></div><p class="hint">Tap a dot to fix a day you forgot to tick.</p></section>` : ""}
  </div>`;
}

function taskDialog(t) {
  dialog("Edit task", `
    <label>Task<input name="title" required maxlength="60" autofocus value="${esc(t.title)}"></label>
    <label>Nudge time <span class="opt">optional</span><input type="time" name="time" value="${esc(t.time || "")}"></label>
    <p class="hint">Your iPhone sends a nudge at this time if the task isn't ticked yet. Leave it empty for no nudge.</p>`, {
    extra: `<button type="button" class="btn danger-t" data-act="deleteTask" data-id="${esc(t.id)}">Delete</button>`,
    onSubmit: f => mutate(d => { const x = d.checklist.tasks.find(y => y.id === t.id); if (x) { x.title = f.get("title").trim(); x.time = f.get("time") || null; } }, "Saved"),
  });
}

// ===================================================================== SETTINGS

function timeSetting(key, label, desc, canOff = true) {
  const v = S.data.settings[key];
  return `<div class="set"><div><b>${label}</b><small>${desc}</small></div><div class="set-c">
    ${canOff ? `<label class="switch"><input type="checkbox" data-change="settingOn" data-key="${key}" ${v ? "checked" : ""}><span class="knob"></span><span class="sr">On</span></label>` : ""}
    <input type="time" aria-label="${label} time" data-change="settingTime" data-key="${key}" value="${esc(v || "")}" ${v ? "" : "disabled"}></div></div>`;
}

function vSettings() {
  const st = S.data.settings;
  const mins = [null, 15, 30, 45, 60, 90, 120, 180];
  return `<section class="card"><div class="card-h"><h2>iPhone notifications</h2></div>
      <p class="muted">Your iPhone widget script sends these, so it needs to be set up on your phone.</p>
      <div class="set"><div><b>Before each shift</b><small>A heads-up before you start work</small></div><div class="set-c">
        <select data-change="shiftMins" aria-label="Shift reminder">${mins.map(m => `<option value="${m ?? ""}" ${st.shiftReminderMins === m ? "selected" : ""}>${m == null ? "Off" : dur(m) + " before"}</option>`).join("")}</select></div></div>
      ${timeSetting("morningSummaryTime", "Morning summary", "Today's shift, dates and checklist")}
      ${timeSetting("checklistCheckinTime", "Evening check-in", "Only if something on your checklist is unticked")}
      ${timeSetting("anniversaryReminderTime", "Special date reminders", "Time of day they arrive", false)}
    </section>
    <section class="card"><div class="card-h"><h2>Your devices</h2></div>
      <a class="setlink" href="#widget"><b>iPhone Lock Screen widget</b><small>Get the Scriptable script, already linked to your account</small><span class="chev">›</span></a>
      <div class="set col"><b>Install this app</b>
        <small><b>PC (Edge or Chrome):</b> click the install icon at the right end of the address bar, or open the ⋯ menu → Apps → Install.</small>
        <small><b>iPhone (Safari):</b> tap Share → Add to Home Screen.</small></div>
    </section>
    <section class="card"><div class="card-h"><h2>Your data</h2></div>
      <div class="btnrow"><button type="button" class="btn ghost" data-act="copyBackup">Copy backup</button><button type="button" class="btn ghost" data-act="downloadBackup">Download backup</button><button type="button" class="btn ghost" data-act="importBackup">Import a backup</button></div>
      <p class="hint">A backup is your data as text. Importing also accepts a backup from the first, phone-only version.</p>
    </section>
    <section class="card"><div class="card-h"><h2>App updates</h2></div>
      <p class="muted">The app updates itself when you open it. If it ever seems stuck on an old build, use this.</p>
      <button type="button" class="btn ghost" data-act="forceUpdate">Check for updates now</button></section>
    ${store.demo ? "" : `<section class="card"><div class="card-h"><h2>Account</h2></div><p class="muted">Signed in as ${esc(S.user.email)}</p><button type="button" class="btn ghost" data-act="signOut">Sign out</button></section>`}${buildLine()}`;
}

function vWidget() {
  return `<a class="back" href="#settings">‹ Settings</a>
    <section class="card"><h2>Lock Screen widget for your iPhone</h2>
      ${store.demo ? `<p class="banner">Connect the cloud first: the widget reads your data from there.</p>` : ""}
      <ol class="steps">
        <li>Install the free <a href="https://apps.apple.com/app/scriptable/id1405459188">Scriptable app</a>.</li>
        <li>Tap <b>Copy script</b> below. It's already linked to your account.</li>
        <li>In Scriptable, open <b>Life Organiser</b> (or tap <b>+</b> for a new script). Select all the text, paste over it and tap <b>Done</b>.</li>
        <li>Tap the script to run it, sign in with the same email and password as here, and allow notifications.</li>
        <li>Add the widget: press and hold the Lock Screen → <b>Customize</b> → <b>Lock Screen</b> → tap the area under the clock → <b>Scriptable</b>. Then tap the widget and choose <b>Life Organiser</b>.</li>
      </ol>
      <p class="hint">In the widget's Parameter box you can type <b>checklist</b>, <b>anniversary</b> or <b>reminder</b> to show that instead of your next shift.</p>
      <button type="button" class="btn" data-act="copyScript" ${store.demo ? "disabled" : ""}>Copy script</button>
      <p class="hint">The newest script is build ${BUILD}. The script shows its build number under its title.</p>
      <details><summary>Show the script</summary><pre id="script">Loading…</pre></details>
    </section>`;
}

let scriptText = "";
async function fillWidgetScript() {
  try {
    if (!scriptText) {
      const tpl = await (await fetch("scriptable/LifeOrganiser.js", { cache: "no-cache" })).text();
      const appUrl = new URL(".", location.href).href;
      scriptText = tpl.replace("__SUPABASE_URL__", SUPABASE_URL).replace("__SUPABASE_KEY__", SUPABASE_KEY).replace("__APP_URL__", appUrl);
    }
    const pre = $("#script");
    if (pre) pre.textContent = scriptText;
  } catch (e) { const pre = $("#script"); if (pre) pre.textContent = "Couldn't load the script. Check your connection."; }
}

async function copyText(text, done) {
  try { await navigator.clipboard.writeText(text); toast(done); }
  catch (e) { toast("Couldn't copy. Select the text and copy it instead."); }
}

function importDialog() {
  dialog("Import a backup", `
    <p class="muted">Paste a backup below. It replaces everything that's in the app now.</p>
    <label>Backup text<textarea name="json" rows="8" required autofocus></textarea></label>`, {
    submit: "Replace my data",
    onSubmit: f => {
      let parsed;
      try { parsed = JSON.parse(f.get("json")); if (!parsed || typeof parsed !== "object" || !("settings" in parsed || "checklist" in parsed)) throw new Error(); }
      catch (e) { toast("That doesn't look like a Life Organiser backup."); return false; }
      const fresh = L.normalise(parsed);
      mutate(d => { for (const k of Object.keys(d)) delete d[k]; Object.assign(d, clone(fresh)); }, "Backup imported");
    },
  });
}

// ===================================================================== actions

const A = {
  day: el => dayDialog(el.dataset.date),
  addShift: () => dialog("Add a shift", `<label>Date<input type="date" name="date" required value="${L.ymd(new Date())}"></label>${shiftFields(lastShiftTimes())}`, {
    submit: "Add shift",
    onSubmit: f => { const v = readShift(f), date = f.get("date"); mutate(d => { d.extraShifts.push({ id: L.uid(), date, ...v }); rememberTimes(d, v); }, "Shift added"); },
  }),
  dropShift: el => { closeDialog(); mutate(d => { if (!d.droppedShifts.includes(el.dataset.date)) d.droppedShifts.push(el.dataset.date); }, "Shift dropped"); },
  restoreShift: el => { closeDialog(); mutate(d => { d.droppedShifts = d.droppedShifts.filter(k => k !== el.dataset.date); }, "Shift restored"); },
  changeRostered: el => {
    const key = el.dataset.date, rs = L.rosterShiftFor(S.data, L.parseYmd(key));
    dialog("Change times for this day", `<p class="muted">${L.fmtDate(L.parseYmd(key), L.F.long)} only. Your roster stays the same.</p>${shiftFields(rs)}`, {
      onSubmit: f => { const v = readShift(f); mutate(d => { if (!d.droppedShifts.includes(key)) d.droppedShifts.push(key); d.extraShifts.push({ id: L.uid(), date: key, ...v }); rememberTimes(d, v); }, "Times changed"); },
    });
  },
  editExtra: el => {
    const e = S.data.extraShifts.find(x => x.id === el.dataset.id);
    if (!e) return;
    dialog("Edit shift", `<label>Date<input type="date" name="date" required value="${e.date}"></label>${shiftFields(e)}`, {
      onSubmit: f => { const v = readShift(f), date = f.get("date"); mutate(d => { const x = d.extraShifts.find(y => y.id === e.id); if (x) Object.assign(x, { date, ...v }); rememberTimes(d, v); }, "Saved"); },
    });
  },
  removeExtra: el => { closeDialog(); mutate(d => { d.extraShifts = d.extraShifts.filter(x => x.id !== el.dataset.id); }, "Shift removed"); },
  moreShifts: () => { S.shiftSpan = S.shiftSpan < 84 ? S.shiftSpan + 14 : 28; render(); },
  copyWeek: () => mutate(d => { for (let i = 0; i < 7; i++) d.roster.days[7 + i] = d.roster.days[i] ? { ...d.roster.days[i] } : null; }, "Week 1 copied to Week 2"),
  clearRoster: () => mutate(d => { d.roster.days = new Array(14).fill(null); }, "Roster cleared"),
  addDate: () => dateDialog(null),
  editDate: el => { const a = S.data.anniversaries.find(x => x.id === el.dataset.id); if (a) dateDialog(a); },
  deleteDate: el => { closeDialog(); mutate(d => { d.anniversaries = d.anniversaries.filter(x => x.id !== el.dataset.id); }, "Date deleted"); },
  addReminder: () => reminderDialog(null),
  addAlert: () => {
    const n = Math.round(Number($("#alertNum").value)), unit = Number($("#alertUnit").value);
    if (!(n >= 1)) return;
    const m = n * unit, box = $("#alertChips");
    const existing = box.querySelector(`input[value="${m}"]`);
    if (existing) { existing.checked = true; return; }
    const tmp = document.createElement("div");
    tmp.innerHTML = alertChip(m, true);
    const el = tmp.firstElementChild;
    const after = [...box.children].find(c => Number(c.querySelector("input").value) > m);
    box.insertBefore(el, after || null);
  },
  editReminder: el => { const r = S.data.reminders.find(x => x.id === el.dataset.id); if (r) reminderDialog(r); },
  deleteReminder: el => { closeDialog(); mutate(d => { d.reminders = d.reminders.filter(x => x.id !== el.dataset.id); }, "Reminder deleted"); },
  tickDay: el => mutate(d => L.toggleTask(d, el.dataset.id, L.parseYmd(el.dataset.date))),
  editTask: el => { const t = S.data.checklist.tasks.find(x => x.id === el.dataset.id); if (t) taskDialog(t); },
  deleteTask: el => { closeDialog(); mutate(d => { d.checklist.tasks = d.checklist.tasks.filter(x => x.id !== el.dataset.id); }, "Task deleted"); },
  moveTask: el => mutate(d => {
    const ts = d.checklist.tasks, i = ts.findIndex(x => x.id === el.dataset.id), j = i + Number(el.dataset.dir);
    if (i < 0 || j < 0 || j >= ts.length) return;
    [ts[i], ts[j]] = [ts[j], ts[i]];
  }),
  copyBackup: () => copyText(JSON.stringify(S.data), "Backup copied"),
  downloadBackup: () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(S.data, null, 2)], { type: "application/json" }));
    a.download = `life-organiser-backup-${L.ymd(new Date())}.json`;
    a.click();
  },
  importBackup: () => importDialog(),
  forceUpdate: () => forceUpdate(),
  copyScript: () => scriptText ? copyText(scriptText, "Script copied. Now paste it into Scriptable.") : toast("Still loading, try again in a moment."),
  signOut: async () => { await store.signOut(); localStorage.removeItem(CACHE); location.hash = ""; location.reload(); },
};

const C = {
  tick: el => mutate(d => L.toggleTask(d, el.dataset.id, L.parseYmd(el.dataset.date))),
  rosterStart: el => { if (el.value) mutate(d => { d.roster.startDate = el.value; }); },
  rosterOn: el => {
    const i = Number(el.dataset.idx), on = el.checked;
    const t = S.data.roster.days.find(Boolean) || { start: "09:00", end: "17:00", label: "" };
    mutate(d => { d.roster.days[i] = on ? { start: t.start, end: t.end, label: "" } : null; });
    render(true);
  },
  rosterField: el => {
    const i = Number(el.dataset.idx), f = el.dataset.f, v = f === "label" ? el.value.trim() : el.value;
    if (f !== "label" && !v) return;
    mutate(d => { if (d.roster.days[i]) d.roster.days[i][f] = v; });
  },
  shiftMins: el => mutate(d => { d.settings.shiftReminderMins = el.value === "" ? null : Number(el.value); }),
  settingOn: el => {
    const k = el.dataset.key, defaults = { morningSummaryTime: "07:30", checklistCheckinTime: "19:00" };
    mutate(d => { d.settings[k] = el.checked ? (d.settings[k] || defaults[k] || "08:00") : null; });
    render(true);
  },
  settingTime: el => { if (el.value) mutate(d => { d.settings[el.dataset.key] = el.value; }); },
};

function bindEvents() {
  document.addEventListener("click", e => {
    const el = e.target.closest("[data-act]");
    if (el && A[el.dataset.act]) { e.preventDefault(); A[el.dataset.act](el); }
  });
  document.addEventListener("change", e => {
    const el = e.target.closest("[data-change]");
    if (el && C[el.dataset.change]) C[el.dataset.change](el);
  });
  document.addEventListener("submit", e => {
    const f = e.target.closest("[data-form=addTask]");
    if (!f) return;
    e.preventDefault();
    const title = new FormData(f).get("title").trim();
    if (!title) return;
    mutate(d => d.checklist.tasks.push({ id: L.uid(), title, time: null }), "Task added");
    render(true);
    document.querySelector("[data-form=addTask] input")?.focus();
  });
  document.addEventListener("focusout", () => setTimeout(() => { if (S.deferred && !isEditing()) render(); }, 0));
  window.addEventListener("hashchange", () => { closeDialog(); render(true); window.scrollTo(0, 0); });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) { refresh(); checkLatest(); } });
  window.addEventListener("online", refresh);
  setInterval(() => { if (!$("#dlg")?.open) render(); }, 60000);
}

// ===================================================================== sign-in & start

function loginScreen(err) {
  document.body.innerHTML = `<main class="login">
    <form class="login-card" id="login">
      <div class="brand big"><span class="logo"></span>Life Organiser</div>
      <p class="muted">Sign in to see your shifts, dates and checklist on any device.</p>
      <label>Email<input type="email" name="email" autocomplete="username" required autofocus></label>
      <label>Password<input type="password" name="password" autocomplete="current-password" required></label>
      <p class="err" id="err">${esc(err || "")}</p>
      <button class="btn wide">Sign in</button>
      <p class="hint">Your account is created in your Supabase dashboard (Authentication → Users).</p>
    </form></main>`;
  $("#login").onsubmit = async e => {
    e.preventDefault();
    const f = new FormData(e.target);
    const b = e.target.querySelector("button");
    b.disabled = true; b.textContent = "Signing in…";
    try { await store.signIn(f.get("email").trim(), f.get("password")); start(); }
    catch (ex) { loginScreen(ex.message === "Invalid login credentials" ? "That email and password don't match." : "Couldn't sign in: " + ex.message); }
  };
}

async function start() {
  const session = await store.session();
  if (!session) return loginScreen();
  S.user = session.user;
  shell();
  const cache = readCache();
  if (cache && cache.uid === S.user.id && cache.data) {
    S.data = L.normalise(cache.data); S.rev = cache.rev;
    render(true);
    if (cache.dirty) {
      // Changes saved on this device while offline: push them if nobody changed the cloud since.
      try {
        const row = await store.load();
        if (row && row.rev === cache.rev) { const nr = await store.update(S.data, S.rev); if (nr) S.rev = nr; }
        else toast("Some changes made offline here were replaced by newer ones.");
      } catch (e) { /* still offline */ }
    }
  }
  L.prune(S.data || L.defaultData(), new Date());
  await refresh();
  store.subscribe(S.user.id, onRemote);
  checkLatest();
  store.onSignedOut(() => loginScreen());
}

store = makeStore();
bindEvents();
start();

if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) navigator.serviceWorker.register("sw.js").catch(() => {});
