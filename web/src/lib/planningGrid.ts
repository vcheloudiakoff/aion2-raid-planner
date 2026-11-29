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

/** Meilleures fenêtres de `length` cases d'un même jour (commençant dans `starts` s'il est donné) :
 * le plus d'inscrits disponibles sur toute la durée, puis la plus tôt. Les fenêtres retenues ne se chevauchent pas ; aucune à zéro inscrit. */
export function bestWindows(p: Planning, length: number, limit = 5, starts?: ReadonlySet<number>): Window[] {
  if (length < 1 || length > p.slotCount) return [];
  const sets = p.entries.map((e) => new Set(e.cells));
  const all: Window[] = [];
  for (let day = 0; day < p.dayCount; day++) {
    for (let from = 0; from + length <= p.slotCount; from++) {
      const base = day * p.slotCount + from;
      if (starts && !starts.has(base)) continue;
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

/** Planning à séances à cocher (sans fenêtre de début) : chaque case ouverte est une séance. */
export function isSessionList(p: Pick<Planning, "sessionMinutes" | "startCells">): boolean {
  return !!p.sessionMinutes && !p.startCells;
}

/** Plages d'une inscription : ses plages continues, ou une plage par séance cochée (début + durée,
 * qui peut dépasser la grille) pour un planning à séances. */
export function entryRanges(
  p: Pick<Planning, "slotCount" | "slotMinutes" | "sessionMinutes" | "startCells">,
  cells: readonly number[],
): Range[] {
  if (!p.sessionMinutes || p.startCells) return rangesOf(cells, p.slotCount);
  const length = p.sessionMinutes / p.slotMinutes;
  return [...new Set(cells)]
    .sort((a, b) => a - b)
    .map((c) => ({ day: Math.floor(c / p.slotCount), from: c % p.slotCount, to: (c % p.slotCount) + length }));
}

/** Début et fin (ms UTC) d'une plage ; la fin peut dépasser le dernier rang (séance). */
function rangeBounds(p: Pick<Planning, "gridStart" | "slotCount" | "slotMinutes">, range: Range): [number, number] {
  const start = cellStart(p, range.day * p.slotCount + range.from);
  return [start, start + (range.to - range.from) * p.slotMinutes * MIN_MS];
}

export interface Session {
  cell: number;
  day: number;
  range: Range;
}

/** Séances d'un planning à séances, dans l'ordre du temps. */
export function sessionsOf(p: Planning): Session[] {
  const cells = [...openCellsOf(p)].sort((a, b) => a - b);
  return entryRanges(p, cells).map((range, i) => ({ cell: cells[i], day: range.day, range }));
}

/** Libellé d'une plage : « sam. 28/11 21:00 – 23:00 ». */
export function rangeLabel(p: Planning, range: Range, lang: string, headers = dayHeaders(p, lang)): string {
  const h = headers[range.day];
  const [start, end] = rangeBounds(p, range);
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
    const ranges = entryRanges(p, e.cells);
    if (ranges.length === 0) lines.push([...base, "", "", ""]);
    for (const r of ranges) {
      const [start, end] = rangeBounds(p, r);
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

/** Durée d'une case des nouveaux plannings (les plus anciens gardent 30). */
export const SLOT_MINUTES = 15;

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
  sessionMinutes?: number;
  startCells?: number[];
}

/** Fenêtre de début du raid d'un jour, en minutes depuis minuit local : le raid peut commencer de
 * `from` à `to` inclus ; `to` < `from` passe minuit. */
export interface StartWindow {
  from: number;
  to: number;
}

/** Dernière heure de début, au-delà de 1440 si la fenêtre passe minuit. */
export function windowEnd(w: StartWindow): number {
  return w.to >= w.from ? w.to : w.to + 1440;
}

/** Grille d'un planning de raid : `windows[d]` est la fenêtre de début du jour `d` (null = pas de
 * raid ce jour-là). Les joueurs peuvent cocher de la première heure de début à la dernière plus la
 * durée du raid ; chaque heure de la fenêtre est un début permis. Au plus 24 h de grille. */
export function raidGridOf(
  c: GridChoice,
  windows: readonly (StartWindow | null)[],
  raidMinutes: number,
  now: Date = new Date(),
): Grid | "dates" | "range" | "empty" | "span" {
  const days = daysOf(c, now);
  if (typeof days === "string") return days;
  const used = days.map((_, d) => windows[d] ?? null);
  const all = used.filter((w): w is StartWindow => w !== null);
  if (all.length === 0) return "empty";
  const first = Math.min(...all.map((w) => w.from));
  const end = Math.max(...all.map((w) => windowEnd(w) + raidMinutes));
  if (end - first > 1440) return "span";
  const slotCount = (end - first) / SLOT_MINUTES;
  const open = new Set<number>();
  const starts: number[] = [];
  used.forEach((w, d) => {
    if (!w) return;
    for (let m = w.from; m < windowEnd(w) + raidMinutes; m += SLOT_MINUTES) open.add(d * slotCount + (m - first) / SLOT_MINUTES);
    for (let m = w.from; m <= windowEnd(w); m += SLOT_MINUTES) starts.push(d * slotCount + (m - first) / SLOT_MINUTES);
  });
  const day0 = days[0];
  const gridStart = new Date(day0.getFullYear(), day0.getMonth(), day0.getDate(), 0, first);
  const grid: Grid = {
    gridStart: gridStart.toISOString().replace(/\.\d{3}Z$/, "Z"),
    dayCount: days.length,
    slotCount,
    sessionMinutes: raidMinutes,
    startCells: starts,
  };
  if (open.size < days.length * slotCount) grid.openCells = [...open].sort((a, b) => a - b);
  return grid;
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

