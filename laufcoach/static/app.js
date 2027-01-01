import { LABELS, RUN_NAMES, api, clock, dDay, dLong, dMonth, dMonthLong, dShort, dTable, dWd, dWeek, dayNo, h, hours, icon, num, pace, paceRange } from "./util.js";
import { calendar, hrPaceChart, phases, profile, runChart, timeline, track, weekBars } from "./charts.js";

const main = document.getElementById("main");
// In Home Assistant läuft die Oberfläche in einem Rahmen mit eigener Kopfzeile
document.documentElement.classList.toggle("embedded", window.self !== window.top);
// iOS zeigt :active nur, wenn die Seite auf Berührungen hört
document.addEventListener("touchstart", () => {}, { passive: true });
const state = { status: null, days: 90, group: "run", table: false, filter: "all", shown: 40, month: null };

// ------------------------------------------------------------ Kopfzeile

const ERRORS = {
  rate_limit: "Garmin bremst gerade. Der Abruf läuft später automatisch weiter.",
  login_expired: "Garmin-Anmeldung abgelaufen.",
  offline: "Garmin nicht erreichbar. Nächster Versuch folgt automatisch.",
  unknown: "Abruf fehlgeschlagen. Nächster Versuch folgt automatisch.",
};

function renderHeader() {
  const st = state.status, sync = document.getElementById("sync"), notice = document.getElementById("notice");
  if (st.syncing && !st.demo) {
    sync.replaceChildren(h("span", {}, `Lädt ${st.progress.text}`),
      h("span", { cls: "progress", "aria-hidden": "true" }, h("i", { style: `width:${Math.round(st.progress.share * 100)}%` })));
  } else if (st.logged_in && !st.demo) {
    const t = st.last_sync && new Date(st.last_sync);
    const same = t && t.toDateString() === new Date().toDateString();
    sync.replaceChildren(
      h("span", { cls: "when-synced" }, t ? `Stand ${same ? "" : dShort(st.last_sync) + ", "}${t.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" })}` : ""),
      h("button", { onclick: async () => { await api("sync", "POST").catch(() => {}); setTimeout(poll, 400); }, disabled: !!st.blocked_until }, icon("sync"), "Abrufen"));
  } else sync.replaceChildren();

  const items = [];
  if (st.demo) {
    items.push(h("div", { cls: "notice" }, h("div", {}, h("span", {}, "Erfundene Beispieldaten"),
      h("button", { cls: "link", onclick: leaveDemo }, st.logged_in ? "Zurück zu meinen Daten" : "Mit Garmin verbinden"))));
  } else if (st.error || st.blocked_until) {
    items.push(h("div", { cls: "notice" }, h("div", {}, h("span", {}, ERRORS[st.error || "rate_limit"]),
      st.error === "login_expired" && h("a", { href: "#/einstellungen" }, "Neu anmelden"))));
  } else if (st.failed_sources.length && st.has_data) {
    items.push(h("div", { cls: "notice" }, h("div", {}, `Nicht aktuell: ${st.failed_sources.join(", ")}`)));
  }
  notice.replaceChildren(...items);
}

async function leaveDemo() {
  await api("demo", "POST", { on: false });
  location.hash = "#/";
  await poll();
  route();
}

let timer;
async function poll() {
  clearTimeout(timer);
  const before = state.status;
  try { state.status = await api("status"); } catch { timer = setTimeout(poll, 5000); return; }
  renderHeader();
  if (before && before.last_sync !== state.status.last_sync) route(true); // neue Daten, ohne nach oben zu springen
  timer = setTimeout(poll, state.status.syncing || !state.status.has_data ? 1200 : 20000);
}

// ------------------------------------------------------------ Bausteine

const pane = (title, ...body) => h("section", { cls: "pane glass" }, title && h("h2", {}, title), ...body);
const KIND = { "4x4": "hard", intervals: "hard", tempo: "hard", threshold: "hard", race: "hard", event: "hard", long: "long", easy: "easy" };
const dot = (kind) => h("span", { cls: `dot ${KIND[kind]}`, "aria-hidden": "true" });

function when(iso, today) {
  const n = dayNo(iso) - dayNo(today);
  return n === 0 ? "Heute" : n === 1 ? "Morgen" : n === -1 ? "Gestern" : dWeek(iso);
}
const facts = (items, cls = "goal lesser") => h("dl", { cls }, items.filter(Boolean).map(([k, v]) => h("div", {}, h("dt", {}, k), h("dd", {}, v))));
const km = (x) => `${num(x, x % 1 ? 1 : 0)} km`;

const mainStep = (w) => w.steps[w.reps ? 1 : 0];
const goalOf = (w) => { const m = mainStep(w); return [[w.reps ? "Umfang" : "Strecke", w.reps || m.amount], ["Tempo pro km", paceRange(m.pace)], ["Puls", `${m.hr[0]}–${m.hr[1]}`]]; };

/** Anstehende Läufe, jeder öffnet seinen Ablauf. */
const planLink = (d, today, ...extra) => h("a", { href: `#/plan/${d.date}` }, h("span", { cls: "muted small" }, dayNo(d.date) - dayNo(today) < 2 ? when(d.date, today) : dDay(d.date)),
  h("span", { cls: "kind" }, dot(d.workout.kind), d.workout.title), h("span", { cls: "small muted num" }, km(Math.round(d.workout.km * 2) / 2)), icon("chevron"), ...extra);
const runList = (runs, cls = "runs", speed = (r) => `${pace(r.speed)}/km`) => h("ul", { cls }, runs.map((r) => h("li", {}, h("a", { href: `#/lauf/${r.id}` },
  h("strong", {}, dot(r.label), RUN_NAMES[r.label]), h("strong", { cls: "num r" }, `${num(r.distance / 1000, 1)} km`),
  h("span", { cls: "small muted" }, dDay(r.start)), h("span", { cls: "small muted num r" }, speed(r))))));

const table = (cols, rows) => h("div", { cls: "scroll" }, h("table", {},
  h("thead", {}, h("tr", {}, cols.map((c) => h("th", { scope: "col", cls: c.r && "r" }, c.name)))),
  h("tbody", {}, rows)));

/** Ein Wert auf einer Skala mit dem Bereich, in dem er liegen soll. */
function gauge(state, name, value, text, range, label) {
  const span = Math.max(range[1] - range[0], 1e-6), lo = range[0] - span * 1.1, hi = range[1] + span * 1.1;
  const at = (x) => Math.max(3, Math.min(97, ((x - lo) / (hi - lo)) * 100));
  return h("li", { cls: state }, h("span", {}, name), h("span", { cls: "val num" }, text),
    h("span", { cls: "scale", role: "img", "aria-label": label }, h("i", { style: `left:${at(range[0])}%;right:${100 - at(range[1])}%` }), h("b", { style: `left:${at(value)}%` })));
}

/** Geplant gegen gelaufen. */
const SHOWN = { km: ["Strecke", (x) => `${num(x, 1)} km`], speed: ["Tempo", (x) => `${pace(x)}/km`], hr: ["Puls", (x) => num(x)] };
const STATE = { good: "im Plan", warn: "neben dem Plan", bad: "weit neben dem Plan" };
const comparison = (v) => v.rows.length > 0 && [
  h("ul", { cls: "gauges" }, v.rows.map((x) => { const [name, text] = SHOWN[x.key]; return gauge(x.state, name, x.value, text(x.value), x.range, `${name} ${STATE[x.state]}, geplant ${text(x.range[0])} bis ${text(x.range[1])}`); })),
  h("p", { cls: "key" }, h("i", { "aria-hidden": "true" }), `Geplant: ${v.planned}`)];

/** Wie hat es sich angefühlt? Ein Tipp speichert, noch ein Tipp nimmt es zurück. */
function effortPicker(run) {
  const note = h("p", { cls: "error small", role: "alert", hidden: true });
  let chosen = run.effort;
  const show = () => buttons.forEach((b, i) => b.setAttribute("aria-pressed", String(chosen === i + 1)));
  const buttons = ["Leicht", "Mittel", "Hart", "Am Limit"].map((name, i) => h("button", { onclick: async () => {
    const before = chosen;
    chosen = chosen === i + 1 ? null : i + 1;
    show(); note.hidden = true;
    try { await api(`runs/${run.id}/note`, "PUT", { effort: chosen }); } catch (e) { chosen = before; show(); note.textContent = e.message; note.hidden = false; }
  } }, name));
  show();
  return h("div", {}, h("div", { cls: "segments", role: "group", "aria-label": "Wie hat es sich angefühlt?" }, buttons), note);
}

// ------------------------------------------------------------ Übersicht

const FORM = { green: "Gut erholt", yellow: "Nicht ganz erholt", red: "Erschöpft" };

/** Tagesform: jeder Wert auf einer Skala mit dem eigenen Normalbereich. */
function gauges(data, daily) {
  const { factors, date } = data.readiness;
  const row = daily.find((d) => d.date === date);
  const past = daily.filter((d) => d.date < date).slice(-42);
  const usual = (key) => {
    const v = past.map((d) => d[key]).filter((x) => x != null);
    if (v.length < 7) return null;
    const m = v.reduce((a, b) => a + b, 0) / v.length;
    const sd = Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length);
    return [m - sd, m + sd];
  };
  const state = (key) => factors.find((f) => f.key === key);
  const items = [];
  const add = (key, name, value, text, range) => {
    const f = state(key);
    if (!f || value == null || !range) return;
    items.push(gauge(f.state, name, value, text, range, f.text));
  };
  if (row) {
    add("hrv", "HRV", row.hrv, `${num(row.hrv)} ms`, row.hrv_low != null && row.hrv_high != null ? [row.hrv_low, row.hrv_high] : usual("hrv"));
    add("rhr", "Ruhepuls", row.rhr, num(row.rhr), usual("rhr"));
    add("sleep", "Schlaf", row.sleep_s, hours(row.sleep_s), usual("sleep_s"));
    add("readiness", "Bereitschaft", row.readiness, `${num(row.readiness)} %`, [50, 100]);
  }
  const ratio = data.load.ratio;
  add("load", "Belastung", ratio, ratio == null ? "" : `${ratio >= 1 ? "+" : "−"}${num(Math.abs(ratio - 1) * 100)} %`, [0.75, 1.35]);
  const hard = state("effort") || state("hard");
  return [
    items.length ? h("ul", { cls: "gauges" }, items) : h("p", { cls: "muted" }, "Noch keine Werte. Synchronisiere deine Uhr."),
    items.length > 0 && h("p", { cls: "key" }, h("i", { "aria-hidden": "true" }), "Normalbereich", hard && hard.state !== "good" && h("span", { cls: "aside" }, hard.text)),
  ];
}

/** Eine Kachel für sieben Tage: großer Wert des gewählten Tags, daneben die Kennzahlen. */
function weekTile({ title, days, goal, legend, read, label }) {
  const last = days.findLastIndex((d) => d.v);
  if (last < 0) return h("section", { cls: "pane glass stack" }, h("h2", {}, title), h("p", { cls: "muted" }, "Keine Werte von Garmin in den letzten 7 Tagen."));
  const head = h("div", { cls: "day-head" }), day = h("span", { cls: "muted small" });
  const show = (i) => { const r = read(days[i].row); day.textContent = label(days[i]); head.replaceChildren(h("p", { cls: "big num" }, r.value), facts(r.facts)); };
  show(last);
  return h("section", { cls: "pane glass stack" }, h("div", { cls: "bar" }, h("h2", {}, title), day), head, weekBars(days, last, goal, show), legend);
}

async function overview() {
  const data = await api("overview");
  const today = data.today, to = dayNo(today), from = to - state.days + 1;
  const daily = data.daily.map((d) => ({ ...d, d: dayNo(d.date) }));
  const byDay = new Map(daily.map((d) => [d.d, d]));
  const runs = data.runs.map((r) => ({ ...r, d: dayNo(r.start) }));

  const next = data.next, known = data.readiness.date;
  const top = h("section", { cls: "hero split", "data-kind": KIND[next?.workout.kind] || "hard" },
    next ? h("div", { cls: "stack bare" }, h("h1", {}, `${when(next.date, today)}: ${next.workout.title}`), facts(goalOf(next.workout), "goal"),
      h("p", { cls: "muted" }, next.why),
      data.goal && h("p", {}, h("a", { cls: "standalone", href: "#/coach" }, countdown(data.goal))),
      h("p", {}, h("a", { cls: "button primary", href: `#/plan/${next.date}` }, "Ablauf ansehen")),
      data.upcoming.length > 1 && h("ul", { cls: "then" }, data.upcoming.slice(1, 3).map((d) => h("li", {}, planLink(d, today)))))
      : h("div", { cls: "stack bare" }, h("h1", {}, "Noch keine Empfehlung"), h("p", { cls: "muted" }, "Zwei bis drei Läufe mit Puls reichen für den Anfang.")),
    h("div", { cls: "stack glass" }, h("h2", {}, known ? FORM[data.readiness.level] : "Tagesform"), gauges(data, daily)));

  const run = data.last, seen = run?.review;
  const lastRun = run && h("section", { cls: "pane glass split" },
    h("div", { cls: "stack" }, h("div", { cls: "bar" }, h("h2", {}, seen ? seen.title : run.records.length ? "Neue Bestzeit" : "Letzter Lauf"), h("a", { cls: "small standalone", href: `#/lauf/${run.id}` }, `${RUN_NAMES[run.label]}, ${when(run.start, today).toLowerCase()}`)),
      seen?.text && h("p", { cls: "muted" }, seen.text), seen && comparison(seen)),
    h("div", { cls: "stack" }, h("h2", {}, "Wie hat es sich angefühlt?"), effortPicker(run),
      run.records.length > 0 && h("p", { cls: "muted" }, `Neue Bestzeit über ${run.records.join(" und ")}.`)));

  // --- Schlaf und Schritte, sieben Tage ---
  const SLEEP = ["var(--sleep-1)", "var(--sleep-2)", "var(--sleep-3)"], SLEEP_GOAL = 7 * 3600;
  const week = (make) => Array.from({ length: 7 }, (_, i) => { const d = to - 6 + i, row = byDay.get(d); return { d, row, label: dWd(d), name: d === to ? "Heute" : dWeek(d), ...(row ? make(row) : {}) }; });
  const weekMean = (key, skipToday) => { const v = daily.filter((d) => d.d > to - 7 - (skipToday ? 1 : 0) && d.d <= to - (skipToday ? 1 : 0) && d[key]).map((d) => d[key]); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  const stepGoal = [...daily].reverse().find((d) => d.step_goal)?.step_goal;
  const swatches = (items) => h("div", { cls: "legend" }, items.map(([c, n]) => h("span", {}, h("i", c ? { style: `background:${c}` } : { cls: "dash" }), n)));
  const tiles = [
    weekTile({ title: "Schlaf", goal: SLEEP_GOAL, label: (d) => (d.d === to ? "Letzte Nacht" : `Nacht auf ${d.name}`),
      days: week((r) => { const known = r.deep_s || r.rem_s || r.light_s; return { v: r.sleep_s, text: hours(r.sleep_s).replace(" h ", ":"), parts: known ? [{ v: r.light_s, color: SLEEP[2] }, { v: r.rem_s, color: SLEEP[1] }, { v: r.deep_s, color: SLEEP[0] }] : [{ v: r.sleep_s, color: SLEEP[2] }] }; }),
      read: (r) => ({ value: hours(r.sleep_s), facts: [r.sleep_score && ["Score", num(r.sleep_score)], r.deep_s && ["Tief", hours(r.deep_s)], r.rem_s && ["REM", hours(r.rem_s)], ["Schnitt", hours(weekMean("sleep_s"))]] }),
      legend: swatches([[SLEEP[0], "Tief"], [SLEEP[1], "REM"], [SLEEP[2], "Leicht"], [null, "Ziel 7 h"]]) }),
    weekTile({ title: "Schritte", goal: stepGoal, label: (d) => d.name,
      days: week((r) => ({ v: r.steps, text: num(r.steps), parts: [{ v: r.steps, color: !stepGoal || r.steps >= stepGoal ? "var(--body)" : "color-mix(in srgb, var(--body) 48%, #000)" }] })),
      read: (r) => ({ value: num(r.steps), facts: [stepGoal && ["Erreicht", `${num((r.steps / stepGoal) * 100)} %`], ["Schnitt", num(weekMean("steps", true))]] }),
      legend: stepGoal && swatches([["var(--body)", "Ziel erreicht"], [null, `Ziel ${num(stepGoal)}`]]) }),
  ];

  // --- Spuren ---
  const has = (k) => daily.some((d) => d[k] != null);
  const line = (key, avgDays) => {
    const pts = daily.filter((d) => d[key] != null);
    return pts.map((d) => {
      const w = avgDays ? pts.filter((q) => q.d <= d.d && q.d > d.d - avgDays) : [d];
      return { d: d.d, v: d[key], avg: w.reduce((a, q) => a + q[key], 0) / w.length };
    });
  };
  const mean = (key, a, b) => {
    const v = daily.filter((d) => d.d >= a && d.d <= b && d[key] != null).map((d) => d[key]);
    return v.length ? v.reduce((p, c) => p + c, 0) / v.length : null;
  };
  const unit = (text, u) => [text, u && text !== "–" ? h("small", {}, ` ${u}`) : ""];
  const reader = (key, fmt, u, recent = 14) => (d) => {
    const newest = [...daily].reverse().find((q) => q[key] != null && q.d >= to - recent);
    // Seltene Werte (VO2max, Gewicht) gelten bis zur nächsten Messung
    const row = d == null ? newest : recent > 14 ? [...daily].reverse().find((q) => q[key] != null && q.d <= d && q.d >= d - recent) : byDay.get(d);
    const avg = mean(key, from, to);
    return { value: unit(row?.[key] != null ? fmt(row[key]) : "–", u), sub: avg != null ? `Schnitt ${fmt(avg)}` : "" };
  };

  const weekly = state.days > 45;
  const kmOf = (a, b) => runs.filter((r) => r.d >= a && r.d <= b).reduce((p, r) => p + r.distance / 1000, 0);
  const weekStart = (d) => d - ((d + 3) % 7); // 1.1.1970 war ein Donnerstag
  const kmPoints = [], sleepPoints = [];
  const phase = (d, k) => mean(k, d, d + 6);
  const colors = SLEEP;
  const sleepBar = (d, span, get) => {
    const parts = ["deep_s", "rem_s", "light_s"].map((k, i) => ({ v: (get(k) || 0) / 3600, color: colors[i] }));
    let v = parts.reduce((p, c) => p + c.v, 0);
    if (!v && get("sleep_s")) { v = get("sleep_s") / 3600; parts[2].v = v; }
    if (v) sleepPoints.push({ d, span, v, parts });
  };
  if (weekly) {
    for (let d = weekStart(from) === from ? from : weekStart(from) + 7; d <= to; d += 7) {
      kmPoints.push({ d, span: 7, v: kmOf(d, d + 6) });
      if (state.days > 120) sleepBar(d, 7, (k) => phase(d, k));
    }
  } else for (let d = from; d <= to; d++) if (kmOf(d, d)) kmPoints.push({ d, v: kmOf(d, d) });
  if (state.days <= 120) for (const q of daily) if (q.d >= from) sleepBar(q.d, 1, (k) => q[k]);

  const tracks = [
    { group: "run", name: weekly ? "Kilometer pro Woche" : "Kilometer", type: "bars", color: "train", points: kmPoints, height: 150, empty: "Keine Läufe in diesem Zeitraum",
      read: (d) => {
        if (weekly || d == null) {
          const a = weekStart(d ?? to);
          return { value: unit(num(kmOf(a, a + 6), 1), "km"), sub: d == null ? `Vorwoche ${num(kmOf(a - 7, a - 1))}` : `Woche ab ${dShort(a)}` };
        }
        return { value: unit(kmOf(d, d) ? num(kmOf(d, d), 1) : "–", "km"), sub: "" };
      } },
    has("vo2max") && { group: "run", name: "VO2max", height: 130, color: "train", points: line("vo2max"), minSpan: 0.6, maxGap: 40, read: reader("vo2max", (v) => num(v, 1), "", 60) },
    { group: "rest", name: "Ruhepuls", color: "recover", dots: true, points: line("rhr", 7), minSpan: 1, read: reader("rhr", (v) => num(v), "") },
    has("hrv") && { group: "rest", name: "HRV nachts", color: "recover", legend: swatches([["color-mix(in srgb, var(--recover) 55%, transparent)", "Normalbereich"]]), dots: true, minSpan: 2,
      points: line("hrv", 7).map((p) => { const q = byDay.get(p.d); return { ...p, band: q.hrv_low != null && q.hrv_high != null ? [q.hrv_low, q.hrv_high] : null }; }),
      read: reader("hrv", (v) => num(v), "ms") },
    { group: "rest", name: "Schlaf", type: "bars", color: "recover", points: sleepPoints, height: 116, steps: [1, 2, 4, 8, 10],
      legend: swatches([[colors[0], "Tief"], [colors[1], "REM"], [colors[2], "Leicht"]]), read: reader("sleep_s", hours, "min") },
    has("weight") && { group: "body", name: "Gewicht", height: 150, color: "body", points: line("weight"), minSpan: 0.4, maxGap: 45, read: reader("weight", (v) => num(v, 1), "kg", 60) },
    has("steps") && { group: "body", name: "Schritte", color: "body", type: "bars", height: 130,
      points: state.days > 120 ? kmPoints.map(({ d }) => ({ d, span: 7, v: mean("steps", d, d + 6) || 0 })) : line("steps"),
      read: reader("steps", (v) => num(v), "", 2) },
  ].filter(Boolean);

  const cols = [["date", "Datum", (v) => dTable(v)], ["km", "Lauf-km", (v) => (v ? num(v, 1) : "–")], ["rhr", "Ruhepuls", num], ["hrv", "HRV", num], ["sleep_s", "Schlaf", hours],
    ["sleep_score", "Schlafscore", num], ["stress", "Stress", num], ["bb_high", "Body Battery max.", num], ["weight", "Gewicht", (v) => num(v, 1)], ["vo2max", "VO2max", (v) => num(v, 1)], ["steps", "Schritte", num]];
  const whenNode = h("span", { cls: "when muted" });
  const view = state.table
    ? h("div", { cls: "day-table" }, table(cols.map(([, name], i) => ({ name, r: i > 0 })), daily.filter((d) => d.d >= from).reverse().map((d) =>
      h("tr", {}, cols.map(([k, , f], i) => h("td", { cls: i ? "r nowrap" : "nowrap" }, f(k === "km" ? kmOf(d.d, d.d) : d[k])))))))
    : timeline(tracks.filter((t) => t.group === state.group), from, to, whenNode);

  const groups = [["run", "Laufen"], ["rest", "Erholung"], ["body", "Körper"]].filter(([g]) => tracks.some((t) => t.group === g));
  const range = h("select", { cls: "quiet", "aria-label": "Zeitraum", onchange: (e) => { state.days = +e.target.value; route(true); } },
    [[30, "30 Tage"], [90, "3 Monate"], [180, "6 Monate"], [365, "1 Jahr"]].map(([n, name]) => h("option", { value: n, selected: state.days === n }, name)));
  const history = h("section", { cls: "pane glass stack" },
    h("div", { cls: "bar" }, state.table ? h("h2", {}, "Alle Werte") : h("div", { cls: "segments", role: "group", "aria-label": "Bereich" }, groups.map(([g, name]) =>
      h("button", { "aria-pressed": String(state.group === g), onclick: () => { state.group = g; route(true); } }, name))),
    h("div", { cls: "bar" }, whenNode, range)),
    view,
    h("button", { cls: "link small", onclick: () => { state.table = !state.table; route(true); } }, state.table ? "Als Diagramm anzeigen" : "Als Tabelle anzeigen"));

  const latest = h("section", { cls: "pane glass" }, h("div", { cls: "bar" }, h("h2", {}, "Letzte Läufe"), h("a", { href: "#/laeufe", cls: "small standalone" }, "Alle")),
    runs.length ? runList(runs.slice(-6).reverse(), "runs short") : h("p", { cls: "muted" }, "Noch keine Läufe."));
  main.replaceChildren(top, lastRun || "", h("div", { cls: "split pair" }, tiles), state.table ? history : h("div", { cls: "split wide-left" }, history, latest));
}

// ------------------------------------------------------------ Coach

const countdown = (g) => (g.days === 0 ? `Heute: ${g.name}` : `${g.name} ${g.days === 1 ? "morgen" : `in ${g.days} Tagen`}`);

/** Countdown, Zeit und der Weg dorthin. */
function goalPane(g) {
  const gap = g.seconds && Math.round(g.forecast - g.seconds);
  return h("section", { cls: "pane glass stack" },
    h("div", { cls: "bar" }, h("h2", {}, countdown(g)), h("a", { cls: "small standalone", href: "#/ziel" }, "Ändern")), h("p", { cls: "muted" }, dLong(g.date)),
    facts([g.seconds && ["Ziel", clock(g.seconds)], ["Heute möglich", clock(g.forecast)], gap > 0 && ["Es fehlen", clock(gap)]], "goal"),
    phases(g.phases, g.done));
}

const CONFIDENCE = { mittel: "Wird mit der nächsten 4x4 genauer.", niedrig: "Grob geschätzt, langsam beginnen." };

async function coachView() {
  const c = await api("coach");
  const i = c.intervals;
  if (!i) {
    main.replaceChildren(pane("Noch keine Empfehlung",
      h("p", { cls: "prose" }, "Zwei bis drei Läufe mit Puls und GPS reichen für den Anfang.")));
    return;
  }
  const zone = c.zones.find((z) => z.key === "4x4");
  const hasChart = i.model && i.model.usable;
  const today = c.plan.days[0].date, planned = c.plan.days.filter((d) => d.workout);
  const hero = h("section", { cls: "hero stack", "data-kind": KIND[c.next?.workout.kind] || "hard" },
    h("div", { cls: "stack bare" }, h("h1", {}, "Nächste 7 Tage"),
      facts([["Läufe", num(planned.length)], ["Kilometer", num(c.plan.km)], ["Sonst pro Woche", num(c.plan.usual_km)]], "goal"),
      c.plan.note && h("p", { cls: "muted" }, c.plan.note),
      !c.goal && h("p", {}, h("a", { cls: "standalone", href: "#/ziel" }, "Ziel setzen"))),
    h("div", { cls: "glass" }, h("ol", { cls: "week" }, c.plan.days.map((d, n) => h("li", { cls: d.workout ? "on" : d.wish ? "off kept" : "off" },
      d.workout ? planLink(d, today) : d.wish ? [h("span", { cls: "muted small" }, n === 0 ? "Heute" : dDay(d.date)), h("span", { cls: "kind rest" }, "Freigehalten"),
        h("button", { cls: "link small", onclick: () => setWish(d.date, { wish: null }) }, "Aufheben")] : [h("span", { cls: "muted small" }, n === 0 ? "Heute" : dDay(d.date)), h("span", { cls: "kind rest" }, d.done ? "Gelaufen" : "Pause")])))));

  const tempo = h("section", { cls: "pane glass split wide-right" },
    h("div", { cls: "stack" }, h("h2", {}, "Dein 4x4-Tempo"), h("p", { cls: "pace-big" }, clock(i.pace), h("small", {}, " min/km")),
      facts([["Spanne", `${clock(i.pace_fast)}–${clock(i.pace_slow)}`], ["Puls", `${zone.hr_low}–${zone.hr_high}`], ["Laufband", `${num(i.speed * 3.6, 1)} km/h`]]),
      CONFIDENCE[i.confidence] && h("p", { cls: "muted small" }, CONFIDENCE[i.confidence])),
    hasChart && h("div", {}, h("h3", {}, "Puls und Tempo, 10 Wochen"), h("div", { cls: "after" }, hrPaceChart(i.model, c.hr_max.value, i.speed, [zone.hr_low, zone.hr_high]))));

  const zones = pane("Trainingsbereiche", h("div", { cls: "zone-table" }, table([{ name: "Bereich" }, { name: "Tempo pro km", r: true }, { name: "Puls", r: true }, { name: "Wofür" }], c.zones.map((z) =>
    h("tr", {}, h("td", { cls: "nowrap" }, h("strong", {}, z.name)), h("td", { cls: "r nowrap" }, `${clock(z.pace_fast)}–${clock(z.pace_slow)}`),
      h("td", { cls: "r nowrap", "data-label": z.hr_low && "Puls" }, z.hr_low ? `${z.hr_low}–${z.hr_high}` : ""), h("td", { cls: "small" }, z.use))))));

  const side = h("section", { cls: "pane glass stack" }, h("h2", {}, "Entwicklung"),
    c.insights.length ? h("ul", { cls: "notes" }, c.insights.map((x) => h("li", {}, h("h3", {}, x.title), h("p", { cls: "small muted" }, x.text))))
      : h("p", { cls: "muted" }, "Erscheint nach einigen Wochen."),
    h("h2", { style: "margin-top:1.75rem" }, "Mögliche Wettkampfzeiten"),
    facts(c.races.map((r) => [r.name, clock(r.seconds)])));

  const evidence = h("div", { cls: "zone-table" }, table([{ name: "Quelle" }, { name: "4x4-Tempo", r: true }, { name: "Anteil", r: true }, { name: "Grundlage" }], i.evidence.map((e) =>
    h("tr", {}, h("td", { cls: "nowrap" }, h("strong", {}, e.title)), h("td", { cls: "r nowrap" }, `${clock(e.pace)}/km`),
      h("td", { cls: "r nowrap share", "data-label": "Anteil" }, `${num(e.share * 100)} %`), h("td", { cls: "small" }, e.text)))));
  const sessions = i.sessions.length
    ? h("div", { cls: "session-table" }, table([{ name: "Datum" }, { name: "Tempo", r: true }, { name: "Wiederholungen" }, { name: "Puls am Ende", r: true }, { name: "Bewertung" }], i.sessions.map((x) =>
      h("tr", { cls: "click", onclick: () => { location.hash = `#/lauf/${x.id}`; } }, h("td", { cls: "nowrap" }, h("a", { href: `#/lauf/${x.id}` }, dShort(x.date))), h("td", { cls: "r nowrap" }, clock(x.pace)),
        h("td", { cls: "nowrap" }, x.reps.map(clock).join("  ")), h("td", { cls: "r nowrap", "data-label": "Puls am Ende" }, x.hr_share ? `${num(x.hr_share * 100)} %` : "–"), h("td", { cls: "small" }, x.why)))))
    : h("p", { cls: "muted" }, "Keine 4x4 in den letzten 8 Wochen.");
  const how = h("section", { cls: "pane glass" }, h("details", {}, h("summary", {}, "So entsteht das 4x4-Tempo"),
    evidence, h("p", { cls: "muted small prose after" }, `HFmax ${c.hr_max.value}, ${c.hr_max.source} `, h("a", { href: "#/einstellungen" }, "Wert ändern")),
    h("h3", {}, "Deine letzten 4x4-Einheiten"), sessions));

  main.replaceChildren(hero, c.goal ? goalPane(c.goal) : "", tempo, h("div", { cls: "split even" }, zones, side), how);
}

const SKY = { sun: "Sonnig", partly: "Leicht bewölkt", cloud: "Bewölkt", fog: "Nebel", rain: "Regen", snow: "Schnee", storm: "Gewitter" };
const placeName = (p) => [p.name, p.region].filter(Boolean).join(", ");
const degrees = (x) => `${String(x).replace("-", "−")}°`;

/** Wetter am Lauftag. Lädt für sich, damit der Plan nicht darauf wartet. */
function weatherPane(date, cls = "pane glass stack") {
  const place = h("span", { cls: "muted small" }), body = h("div", { cls: "stack" }, h("p", { cls: "muted" }, "Lädt …"));
  const ask = (hint, text) => {
    const error = h("p", { cls: "error", role: "alert", hidden: true });
    const use = async (button, name) => {
      button.disabled = true; error.hidden = true;
      try { await api("place", "PUT", { name }); await load(); } catch (e) { error.textContent = e.message; error.hidden = false; button.disabled = false; }
    };
    body.replaceChildren(h("p", { cls: "muted" }, text || "Der Ort geht dafür an Open-Meteo."),
      hint ? h("div", { cls: "row" }, h("button", { onclick: (e) => use(e.currentTarget, hint) }, `Wetter für ${hint}`), h("a", { href: "#/einstellungen", cls: "standalone small" }, "Anderer Ort"))
        : h("p", {}, h("a", { cls: "button", href: "#/einstellungen" }, "Ort eintragen")), error);
  };
  const show = (w) => {
    place.textContent = w.place.name;
    if (!w.parts.length) { body.replaceChildren(h("p", { cls: "muted" }, "Die Vorhersage reicht noch nicht so weit.")); return; }
    const detail = h("div", { cls: "stack" });
    const pick = (p) => detail.replaceChildren(
      h("div", { cls: "day-head near" }, h("p", { cls: "big num sky" }, icon(p.sky), degrees(p.temp), h("small", {}, SKY[p.sky])),
        facts([["Gefühlt", degrees(p.feels)], [p.sky === "snow" ? "Schnee" : "Regen", `${num(p.rain)} %`], ["Wind", `${num(p.wind)} km/h`]])),
      h("ul", { cls: "wear", "aria-label": "Anziehen" }, p.wear.map((x) => h("li", {}, x))),
      ...p.notes.map((x) => h("p", { cls: "small" }, x)));
    const first = Math.max(0, w.parts.findIndex((p) => p.name === w.usual));
    const tabs = w.parts.map((p, i) => h("button", { "aria-pressed": String(i === first), onclick: () => { tabs.forEach((b, n) => b.setAttribute("aria-pressed", String(n === i))); pick(p); } }, p.name));
    pick(w.parts[first]);
    body.replaceChildren(h("div", { cls: "segments", role: "group", "aria-label": "Tageszeit" }, tabs), detail,
      h("p", { cls: "muted credit" }, "Wetter: ", h("a", { href: "https://open-meteo.com/", target: "_blank", rel: "noopener" }, "Open-Meteo")));
  };
  const load = async () => {
    try { const w = await api(`weather/${date}`); if (w.place) show(w); else ask(w.suggestion); } catch (e) { body.replaceChildren(h("p", { cls: "muted" }, e.message)); }
  };
  load();
  return h("div", { cls }, h("div", { cls: "bar" }, h("h2", {}, "Wetter"), place), body);
}

/** Wunsch für einen Tag speichern; die übrige Woche ordnet sich neu. */
async function setWish(date, body, then) {
  await api(`plan/${date}`, "PUT", body);
  if (then && then !== location.hash) location.hash = then; else await route(true);
}

function movePane(d, days) {
  const error = h("p", { cls: "error", role: "alert", hidden: true });
  const act = (...args) => async () => { try { await setWish(...args); } catch (e) { error.textContent = e.message; error.hidden = false; } };
  const fixed = d.wish === d.workout.kind;
  return pane("Anderer Tag?", h("div", { cls: "segments", role: "group", "aria-label": "Lauf verschieben auf" }, days.map((x) =>
    h("button", { "aria-pressed": String(x.date === d.date), "aria-label": dLong(x.date), disabled: x.done, onclick: x.date === d.date ? null : act(x.date, { wish: d.workout.kind, instead_of: d.date }, `#/plan/${x.date}`) }, dWd(x.date)))),
  h("p", { cls: "row after" }, h("button", { cls: "link", onclick: act(d.date, { wish: "off" }, "#/coach") }, `${dWeek(d.date)} freihalten`),
    fixed && h("button", { cls: "link", onclick: act(d.date, { wish: null }, "#/coach") }, "Wieder automatisch planen")), error);
}

/** Ein geplanter Lauf: Ablauf, worauf es ankommt, die letzten Läufe derselben Art. */
async function planView(date) {
  const [c, { runs }] = await Promise.all([api("coach"), api("overview")]);
  const d = c.plan?.days.find((x) => x.date === date && x.workout);
  const back = h("p", { cls: "small" }, h("a", { href: "#/coach", cls: "standalone" }, "Alle geplanten Läufe"));
  if (!d) { main.replaceChildren(h("section", { cls: "pane glass stack" }, h("h1", {}, "Kein Lauf geplant"), h("p", { cls: "muted" }, "Der Plan hat sich geändert."), back)); return; }
  const w = d.workout, same = { threshold: ["tempo"], race: ["tempo", "intervals"] }[w.kind] || [w.kind], last = runs.filter((r) => same.includes(r.label)).slice(-3).reverse();
  // Bei 4x4 zählt das Tempo der schnellen Abschnitte, nicht das des ganzen Laufs
  const fast = new Map(w.kind === "4x4" ? c.intervals.sessions.map((x) => [x.id, x.pace]) : []);
  const tips = h("ul", { cls: "tips" }, w.tips.map((x) => h("li", {}, x)));
  main.replaceChildren(h("section", { cls: "hero split", "data-kind": KIND[w.kind] },
    h("div", { cls: "stack bare" }, back, h("h1", {}, w.title), h("p", { cls: "muted" }, `${dLong(d.date)}. ${w.aim}.`),
      facts([...goalOf(w), ["Dauer", w.minutes < 60 ? `${w.minutes} min` : hours(w.minutes * 60)], w.profile && ["Distanz", `ca. ${num(w.km)} km`]], "goal")),
    !w.profile ? weatherPane(d.date, "stack glass") : h("div", { cls: "stack glass" }, [h("h2", {}, "Ablauf"), profile(w.profile), h("div", { cls: "step-table" }, table([{ name: "Abschnitt" }, { name: "Dauer", r: true }, { name: "Tempo", r: true }, { name: "Puls", r: true }],
      w.steps.map((x, n) => h("tr", {}, h("td", { cls: "nowrap" }, h("span", { cls: `dot ${["easy", "hard", "rest", "easy"][n]}`, "aria-hidden": "true" }), x.name), h("td", { cls: "r nowrap" }, x.amount),
        h("td", { cls: "r nowrap" }, x.pace ? paceRange(x.pace) : "–"), h("td", { cls: "r nowrap" }, x.hr ? `${x.hr[0]}–${x.hr[1]}` : "–")))))])),
    w.profile ? weatherPane(d.date) : "", w.kind === "event" ? "" : movePane(d, c.plan.days),
    h("div", { cls: last.length ? "split pair" : "" }, pane("Darauf achten", tips), last.length > 0 && pane("Zuletzt", runList(last, "runs", (r) => (fast.has(r.id) ? `schnell ${clock(fast.get(r.id))}/km` : `${pace(r.speed)}/km`)))));
}

// ------------------------------------------------------------ Läufe

/** Monat mit Summen, Kalender und den Monaten davor. */
function monthHero(data) {
  const today = dayNo(data.today), iso = (y, m) => `${y}-${String(m).padStart(2, "0")}-01`;
  const shift = (key, n) => { const t = +key.slice(0, 4) * 12 + +key.slice(5, 7) - 1 + n; return iso(Math.floor(t / 12), (t % 12) + 1); };
  const now = `${data.today.slice(0, 7)}-01`, monthOf = (r) => (r ? `${r.start.slice(0, 7)}-01` : now), oldest = monthOf(data.runs[0]);
  const start = monthOf(data.runs.at(-1)); // am Monatsanfang nicht mit einem leeren Monat beginnen
  const root = h("section", { cls: "hero split", "data-kind": "" });
  const of = (key) => data.runs.filter((r) => r.start.slice(0, 7) === key.slice(0, 7));
  const sum = (runs, k) => runs.reduce((p, r) => p + r[k], 0);
  const draw = () => {
    const key = state.month && state.month >= oldest && state.month <= now ? state.month : start;
    const runs = of(key), first = dayNo(key), marks = new Map();
    for (const d of data.upcoming) if (d.date.slice(0, 7) === key.slice(0, 7)) marks.set(dayNo(d.date), { km: d.workout.km, kind: KIND[d.workout.kind], href: `#/plan/${d.date}`, planned: true, text: `${dLong(d.date)}, geplant: ${d.workout.title}, ${num(d.workout.km)} km` });
    for (const r of [...runs].sort((a, b) => a.distance - b.distance)) {
      const day = dayNo(r.start), before = marks.get(day), total = r.distance / 1000 + (before && !before.planned ? before.km : 0);
      marks.set(day, { km: total, kind: KIND[r.label], href: `#/lauf/${r.id}`, text: `${dLong(r.start)}: ${RUN_NAMES[r.label]}, ${num(total, 1)} km` });
    }
    const go = (k) => { state.month = k; draw(); };
    const step = (name, label, k) => h("button", { cls: "round", "aria-label": label, disabled: k < oldest || k > now, onclick: () => go(k) }, icon(name));
    const months = [];
    for (let k = now; k >= oldest && months.length < 12; k = shift(k, -1)) months.unshift(k);
    const bars = months.map((k) => { const all = of(k), part = (kind, color) => ({ v: sum(all.filter((r) => KIND[r.label] === kind), "distance"), color });
      return { label: dMonth(k), name: dMonthLong(k), v: sum(all, "distance"), text: num(sum(all, "distance") / 1000), parts: [part("hard", "var(--train)"), part("long", "var(--recover)"), part("easy", "var(--body)")] }; });
    root.replaceChildren(
      h("div", { cls: "stack bare" }, h("div", { cls: "month" }, step("back", "Vorheriger Monat", shift(key, -1)), h("h1", { "aria-live": "polite" }, dMonthLong(key)), step("chevron", "Nächster Monat", shift(key, 1))),
        facts([["Kilometer", num(sum(runs, "distance") / 1000)], ["Läufe", num(runs.length)], ["Zeit", hours(sum(runs, "duration"))]], "goal"),
        months.length > 1 && h("div", { cls: "year" }, h("h2", {}, "Kilometer pro Monat"), weekBars(bars, months.indexOf(key), null, (i) => go(months[i])))),
      h("div", { cls: "glass" }, calendar(first, dayNo(shift(key, 1)) - first, marks, today),
        h("p", { cls: "legend" }, [["hard", "Hart"], ["long", "Lang"], ["easy", "Locker"]].map(([k, n]) => h("span", {}, h("span", { cls: `dot ${k}`, "aria-hidden": "true" }), n)), h("span", {}, h("span", { cls: "dot ring", "aria-hidden": "true" }), "Geplant"))));
  };
  draw();
  return root;
}

function bestsPane(b, today) {
  const row = (name, value, x, fresh) => h("li", {}, h("a", { href: x.id ? `#/lauf/${x.id}` : null }, h("span", {}, name), h("strong", { cls: "num" }, value), h("span", { cls: "small muted r" }, fresh ? "Neu" : dShort(x.date))));
  return h("section", { cls: "pane glass stack" }, h("h2", {}, "Bestzeiten"),
    b.longest ? h("ul", { cls: "records" }, b.times.map((t) => row(t.name, clock(t.seconds), t, t.before && dayNo(today) - dayNo(t.date) < 8)),
      row("Längster Lauf", `${num(b.longest.meters / 1000, 1)} km`, b.longest), row("Stärkste Woche", `${num(b.week.meters / 1000)} km`, b.week))
      : h("p", { cls: "muted" }, "Erscheinen nach dem ersten Lauf."));
}

/** Schuhe mit Kilometerstand; antippen öffnet die Angaben. */
function shoesPane(shoes, today) {
  const form = (x) => {
    const error = h("p", { cls: "error", role: "alert", hidden: true });
    const send = async (path, method, body) => { try { await api(path, method, body); await route(true); } catch (e) { error.textContent = e.message; error.hidden = false; } };
    const read = (node, until) => { const f = new FormData(node); return { name: f.get("name").trim(), since: f.get("since"), start_km: +f.get("start_km") || 0, limit_km: +f.get("limit_km") || 700, until }; };
    const field = (label, name, props) => h("label", {}, label, h("input", { name, ...props }));
    const node = h("form", { onsubmit: (e) => { e.preventDefault(); send(x ? `shoes/${x.id}` : "shoes", x ? "PUT" : "POST", read(node, x ? x.until : null)); } },
      field("Name", "name", { required: true, maxlength: 60, value: x?.name, placeholder: "z. B. Alltagsschuh", enterkeyhint: "next" }),
      field("In Benutzung seit", "since", { type: "date", required: true, max: today, value: x?.since || today }),
      h("div", { cls: "two" }, field("Kilometer davor", "start_km", { type: "number", inputmode: "numeric", min: 0, max: 5000, step: "any", value: x ? x.start_km : 0 }),
        field("Wechseln bei", "limit_km", { type: "number", inputmode: "numeric", min: 100, max: 5000, step: "any", value: x ? x.limit_km : 700 })),
      error, h("div", { cls: "row" }, h("button", { cls: "primary" }, x ? "Speichern" : "Hinzufügen"),
        x && h("button", { type: "button", cls: "link", onclick: () => send(`shoes/${x.id}`, "PUT", read(node, x.until ? null : today)) }, x.until ? "Wieder benutzen" : "Aussortieren"),
        x && h("button", { type: "button", cls: "link", onclick: () => send(`shoes/${x.id}`, "DELETE") }, "Löschen")));
    return node;
  };
  return h("section", { cls: "pane glass stack" }, h("h2", {}, "Schuhe"),
    !shoes.length && h("p", { cls: "muted" }, "Laufcoach zählt mit und meldet, wann neue fällig sind."),
    shoes.map((x) => {
      const share = x.km / x.limit_km, worn = !x.until && share >= 0.9;
      return h("details", { cls: `shoe${x.until ? " retired" : ""}` }, h("summary", {}, h("span", {}, x.name), h("span", { cls: "num small" }, `${num(x.km)} von ${num(x.limit_km)} km`),
        h("span", { cls: `fill${worn ? " warn" : ""}`, "aria-hidden": "true" }, h("i", { style: `width:${Math.min(100, share * 100)}%` })),
        (worn || x.until) && h("span", { cls: "small muted hint" }, x.until ? "Aussortiert" : share >= 1 ? "Zeit für neue Schuhe" : "Bald neue Schuhe")), form(x));
    }),
    h("details", { cls: "shoe add" }, h("summary", {}, "Schuh eintragen"), form()));
}

async function runsView() {
  const data = await api("log"), runs = [...data.runs].reverse();
  const kinds = ["all", ...Object.keys(LABELS).filter((k) => runs.some((r) => r.label === k))];
  const list = state.filter === "all" ? runs : runs.filter((r) => r.label === state.filter);
  const open = (id) => { location.hash = `#/lauf/${id}`; };
  main.replaceChildren(monthHero(data), h("div", { cls: "split pair" }, bestsPane(data.bests, data.today), shoesPane(data.shoes, data.today)), h("section", { cls: "pane glass stack" },
    h("div", { cls: "bar" }, h("h2", {}, "Alle Läufe"), h("div", { cls: "segments", role: "group", "aria-label": "Art des Laufs" }, kinds.map((k) =>
      h("button", { "aria-pressed": String(state.filter === k), onclick: () => { state.filter = k; state.shown = 40; route(true); } }, k === "all" ? "Alle" : LABELS[k])))),
    list.length ? h("div", { cls: "run-table" }, table([{ name: "Datum" }, { name: "Name" }, { name: "Art" }, { name: "Distanz", r: true }, { name: "Dauer", r: true }, { name: "Tempo", r: true }, { name: "Puls", r: true }],
      list.slice(0, state.shown).map((r) => h("tr", { cls: "click", onclick: () => open(r.id) },
        h("td", { cls: "nowrap" }, dTable(r.start)), h("td", {}, h("a", { href: `#/lauf/${r.id}` }, r.name || "Lauf")), h("td", { cls: "nowrap" }, dot(r.label), LABELS[r.label]),
        h("td", { cls: "r nowrap" }, `${num(r.distance / 1000, 2)} km`), h("td", { cls: "r" }, clock(r.duration)), h("td", { cls: "r nowrap" }, `${pace(r.speed)}/km`),
        h("td", { cls: "r" }, num(r.avg_hr))))))
      : h("p", { cls: "muted empty" }, "Noch keine Läufe."),
    list.length > state.shown && h("button", { onclick: () => { state.shown += 60; route(true); } }, `Weitere anzeigen (${list.length - state.shown})`)));
}

async function runView(id) {
  const r = await api(`runs/${encodeURIComponent(id)}`);
  const fact = (k, v) => h("div", {}, h("dt", {}, k), h("dd", {}, v));
  const iv = r.intervals, v = r.review, saved = h("span", { cls: "muted small", role: "status" });
  const save = async (body) => { saved.textContent = ""; try { await api(`runs/${r.id}/note`, "PUT", body); saved.textContent = "Gespeichert"; } catch (e) { saved.textContent = e.message; } };
  const own = h("section", { cls: "pane glass stack" }, h("div", { cls: "bar" }, h("h2", {}, "Wie hat es sich angefühlt?"), saved), effortPicker(r),
    h("label", {}, "Notiz", h("textarea", { rows: 2, maxlength: 500, onchange: (e) => save({ text: e.target.value }) }, r.note)),
    r.shoes.length > 1 && h("label", {}, "Schuhe", h("select", { onchange: (e) => save({ shoe: +e.target.value }) }, r.shoes.map((x) => h("option", { value: x.id, selected: x.id === r.shoe }, x.name)))));
  main.replaceChildren(...[
    h("section", { cls: "hero stack", "data-kind": KIND[r.label] }, h("div", { cls: "stack bare" }, h("p", { cls: "small" }, h("a", { href: "#/laeufe", cls: "standalone" }, "Alle Läufe")), h("div", { cls: "bar" }, h("h1", {}, r.name || "Lauf"), h("span", { cls: "muted" }, `${dLong(r.start)}, ${r.start.slice(11, 16)} Uhr`)),
      h("dl", { cls: "goal lesser" }, fact("Distanz", `${num(r.distance / 1000, 2)} km`), fact("Dauer", clock(r.duration)), fact("Tempo", `${pace(r.speed)}/km`), fact("Puls im Schnitt", num(r.avg_hr)),
        fact("Puls maximal", num(r.max_hr)), fact("Höhenmeter", num(r.elevation)), fact("Schrittfrequenz", num(r.cadence)), fact("Belastung", num(r.load))),
        r.records.length > 0 && h("p", {}, `Deine Bestzeit über ${r.records.join(" und ")}.`)),
      h("div", { cls: "stack glass" }, r.stream ? runChart(r.stream) : h("p", { cls: "muted" }, "Kein Verlauf gespeichert, nur für die letzten 6 Monate."),
      !r.reliable && h("p", { cls: "muted small" }, "Laufband: Tempo nur geschätzt, zählt nicht für die Empfehlung."))),
    h("div", { cls: v ? "split pair" : "" }, v && h("section", { cls: "pane glass stack" }, h("h2", {}, v.title), v.text && h("p", { cls: "muted" }, v.text), comparison(v)), own),
    iv && pane(`${iv.is_4x4 ? "4x4" : "Intervalle"}: ${iv.reps.length} Wiederholungen`, table([{ name: "Nr." }, { name: "Dauer", r: true }, { name: "Tempo", r: true }, { name: "Puls", r: true }, { name: "am Ende", r: true }],
      iv.reps.map((x, n) => h("tr", {}, h("td", {}, n + 1), h("td", { cls: "r" }, clock(x.seconds)), h("td", { cls: "r" }, `${pace(x.speed)}/km`), h("td", { cls: "r" }, num(x.hr)), h("td", { cls: "r" }, num(x.hr_peak)))))),
    r.laps.length > 1 && pane("Runden", table([{ name: "Nr." }, { name: "Distanz", r: true }, { name: "Dauer", r: true }, { name: "Tempo", r: true }, { name: "Puls", r: true }],
      r.laps.map((x, n) => h("tr", {}, h("td", {}, n + 1), h("td", { cls: "r" }, `${num(x.distance / 1000, 2)} km`), h("td", { cls: "r" }, clock(x.duration)), h("td", { cls: "r" }, `${pace(x.distance / x.duration)}/km`), h("td", { cls: "r" }, num(x.avg_hr)))))),
  ].filter(Boolean));
}

// ------------------------------------------------------------ Anmeldung & Einstellungen

function loginForm(done) {
  const error = h("p", { cls: "error", role: "alert", hidden: true });
  const fail = (e) => { error.textContent = e.message; error.hidden = false; };
  const box = h("div", {});
  function submit(button, busyText, fn) {
    return async (e) => {
      e.preventDefault();
      const text = button.textContent;
      error.hidden = true; button.disabled = true; button.textContent = busyText;
      try { await fn(new FormData(e.target)); } catch (err) { fail(err); }
      button.disabled = false; button.textContent = text;
    };
  }
  const mfa = () => {
    const button = h("button", { cls: "primary" }, "Code bestätigen");
    box.replaceChildren(h("form", { onsubmit: submit(button, "Prüft …", async (f) => { await api("mfa", "POST", { code: f.get("code") }); done(); }) },
      h("p", {}, "Garmin hat dir einen Code geschickt."),
      h("label", {}, "Code", h("input", { name: "code", inputmode: "numeric", autocomplete: "one-time-code", pattern: "\\s*[0-9]{4,8}\\s*", required: true, autofocus: true, enterkeyhint: "done" })), error, button));
    box.querySelector("input").focus();
  };
  const button = h("button", { cls: "primary" }, "Mit Garmin verbinden");
  box.append(h("form", { onsubmit: submit(button, "Verbindet, kann eine Minute dauern …", async (f) => {
    const res = await api("login", "POST", { email: f.get("email"), password: f.get("password") });
    if (res.result === "mfa") mfa(); else done();
  }) },
    h("label", {}, "E-Mail deines Garmin-Kontos", h("input", { name: "email", type: "email", autocomplete: "username", autocapitalize: "none", autocorrect: "off", enterkeyhint: "next", required: true })),
    h("label", {}, "Passwort", h("input", { name: "password", type: "password", autocomplete: "current-password", enterkeyhint: "go", required: true })), error, button));
  return box;
}

async function afterLogin() {
  location.hash = "#/";
  await poll();
  route();
}

function welcome() {
  const start = h("button", { onclick: async () => {
    start.disabled = true; start.textContent = "Erzeugt Beispieldaten …";
    await api("demo", "POST", { on: true }); await poll(); route();
  } }, "Erst mit Beispieldaten ansehen");
  main.replaceChildren(h("section", { cls: "hero split welcome", "data-kind": "hard" },
    h("div", { cls: "stack bare" }, h("h1", {}, "Verbinde dein Garmin-Konto"),
      h("p", { cls: "prose" }, "Deine Garmin-Daten, daraus dein nächstes Training."),
      h("p", { cls: "prose muted" }, "Garmin-Daten bleiben auf diesem Gerät. Das Passwort geht nur an Garmin und wird nicht gespeichert."),
      h("p", {}, start)),
    h("div", { cls: "glass" }, loginForm(afterLogin))));
}

function firstSync() {
  const p = state.status.progress;
  main.replaceChildren(h("section", { cls: "pane glass stack" }, h("h1", {}, "Deine Daten werden geladen"),
    h("p", { cls: "prose" }, "Das dauert nur beim ersten Mal ein paar Minuten."),
    h("p", { cls: "muted" }, state.status.syncing ? p.text : "Startet …"),
    h("div", { cls: "progress", style: "width:100%;max-width:26rem" }, h("i", { style: `width:${Math.round(p.share * 100)}%` }))));
}

/** "1:45:00", "25:30" oder "1:45" (bei langen Strecken Stunden und Minuten) in Sekunden. */
function readTime(text, race) {
  const p = text.trim().split(/[:.]/).map(Number);
  if (!text.trim()) return null;
  if (p.some((x) => !Number.isInteger(x) || x < 0) || p.length > 3 || p.slice(1).some((x) => x > 59)) return NaN;
  if (p.length === 1) return p[0] * 60;
  return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : race === "21" || race === "42" || (race === "10" && p[0] < 3) ? p[0] * 3600 + p[1] * 60 : p[0] * 60 + p[1];
}
const METERS = { 5: 5000, 10: 10000, 21: 21097.5, 42: 42195 };

async function goalView() {
  const [{ goal, races }, c] = await Promise.all([api("goal"), api("coach")]);
  const error = h("p", { cls: "error", role: "alert", hidden: true }), hint = h("span", { cls: "hint" });
  const fail = (text) => { error.textContent = text; error.hidden = false; };
  const possible = () => { const name = races.find((x) => x.key === pick.value).name, r = c.races.find((x) => x.name === name); hint.textContent = r ? `Heute möglich: ${clock(r.seconds)}` : "Leer lassen, wenn du nur ankommen willst"; };
  const pick = h("select", { name: "race", onchange: possible }, races.map((x) => h("option", { value: x.key, selected: x.key === goal?.race }, x.name)));
  possible();
  const today = c.plan?.days[0].date;
  main.replaceChildren(h("section", { cls: "pane glass stack" }, h("p", { cls: "small" }, h("a", { href: "#/coach", cls: "standalone" }, "Zurück zum Coach")), h("h1", {}, "Dein Ziel"),
    h("form", { onsubmit: async (e) => {
      e.preventDefault();
      const f = new FormData(e.target), race = f.get("race"), seconds = readTime(f.get("time"), race), speed = seconds && METERS[race] / seconds;
      if (seconds !== null && !(speed > 1.3 && speed < 6.6)) return fail("Bitte die Zeit so eingeben: 1:45:00");
      try { await api("goal", "PUT", { race, date: f.get("date"), seconds }); location.hash = "#/coach"; } catch (err) { fail(err.message); }
    } },
      h("label", {}, "Strecke", pick),
      h("label", {}, "Datum", h("input", { name: "date", type: "date", required: true, min: today, value: goal?.date })),
      h("label", {}, "Wunschzeit (freiwillig)", hint, h("input", { name: "time", inputmode: "text", autocomplete: "off", enterkeyhint: "done", placeholder: "z. B. 1:45:00", value: goal?.seconds ? clock(goal.seconds) : null })),
      error, h("div", { cls: "row" }, h("button", { cls: "primary" }, "Ziel speichern"),
        goal && h("button", { type: "button", cls: "link", onclick: async () => { await api("goal", "DELETE"); location.hash = "#/coach"; } }, "Ziel entfernen")))));
}

const DAYS = ["Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag"];

async function settingsView() {
  const [cfg, c, where] = await Promise.all([api("settings"), api("coach"), api("place")]);
  const st = state.status;
  const note = h("span", { cls: "muted", role: "status" });
  const auto = c.hr_max && !cfg.hr_max ? `Automatisch ${c.hr_max.value}, ${c.hr_max.source}` : "Leer lassen für automatisch";
  const spot = h("span", { cls: "muted", role: "status" }), { place, suggestion } = where;
  const town = h("form", { onsubmit: async (e) => {
    e.preventDefault();
    spot.textContent = "Sucht …";
    try {
      const r = (await api("place", "PUT", { name: new FormData(e.target).get("place") })).place;
      spot.textContent = r ? placeName(r) : "Entfernt";
    } catch (err) { spot.textContent = err.message; }
  } },
    h("label", {}, "Ort fürs Wetter", h("span", { cls: "hint" }, "Geht nur an den Wetterdienst Open-Meteo"),
      h("input", { name: "place", autocomplete: "address-level2", enterkeyhint: "done", maxlength: 80, placeholder: suggestion || "z. B. Köln", value: place && placeName(place) })),
    h("div", { cls: "row" }, h("button", {}, "Ort speichern"), spot));
  const form = h("form", { onsubmit: async (e) => {
    e.preventDefault();
    const f = new FormData(e.target), int = (k) => (f.get(k) ? +f.get(k) : null);
    try {
      await api("settings", "PUT", { hr_max: int("hr_max"), runs_per_week: int("runs_per_week"), long_run_day: +f.get("long_run_day") });
      note.textContent = "Gespeichert";
    } catch (err) { note.textContent = err.message; }
  } },
    h("label", {}, "Maximale Herzfrequenz", h("span", { cls: "hint" }, auto), h("input", { name: "hr_max", type: "number", inputmode: "numeric", enterkeyhint: "done", min: 120, max: 230, placeholder: "automatisch", value: cfg.hr_max })),
    h("label", {}, "Läufe pro Woche", h("select", { name: "runs_per_week" }, [1, 2, 3, 4, 5, 6].map((n) => h("option", { value: n, selected: (cfg.runs_per_week || 3) === n }, n)))),
    h("label", {}, "Tag für den langen Lauf", h("select", { name: "long_run_day" }, DAYS.map((d, n) => h("option", { value: n, selected: cfg.long_run_day === n }, d)))),
    h("div", { cls: "row" }, h("button", { cls: "primary" }, "Speichern"), note));
  const account = st.logged_in
    ? h("div", { cls: "stack" }, h("p", {}, `Verbunden${st.name ? ` als ${st.name}` : ""}, Abruf alle 2 Stunden`),
      h("p", { cls: "muted" }, "Geladene Daten bleiben beim Trennen gespeichert."),
      h("button", { onclick: async () => { await api("logout", "POST"); await poll(); route(); } }, "Verbindung trennen"))
    : loginForm(afterLogin);
  main.replaceChildren(h("section", { cls: "pane glass stack" }, h("h1", {}, "Einstellungen"), h("div", { cls: "split" },
    h("div", { cls: "stack" }, h("h2", {}, "Training"), form, h("h2", { cls: "next" }, "Wetter"), town), h("div", { cls: "stack" }, h("h2", {}, "Garmin-Konto"), account))));
}

// ------------------------------------------------------------ Navigation

let ticket = 0, listScroll = 0, shownPage = "";
history.scrollRestoration = "manual";
async function route(keep = false) {
  const my = ++ticket;
  const [, page, id] = location.hash.split("/");
  // Aus einem Lauf zurück: an derselben Stelle der Liste weitermachen
  if (shownPage === "laeufe" && page === "lauf") listScroll = window.scrollY;
  const target = shownPage === "lauf" && page === "laeufe" ? listScroll : 0;
  shownPage = page;
  for (const a of document.querySelectorAll("nav a")) {
    const tab = a.getAttribute("href").slice(2);
    const on = tab === (page || "") || (tab === "laeufe" && page === "lauf") || (tab === "coach" && (page === "plan" || page === "ziel"));
    if (on) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  }
  const st = state.status;
  if (!st.has_data && page !== "einstellungen") return st.logged_in ? firstSync() : welcome();
  if (main.childElementCount) main.classList.add("stale"); else main.append(h("div", { cls: "skeleton pane glass" }));
  try {
    const views = { coach: coachView, laeufe: runsView, einstellungen: settingsView, lauf: () => runView(id), plan: () => planView(id), ziel: goalView };
    await (views[page] || overview)();
  } catch (e) {
    if (my === ticket) main.replaceChildren(h("section", { cls: "pane glass stack" }, h("h2", {}, "Das hat nicht geklappt"), h("p", {}, e.message), h("button", { onclick: () => route() }, "Erneut versuchen")));
  }
  if (my === ticket) { main.classList.remove("stale"); if (!keep) window.scrollTo(0, target); }
}
// Der aktive Reiter führt nach oben, wie in einer App
document.querySelector("nav").addEventListener("click", (e) => {
  const a = e.target.closest("a");
  if (!a || a.hash !== (location.hash || "#/")) return;
  e.preventDefault();
  window.scrollTo({ top: 0, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
});
track(document.getElementById("track"), main);
window.addEventListener("hashchange", () => route());
await poll();
await route();
setInterval(() => { if (state.status && !state.status.has_data && state.status.logged_in && location.hash !== "#/einstellungen") firstSync(); }, 1200);
