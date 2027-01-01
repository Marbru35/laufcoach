import { clock, dMonth, dShort, dayNo, h, num, s } from "./util.js";

const COLOR = { train: "var(--train)", recover: "var(--recover)", body: "var(--body)" };
const scale = (d0, d1, r0, r1) => (x) => r0 + ((x - d0) / (d1 - d0 || 1)) * (r1 - r0);

export function ticks(lo, hi, count = 3, steps = [1, 2, 2.5, 5, 10]) {
  const raw = (hi - lo) / count || 1;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = mag * steps.find((x) => x * mag >= raw - 1e-9);
  const out = [];
  for (let t = Math.ceil(lo / step - 1e-9) * step; t <= hi + 1e-9; t += step) out.push(+t.toFixed(6));
  return out;
}

const path = (pts) => pts.map((p, i) => `${i && !p.gap ? "L" : "M"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join("");
// Säule mit runder Oberkante und gerader Basis
function column(x, y, w, height, round = true) {
  const r = round ? Math.min(4, w / 2, height) : 0;
  return `M${x} ${y + height}V${y + r}Q${x} ${y} ${x + r} ${y}H${x + w - r}Q${x + w} ${y} ${x + w} ${y + r}V${y + height}Z`;
}

/** Maus: beim Verlassen zurücksetzen. Finger: der Wert bleibt nach dem Loslassen stehen, außer es wurde gescrollt. */
function onLeave(node, reset) {
  node.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") reset(); });
  node.addEventListener("pointercancel", reset);
}

/** Zeichnet neu, sobald sich die Breite ändert. */
export function responsive(node, draw) {
  let last = 0;
  new ResizeObserver(([e]) => {
    const w = Math.floor(e.contentRect.width);
    if (w > 0 && w !== last) { last = w; draw(w); }
  }).observe(node);
  return node;
}

/**
 * Laufbahn hinter der ganzen Seite: oben um das Innenfeld, danach in Kurven von Seite zu Seite.
 * Bahn 1 leuchtet in der Farbe der Trainingsart (`data-kind` im ersten Bereich), das Glas darüber streut ihr Licht.
 */
export function track(node, main) {
  const LANE = 14, COUNT = 5, IN = 110, OUT = 180;
  let seen = "";
  const draw = () => {
    const hero = main.querySelector("[data-kind]"), bare = hero?.querySelector(".bare");
    node.className = hero?.dataset.kind || "";
    const box = main.getBoundingClientRect(), W = document.documentElement.clientWidth, H = Math.ceil(box.bottom + window.scrollY);
    const top = Math.round((main.firstElementChild || main).getBoundingClientRect().top + window.scrollY) - (hero ? 0 : 8);
    // Die erste Querung bleibt unter dem Text, der ohne Glas auf Schwarz steht
    const free = bare ? Math.round(bare.getBoundingClientRect().bottom + window.scrollY) + 48 : top + 260;
    const key = [W, H, top, free].join();
    if (key === seen || !box.width) return;
    seen = key;
    const R = box.right + 2, L = Math.max(8, box.left - 40), STEP = W < 736 ? 460 : 620;
    // d = Abstand von der Innenkante. In Rechtskurven liegt er außen, in Linkskurven innen.
    const at = (d) => {
      const a = IN + d, b = OUT - d;
      let p = `M0 ${top - d}H${R - IN}A${a} ${a} 0 0 1 ${R + d} ${top + IN}`;
      for (let y = Math.max(free, top + 2 * IN); ; y += 2 * STEP) {
        p += `V${y - IN}A${a} ${a} 0 0 1 ${R - IN} ${y + d}H${L + OUT}A${b} ${b} 0 0 0 ${L + d} ${y + OUT}`;
        if (y + OUT > H) return p;
        p += `V${y + STEP - OUT}A${b} ${b} 0 0 0 ${L + OUT} ${y + STEP - d}H${R - IN}A${a} ${a} 0 0 1 ${R + d} ${y + STEP + IN}`;
        if (y + STEP + IN > H) return p;
      }
    };
    const lit = at(LANE / 2);
    node.replaceChildren(s("svg", { width: W, height: H },
      s("defs", {},
        s("linearGradient", { id: "fade-in" }, s("stop", { offset: 0.26, "stop-color": "#000" }), s("stop", { offset: 0.62, "stop-color": "#fff" })),
        s("mask", { id: "start", maskUnits: "userSpaceOnUse", x: 0, y: 0, width: W, height: H },
          s("rect", { width: W, height: top + 60, fill: "url(#fade-in)" }), s("rect", { y: top + 60, width: W, height: H, fill: "#fff" }))),
      s("g", { mask: "url(#start)" },
        // Streulicht aus vielen dünnen Lagen: weicher Verlauf ohne Filter, der bei langen Seiten Speicher frisst
        Array.from({ length: 16 }, (_, n) => s("path", { cls: "spill", d: lit, style: `stroke-width:${12 + 0.55 * n * n}` })),
        s("path", { cls: "run", d: lit, style: `stroke-width:${LANE - 5}` }),
        Array.from({ length: COUNT + 1 }, (_, n) => s("path", { d: at(n * LANE) })))));
  };
  let frame = 0;
  const later = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(draw); };
  new ResizeObserver(later).observe(main);
  new MutationObserver(later).observe(main, { childList: true });
  window.addEventListener("resize", later);
}

/** Gestapelte Spuren mit gemeinsamer Zeitskala und gemeinsamem Lesestrich. */
export function timeline(tracks, from, to, whenNode) {
  const PAD = { l: 42, r: 10 };
  const rows = [];
  const root = h("div", { cls: "timeline", tabindex: 0, role: "group",
    "aria-label": "Verlauf aller Werte. Mit den Pfeiltasten Tag für Tag ablesen, Werte auch als Tabelle verfügbar." });
  let width = 0, current = null;
  const x = (d) => scale(from - 0.5, to + 0.5, PAD.l, width - PAD.r)(d);

  for (const t of tracks) {
    const value = h("div", { cls: "value" }), sub = h("div", { cls: "sub" });
    const plot = h("div", { cls: "plot" });
    root.append(h("div", { cls: "track" },
      h("div", { cls: "label" }, h("div", { cls: "name" }, t.name), value, sub, t.legend), plot));
    rows.push({ t, value, sub, plot, cross: null });
  }
  const axisPlot = h("div", { cls: "plot" });
  root.append(h("div", { cls: "track axis" }, h("div"), axisPlot));

  function draw() {
    for (const row of rows) drawTrack(row);
    const axis = s("svg", { cls: "chart", height: 22, "aria-hidden": "true" });
    const months = [];
    for (let d = from; d <= to; d++) if (new Date(d * 864e5).getUTCDate() === 1) months.push(d);
    let marks = months.map((d) => [d, dMonth(d)]);
    if (to - from <= 45) marks = Array.from({ length: Math.floor((to - from) / 7) + 1 }, (_, i) => [to - i * 7, dShort(to - i * 7)]);
    const minGap = to - from <= 45 ? 56 : 40;
    let lastX = -99;
    for (const [d, label] of marks.sort((a, b) => a[0] - b[0])) {
      if (x(d) - lastX < minGap || x(d) > width - 14) continue;
      lastX = x(d);
      axis.append(s("text", { x: x(d), y: 15, "text-anchor": "middle" }, label));
    }
    axisPlot.replaceChildren(axis);
    show(current);
  }

  function drawTrack(row) {
    const { t } = row, H = t.height || 110, top = 8, bottom = H - 4;
    const svg = s("svg", { cls: "chart", height: H, "aria-hidden": "true" });
    const inRange = t.points.filter((p) => p.d >= from && p.d <= to);
    if (!inRange.length) {
      svg.append(s("text", { x: PAD.l, y: H / 2 }, t.empty || "Keine Werte in diesem Zeitraum"));
      row.plot.replaceChildren(svg);
      return;
    }
    const bars = t.type === "bars";
    const all = inRange.flatMap((p) => (bars ? [p.v] : [p.v, ...(p.band || [])]));
    let lo = bars ? 0 : Math.min(...all), hi = Math.max(...all);
    if (!bars) { const m = Math.max((hi - lo) * 0.12, t.minSpan || 0.5); lo -= m; hi += m; }
    const y = scale(lo, hi, bottom, top);
    let marks = ticks(lo, hi, 2, t.steps);
    if (marks.length < 2) marks = ticks(lo, hi, 4, t.steps);
    for (const k of marks) {
      svg.append(s("line", { cls: k === 0 && bars ? "base" : "grid", x1: PAD.l, x2: width - PAD.r, y1: y(k), y2: y(k) }),
        s("text", { x: PAD.l - 8, y: y(k) + 4, "text-anchor": "end" }, num(k, k % 1 ? 1 : 0)));
    }
    if (bars) {
      for (const p of inRange) {
        const span = p.span || 1;
        const slot = x(p.d + span) - x(p.d), w = Math.max(1, Math.min(24, slot - 2));
        const left = x(p.d - 0.5) + (slot - w) / 2;
        let base = 0;
        const parts = p.parts || [{ v: p.v, color: COLOR[t.color] }];
        parts.forEach((part, i) => {
          if (!part.v) return;
          const y0 = y(base), y1 = y(base + part.v);
          const cut = i < parts.length - 1 && y0 - y1 > 4 && w > 3 ? 2 : 0;
          svg.append(s("path", { d: column(left, y1 + cut, w, Math.max(0.5, y0 - y1 - cut), i === parts.length - 1), fill: part.color }));
          base += part.v;
        });
      }
    } else {
      const band = inRange.filter((p) => p.band);
      if (band.length > 1) {
        svg.append(s("path", { fill: COLOR[t.color], opacity: 0.2, d:
          path(band.map((p) => ({ x: x(p.d), y: y(p.band[1]) }))) +
          path([...band].reverse().map((p) => ({ x: x(p.d), y: y(p.band[0]) }))).replace("M", "L") + "Z" }));
      }
      if (t.dots) for (const p of inRange) svg.append(s("circle", { cx: x(p.d), cy: y(p.v), r: 1.6, fill: COLOR[t.color], opacity: 0.4 }));
      const pts = inRange.map((p, i) => ({ x: x(p.d), y: y(p.avg ?? p.v), gap: i && p.d - inRange[i - 1].d > (t.maxGap || 14) }));
      svg.append(s("path", { d: path(pts), fill: "none", stroke: COLOR[t.color], "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" }));
      const end = pts[pts.length - 1];
      svg.append(s("circle", { cx: end.x, cy: end.y, r: 4, fill: COLOR[t.color], stroke: "var(--under, var(--surface))", "stroke-width": 2 }));
    }
    row.cross = s("line", { cls: "cross", y1: 0, y2: H, visibility: "hidden" });
    svg.append(row.cross);
    row.plot.replaceChildren(svg);
  }

  function show(d) {
    current = d;
    whenNode.textContent = d == null ? "" : d === to ? "Heute" : dShort(d);
    for (const { t, value, sub, cross } of rows) {
      const r = t.read(d);
      value.replaceChildren(...[r.value].flat());
      sub.textContent = r.sub || "";
      if (cross) {
        cross.setAttribute("visibility", d == null ? "hidden" : "visible");
        if (d != null) { cross.setAttribute("x1", x(d)); cross.setAttribute("x2", x(d)); }
      }
    }
  }
  const move = (e) => {
    const box = rows[0].plot.getBoundingClientRect();
    const px = e.clientX - box.left;
    if (px < PAD.l - 12 || px > box.width) return show(null);
    show(Math.max(from, Math.min(to, Math.round(scale(PAD.l, width - PAD.r, from - 0.5, to + 0.5)(px)))));
  };
  root.addEventListener("pointermove", move);
  root.addEventListener("click", move);
  onLeave(root, () => show(null));
  root.addEventListener("blur", () => show(null));
  root.addEventListener("keydown", (e) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, PageUp: -7, PageDown: 7 }[e.key];
    if (step) { e.preventDefault(); show(Math.max(from, Math.min(to, (current ?? to + (step < 0 ? 1 : 0)) + step))); }
    if (e.key === "Escape") show(null);
  });
  responsive(axisPlot, (w) => { width = w; draw(); });
  show(null);
  return root;
}

/**
 * Sieben Tage als Säulen mit dem Wert darüber. Antippen wählt einen Tag.
 * days: { label, name, v, text, parts: [{ v, color }] }, goal: Ziellinie in derselben Einheit wie v
 */
export function weekBars(days, selected, goal, pick) {
  const top = Math.max(goal || 0, ...days.map((d) => d.v || 0)) || 1;
  const buttons = days.map((d, i) => h("button", { "aria-pressed": String(i === selected), "aria-label": `${d.name}: ${d.v ? d.text : "keine Werte"}`, disabled: !d.v, onclick: () => {
    buttons.forEach((b, n) => b.setAttribute("aria-pressed", String(n === i)));
    pick(i);
  } },
    h("span", { cls: "amount" }, d.v ? d.text : "–"),
    h("span", { cls: "column" }, d.v > 0 && d.parts.filter((p) => p.v).map((p) => h("i", { style: `height:calc(var(--h) * ${(p.v / top).toFixed(4)});background:${p.color}` }))),
    h("span", { cls: "day" }, d.label)));
  return h("div", { cls: "days", style: `--n:${days.length}` }, goal && h("span", { cls: "goal-line", "aria-hidden": "true", style: `--at:${(goal / top).toFixed(4)}` }), buttons);
}

/**
 * Ein Monat. Jeder Lauf ist ein Punkt in der Farbe seiner Art, die Fläche wächst mit der Strecke; Geplantes ist nur umrandet.
 * marks: Map Tag -> { km, kind, href, planned, text }
 */
export function calendar(first, length, marks, today) {
  const most = Math.max(10, ...[...marks.values()].map((m) => m.km));
  const lead = (first + 3) % 7; // 1.1.1970 war ein Donnerstag
  return h("div", { cls: "calendar" },
    ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"].map((d) => h("span", { cls: "wd", "aria-hidden": "true" }, d)),
    Array.from({ length }, (_, i) => {
      const day = first + i, m = marks.get(day), place = i ? null : `grid-column:${lead + 1}`;
      const date = h("span", { cls: day === today ? "date now" : "date" }, i + 1);
      if (!m) return h("span", { cls: "cell", style: place }, date);
      const size = `--d:${(1.5 + 0.95 * Math.sqrt(m.km / most)).toFixed(2)}rem`;
      return h("a", { cls: `cell ${m.kind}${m.planned ? " planned" : ""}`, style: place, href: m.href, "aria-label": m.text }, date, h("b", { style: size }, Math.round(m.km)));
    }));
}

/** Der Weg zum Ziel: Abschnitte nach Dauer, der Strich steht bei heute. */
export function phases(parts, done) {
  const total = parts.reduce((p, x) => p + x.days, 0) || 1;
  return h("div", { cls: "phases", role: "img", "aria-label": `${parts.map((p) => `${p.name} ${p.days} Tage`).join(", ")}. Heute: Tag ${done} von ${total}` },
    parts.map((p) => h("span", { style: `flex-grow:${p.days}` }, h("i", { cls: p.kind }), h("small", {}, p.name))),
    h("b", { style: `left:${Math.min(100, (done / total) * 100).toFixed(1)}%` }));
}

/** Ablauf einer Einheit: Breite = Dauer, Höhe = Anstrengung. */
export function profile(parts) {
  const size = { hard: 100, easy: 42, rest: 24 };
  return h("div", { cls: "profile", "aria-hidden": "true" }, parts.map(([kind, minutes]) =>
    h("span", { style: `flex-grow:${minutes}` }, h("i", { cls: kind, style: `height:${size[kind]}%` }), h("small", {}, kind === "rest" ? "" : minutes))));
}

/** Puls gegen Tempo mit Trendlinie bis HFmax; zeigt, woher das 4x4-Tempo kommt. */
export function hrPaceChart(model, hrMax, target, hrBand) {
  const box = h("div", { cls: "plot" });
  const tip = h("div", { cls: "tip", hidden: true });
  return responsive(box, (W) => {
    const H = 320, L = 40, R = 16, T = 22, B = 44;
    const pts = model.points;
    const sp = pts.map((p) => p.speed);
    const x0 = Math.min(...sp) - 0.08, x1 = Math.max(model.speed_max, target, ...sp) + 0.12;
    const y0 = Math.floor((Math.min(...pts.map((p) => p.hr)) - 5) / 10) * 10, y1 = hrMax + 5;
    const x = scale(x0, x1, L, W - R), y = scale(y0, y1, H - B, T);
    const svg = s("svg", { cls: "chart", height: H, role: "img",
      "aria-label": `Streudiagramm: Puls steigt mit dem Tempo. Die Trendlinie erreicht deine HFmax von ${hrMax} bei ${clock(1000 / model.speed_max)} pro Kilometer.` });
    for (const k of ticks(y0, y1, 5, [1, 2, 5, 10]).filter((k) => k < hrMax - 4)) {
      svg.append(s("line", { cls: "grid", x1: L, x2: W - R, y1: y(k), y2: y(k) }), s("text", { x: L - 8, y: y(k) + 4, "text-anchor": "end" }, k));
    }
    let lastX = -99;
    for (let p = Math.ceil(1000 / x0 / 30) * 30; p >= 1000 / x1; p -= 30) {
      const px = x(1000 / p);
      if (px < L || px - lastX < 46) continue;
      lastX = px;
      svg.append(s("text", { x: px, y: H - B + 18, "text-anchor": "middle" }, clock(p)));
    }
    svg.append(s("line", { cls: "base", x1: L, x2: W - R, y1: H - B, y2: H - B }));
    svg.append(s("text", { x: W - R, y: H - 6, "text-anchor": "end" }, "Tempo in min/km, nach rechts schneller"));
    svg.append(s("text", { x: 0, y: 10 }, "Puls"));
    svg.append(s("line", { cls: "ref", x1: L, x2: W - R, y1: y(hrMax), y2: y(hrMax) }), s("text", { x: L + 4, y: y(hrMax) - 6 }, `HFmax ${hrMax}`));
    for (const p of pts) svg.append(s("circle", { cx: x(p.speed), cy: y(p.hr), r: 4, fill: "var(--recover)", opacity: 0.38 }));
    const hrAt = (v) => model.a + model.b * v;
    svg.append(s("line", { x1: x(x0 + 0.05), y1: y(hrAt(x0 + 0.05)), x2: x(model.speed_max), y2: y(hrMax), stroke: "var(--ink)", "stroke-width": 2, "stroke-linecap": "round" }));
    // Rechts unter der Linie ist immer Platz: dort liegen keine Punkte
    const tx = Math.min(x(target) + 14, W - 84), ty = y(hrBand[0]) + 14;
    svg.append(
      s("rect", { x: x(target) - 7, y: y(hrBand[1]), width: 14, height: y(hrBand[0]) - y(hrBand[1]), rx: 4, fill: "var(--train)", stroke: "var(--under, var(--surface))", "stroke-width": 2 }),
      s("text", { cls: "strong", x: tx, y: ty }, `4x4: ${clock(1000 / target)}`),
      s("text", { x: tx, y: ty + 16 }, `Puls ${hrBand[0]}–${hrBand[1]}`));
    const ring = s("circle", { r: 6, fill: "none", stroke: "var(--ink)", "stroke-width": 2, visibility: "hidden" });
    svg.append(ring);
    const pick = (e) => {
      const b = svg.getBoundingClientRect(), mx = e.clientX - b.left, my = e.clientY - b.top;
      let best = null, dist = (matchMedia("(pointer: coarse)").matches ? 44 : 28) ** 2;
      for (const p of pts) {
        const d = (x(p.speed) - mx) ** 2 + (y(p.hr) - my) ** 2;
        if (d < dist) { dist = d; best = p; }
      }
      tip.hidden = !best;
      ring.setAttribute("visibility", best ? "visible" : "hidden");
      if (!best) return;
      ring.setAttribute("cx", x(best.speed)); ring.setAttribute("cy", y(best.hr));
      tip.replaceChildren(h("strong", {}, `${clock(1000 / best.speed)}/km, Puls ${Math.round(best.hr)}`), h("div", { cls: "muted" }, `Lauf am ${dShort(best.date)}`));
      tip.style.left = `${Math.min(x(best.speed) + 12, W - 190)}px`; tip.style.top = `${y(best.hr) - 56}px`;
    };
    svg.addEventListener("pointermove", pick);
    svg.addEventListener("click", pick);
    onLeave(svg, () => { tip.hidden = true; ring.setAttribute("visibility", "hidden"); });
    box.replaceChildren(svg, tip);
  });
}

/** Tempo und Puls eines Laufs untereinander, gemeinsamer Lesestrich. */
export function runChart(stream, distanceStep = 5) {
  const smooth = (a, r) => a.map((_, i) => {
    const w = a.slice(Math.max(0, i - r), i + r + 1).filter((v) => v != null);
    return w.length ? w.reduce((p, c) => p + c, 0) / w.length : null;
  });
  const v = smooth(stream.v, 3), total = v.length * distanceStep;
  const sorted = [...v].sort((a, b) => a - b);
  const slow = Math.max(1.4, sorted[Math.floor(v.length * 0.02)] * 0.97), fast = sorted[Math.floor(v.length * 0.995)] * 1.03;
  const beats = stream.hr.filter(Boolean);
  const read = h("p", { cls: "muted" }, matchMedia("(hover: hover)").matches ? "Für Werte ins Diagramm zeigen" : "Für Werte antippen");
  const box = h("div", { cls: "plot" });
  responsive(box, (W) => {
    const L = 44, R = 12, h1 = 150, h2 = 130, gap = 34, H = h1 + gap + h2 + 30;
    const x = scale(0, total, L, W - R);
    const svg = s("svg", { cls: "chart", height: H, role: "img", "aria-label": "Tempo und Puls im Verlauf des Laufs" });
    const yv = scale(slow, fast, h1, 20);
    svg.append(s("text", { x: 0, y: 10 }, "Tempo (min/km)"));
    const [pf, ps] = [1000 / fast, 1000 / slow];
    const stepP = [15, 30, 60, 120].find((k) => (ps - pf) / k <= 5) || 180;
    let lastY = 999;
    for (let p = Math.ceil(ps / stepP) * stepP; p >= pf; p -= stepP) {
      const yy = yv(1000 / p);
      if (yy > h1 || lastY - yy < 18) continue;
      lastY = yy;
      svg.append(s("line", { cls: "grid", x1: L, x2: W - R, y1: yy, y2: yy }), s("text", { x: L - 8, y: yy + 4, "text-anchor": "end" }, clock(p)));
    }
    const clamp = (a) => Math.max(slow, Math.min(fast, a));
    svg.append(s("path", { fill: "none", stroke: "var(--train)", "stroke-width": 2, "stroke-linejoin": "round", d: path(v.map((a, i) => ({ x: x(i * distanceStep), y: yv(clamp(a)) }))) }));
    const top2 = h1 + gap;
    if (beats.length) {
      const lo = Math.min(...beats) - 4, hi = Math.max(...beats) + 4, yh = scale(lo, hi, top2 + h2, top2 + 14);
      svg.append(s("text", { x: 0, y: top2 + 4 }, "Puls"));
      for (const k of ticks(lo, hi, 4, [1, 2, 5, 10])) svg.append(s("line", { cls: "grid", x1: L, x2: W - R, y1: yh(k), y2: yh(k) }), s("text", { x: L - 8, y: yh(k) + 4, "text-anchor": "end" }, k));
      const pts = stream.hr.map((b, i) => b && { x: x(i * distanceStep), y: yh(b), gap: i && !stream.hr[i - 1] }).filter(Boolean);
      svg.append(s("path", { fill: "none", stroke: "var(--recover)", "stroke-width": 2, "stroke-linejoin": "round", d: path(pts) }));
    }
    const stepT = [300, 600, 900, 1200, 1800].find((k) => (total / k) * 52 < W - L) || 3600;
    for (let t = 0; t <= total; t += stepT) svg.append(s("text", { x: x(t), y: H - 6, "text-anchor": "middle" }, `${t / 60} min`));
    const cross = s("line", { cls: "cross", y1: 16, y2: top2 + h2, visibility: "hidden" });
    svg.append(cross);
    const readAt = (e) => {
      const i = Math.max(0, Math.min(v.length - 1, Math.round(scale(L, W - R, 0, v.length)(e.clientX - svg.getBoundingClientRect().left))));
      cross.setAttribute("x1", x(i * distanceStep)); cross.setAttribute("x2", x(i * distanceStep)); cross.setAttribute("visibility", "visible");
      read.className = "when";
      read.textContent = `${clock(i * distanceStep)}: ${v[i] > 0.6 ? clock(1000 / v[i]) + "/km" : "Pause"}${stream.hr[i] ? `, Puls ${stream.hr[i]}` : ""}`;
    };
    svg.addEventListener("pointermove", readAt);
    svg.addEventListener("click", readAt);
    onLeave(svg, () => cross.setAttribute("visibility", "hidden"));
    box.replaceChildren(svg);
  });
  return h("div", {}, read, box);
}
