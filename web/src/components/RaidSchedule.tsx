// Horaires d'un planning de raid, partagés par la création et la modification par l'organisateur :
// type (daté ou semaine type, à la création seulement), dates, durée du raid et, pour chaque jour,
// la fenêtre où il peut commencer (« entre 16:00 et 21:00 », recopiable sur tous les jours ; aucune
// = pas de raid ce jour-là). `scheduleState` en tire la grille envoyée au serveur, ou la raison du
// refus.

import { useId, useState, type FormEvent, type ReactNode } from "react";
import { ApiError } from "../api/client";
import { updatePlanningGrid, type Planning } from "../api/plannings";
import { errorText, useFieldErrors } from "../lib/form";
import { t, useLang, type MessageKey } from "../i18n";
import {
  DAY_COUNT_MAX,
  SLOT_MINUTES,
  cellStart,
  daysOf,
  durationText,
  localDateInput,
  openCellsOf,
  raidGridOf,
  windowEnd,
  type Grid,
  type StartWindow,
} from "../lib/planningGrid";
import { timeZoneLabel } from "../lib/time";
import { controlClass, labelClass } from "./EventFields";

const TIMES = Array.from({ length: 1440 / SLOT_MINUTES }, (_, i) => i * SLOT_MINUTES);
const timeText = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const DEFAULT_WINDOW: StartWindow = { from: 19 * 60, to: 21 * 60 };
/** Durées proposées pour un raid : de 30 min à 6 h, au quart d'heure. */
const DURATIONS = Array.from({ length: 23 }, (_, i) => 30 + i * 15);
const DEFAULT_DURATION = 120;

export interface Schedule {
  recurring: boolean;
  /** Planning daté : premier et dernier jour, `YYYY-MM-DD` locaux. */
  fromDate: string;
  toDate: string;
  /** Durée choisie à la main ; sinon celle de l'instance, sinon 2 h. */
  chosenDuration: number | null;
  /** Fenêtre de début par jour, rangée par date (daté) ou par jour de semaine (`w0`…) : changer les
   * dates garde ce qui a été saisi pour les jours restants. Absent = fenêtre par défaut ; null = pas
   * de raid ce jour-là. */
  windowsByDay: Record<string, StartWindow | null>;
}

/** Horaires d'un nouveau planning : d'aujourd'hui à dans 7 jours, 19:00 à 21:00. */
export function newSchedule(today: Date): Schedule {
  const to = new Date(today);
  to.setDate(to.getDate() + 7);
  return { recurring: false, fromDate: localDateInput(today), toDate: localDateInput(to), chosenDuration: null, windowsByDay: {} };
}

const MIN_MS = 60_000;
const minutesOfDay = (ms: number, midnight: Date) => Math.round((ms - midnight.getTime()) / MIN_MS);

/** Heures de début (minutes depuis le minuit du jour) d'un jour d'un planning existant : sa fenêtre
 * de début ; pour un planning à séances, ses séances ; pour une grille libre, de sa première case
 * ouverte jusqu'à la dernière heure où un raid de `duration` tient encore. */
function startsOfDay(p: Planning, d: number, day: Date, duration: number): number[] {
  const inDay = (c: number) => Math.floor(c / p.slotCount) === d;
  const minutes = (c: number) => minutesOfDay(cellStart(p, c), day);
  if (p.startCells) return p.startCells.filter(inDay).map(minutes);
  const open = [...openCellsOf(p)].filter(inDay).sort((a, b) => a - b);
  if (open.length === 0) return [];
  if (p.sessionMinutes) return open.map(minutes);
  const first = minutes(open[0]);
  const end = minutes(open[open.length - 1]) + p.slotMinutes;
  const last = end - duration - ((end - duration - first) % SLOT_MINUTES);
  return [first, Math.max(first, last)];
}

/** Horaires d'un planning existant, relus en heure locale, et le jour de référence (premier jour) à
 * passer à `scheduleState` pour qu'une semaine type garde sa semaine. Un planning créé avant la
 * fenêtre de début (grille libre, séances) reçoit des horaires équivalents. */
export function scheduleOf(p: Planning): { schedule: Schedule; base: Date } {
  const firstMs = cellStart(p, 0);
  const f = new Date(firstMs);
  const base = new Date(f.getFullYear(), f.getMonth(), f.getDate());
  const windowsByDay: Record<string, StartWindow | null> = {};
  const duration = p.sessionMinutes ?? DEFAULT_DURATION;
  let lastDay = base;
  for (let d = 0; d < p.dayCount; d++) {
    const day = new Date(base.getFullYear(), base.getMonth(), base.getDate() + d);
    lastDay = day;
    const key = p.recurring ? `w${d}` : localDateInput(day);
    const mine = startsOfDay(p, d, day, duration);
    // Au-delà de minuit, `to` repasse sous 1440 : `windowEnd` le relit comme le lendemain.
    windowsByDay[key] = mine.length === 0 ? null : { from: Math.min(...mine), to: Math.max(...mine) % 1440 };
  }
  return {
    schedule: {
      recurring: p.recurring,
      fromDate: localDateInput(base),
      toDate: localDateInput(lastDay),
      chosenDuration: duration,
      windowsByDay,
    },
    base,
  };
}

export interface ScheduleState {
  days: Date[];
  keys: string[];
  windows: (StartWindow | null)[];
  duration: number;
  grid: Grid | string;
  reason: MessageKey | null;
}

/** Jours, fenêtres, durée retenue et grille (ou raison du refus) des horaires. */
export function scheduleState(s: Schedule, base: Date, instanceDuration?: number): ScheduleState {
  const choice = { recurring: s.recurring, fromDate: s.fromDate, toDate: s.toDate };
  const daysOrReason = daysOf(choice, base);
  const days = typeof daysOrReason === "string" ? [] : daysOrReason;
  const keys = days.map((d, i) => (s.recurring ? `w${i}` : localDateInput(d)));
  const windows = keys.map((k) => (k in s.windowsByDay ? s.windowsByDay[k] : DEFAULT_WINDOW));
  const duration =
    s.chosenDuration ?? (instanceDuration && DURATIONS.includes(instanceDuration) ? instanceDuration : DEFAULT_DURATION);
  const grid = raidGridOf(choice, windows, duration, base);
  const reasons: Record<string, MessageKey> = {
    dates: "planning.new.reason.dates",
    range: "planning.new.reason.range",
    empty: "planning.new.reason.empty",
    span: "planning.new.reason.span",
  };
  return { days, keys, windows, duration, grid, reason: typeof grid === "string" ? reasons[grid] : null };
}

interface Props {
  ids: string;
  schedule: Schedule;
  onChange: (next: Schedule) => void;
  state: ScheduleState;
  errorLine: (field: string) => ReactNode;
  /** Modification : le type (daté ou semaine type) ne change plus. */
  lockKind?: boolean;
}

export function RaidScheduleFields({ ids, schedule, onChange, state, errorLine, lockKind = false }: Props) {
  const lang = useLang();
  const { recurring, fromDate, toDate } = schedule;
  const { days, keys, windows, duration } = state;
  const set = (patch: Partial<Schedule>) => onChange({ ...schedule, ...patch });
  const setRecurring = (recurring: boolean) => set({ recurring });
  const setFromDate = (fromDate: string) => set({ fromDate });
  const setToDate = (toDate: string) => set({ toDate });
  const setChosenDuration = (chosenDuration: number) => set({ chosenDuration });
  const setWindow = (key: string, next: StartWindow | null) => set({ windowsByDay: { ...schedule.windowsByDay, [key]: next } });
  const copyToAll = (from: StartWindow | null) =>
    set({ windowsByDay: { ...schedule.windowsByDay, ...Object.fromEntries(keys.map((k) => [k, from])) } });
  const dayLabel = new Intl.DateTimeFormat(lang, recurring ? { weekday: "long" } : { weekday: "long", day: "numeric", month: "long" });
  const radio =
    "flex min-h-tap items-center justify-center rounded-md border border-border px-2 text-center text-label text-ink-primary has-checked:border-2 has-checked:border-accent has-focus-visible:outline-2 has-focus-visible:outline-accent";

  return (
    <>
      {!lockKind && (
        <fieldset>
          <legend className={labelClass}>{t("planning.new.kind")}</legend>
          <div className="mt-1 grid grid-cols-2 gap-2">
            <label className={radio}>
              <input
                type="radio"
                name={`${ids}-kind`}
                checked={!recurring}
                onChange={() => setRecurring(false)}
                className="sr-only"
              />
              {t("planning.new.kind.dated")}
            </label>
            <label className={radio}>
              <input
                type="radio"
                name={`${ids}-kind`}
                checked={recurring}
                onChange={() => setRecurring(true)}
                className="sr-only"
              />
              {t("planning.new.kind.recurring")}
            </label>
          </div>
          <p className="mt-2 text-meta text-ink-secondary">
            {recurring ? t("planning.new.kind.recurringHint") : t("planning.new.kind.datedHint", { max: DAY_COUNT_MAX })}
          </p>
        </fieldset>

      )}
        {!recurring && (
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor={`${ids}-from`} className={labelClass}>
                {t("planning.new.fromDate")}
              </label>
              <input
                id={`${ids}-from`}
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                className={controlClass}
              />
            </div>
            <div>
              <label htmlFor={`${ids}-to`} className={labelClass}>
                {t("planning.new.toDate")}
              </label>
              <input
                id={`${ids}-to`}
                type="date"
                value={toDate}
                min={fromDate}
                onChange={(e) => setToDate(e.target.value)}
                className={controlClass}
              />
            </div>
          </div>
        )}

        <div>
          <label htmlFor={`${ids}-duration`} className={labelClass}>
            {t("planning.new.duration")}
          </label>
          <select
            id={`${ids}-duration`}
            value={duration}
            onChange={(e) => setChosenDuration(Number(e.target.value))}
            className={controlClass}
          >
            {DURATIONS.map((m) => (
              <option key={m} value={m}>
                {durationText(m)}
              </option>
            ))}
          </select>
          {errorLine("sessionMinutes")}
        </div>

        <fieldset>
          <legend className={labelClass}>{t("planning.new.starts")}</legend>
          <p className="text-meta text-ink-secondary">{t("new.timezone", { zone: timeZoneLabel(lang) })}</p>
          <p className="mt-1 text-meta text-ink-secondary">{t("planning.new.startsHint", { duration: durationText(duration) })}</p>
          <ul className="mt-2 flex flex-col gap-2">
            {days.map((date, d) => {
              const key = keys[d];
              const w = windows[d];
              const day = dayLabel.format(date);
              const timeSelect = (value: number, aria: string, onPick: (m: number) => void) => (
                <select
                  aria-label={aria}
                  value={value}
                  onChange={(e) => onPick(Number(e.target.value))}
                  className={`${controlClass.replace("mt-1 ", "")} flex-1`}
                >
                  {TIMES.map((x) => (
                    <option key={x} value={x}>
                      {timeText(x)}
                    </option>
                  ))}
                </select>
              );
              return (
                <li key={key} data-testid="planning-day" className="rounded-md border border-border p-2">
                  <div className="flex min-h-tap items-center justify-between gap-2">
                    <span className="text-label first-letter:uppercase">{day}</span>
                    {w ? (
                      <button
                        type="button"
                        aria-label={t("planning.new.dayOff", { day })}
                        onClick={() => setWindow(key, null)}
                        className="min-h-tap min-w-tap shrink-0 rounded-md border border-border text-label text-ink-secondary"
                      >
                        ✕
                      </button>
                    ) : (
                      <span className="text-meta text-ink-secondary">{t("planning.new.dayClosed")}</span>
                    )}
                  </div>
                  {w ? (
                    <>
                      <div className="mt-1 flex items-center gap-2">
                        <span className="shrink-0 text-meta text-ink-secondary">{t("planning.new.startBetween")}</span>
                        {timeSelect(w.from, t("planning.new.startFrom", { day }), (m) => setWindow(key, { ...w, from: m }))}
                        <span className="shrink-0 text-meta text-ink-secondary">{t("planning.new.startAnd")}</span>
                        {timeSelect(w.to, t("planning.new.startTo", { day }), (m) => setWindow(key, { ...w, to: m }))}
                      </div>
                      <p className="mt-1 text-meta text-ink-secondary">
                        {t("planning.new.startSpan", {
                          from: timeText(w.from),
                          end: timeText((windowEnd(w) + duration) % 1440),
                        })}
                      </p>
                    </>
                  ) : null}
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    {!w && (
                      <button
                        type="button"
                        onClick={() => setWindow(key, DEFAULT_WINDOW)}
                        className="min-h-tap rounded-md border border-border px-2 text-label text-ink-primary"
                      >
                        {t("planning.new.dayOn")}
                      </button>
                    )}
                    {days.length > 1 && (
                      <button
                        type="button"
                        onClick={() => copyToAll(w)}
                        className="min-h-tap rounded-md border border-border px-2 text-label text-ink-primary"
                      >
                        {t("planning.new.copyAll")}
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </fieldset>
    </>
  );
}

interface EditorProps {
  planning: Planning;
  secret: string;
  onChanged: (p: Planning) => void;
  /** Id du bloc, pour l'ouvrir depuis le bouton du haut de la page. */
  id?: string;
}

/** Ouvre le bloc des horaires et l'amène à l'écran. */
export function openScheduleEditor(id: string) {
  const el = document.getElementById(id);
  if (!(el instanceof HTMLDetailsElement)) return;
  el.open = true;
  el.scrollIntoView?.({ behavior: "smooth", block: "start" });
  el.querySelector("summary")?.focus();
}

/** L'organisateur change dates, durée et heures de début ; replié par défaut. Le serveur garde les
 * dispos là où elles tombent encore dans les nouveaux horaires. */
export function RaidScheduleEditor({ planning: p, secret, onChanged, id }: EditorProps) {
  const ids = useId();
  const [{ schedule: initial, base }, setOrigin] = useState(() => scheduleOf(p));
  const [schedule, setSchedule] = useState(initial);
  const [sending, setSending] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const errors = useFieldErrors(ids);
  const state = scheduleState(schedule, base);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (state.reason || sending || typeof state.grid === "string") return;
    setSending(true);
    setSaved(false);
    setError(null);
    errors.setFields({});
    try {
      const next = await updatePlanningGrid(secret, state.grid);
      const origin = scheduleOf(next);
      setOrigin(origin);
      setSchedule(origin.schedule);
      onChanged(next);
      setSaved(true);
    } catch (err) {
      const api = err instanceof ApiError ? err : new ApiError(0);
      setError(errorText(api.code));
      errors.setFields(api.fields);
    } finally {
      setSending(false);
    }
  }

  return (
    <details id={id} className="mt-6 rounded-md border border-border px-3" data-testid="schedule-editor">
      <summary className="flex min-h-tap cursor-pointer items-center text-label">{t("planning.schedule.title")}</summary>
      <form noValidate onSubmit={save} className="flex flex-col gap-5 pb-4">
        <p className="text-meta text-ink-secondary">{t("planning.schedule.hint")}</p>
        <RaidScheduleFields
          ids={ids}
          schedule={schedule}
          onChange={(next) => {
            setSchedule(next);
            setSaved(false);
          }}
          state={state}
          errorLine={errors.errorLine}
          lockKind
        />
        <div>
          <button
            type="submit"
            disabled={!!state.reason || sending}
            className="min-h-tap w-full rounded-md bg-accent px-4 text-label text-on-accent disabled:bg-surface-sunken disabled:text-ink-disabled"
          >
            {sending ? t("new.sending") : t("planning.schedule.save")}
          </button>
          {state.reason && (
            <p className="mt-2 text-meta text-ink-secondary">{t(state.reason, { max: DAY_COUNT_MAX })}</p>
          )}
          {saved && (
            <p role="status" className="mt-2 text-meta text-available">
              {t("planning.schedule.saved")}
            </p>
          )}
          {error && (
            <p role="alert" className="mt-2 text-label text-danger">
              {error}
            </p>
          )}
        </div>
      </form>
    </details>
  );
}
