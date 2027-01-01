// DOM-Helfer: Text wird immer als Text eingefügt, nie als HTML.
export function h(tag, props = {}, ...children) {
  return fill(document.createElement(tag), props, children);
}
export function s(tag, props = {}, ...children) {
  return fill(document.createElementNS("http://www.w3.org/2000/svg", tag), props, children);
}
function fill(node, props, children) {
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k === "cls" ? "class" : k, v === true ? "" : v);
  }
  node.append(...children.flat(3).filter((c) => c != null && c !== false));
  return node;
}

const PATHS = {
  chevron: "M7.500 4.500L13 10l-5.500 5.500",
  sync: "M16.5 8A7 7 0 004 6.5L2.5 8M2.5 4v4h4M3.5 12A7 7 0 0016 13.500L17.500 12M17.500 16v-4h-4",
};
export const icon = (name) =>
  s("svg", { cls: "icon", viewBox: "0 0 20 20", "aria-hidden": "true" }, s("path", { d: PATHS[name] }));

export const num = (x, digits = 0) =>
  x == null ? "–" : x.toLocaleString("de-DE", { minimumFractionDigits: digits, maximumFractionDigits: digits });
export function clock(sec) {
  if (sec == null || !isFinite(sec)) return "–";
  sec = Math.round(sec);
  const [hh, mm, ss] = [Math.floor(sec / 3600), Math.floor((sec % 3600) / 60), sec % 60];
  const two = (x) => String(x).padStart(2, "0");
  return hh ? `${hh}:${two(mm)}:${two(ss)}` : `${mm}:${two(ss)}`;
}
export const pace = (speed) => (speed > 0.3 ? clock(1000 / speed) : "–");
export const paceRange = (p) => `${clock(Math.min(...p))}–${clock(Math.max(...p))}`;
export function hours(sec) {
  if (sec == null) return "–";
  const m = Math.round(sec / 60);
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}`;
}
// Tage als laufende Nummer, unabhängig von Zeitzone und Sommerzeit
export const dayNo = (iso) => Math.round(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 864e5);
const fromNo = (n) => new Date(n * 864e5);
const dateFmt = (opts) => {
  const f = new Intl.DateTimeFormat("de-DE", { timeZone: "UTC", ...opts });
  return (d) => f.format(fromNo(typeof d === "number" ? d : dayNo(d)));
};
export const dShort = dateFmt({ day: "numeric", month: "short" });
export const dLong = dateFmt({ weekday: "long", day: "numeric", month: "long" });
export const dWeek = dateFmt({ weekday: "long" });
export const dWd = dateFmt({ weekday: "short" });
export const dDay = dateFmt({ weekday: "short", day: "numeric", month: "short" });
export const dTable = dateFmt({ weekday: "short", day: "2-digit", month: "2-digit", year: "2-digit" });
export const dMonth = dateFmt({ month: "short" });

export const LABELS = { "4x4": "4x4", intervals: "Intervalle", tempo: "Tempo", long: "Lang", easy: "Locker" };

export const RUN_NAMES = { "4x4": "4x4", intervals: "Intervalle", tempo: "Tempolauf", long: "Langer Lauf", easy: "Lockerer Lauf" };

export async function api(path, method = "GET", body) {
  let res;
  try {
    res = await fetch(`api/${path}`, {
      method, headers: body ? { "Content-Type": "application/json" } : {}, body: body && JSON.stringify(body),
    });
  } catch {
    throw new Error("Laufcoach antwortet nicht. Läuft das Programm noch?");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(typeof data.detail === "string" ? data.detail : "Bitte prüfe deine Eingaben.");
  }
  return data;
}
