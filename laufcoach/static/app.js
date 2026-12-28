import { LABELS, api, clock, dLong, dShort, dTable, dayNo, h, hours, icon, num, pace, paceRange } from "./util.js";
import { hrPaceChart, runChart, timeline } from "./charts.js";

const main = document.getElementById("main");
const state = { status: null, days: 90, table: false, filter: "all", shown: 40 };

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
    items.push(h("div", { cls: "notice" }, h("span", {}, "Du siehst erfundene Beispieldaten, nicht deine eigenen."),
      h("button", { cls: "link", onclick: leaveDemo }, st.logged_in ? "Zurück zu meinen Daten" : "Mit Garmin verbinden")));
  } else if (st.error || st.blocked_until) {
    items.push(h("div", { cls: "notice" }, h("span", {}, ERRORS[st.error || "rate_limit"]),
      st.error === "login_expired" && h("a", { href: "#/einstellungen" }, "Neu anmelden")));
  } else if (st.failed_sources.length && st.has_data) {
    items.push(h("div", { cls: "notice" }, `Beim letzten Abruf fehlten: ${st.failed_sources.join(", ")}. Alles andere ist aktuell.`));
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
  if (before && before.last_sync !== state.status.last_sync) route();
  timer = setTimeout(poll, state.status.syncing || !state.status.has_data ? 1200 : 20000);
}

// ------------------------------------------------------------ Bausteine

const panel = (title, ...body) => h("section", { cls: "panel" }, title && h("h2", {}, title), ...body);
const stateRow = (f) => h("li", { cls: f.state }, icon(f.state), h("span", {}, f.text));

function when(iso, today) {
  const n = dayNo(iso) - dayNo(today);
  return n === 0 ? "Heute" : n === 1 ? "Morgen" : dLong(iso);
}

function workoutSteps(w) {
  return h("ol", { cls: "steps" }, w.steps.map((st, i) =>
    h("li", {}, h("span", { cls: w.steps.length === 1 || i === 1 ? "key" : "" }, st.name), h("span", { cls: "num" }, st.amount),
      h("span", { cls: "num" }, st.pace ? `${paceRange(st.pace)}/km` : ""),
      h("span", { cls: "num" }, st.hr ? `Puls ${st.hr[0]}–${st.hr[1]}` : ""))));
}

const table = (cols, rows) => h("div", { cls: "scroll" }, h("table", {},
  h("thead", {}, h("tr", {}, cols.map((c) => h("th", { scope: "col", cls: c.r && "r" }, c.name)))),
  h("tbody", {}, rows)));

// ------------------------------------------------------------ Übersicht

const HEADLINE = {
  green: "Du bist bereit für hartes Training",
  yellow: "Heute lieber locker bleiben",
  red: "Heute ist Erholung dran",
};

async function overview() {
  const data = await api("overview");
  const today = data.today, to = dayNo(today), from = to - state.days + 1;
  const daily = data.daily.map((d) => ({ ...d, d: dayNo(d.date) }));
  const byDay = new Map(daily.map((d) => [d.d, d]));
  const runs = data.runs.map((r) => ({ ...r, d: dayNo(r.start) }));

  const ready = data.readiness, next = data.next;
  const known = ready.factors.some((f) => f.key !== "load" && f.key !== "hard");
  const top = h("div", { cls: "pair" },
    h("section", { cls: "panel stack" },
      h("h1", {}, known ? HEADLINE[ready.level] : "Noch keine Werte von heute"),
      !known && h("p", { cls: "muted" }, "Synchronisiere deine Uhr mit der Garmin-App, dann erscheint hier deine Tagesform."),
      h("ul", { cls: "factors" }, ready.factors.map(stateRow))),
    next ? h("section", { cls: "panel workout" },
      h("div", { cls: "head" }, h("h2", {}, `${when(next.date, today)}: ${next.workout.title}`),
        h("span", { cls: "muted num" }, `${num(next.workout.km, next.workout.km % 1 ? 1 : 0)} km, etwa ${next.workout.minutes} min`)),
      workoutSteps(next.workout),
      h("p", { cls: "muted prose" }, next.why, " ", h("a", { href: "#/coach" }, "Zur Begründung und zum Wochenplan")))
      : panel("Nächstes Training", h("p", { cls: "muted prose" }, "Für eine Empfehlung fehlen noch Daten. Zeichne ein paar Läufe mit Pulsmessung auf.")));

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
    const row = d == null ? newest : byDay.get(d);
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
    { name: weekly ? "Laufkilometer pro Woche" : "Laufkilometer", type: "bars", color: "train", points: kmPoints, height: 96, empty: "Keine Läufe in diesem Zeitraum",
      read: (d) => {
        if (weekly || d == null) {
          const a = weekStart(d ?? to);
          return { value: unit(num(kmOf(a, a + 6), 1), "km"), sub: d == null ? "diese Woche" : `Woche ab ${dShort(a)}` };
        }
        return { value: unit(kmOf(d, d) ? num(kmOf(d, d), 1) : "–", "km"), sub: "" };
      } },
    has("vo2max") && { name: "VO2max", color: "train", points: line("vo2max"), minSpan: 0.6, maxGap: 40, read: reader("vo2max", (v) => num(v, 1), "", 60) },
    { name: "Ruhepuls", color: "recover", dots: true, points: line("rhr", 7), minSpan: 1, read: reader("rhr", (v) => num(v), "Schläge/min") },
    has("hrv") && { name: "HRV nachts", color: "recover", legend: legend([["color-mix(in srgb, var(--recover) 25%, var(--surface))", "Dein Normalbereich"]]), dots: true, minSpan: 2,
      points: line("hrv", 7).map((p) => { const q = byDay.get(p.d); return { ...p, band: q.hrv_low != null && q.hrv_high != null ? [q.hrv_low, q.hrv_high] : null }; }),
      read: reader("hrv", (v) => num(v), "ms") },
    { name: "Schlaf", type: "bars", color: "recover", points: sleepPoints, height: 100, steps: [1, 2, 4, 8, 10],
      legend: legend([[colors[0], "Tief"], [colors[1], "REM"], [colors[2], "Leicht"]]), read: reader("sleep_s", hours, "min") },
    has("weight") && { name: "Gewicht", color: "body", points: line("weight"), minSpan: 0.4, maxGap: 45, read: reader("weight", (v) => num(v, 1), "kg", 60) },
    has("steps") && { name: "Schritte", color: "body", type: "bars", height: 72,
      points: state.days > 120 ? kmPoints.map(({ d }) => ({ d, span: 7, v: mean("steps", d, d + 6) || 0 })) : line("steps"),
      read: reader("steps", (v) => num(v), "", 2) },
  ].filter(Boolean);

  const cols = [["date", "Datum", (v) => dTable(v)], ["km", "Lauf-km", (v) => (v ? num(v, 1) : "–")], ["rhr", "Ruhepuls", num], ["hrv", "HRV", num], ["sleep_s", "Schlaf", hours],
    ["sleep_score", "Schlafscore", num], ["stress", "Stress", num], ["bb_high", "Body Battery max.", num], ["weight", "Gewicht", (v) => num(v, 1)], ["vo2max", "VO2max", (v) => num(v, 1)], ["steps", "Schritte", num]];
  const whenNode = h("span", { cls: "when muted" });
  const view = state.table
    ? table(cols.map(([, name], i) => ({ name, r: i > 0 })), daily.filter((d) => d.d >= from).reverse().map((d) =>
      h("tr", {}, cols.map(([k, , f], i) => h("td", { cls: i ? "r nowrap" : "nowrap" }, f(k === "km" ? kmOf(d.d, d.d) : d[k]))))))
    : timeline(tracks, from, to, whenNode);

  const range = h("div", { cls: "segments", role: "group", "aria-label": "Zeitraum" }, [[30, "30 Tage"], [90, "3 Monate"], [180, "6 Monate"], [365, "1 Jahr"]].map(([n, name]) =>
    h("button", { "aria-pressed": String(state.days === n), onclick: () => { state.days = n; route(true); } }, name)));
  main.replaceChildren(top, h("section", { cls: "panel stack" },
    h("div", { cls: "filters" }, h("div", { cls: "head" }, h("h2", {}, "Verlauf"), !state.table && whenNode),
      h("div", { cls: "filters" }, range, h("button", { onclick: () => { state.table = !state.table; route(true); } }, state.table ? "Als Diagramm" : "Als Tabelle"))),
    view));
}

// ------------------------------------------------------------ Coach

const CONFIDENCE = {
  hoch: "Mehrere Quellen stimmen gut überein.",
  mittel: "Die Quellen liegen etwas auseinander oder es fehlt eine aktuelle 4x4-Einheit.",
  niedrig: "Noch wenig passende Daten. Lauf die erste Wiederholung am langsamen Ende.",
};

async function coachView() {
  const c = await api("coach");
  const i = c.intervals;
  if (!i) {
    main.replaceChildren(panel("Noch keine Empfehlung möglich",
      h("p", { cls: "prose" }, "Dafür braucht Laufcoach entweder einen VO2max-Wert deiner Uhr oder einige Läufe mit Puls und GPS. ",
        "Zwei bis drei normale Läufe reichen für den Anfang; eine 4x4-Einheit macht die Empfehlung deutlich genauer.")));
    return;
  }
  const zone = c.zones.find((z) => z.key === "4x4");
  const hero = h("section", { cls: "panel stack" },
    h("h1", {}, "Dein Tempo für die nächsten 4x4"),
    h("p", { cls: "pace-big" }, clock(i.pace), h("small", {}, " min/km")),
    h("dl", { cls: "facts" },
      h("div", {}, h("dt", {}, "Spanne"), h("dd", {}, `${clock(i.pace_fast)}–${clock(i.pace_slow)}`)),
      h("div", {}, h("dt", {}, "Laufband"), h("dd", {}, `${num(i.speed * 3.6, 1)} km/h`)),
      h("div", {}, h("dt", {}, "Zielpuls"), h("dd", {}, `${zone.hr_low}–${zone.hr_high}`)),
      h("div", {}, h("dt", {}, "Sicherheit"), h("dd", {}, i.confidence))),
    h("p", { cls: "prose" }, "4 x 4 Minuten, dazwischen 3 Minuten locker traben. Den Zielpuls erreichst du erst nach etwa zwei Minuten. ",
      "Lauf die erste Wiederholung deshalb nach Tempo, nicht nach Puls."),
    h("p", { cls: "muted small prose" }, CONFIDENCE[i.confidence]));
  const chart = h("section", { cls: "panel" }, h("h2", {}, "Puls und Tempo in deinen Läufen"),
    i.model && i.model.usable
      ? [h("p", { cls: "muted small prose" }, "Jeder Punkt ist ein gleichmäßiger 3-Minuten-Abschnitt der letzten 10 Wochen."), hrPaceChart(i.model, c.hr_max.value, i.speed, [zone.hr_low, zone.hr_high])]
      : h("p", { cls: "muted prose" }, "Für diese Auswertung fehlen Abschnitte mit unterschiedlichem Tempo. Sobald neben lockeren Läufen auch schnellere dabei sind, erscheint hier das Diagramm."));

  const evidence = panel("So kommt das Tempo zustande",
    table([{ name: "Quelle" }, { name: "4x4-Tempo", r: true }, { name: "Gewicht" }, { name: "Grundlage" }], i.evidence.map((e) =>
      h("tr", {}, h("td", { cls: "nowrap" }, h("strong", {}, e.title)), h("td", { cls: "r nowrap" }, `${clock(e.pace)}/km`),
        h("td", {}, h("span", { cls: "weight" }, h("span", {}, h("i", { style: `width:${e.share * 100}%` })), h("span", { cls: "num" }, `${num(e.share * 100)} %`))),
        h("td", { cls: "small" }, e.text)))),
    h("p", { cls: "muted small prose after" }, `HFmax ${c.hr_max.value}, ${c.hr_max.source}. Stimmt der Wert nicht, `, h("a", { href: "#/einstellungen" }, "trag ihn selbst ein"),
      ", er beeinflusst alle Empfehlungen. Deine letzte 4x4-Einheit begrenzt außerdem, wie weit sich das Tempo auf einmal ändert."));

  const past = panel("Deine letzten 4x4-Einheiten", i.sessions.length
    ? table([{ name: "Datum" }, { name: "Tempo", r: true }, { name: "Wiederholungen" }, { name: "Puls am Ende", r: true }, { name: "Einschätzung" }], i.sessions.map((x) =>
      h("tr", { cls: "click", onclick: () => { location.hash = `#/lauf/${x.id}`; } }, h("td", { cls: "nowrap" }, h("a", { href: `#/lauf/${x.id}` }, dShort(x.date))), h("td", { cls: "r nowrap" }, clock(x.pace)),
        h("td", { cls: "nowrap" }, x.reps.map(clock).join("  ")), h("td", { cls: "r nowrap" }, x.hr_share ? `${num(x.hr_share * 100)} %` : "–"), h("td", { cls: "small" }, x.why))))
    : h("p", { cls: "muted prose" }, "In den letzten acht Wochen wurde keine 4x4-Einheit erkannt. Nach der ersten passt sich das Tempo an deinen Puls und dein Durchhalten an."));

  const kindClass = { "4x4": "hard", threshold: "hard", long: "long", easy: "easy" };
  const plan = h("section", { cls: "panel" }, h("div", { cls: "head" }, h("h2", {}, "Vorschlag für die nächsten 7 Tage"),
    h("span", { cls: "muted num" }, `${num(c.plan.km)} km, zuletzt ${num(c.plan.usual_km)} km pro Woche`)),
    h("ol", { cls: "week" }, c.plan.days.map((d, n) => h("li", {},
      h("span", { cls: "muted small" }, n === 0 ? "Heute" : `${d.weekday.slice(0, 2)}, ${dShort(d.date)}`),
      d.workout ? h("span", { cls: "kind" }, h("span", { cls: `dot ${kindClass[d.workout.kind]}`, "aria-hidden": "true" }), d.workout.title)
        : h("span", { cls: "kind rest" }, d.done ? "Schon gelaufen" : "Pause"),
      h("span", { cls: "small muted num" }, d.workout ? `${num(d.workout.km, d.workout.km % 1 ? 1 : 0)} km` : "")))),
    h("p", { cls: "muted small prose after" }, `${c.plan.note} Der Plan passt sich täglich an deine Werte an.`));

  const zones = panel("Deine Trainingsbereiche", table([{ name: "Bereich" }, { name: "Tempo pro km", r: true }, { name: "Puls", r: true }, { name: "Wofür" }], c.zones.map((z) =>
    h("tr", {}, h("td", { cls: "nowrap" }, h("strong", {}, z.name)), h("td", { cls: "r nowrap" }, `${clock(z.pace_fast)}–${clock(z.pace_slow)}`),
      h("td", { cls: "r nowrap" }, z.hr_low ? `${z.hr_low}–${z.hr_high}` : "–"), h("td", { cls: "small" }, z.use)))));

  const side = h("section", { cls: "panel stack" }, h("h2", {}, "Was auffällt"),
    c.insights.length ? h("ul", { cls: "insights" }, c.insights.map((x) => h("li", { cls: x.state }, icon(x.state), h("div", {}, h("h3", {}, x.title), h("p", { cls: "small" }, x.text)))))
      : h("p", { cls: "muted" }, "Noch nichts Auffälliges. Trends erscheinen nach einigen Wochen mit Daten."),
    h("h2", { style: "margin-top:1.5rem" }, "Mögliche Wettkampfzeiten"),
    h("dl", { cls: "facts" }, c.races.map((r) => h("div", {}, h("dt", {}, r.name), h("dd", {}, clock(r.seconds))))),
    h("p", { cls: "muted small prose" }, "Rechnerisch aus deinem 4x4-Tempo. Für den Halbmarathon gilt das nur mit genug langen Läufen."));

  main.replaceChildren(h("div", { cls: "pair" }, hero, chart), plan, evidence, past, h("div", { cls: "pair" }, side, zones));
}

// ------------------------------------------------------------ Läufe

async function runsView() {
  const { runs } = await api("overview");
  runs.reverse();
  const kinds = ["all", ...Object.keys(LABELS).filter((k) => runs.some((r) => r.label === k))];
  const list = state.filter === "all" ? runs : runs.filter((r) => r.label === state.filter);
  const open = (id) => { location.hash = `#/lauf/${id}`; };
  main.replaceChildren(h("section", { cls: "panel stack" },
    h("div", { cls: "filters" }, h("h1", {}, "Läufe"), h("div", { cls: "segments", role: "group", "aria-label": "Art des Laufs" }, kinds.map((k) =>
      h("button", { "aria-pressed": String(state.filter === k), onclick: () => { state.filter = k; state.shown = 40; route(true); } }, k === "all" ? "Alle" : LABELS[k])))),
    list.length ? table([{ name: "Datum" }, { name: "Name" }, { name: "Art" }, { name: "Distanz", r: true }, { name: "Dauer", r: true }, { name: "Tempo", r: true }, { name: "Puls", r: true }, { name: "Höhenmeter", r: true }, { name: "Belastung", r: true }],
      list.slice(0, state.shown).map((r) => h("tr", { cls: "click", onclick: () => open(r.id) },
        h("td", { cls: "nowrap" }, dTable(r.start)), h("td", {}, h("a", { href: `#/lauf/${r.id}` }, r.name || "Lauf")), h("td", {}, LABELS[r.label]),
        h("td", { cls: "r nowrap" }, `${num(r.distance / 1000, 2)} km`), h("td", { cls: "r" }, clock(r.duration)), h("td", { cls: "r nowrap" }, `${pace(r.speed)}/km`),
        h("td", { cls: "r" }, num(r.avg_hr)), h("td", { cls: "r" }, num(r.elevation)), h("td", { cls: "r" }, num(r.load)))))
      : h("p", { cls: "muted empty" }, "Noch keine Läufe. Sobald deine Uhr einen Lauf mit Garmin Connect synchronisiert, erscheint er hier."),
    list.length > state.shown && h("button", { onclick: () => { state.shown += 60; route(true); } }, `Weitere anzeigen (${list.length - state.shown})`)));
}

async function runView(id) {
  const r = await api(`runs/${encodeURIComponent(id)}`);
  const fact = (k, v) => h("div", {}, h("dt", {}, k), h("dd", {}, v));
  const iv = r.intervals;
  main.replaceChildren(
    h("p", {}, h("a", { href: "#/laeufe" }, "Alle Läufe")),
    h("section", { cls: "panel stack" }, h("div", { cls: "head" }, h("h1", {}, r.name || "Lauf"), h("span", { cls: "muted" }, `${dLong(r.start)}, ${r.start.slice(11, 16)} Uhr`)),
      h("dl", { cls: "facts" }, fact("Distanz", `${num(r.distance / 1000, 2)} km`), fact("Dauer", clock(r.duration)), fact("Tempo", `${pace(r.speed)}/km`), fact("Puls im Schnitt", num(r.avg_hr)),
        fact("Puls maximal", num(r.max_hr)), fact("Höhenmeter", num(r.elevation)), fact("Schrittfrequenz", num(r.cadence)), fact("Art", LABELS[r.label])),
      r.stream ? runChart(r.stream) : h("p", { cls: "muted" }, "Für diesen Lauf liegen keine Verlaufsdaten vor. Sie werden für die letzten 6 Monate geladen."),
      !r.reliable && h("p", { cls: "muted small" }, "Auf dem Laufband schätzt die Uhr das Tempo. Dieser Lauf zählt deshalb nicht für die Tempo-Empfehlung.")),
    iv && panel(`${iv.is_4x4 ? "4x4" : "Intervalle"}: ${iv.reps.length} Wiederholungen`, table([{ name: "Nr." }, { name: "Dauer", r: true }, { name: "Tempo", r: true }, { name: "Puls im Schnitt", r: true }, { name: "Puls am Ende", r: true }],
      iv.reps.map((x, n) => h("tr", {}, h("td", {}, n + 1), h("td", { cls: "r" }, clock(x.seconds)), h("td", { cls: "r" }, `${pace(x.speed)}/km`), h("td", { cls: "r" }, num(x.hr)), h("td", { cls: "r" }, num(x.hr_peak)))))),
    r.laps.length > 1 && panel("Runden", table([{ name: "Nr." }, { name: "Distanz", r: true }, { name: "Dauer", r: true }, { name: "Tempo", r: true }, { name: "Puls", r: true }],
      r.laps.map((x, n) => h("tr", {}, h("td", {}, n + 1), h("td", { cls: "r" }, `${num(x.distance / 1000, 2)} km`), h("td", { cls: "r" }, clock(x.duration)), h("td", { cls: "r" }, `${pace(x.distance / x.duration)}/km`), h("td", { cls: "r" }, num(x.avg_hr)))))));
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
      h("label", {}, "Code", h("input", { name: "code", inputmode: "numeric", autocomplete: "one-time-code", pattern: "\\s*[0-9]{4,8}\\s*", required: true, autofocus: true })), error, button));
    box.querySelector("input").focus();
  };
  const button = h("button", { cls: "primary" }, "Mit Garmin verbinden");
  box.append(h("form", { onsubmit: submit(button, "Verbindet, kann eine Minute dauern …", async (f) => {
    const res = await api("login", "POST", { email: f.get("email"), password: f.get("password") });
    if (res.result === "mfa") mfa(); else done();
  }) },
    h("label", {}, "E-Mail deines Garmin-Kontos", h("input", { name: "email", type: "email", autocomplete: "username", required: true })),
    h("label", {}, "Passwort", h("input", { name: "password", type: "password", autocomplete: "current-password", required: true })), error, button));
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
  const point = (t) => h("li", { cls: "good" }, icon("good"), h("span", {}, t));
  main.replaceChildren(h("div", { cls: "welcome" },
    h("div", { cls: "stack" }, h("h1", {}, "Verbinde dein Garmin-Konto"),
      h("p", { cls: "prose" }, "Laufcoach holt deine Läufe, Puls, Schlaf, HRV und Gewicht automatisch aus Garmin Connect und leitet daraus dein nächstes Training ab."),
      h("ul", {}, point("Alle Daten bleiben auf diesem Rechner."), point("Dein Passwort geht nur an Garmin und wird nicht gespeichert."), point("Laufcoach liest nur und ändert nichts in deinem Konto.")),
      h("p", {}, start)),
    h("section", { cls: "panel" }, loginForm(afterLogin))));
}

function firstSync() {
  const p = state.status.progress;
  main.replaceChildren(h("section", { cls: "panel stack" }, h("h1", {}, "Deine Daten werden geladen"),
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
    h("label", {}, "Maximale Herzfrequenz", h("span", { cls: "hint" }, auto), h("input", { name: "hr_max", type: "number", min: 120, max: 230, placeholder: "automatisch", value: cfg.hr_max })),
    h("label", {}, "Läufe pro Woche", h("select", { name: "runs_per_week" }, h("option", { value: "" }, "Wie in den letzten Wochen"),
      [1, 2, 3, 4, 5, 6].map((n) => h("option", { value: n, selected: cfg.runs_per_week === n }, n)))),
    h("label", {}, "Tag für den langen Lauf", h("select", { name: "long_run_day" }, DAYS.map((d, n) => h("option", { value: n, selected: cfg.long_run_day === n }, d)))),
    h("div", { cls: "row" }, h("button", { cls: "primary" }, "Speichern"), note));
  const account = st.logged_in
    ? h("div", { cls: "stack" }, h("p", {}, `Verbunden${st.name ? ` als ${st.name}` : ""}. Neue Daten werden alle 2 Stunden abgerufen, solange Laufcoach läuft.`),
      h("p", { cls: "muted" }, "Beim Trennen bleiben die geladenen Daten auf diesem Rechner."),
      h("button", { onclick: async () => { await api("logout", "POST"); await poll(); route(); } }, "Verbindung trennen"))
    : loginForm(afterLogin);
  main.replaceChildren(h("h1", {}, "Einstellungen"), h("div", { cls: "pair" }, panel("Garmin-Konto", account), panel("Training", form)));
}

// ------------------------------------------------------------ Navigation

let ticket = 0;
async function route(keep = false) {
  const my = ++ticket;
  const [, page, id] = location.hash.split("/");
  for (const a of document.querySelectorAll("nav a")) {
    const target = a.getAttribute("href").slice(2);
    const on = target === (page || "") || (target === "laeufe" && page === "lauf");
    if (on) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  }
  const st = state.status;
  if (!st.has_data && page !== "einstellungen") return st.logged_in ? firstSync() : welcome();
  if (main.childElementCount) main.classList.add("stale"); else main.append(h("div", { cls: "skeleton" }));
  try {
    const views = { coach: coachView, laeufe: runsView, einstellungen: settingsView, lauf: () => runView(id) };
    await (views[page] || overview)();
  } catch (e) {
    if (my === ticket) main.replaceChildren(h("section", { cls: "panel stack" }, h("h2", {}, "Das hat nicht geklappt"), h("p", {}, e.message), h("button", { onclick: () => route() }, "Erneut versuchen")));
  }
  if (my === ticket) { main.classList.remove("stale"); if (!keep) window.scrollTo(0, 0); }
}
window.addEventListener("hashchange", () => route());
await poll();
await route();
setInterval(() => { if (state.status && !state.status.has_data && state.status.logged_in && location.hash !== "#/einstellungen") firstSync(); }, 1200);
