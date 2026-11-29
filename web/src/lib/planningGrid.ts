// Calculs du planning de disponibilités, sans React. La grille est en UTC côté serveur : la case
// `d × slotCount + r` commence à `gridStart + d jours + r × slotMinutes`. Tout ce qui s'affiche est
// relu dans le fuseau du navigateur (AD-11).

import type { Planning, PlanningEntry } from "../api/plannings";

const DAY_MS = 86_400_000;
const MIN_MS = 60_000;

export const DAY_COUNT_MAX = 14;
export const WEEK_DAYS = 7;

/** Début (ms UTC) de la case `i`. */
export function cellStart(p: Pick<Planning, "gridStart" | "slotCount" | "slotMinutes">, i: number): number {
  const d = Math.floor(i / p.slotCount);
  const r = i % p.slotCount;
  return Date.parse(p.gridStart) + d * DAY_MS + r * p.slotMinutes * MIN_MS;
}

export const cellCount = (p: Pick<Planning, "dayCount" | "slotCount">) => p.dayCount * p.slotCount;

/** Cases ouvertes à l'inscription : toutes, sauf si l'organisateur a fixé des créneaux par jour. */
export function openCellsOf(p: Pick<Planning, "dayCount" | "slotCount" | "openCells">): Set<number> {
  return new Set(p.openCells ?? Array.from({ length: cellCount(p) }, (_, i) => i));
}

/** Rangs ouverts au moins un jour : les autres ne s'affichent pas. */
export function visibleRows(p: Pick<Planning, "dayCount" | "slotCount" | "openCells">, open = openCellsOf(p)): number[] {
  const rows: number[] = [];
  for (let r = 0; r < p.slotCount; r++) {
    for (let d = 0; d < p.dayCount; d++) {
      if (open.has(d * p.slotCount + r)) {
        rows.push(r);
        break;
      }
    }
  }
  return rows;
}

/** Coche les cases ouvertes du jour `day`, rangs `from` (inclus) à `to` (exclu). `added` compte
 * les cases ouvertes de la plage : 0 = plage entièrement fermée ce jour-là. */
export function addRange(
  p: Pick<Planning, "dayCount" | "slotCount" | "openCells">,
  selected: ReadonlySet<number>,
  day: number,
  from: number,
  to: number,
): { next: Set<number>; added: number } {
  const open = openCellsOf(p);
  const next = new Set(selected);
  let added = 0;
  for (let r = Math.max(0, from); r < Math.min(to, p.slotCount); r++) {
    const cell = day * p.slotCount + r;
    if (!open.has(cell)) continue;
    next.add(cell);
    added += 1;
  }
  return { next, added };
}

/** Recopie les cases cochées du jour `from` sur tous les autres jours, là où elles sont ouvertes. */
export function copyDay(
  p: Pick<Planning, "dayCount" | "slotCount" | "openCells">,
  selected: ReadonlySet<number>,
  from: number,
): Set<number> {
  const open = openCellsOf(p);
  const next = new Set<number>();
  for (let r = 0; r < p.slotCount; r++) {
    if (!selected.has(from * p.slotCount + r)) continue;
    for (let d = 0; d < p.dayCount; d++) {
      const cell = d * p.slotCount + r;
      if (open.has(cell)) next.add(cell);
    }
  }
  return next;
}

function fmt(ms: number, lang: string, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(lang, options).format(new Date(ms));
}

/** Heure locale « 21:30 ». */
export function timeLabel(ms: number, lang: string): string {
  return fmt(ms, lang, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

export interface DayHeader {
  weekday: string;
  /** Jour et mois (« 28/11 »), absent pour un planning récurrent. */
  date?: string;
  /** Libellé complet pour les lecteurs d'écran et l'export. */
  long: string;
}

export function dayHeaders(p: Planning, lang: string): DayHeader[] {
  return Array.from({ length: p.dayCount }, (_, d) => {
    const ms = cellStart(p, d * p.slotCount);
    const weekday = fmt(ms, lang, { weekday: "short" });
    if (p.recurring) return { weekday, long: fmt(ms, lang, { weekday: "long" }) };
    return {
      weekday,
      date: fmt(ms, lang, { day: "2-digit", month: "2-digit" }),
      long: fmt(ms, lang, { weekday: "long", day: "numeric", month: "long" }),
    };
  });
}

/** Heure locale de chaque rang, lue sur le premier jour. */
export function rowLabels(p: Planning, lang: string): string[] {
  return Array.from({ length: p.slotCount }, (_, r) => timeLabel(cellStart(p, r), lang));
}

/** Nombre d'inscrits disponibles par case. */
export function counts(p: Planning, entries: PlanningEntry[] = p.entries): number[] {
  const out = new Array<number>(cellCount(p)).fill(0);
  for (const e of entries) for (const c of e.cells) if (c >= 0 && c < out.length) out[c] += 1;
  return out;
}

export interface Range {
  day: number;
  /** Premier rang et rang suivant le dernier. */
  from: number;
  to: number;
}

/** Plages continues d'un ensemble de cases, jour par jour. */
export function rangesOf(cells: readonly number[], slotCount: number): Range[] {
  const sorted = [...new Set(cells)].sort((a, b) => a - b);
  const out: Range[] = [];
  for (const c of sorted) {
    const day = Math.floor(c / slotCount);
    const r = c % slotCount;
    const last = out[out.length - 1];
    if (last && last.day === day && last.to === r) last.to = r + 1;
    else out.push({ day, from: r, to: r + 1 });
  }
  return out;
}

export interface Window {
  day: number;
  from: number;
  to: number;
  /** Inscrits disponibles sur toute la fenêtre. */
  entries: PlanningEntry[];
}

/** Meilleures fenêtres de `length` cases d'un même jour : le plus d'inscrits disponibles sur toute
 * la durée, puis la plus tôt. Les fenêtres retenues ne se chevauchent pas ; aucune à zéro inscrit. */
export function bestWindows(p: Planning, length: number, limit = 5): Window[] {
  if (length < 1 || length > p.slotCount) return [];
  const sets = p.entries.map((e) => new Set(e.cells));
  const all: Window[] = [];
  for (let day = 0; day < p.dayCount; day++) {
    for (let from = 0; from + length <= p.slotCount; from++) {
      const base = day * p.slotCount + from;
      const entries = p.entries.filter((_, n) => {
        for (let k = 0; k < length; k++) if (!sets[n].has(base + k)) return false;
        return true;
      });
      if (entries.length > 0) all.push({ day, from, to: from + length, entries });
    }
  }
  all.sort((a, b) => b.entries.length - a.entries.length || a.day - b.day || a.from - b.from);
  const picked: Window[] = [];
  for (const w of all) {
    if (picked.length >= limit) break;
    if (picked.some((x) => x.day === w.day && x.from < w.to && w.from < x.to)) continue;
    picked.push(w);
  }
  return picked;
}

/** Durée lisible : « 45 min », « 2 h », « 3 h 45 ». */
export function durationText(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${String(m).padStart(2, "0")}`;
}

/** Libellé d'une plage : « sam. 28/11 21:00 – 23:00 ». */
export function rangeLabel(p: Planning, range: Range, lang: string, headers = dayHeaders(p, lang)): string {
  const h = headers[range.day];
  const start = cellStart(p, range.day * p.slotCount + range.from);
  const end = cellStart(p, range.day * p.slotCount + range.to - 1) + p.slotMinutes * MIN_MS;
  const day = h.date ? `${h.weekday} ${h.date}` : h.weekday;
  return `${day} ${timeLabel(start, lang)} – ${timeLabel(end, lang)}`;
}

const csvCell = (v: string) => (/[",\n\r;]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

function isoDate(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Export CSV : une ligne par plage continue de chaque inscrit, heures locales. `labels` donne les
 * noms affichés du serveur et de la classe. */
export function toCsv(
  p: Planning,
  lang: string,
  columns: { pseudo: string; server: string; class: string; comment: string; day: string; start: string; end: string },
  labels: { server: (id: string) => string; class: (id: string) => string } = { server: (s) => s, class: (c) => c },
): string {
  const headers = dayHeaders(p, lang);
  const lines = [[columns.pseudo, columns.server, columns.class, columns.comment, columns.day, columns.start, columns.end]];
  for (const e of p.entries) {
    const base = [e.pseudo, e.server ? labels.server(e.server) : "", e.class ? labels.class(e.class) : "", e.comment];
    const ranges = rangesOf(e.cells, p.slotCount);
    if (ranges.length === 0) lines.push([...base, "", "", ""]);
    for (const r of ranges) {
      const start = cellStart(p, r.day * p.slotCount + r.from);
      const end = cellStart(p, r.day * p.slotCount + r.to - 1) + p.slotMinutes * MIN_MS;
      const day = p.recurring ? headers[r.day].long : isoDate(start);
      lines.push([...base, day, timeLabel(start, lang), timeLabel(end, lang)]);
    }
  }
  return lines.map((l) => l.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

// ---------------------------------------------------------------------------------------------
// Création

/** `YYYY-MM-DD` local d'une date, pour un `<input type="date">`. */
export function localDateInput(d: Date): string {
  return isoDate(d.getTime());
}

function parseLocalDate(v: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return null;
  const [y, mo, d] = m.slice(1).map(Number);
  const date = new Date(y, mo - 1, d);
  return date.getFullYear() === y && date.getMonth() === mo - 1 && date.getDate() === d ? date : null;
}

/** Un créneau d'une journée, en minutes depuis minuit local. `to` ≤ `from` passe minuit
 * (20:00 → 02:00) ; `to` = `from` couvre 24 h. */
export interface Slot {
  from: number;
  to: number;
}

/** Durée d'une case des nouveaux plannings (les plus anciens gardent 30). */
export const SLOT_MINUTES = 15;

/** Fin du créneau en minutes depuis le minuit du jour, au-delà de 1440 s'il passe minuit. */
export function slotEnd(s: Slot): number {
  return s.to > s.from ? s.to : s.to + 1440;
}

export interface GridChoice {
  recurring: boolean;
  /** Planning daté : premier et dernier jour, `YYYY-MM-DD` locaux, inclus. */
  fromDate: string;
  toDate: string;
}

export interface Grid {
  gridStart: string;
  dayCount: number;
  slotCount: number;
  openCells?: number[];
}

/** Lundi de la semaine de `now`, à minuit local. */
export function mondayOf(now: Date): Date {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d;
}

/** Jours du planning (minuit local), ou la raison du refus. Un planning récurrent part du lundi de
 * la semaine courante : seuls ses jours de semaine s'affichent. */
export function daysOf(c: GridChoice, now: Date = new Date()): Date[] | "dates" | "range" {
  let first: Date;
  let dayCount: number;
  if (c.recurring) {
    first = mondayOf(now);
    dayCount = WEEK_DAYS;
  } else {
    const from = parseLocalDate(c.fromDate);
    const to = parseLocalDate(c.toDate);
    if (!from || !to) return "dates";
    dayCount = Math.round((to.getTime() - from.getTime()) / DAY_MS) + 1;
    if (dayCount < 1 || dayCount > DAY_COUNT_MAX) return "range";
    first = from;
  }
  return Array.from({ length: dayCount }, (_, d) => new Date(first.getFullYear(), first.getMonth(), first.getDate() + d));
}

/** Grille envoyée au serveur depuis les créneaux de chaque jour (`slots[d]`, vide = jour fermé), ou
 * la raison du refus. La grille couvre l'union des créneaux, au plus 24 h ; les cases hors créneau
 * sont fermées. */
export function gridOf(c: GridChoice, slots: readonly (readonly Slot[])[], now: Date = new Date()): Grid | "dates" | "range" | "empty" | "span" {
  const days = daysOf(c, now);
  if (typeof days === "string") return days;
  const used = days.map((_, d) => slots[d] ?? []);
  const all = used.flat();
  if (all.length === 0) return "empty";
  const start = Math.min(...all.map((s) => s.from));
  const end = Math.max(...all.map(slotEnd));
  if (end - start > 1440) return "span";
  const slotCount = (end - start) / SLOT_MINUTES;
  const open = new Set<number>();
  used.forEach((daySlots, d) => {
    for (const s of daySlots) {
      for (let m = s.from; m < slotEnd(s); m += SLOT_MINUTES) open.add(d * slotCount + (m - start) / SLOT_MINUTES);
    }
  });
  const first = days[0];
  const gridStart = new Date(first.getFullYear(), first.getMonth(), first.getDate(), 0, start);
  const grid: Grid = {
    gridStart: gridStart.toISOString().replace(/\.\d{3}Z$/, "Z"),
    dayCount: days.length,
    slotCount,
  };
  if (open.size < days.length * slotCount) grid.openCells = [...open].sort((a, b) => a - b);
  return grid;
}
