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
  sun: "M10 6.500a3.500 3.500 0 100 7 3.500 3.500 0 000-7M10 1.800v1.700M10 16.500v1.700M1.800 10h1.700M16.500 10h1.700M4.200 4.200l1.200 1.200M14.600 14.600l1.200 1.200M4.200 15.800l1.200-1.200M14.600 5.400l1.200-1.200",
  partly: "M7 3.200V2M3.200 7H2M4.300 4.300l-.9-.9M9.700 4.300l.9-.9M4.600 8.900A2.800 2.800 0 119.400 6M6.500 17h7.700a3 3 0 00.3-6 4.500 4.500 0 00-8.600 1.200A2.500 2.500 0 006.500 17z",
  cloud: "M5.800 15.500h8.400a3.400 3.400 0 00.4-6.800 5 5 0 00-9.600 1.300 2.800 2.800 0 00.8 5.500z",
  rain: "M5.800 12.500h8.400a3.200 3.200 0 00.4-6.400 5 5 0 00-9.600 1.200 2.700 2.700 0 00.8 5.200zM7 15l-.8 2.500M10.400 15l-.8 2.500M13.800 15l-.8 2.500",
  snow: "M5.800 12.500h8.400a3.200 3.200 0 00.4-6.400 5 5 0 00-9.600 1.200 2.700 2.700 0 00.8 5.200zM6.500 15.500h.1M10 15.500h.1M13.500 15.500h.1M8.200 18h.1M11.700 18h.1",
  storm: "M5.800 12h8.400a3.200 3.200 0 00.4-6.400A5 5 0 005 6.800a2.700 2.700 0 00.8 5.200zM10.800 12l-2.300 3.300h3l-2.200 3.200",
  fog: "M5.800 10.500h8.400a3 3 0 00.4-6 5 5 0 00-9.600 1.200 2.500 2.500 0 00.8 4.800zM3.500 13.800h13M5.500 17h9",
  back: "M12.500 4.500L7 10l5.500 5.500",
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
export const dMonthLong = dateFmt({ month: "long", year: "numeric" });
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
