// Planning à séances : chaque séance est un rendez-vous (« sam. 05/12 19:30 – 21:30 »). Le joueur
// coche celles qu'il peut faire du début à la fin ; la vue commune montre, séance par séance, qui
// vient, et met en avant la ou les séances qui réunissent le plus de monde.

import type { ReactNode } from "react";
import type { Planning, PlanningEntry } from "../api/plannings";
import { t, useLang } from "../i18n";
import { dayHeaders, rangeLabel, sessionsOf, timeLabel, cellStart, type Session } from "../lib/planningGrid";

/** Séances regroupées par jour, dans l'ordre du temps. */
function byDay(p: Planning): [number, Session[]][] {
  const out = new Map<number, Session[]>();
  for (const s of sessionsOf(p)) out.set(s.day, [...(out.get(s.day) ?? []), s]);
  return [...out.entries()];
}

/** « 19:30 – 21:30 », fin comprise même après minuit. */
function hours(p: Planning, s: Session, lang: string): string {
  const start = cellStart(p, s.cell);
  return `${timeLabel(start, lang)} – ${timeLabel(start + (p.sessionMinutes ?? 0) * 60_000, lang)}`;
}

interface PickerProps {
  planning: Planning;
  selected: ReadonlySet<number>;
  onChange: (next: Set<number>) => void;
}

/** Une case à cocher par séance, sous le nom de son jour. */
export function SessionPicker({ planning: p, selected, onChange }: PickerProps) {
  const lang = useLang();
  const headers = dayHeaders(p, lang);
  return (
    <div className="mt-2 flex flex-col gap-3" data-testid="session-picker">
      {byDay(p).map(([day, sessions]) => (
        <fieldset key={day}>
          <legend className="text-label first-letter:uppercase">{headers[day].long}</legend>
          <ul className="mt-1 flex flex-col">
            {sessions.map((s) => {
              const on = selected.has(s.cell);
              return (
                <li key={s.cell} className="border-b border-border">
                  <label className="flex min-h-tap cursor-pointer items-center gap-3">
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={() => {
                        const next = new Set(selected);
                        if (on) next.delete(s.cell);
                        else next.add(s.cell);
                        onChange(next);
                      }}
                      className="size-5 shrink-0 accent-[var(--available)]"
                    />
                    <span className="text-body tabular-nums">{hours(p, s, lang)}</span>
                  </label>
                </li>
              );
            })}
          </ul>
        </fieldset>
      ))}
    </div>
  );
}

interface OverviewProps {
  planning: Planning;
  names: (entries: PlanningEntry[], muted?: boolean) => ReactNode;
}

/** Séances dans l'ordre du temps, avec qui vient ; les plus suivies sont marquées. */
export function SessionOverview({ planning: p, names }: OverviewProps) {
  const lang = useLang();
  const headers = dayHeaders(p, lang);
  const total = p.entries.length;
  const sessions = sessionsOf(p).map((s) => ({ s, here: p.entries.filter((e) => e.cells.includes(s.cell)) }));
  const best = Math.max(0, ...sessions.map((x) => x.here.length));
  return (
    <ol className="mt-2 flex flex-col gap-2" data-testid="session-overview">
      {sessions.map(({ s, here }) => {
        const top = best > 0 && here.length === best;
        return (
          <li key={s.cell} className={`rounded-md border px-3 py-2 ${top ? "border-2 border-available" : "border-border"}`}>
            <p className="flex items-baseline justify-between gap-2">
              <span className="text-label tabular-nums">{rangeLabel(p, s.range, lang, headers)}</span>
              <span className="text-meta tabular-nums text-available">{t("planning.best.count", { n: here.length, total })}</span>
            </p>
            {top && <p className="text-meta text-available">{t("planning.sessions.best")}</p>}
            {here.length === 0 ? <p className="mt-1 text-meta text-ink-secondary">{t("planning.sessions.nobody")}</p> : names(here)}
          </li>
        );
      })}
    </ol>
  );
}
