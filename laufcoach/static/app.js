import { LABELS, RUN_NAMES, api, clock, dDay, dLong, dShort, dTable, dayNo, h, hours, icon, num, pace, paceRange } from "./util.js";
import { hrPaceChart, runChart, timeline, track } from "./charts.js";

const main = document.getElementById("main");
// In Home Assistant läuft die Oberfläche in einem Rahmen mit eigener Kopfzeile
document.documentElement.classList.toggle("embedded", window.self !== window.top);
// iOS zeigt :active nur, wenn die Seite auf Berührungen hört
document.addEventListener("touchstart", () => {}, { passive: true });
const state = { status: null, days: 90, group: "run", table: false, filter: "all", shown: 40 };

// ------------------------------------------------------------ Kopfzeile

const ERRORS = {
  rate_limit: "Garmin bremst gerade die Abrufe. Laufcoach versucht es später automatisch wieder.",
  login_expired: "Deine Garmin-Anmeldung ist abgelaufen.",
  offline: "Garmin Connect ist nicht erreichbar. Der nächste Versuch startet automatisch.",
  unknown: "Der letzte Abruf ist fehlgeschlagen. Der nächste Versuch startet automatisch.",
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
    items.push(h("div", { cls: "notice" }, h("div", {}, h("span", {}, "Du siehst erfundene Beispieldaten, nicht deine eigenen."),
      h("button", { cls: "link", onclick: leaveDemo }, st.logged_in ? "Zurück zu meinen Daten" : "Mit Garmin verbinden"))));
  } else if (st.error || st.blocked_until) {
    items.push(h("div", { cls: "notice" }, h("div", {}, h("span", {}, ERRORS[st.error || "rate_limit"]),
      st.error === "login_expired" && h("a", { href: "#/einstellungen" }, "Neu anmelden"))));
  } else if (st.failed_sources.length && st.has_data) {
    items.push(h("div", { cls: "notice" }, h("div", {}, `Beim letzten Abruf fehlten: ${st.failed_sources.join(", ")}. Alles andere ist aktuell.`)));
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
const KIND = { "4x4": "hard", intervals: "hard", tempo: "hard", threshold: "hard", long: "long", easy: "easy" };
const dot = (kind) => h("span", { cls: `dot ${KIND[kind]}`, "aria-hidden": "true" });

function when(iso, today) {
  const n = dayNo(iso) - dayNo(today);
  return n === 0 ? "Heute" : n === 1 ? "Morgen" : dLong(iso);
}

// Das Wichtigste groß, Ein- und Auslaufen als Satz
function workoutGoal(w) {
  const reps = { "4x4": "4 x 4 min", threshold: "3 x 10 min" }[w.kind];
  const main = w.steps[reps ? 1 : 0];
  const rest = reps && `Vorher ${w.steps[0].amount} einlaufen, dazwischen ${w.steps[2].amount} traben, danach ${w.steps[3].amount} auslaufen.`;
  return [
    h("dl", { cls: "goal" },
      h("div", {}, h("dt", {}, reps ? "Umfang" : "Strecke"), h("dd", {}, reps || main.amount)),
      h("div", {}, h("dt", {}, "Tempo pro km"), h("dd", {}, paceRange(main.pace))),
      h("div", {}, h("dt", {}, "Puls"), h("dd", {}, `${main.hr[0]}–${main.hr[1]}`))),
    rest && h("p", {}, rest),
  ];
}

const table = (cols, rows) => h("div", { cls: "scroll" }, h("table", {},
  h("thead", {}, h("tr", {}, cols.map((c) => h("th", { scope: "col", cls: c.r && "r" }, c.name)))),
  h("tbody", {}, rows)));

// ------------------------------------------------------------ Übersicht

const FORM = { green: "Gut erholt", yellow: "Nicht ganz erholt", red: "Erschöpft, heute Pause" };

// "HRV 53 ms, unter deinem Normalbereich" -> Name und Wert stehen schon in der Zeile
const reason = (text) => { const rest = text.split(", ").slice(1).join(", ").replace(/^Score (\d+)$/, "Schlafscore $1 von 100"); return rest ? rest[0].toUpperCase() + rest.slice(1) : text; };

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
    const span = Math.max(range[1] - range[0], 1e-6), lo = range[0] - span * 1.1, hi = range[1] + span * 1.1;
    const at = (x) => Math.max(3, Math.min(97, ((x - lo) / (hi - lo)) * 100));
    items.push(h("li", { cls: f.state }, h("span", {}, name), h("span", { cls: "val num" }, text),
      h("span", { cls: "scale", role: "img", "aria-label": f.text }, h("i", { style: `left:${at(range[0])}%;right:${100 - at(range[1])}%` }), h("b", { style: `left:${at(value)}%` })),
      f.state !== "good" && h("span", { cls: "why" }, reason(f.text))));
  };
  if (row) {
    add("hrv", "HRV", row.hrv, `${num(row.hrv)} ms`, row.hrv_low != null && row.hrv_high != null ? [row.hrv_low, row.hrv_high] : usual("hrv"));
    add("rhr", "Ruhepuls", row.rhr, num(row.rhr), usual("rhr"));
    add("sleep", "Schlaf", row.sleep_s, hours(row.sleep_s), usual("sleep_s"));
    add("readiness", "Bereitschaft", row.readiness, `${num(row.readiness)} %`, [50, 100]);
  }
  const ratio = data.load.ratio;
  add("load", "Belastung", ratio, ratio == null ? "" : `${ratio >= 1 ? "+" : "−"}${num(Math.abs(ratio - 1) * 100)} %`, [0.75, 1.35]);
  const hard = state("hard");
  return [
    items.length ? h("ul", { cls: "gauges" }, items) : h("p", { cls: "muted" }, "Synchronisiere deine Uhr mit der Garmin-App, dann erscheinen hier die Werte von heute."),
    items.length > 0 && h("p", { cls: "key" }, h("i", { "aria-hidden": "true" }), "dein Normalbereich", hard && hard.state !== "good" ? ` · ${hard.text}` : ""),
  ];
}

async function overview() {
  const data = await api("overview");
  const today = data.today, to = dayNo(today), from = to - state.days + 1;
  const daily = data.daily.map((d) => ({ ...d, d: dayNo(d.date) }));
  const byDay = new Map(daily.map((d) => [d.d, d]));
  const runs = data.runs.map((r) => ({ ...r, d: dayNo(r.start) }));

  const next = data.next, known = data.readiness.date;
  const top = h("section", { cls: "hero split", "data-kind": KIND[next?.workout.kind] || "hard" },
    next ? h("div", { cls: "stack bare" }, h("h1", {}, `${when(next.date, today)}: ${next.workout.title}`), workoutGoal(next.workout),
      h("p", { cls: "muted prose" }, next.why, " ", h("a", { href: "#/coach" }, "Wochenplan ansehen")))
      : h("div", { cls: "stack bare" }, h("h1", {}, "Noch keine Empfehlung"), h("p", { cls: "muted prose" }, "Zeichne ein paar Läufe mit Pulsmessung auf, dann schlägt Laufcoach dein nächstes Training vor.")),
    h("div", { cls: "stack glass" }, h("h2", {}, known ? FORM[data.readiness.level] : "Tagesform"), gauges(data, daily)));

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
  const colors = ["var(--sleep-1)", "var(--sleep-2)", "var(--sleep-3)"];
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

  const legend = (items) => h("div", { cls: "legend" }, items.map(([c, n]) => h("span", {}, h("i", { style: `background:${c}` }), n)));
  const tracks = [
    { group: "run", name: weekly ? "Kilometer pro Woche" : "Kilometer", type: "bars", color: "train", points: kmPoints, height: 150, empty: "Keine Läufe in diesem Zeitraum",
      read: (d) => {
        if (weekly || d == null) {
          const a = weekStart(d ?? to);
          return { value: unit(num(kmOf(a, a + 6), 1), "km"), sub: d == null ? `diese Woche, davor ${num(kmOf(a - 7, a - 1))}` : `Woche ab ${dShort(a)}` };
        }
        return { value: unit(kmOf(d, d) ? num(kmOf(d, d), 1) : "–", "km"), sub: "" };
      } },
    has("vo2max") && { group: "run", name: "VO2max", height: 130, color: "train", points: line("vo2max"), minSpan: 0.6, maxGap: 40, read: reader("vo2max", (v) => num(v, 1), "", 60) },
    { group: "rest", name: "Ruhepuls", color: "recover", dots: true, points: line("rhr", 7), minSpan: 1, read: reader("rhr", (v) => num(v), "") },
    has("hrv") && { group: "rest", name: "HRV nachts", color: "recover", legend: legend([["color-mix(in srgb, var(--recover) 55%, transparent)", "Normalbereich"]]), dots: true, minSpan: 2,
      points: line("hrv", 7).map((p) => { const q = byDay.get(p.d); return { ...p, band: q.hrv_low != null && q.hrv_high != null ? [q.hrv_low, q.hrv_high] : null }; }),
      read: reader("hrv", (v) => num(v), "ms") },
    { group: "rest", name: "Schlaf", type: "bars", color: "recover", points: sleepPoints, height: 116, steps: [1, 2, 4, 8, 10],
      legend: legend([[colors[0], "Tief"], [colors[1], "REM"], [colors[2], "Leicht"]]), read: reader("sleep_s", hours, "min") },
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
    runs.length ? h("ul", { cls: "runs" }, runs.slice(-6).reverse().map((r) => h("li", {}, h("a", { href: `#/lauf/${r.id}` },
      h("strong", {}, dot(r.label), RUN_NAMES[r.label]), h("strong", { cls: "num r" }, `${num(r.distance / 1000, 1)} km`),
      h("span", { cls: "small muted" }, dDay(r.start)), h("span", { cls: "small muted num r" }, `${pace(r.speed)}/km`)))))
      : h("p", { cls: "muted" }, "Noch keine Läufe aufgezeichnet."));
  main.replaceChildren(top, state.table ? history : h("div", { cls: "split wide-left" }, history, latest));
}

// ------------------------------------------------------------ Coach

const CONFIDENCE = {
  mittel: "Die Schätzungen liegen etwas auseinander. Nach der nächsten 4x4-Einheit wird der Wert genauer.",
  niedrig: "Noch grob geschätzt, es fehlen passende Läufe. Beginne am langsamen Ende der Spanne.",
};

async function coachView() {
  const c = await api("coach");
  const i = c.intervals;
  if (!i) {
    main.replaceChildren(pane("Noch keine Empfehlung möglich",
      h("p", { cls: "prose" }, "Laufcoach braucht einen VO2max-Wert deiner Uhr oder einige Läufe mit Puls und GPS. Zwei bis drei normale Läufe reichen für den Anfang.")));
    return;
  }
  const zone = c.zones.find((z) => z.key === "4x4");
  const hasChart = i.model && i.model.usable;
  const hero = h("section", { cls: "hero split wide-right", "data-kind": "hard" },
    h("div", { cls: "stack bare" }, h("h1", {}, "Dein Tempo für 4x4"),
      h("p", { cls: "pace-big" }, clock(i.pace), h("small", {}, " min/km")),
      h("dl", { cls: "goal lesser" },
        h("div", {}, h("dt", {}, "Spanne"), h("dd", {}, `${clock(i.pace_fast)}–${clock(i.pace_slow)}`)),
        h("div", {}, h("dt", {}, "Puls"), h("dd", {}, `${zone.hr_low}–${zone.hr_high}`)),
        h("div", {}, h("dt", {}, "Laufband"), h("dd", {}, `${num(i.speed * 3.6, 1)} km/h`))),
      h("p", { cls: "prose" }, "4 x 4 Minuten, dazwischen 3 Minuten traben. Der Puls braucht etwa zwei Minuten bis in den Zielbereich, lauf anfangs nach Tempo."),
      CONFIDENCE[i.confidence] && h("p", { cls: "muted small prose" }, CONFIDENCE[i.confidence])),
    h("div", { cls: "glass" }, h("h2", {}, "Puls und Tempo, letzte 10 Wochen"), hasChart
      ? h("div", { cls: "after" }, hrPaceChart(i.model, c.hr_max.value, i.speed, [zone.hr_low, zone.hr_high]))
      : h("p", { cls: "muted prose after" }, "Sobald neben lockeren auch schnellere Läufe dabei sind, siehst du hier, wie dein Puls mit dem Tempo steigt.")));

  const plan = h("section", { cls: "pane glass stack" }, h("div", { cls: "bar" }, h("h2", {}, "Nächste 7 Tage"),
    h("span", { cls: "muted num small" }, `${num(c.plan.km)} km, sonst ${num(c.plan.usual_km)} km pro Woche`)),
    h("ol", { cls: "week" }, c.plan.days.map((d, n) => h("li", { cls: d.workout && "on" },
      h("span", { cls: "muted small" }, n === 0 ? "Heute" : dDay(d.date)),
      d.workout ? h("span", { cls: "kind" }, dot(d.workout.kind), d.workout.title) : h("span", { cls: "kind rest" }, d.done ? "Gelaufen" : "Pause"),
      h("span", { cls: "small muted num" }, d.workout ? `${num(d.workout.km, d.workout.km % 1 ? 1 : 0)} km` : "")))),
    /Leicht/.test(c.plan.note) ? null : h("p", { cls: "muted small prose" }, c.plan.note));

  const zones = pane("Trainingsbereiche", h("div", { cls: "zone-table" }, table([{ name: "Bereich" }, { name: "Tempo pro km", r: true }, { name: "Puls", r: true }, { name: "Einsatz" }], c.zones.map((z) =>
    h("tr", {}, h("td", { cls: "nowrap" }, h("strong", {}, z.name)), h("td", { cls: "r nowrap" }, `${clock(z.pace_fast)}–${clock(z.pace_slow)}`),
      h("td", { cls: "r nowrap", "data-label": "Puls" }, z.hr_low ? `${z.hr_low}–${z.hr_high}` : "–"), h("td", { cls: "small" }, z.use))))));

  const side = h("section", { cls: "pane glass stack" }, h("h2", {}, "Entwicklung"),
    c.insights.length ? h("ul", { cls: "notes" }, c.insights.map((x) => h("li", {}, h("h3", {}, x.title), h("p", { cls: "small muted" }, x.text))))
      : h("p", { cls: "muted" }, "Trends erscheinen nach einigen Wochen mit Daten."),
    h("h2", { style: "margin-top:1.75rem" }, "Mögliche Wettkampfzeiten"),
    h("dl", { cls: "goal lesser" }, c.races.map((r) => h("div", {}, h("dt", {}, r.name), h("dd", {}, clock(r.seconds))))),
    h("p", { cls: "muted small prose" }, "Aus dem 4x4-Tempo berechnet. Der Halbmarathon setzt regelmäßige lange Läufe voraus."));

  const evidence = h("div", { cls: "zone-table" }, table([{ name: "Quelle" }, { name: "4x4-Tempo", r: true }, { name: "Anteil", r: true }, { name: "Grundlage" }], i.evidence.map((e) =>
    h("tr", {}, h("td", { cls: "nowrap" }, h("strong", {}, e.title)), h("td", { cls: "r nowrap" }, `${clock(e.pace)}/km`),
      h("td", { cls: "r nowrap share", "data-label": "Anteil" }, `${num(e.share * 100)} %`), h("td", { cls: "small" }, e.text)))));
  const sessions = i.sessions.length
    ? h("div", { cls: "session-table" }, table([{ name: "Datum" }, { name: "Tempo", r: true }, { name: "Wiederholungen" }, { name: "Puls am Ende", r: true }, { name: "Bewertung" }], i.sessions.map((x) =>
      h("tr", { cls: "click", onclick: () => { location.hash = `#/lauf/${x.id}`; } }, h("td", { cls: "nowrap" }, h("a", { href: `#/lauf/${x.id}` }, dShort(x.date))), h("td", { cls: "r nowrap" }, clock(x.pace)),
        h("td", { cls: "nowrap" }, x.reps.map(clock).join("  ")), h("td", { cls: "r nowrap", "data-label": "Puls am Ende" }, x.hr_share ? `${num(x.hr_share * 100)} %` : "–"), h("td", { cls: "small" }, x.why)))))
    : h("p", { cls: "muted" }, "In den letzten acht Wochen wurde keine 4x4-Einheit erkannt.");
  const how = h("section", { cls: "pane glass" }, h("details", {}, h("summary", {}, "Wie das 4x4-Tempo berechnet wird"),
    evidence, h("p", { cls: "muted small prose after" }, `HFmax ${c.hr_max.value}, ${c.hr_max.source}. `, h("a", { href: "#/einstellungen" }, "Wert ändern"),
      ". Deine letzte 4x4-Einheit begrenzt, wie weit sich das Tempo auf einmal ändert."),
    h("h3", {}, "Deine letzten 4x4-Einheiten"), sessions));

  main.replaceChildren(hero, plan, h("div", { cls: "split even" }, zones, side), how);
}

// ------------------------------------------------------------ Läufe

async function runsView() {
  const { runs } = await api("overview");
  runs.reverse();
  const kinds = ["all", ...Object.keys(LABELS).filter((k) => runs.some((r) => r.label === k))];
  const list = state.filter === "all" ? runs : runs.filter((r) => r.label === state.filter);
  const open = (id) => { location.hash = `#/lauf/${id}`; };
  main.replaceChildren(h("section", { cls: "pane glass stack" },
    h("div", { cls: "bar" }, h("h1", {}, "Läufe"), h("div", { cls: "segments", role: "group", "aria-label": "Art des Laufs" }, kinds.map((k) =>
      h("button", { "aria-pressed": String(state.filter === k), onclick: () => { state.filter = k; state.shown = 40; route(true); } }, k === "all" ? "Alle" : LABELS[k])))),
    list.length ? h("div", { cls: "run-table" }, table([{ name: "Datum" }, { name: "Name" }, { name: "Art" }, { name: "Distanz", r: true }, { name: "Dauer", r: true }, { name: "Tempo", r: true }, { name: "Puls", r: true }],
      list.slice(0, state.shown).map((r) => h("tr", { cls: "click", onclick: () => open(r.id) },
        h("td", { cls: "nowrap" }, dTable(r.start)), h("td", {}, h("a", { href: `#/lauf/${r.id}` }, r.name || "Lauf")), h("td", { cls: "nowrap" }, dot(r.label), LABELS[r.label]),
        h("td", { cls: "r nowrap" }, `${num(r.distance / 1000, 2)} km`), h("td", { cls: "r" }, clock(r.duration)), h("td", { cls: "r nowrap" }, `${pace(r.speed)}/km`),
        h("td", { cls: "r" }, num(r.avg_hr))))))
      : h("p", { cls: "muted empty" }, "Noch keine Läufe. Sobald deine Uhr einen Lauf mit Garmin Connect synchronisiert, erscheint er hier."),
    list.length > state.shown && h("button", { onclick: () => { state.shown += 60; route(true); } }, `Weitere anzeigen (${list.length - state.shown})`)));
}

async function runView(id) {
  const r = await api(`runs/${encodeURIComponent(id)}`);
  const fact = (k, v) => h("div", {}, h("dt", {}, k), h("dd", {}, v));
  const iv = r.intervals;
  main.replaceChildren(...[
    h("section", { cls: "hero stack", "data-kind": KIND[r.label] }, h("div", { cls: "stack bare" }, h("p", { cls: "small" }, h("a", { href: "#/laeufe", cls: "standalone" }, "Zurück zu allen Läufen")), h("div", { cls: "bar" }, h("h1", {}, r.name || "Lauf"), h("span", { cls: "muted" }, `${dLong(r.start)}, ${r.start.slice(11, 16)} Uhr`)),
      h("dl", { cls: "goal lesser" }, fact("Distanz", `${num(r.distance / 1000, 2)} km`), fact("Dauer", clock(r.duration)), fact("Tempo", `${pace(r.speed)}/km`), fact("Puls im Schnitt", num(r.avg_hr)),
        fact("Puls maximal", num(r.max_hr)), fact("Höhenmeter", num(r.elevation)), fact("Schrittfrequenz", num(r.cadence)), fact("Belastung", num(r.load)))),
      h("div", { cls: "stack glass" }, r.stream ? runChart(r.stream) : h("p", { cls: "muted" }, "Für diesen Lauf liegen keine Verlaufsdaten vor. Sie werden für die letzten 6 Monate geladen."),
      !r.reliable && h("p", { cls: "muted small" }, "Auf dem Laufband schätzt die Uhr das Tempo. Dieser Lauf zählt deshalb nicht für die Tempo-Empfehlung."))),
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
      h("p", {}, "Garmin hat dir einen Sicherheitscode geschickt."),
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
      h("p", { cls: "prose" }, "Laufcoach holt Läufe, Puls, Schlaf, HRV und Gewicht aus Garmin Connect und schlägt dir dein nächstes Training vor."),
      h("p", { cls: "prose muted" }, "Deine Daten bleiben auf dem Gerät, auf dem Laufcoach läuft. Das Passwort geht nur an Garmin und wird nicht gespeichert."),
      h("p", {}, start)),
    h("div", { cls: "glass" }, loginForm(afterLogin))));
}

function firstSync() {
  const p = state.status.progress;
  main.replaceChildren(h("section", { cls: "pane glass stack" }, h("h1", {}, "Deine Daten werden geladen"),
    h("p", { cls: "prose" }, "Beim ersten Mal holt Laufcoach ein Jahr Gesundheitsdaten und die Details deiner Läufe aus 6 Monaten. Das dauert ein paar Minuten, danach geht es in Sekunden."),
    h("p", { cls: "muted" }, state.status.syncing ? p.text : "Startet …"),
    h("div", { cls: "progress", style: "width:100%;max-width:26rem" }, h("i", { style: `width:${Math.round(p.share * 100)}%` }))));
}

const DAYS = ["Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag"];

async function settingsView() {
  const [cfg, c] = await Promise.all([api("settings"), api("coach")]);
  const st = state.status;
  const note = h("span", { cls: "muted", role: "status" });
  const auto = c.hr_max && !cfg.hr_max ? `Aktuell automatisch ${c.hr_max.value}, ${c.hr_max.source}.` : "Leer lassen für automatische Bestimmung.";
  const form = h("form", { onsubmit: async (e) => {
    e.preventDefault();
    const f = new FormData(e.target), int = (k) => (f.get(k) ? +f.get(k) : null);
    try {
      await api("settings", "PUT", { hr_max: int("hr_max"), runs_per_week: int("runs_per_week"), long_run_day: +f.get("long_run_day") });
      note.textContent = "Gespeichert, Empfehlungen sind neu berechnet.";
    } catch (err) { note.textContent = err.message; }
  } },
    h("label", {}, "Maximale Herzfrequenz", h("span", { cls: "hint" }, auto), h("input", { name: "hr_max", type: "number", inputmode: "numeric", enterkeyhint: "done", min: 120, max: 230, placeholder: "automatisch", value: cfg.hr_max })),
    h("label", {}, "Läufe pro Woche", h("select", { name: "runs_per_week" }, h("option", { value: "" }, "Wie in den letzten Wochen"),
      [1, 2, 3, 4, 5, 6].map((n) => h("option", { value: n, selected: cfg.runs_per_week === n }, n)))),
    h("label", {}, "Tag für den langen Lauf", h("select", { name: "long_run_day" }, DAYS.map((d, n) => h("option", { value: n, selected: cfg.long_run_day === n }, d)))),
    h("div", { cls: "row" }, h("button", { cls: "primary" }, "Speichern"), note));
  const account = st.logged_in
    ? h("div", { cls: "stack" }, h("p", {}, `Verbunden${st.name ? ` als ${st.name}` : ""}. Neue Daten werden alle 2 Stunden abgerufen, solange Laufcoach läuft.`),
      h("p", { cls: "muted" }, "Beim Trennen bleiben die geladenen Daten gespeichert."),
      h("button", { onclick: async () => { await api("logout", "POST"); await poll(); route(); } }, "Verbindung trennen"))
    : loginForm(afterLogin);
  main.replaceChildren(h("section", { cls: "pane glass stack" }, h("h1", {}, "Einstellungen"), h("div", { cls: "split" },
    h("div", { cls: "stack" }, h("h2", {}, "Training"), form), h("div", { cls: "stack" }, h("h2", {}, "Garmin-Konto"), account))));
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
    const on = tab === (page || "") || (tab === "laeufe" && page === "lauf");
    if (on) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  }
  const st = state.status;
  if (!st.has_data && page !== "einstellungen") return st.logged_in ? firstSync() : welcome();
  if (main.childElementCount) main.classList.add("stale"); else main.append(h("div", { cls: "skeleton pane glass" }));
  try {
    const views = { coach: coachView, laeufe: runsView, einstellungen: settingsView, lauf: () => runView(id) };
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
