// Saisie des dispos par plage, à côté de la grille : « dimanche, de 16:15 à 20:00 » coche les cases
// ouvertes de la plage d'un coup, puis la liste « Mes plages » relit en toutes lettres ce qui est
// coché (jour, début, fin), chaque plage retirable. La grille reste là pour ajuster à la case près.

import { useId, useState } from "react";
import type { Planning } from "../api/plannings";
import { t, useLang } from "../i18n";
import { addRange, cellStart, dayHeaders, rangeLabel, rangesOf, timeLabel, visibleRows } from "../lib/planningGrid";
import { controlClass } from "./EventFields";

const select = `${controlClass.replace("mt-1 ", "")} min-w-0`;
const MIN_MS = 60_000;

interface Props {
  planning: Planning;
  selected: ReadonlySet<number>;
  onChange: (next: Set<number>) => void;
}

/** Jour, début, fin, puis « Ajouter » : coche la plage dans la grille. */
export function RangeAdder({ planning: p, selected, onChange }: Props) {
  const lang = useLang();
  const ids = useId();
  const days = dayHeaders(p, lang);
  const rows = visibleRows(p);
  const [day, setDay] = useState(0);
  const [from, setFrom] = useState(rows[0] ?? 0);
  const [to, setTo] = useState((rows[rows.length - 1] ?? 0) + 1);
  const [closed, setClosed] = useState(false);
  // Les heures se lisent sur le jour choisi : le fuseau peut décaler un jour de l'autre.
  const startOf = (r: number) => timeLabel(cellStart(p, day * p.slotCount + r), lang);
  const endOf = (r: number) => timeLabel(cellStart(p, day * p.slotCount + r - 1) + p.slotMinutes * MIN_MS, lang);
  const ends = rows.map((r) => r + 1).filter((r) => r > from);

  return (
    <fieldset className="rounded-md border border-border p-2">
      <legend className="px-1 text-meta text-ink-secondary">{t("planning.range.legend")}</legend>
      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
        {p.dayCount > 1 && (
          <select
            aria-label={t("planning.range.day")}
            value={day}
            onChange={(e) => {
              setDay(Number(e.target.value));
              setClosed(false);
            }}
            className={`${select} col-span-3`}
          >
            {days.map((h, d) => (
              <option key={d} value={d}>
                {h.date ? `${h.weekday} ${h.date}` : h.long}
              </option>
            ))}
          </select>
        )}
        <select
          id={`${ids}-from`}
          aria-label={t("planning.range.from")}
          value={from}
          onChange={(e) => {
            const r = Number(e.target.value);
            setFrom(r);
            if (to <= r) setTo(r + 1);
            setClosed(false);
          }}
          className={select}
        >
          {rows.map((r) => (
            <option key={r} value={r}>
              {startOf(r)}
            </option>
          ))}
        </select>
        <span aria-hidden="true">→</span>
        <select
          aria-label={t("planning.range.to")}
          value={to}
          onChange={(e) => {
            setTo(Number(e.target.value));
            setClosed(false);
          }}
          className={select}
        >
          {ends.map((r) => (
            <option key={r} value={r}>
              {endOf(r)}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => {
            const { next, added } = addRange(p, selected, day, from, to);
            setClosed(added === 0);
            if (added > 0) onChange(next);
          }}
          className="col-span-3 min-h-tap rounded-md border border-border px-3 text-label text-ink-primary"
        >
          {t("planning.range.add")}
        </button>
      </div>
      {closed && (
        <p role="status" className="mt-2 text-meta text-danger">
          {t("planning.range.closed")}
        </p>
      )}
    </fieldset>
  );
}

/** Ce qui est coché, plage par plage, en toutes lettres ; chaque plage se retire d'un toucher. */
export function MyRanges({ planning: p, selected, onChange }: Props) {
  const lang = useLang();
  const headers = dayHeaders(p, lang);
  const ranges = rangesOf([...selected], p.slotCount);
  if (ranges.length === 0) return <p className="mt-2 text-meta text-ink-secondary">{t("planning.range.none")}</p>;
  return (
    <div className="mt-3">
      <p className="text-meta text-ink-secondary">{t("planning.range.mine")}</p>
      <ul className="mt-1 flex flex-col">
        {ranges.map((r) => {
          const label = rangeLabel(p, r, lang, headers);
          return (
            <li key={`${r.day}-${r.from}`} className="flex items-center justify-between gap-2 border-b border-border">
              <span className="text-body tabular-nums">{label}</span>
              <button
                type="button"
                aria-label={t("planning.range.remove", { range: label })}
                onClick={() => {
                  const next = new Set(selected);
                  for (let k = r.from; k < r.to; k++) next.delete(r.day * p.slotCount + k);
                  onChange(next);
                }}
                className="min-h-tap min-w-tap shrink-0 text-label text-ink-secondary"
              >
                ✕
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
