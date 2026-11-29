// Grille du planning : une colonne par jour, une ligne par demi-heure, en heure locale.
//
// - Mode `edit` : on peint ses disponibilités. Un appui sur une case la bascule, et glisser applique
//   le même état aux cases survolées (souris, doigt ou stylet). Au clavier, chaque case est un bouton
//   `aria-pressed` qu'Entrée ou Espace bascule. Les cases bloquent le défilement tactile pendant le
//   geste : la colonne des heures, elle, défile.
// - Mode `view` : carte de chaleur, la case est d'autant plus verte que plus d'inscrits y sont
//   disponibles ; un toucher choisit la case (`onPick`) pour afficher qui est là.
//
// Quand l'organisateur a fixé des créneaux par jour, les cases fermées sont grisées et inertes, et
// les heures fermées tous les jours ne s'affichent pas (un trait plus épais marque le saut).

import { useEffect, useMemo, useRef, type PointerEvent } from "react";
import type { Planning } from "../api/plannings";
import { t, useLang } from "../i18n";
import { cellStart, dayHeaders, openCellsOf, rowLabels, timeLabel, visibleRows } from "../lib/planningGrid";

interface BaseProps {
  planning: Planning;
}

interface EditProps extends BaseProps {
  mode: "edit";
  selected: ReadonlySet<number>;
  onChange: (next: Set<number>) => void;
}

interface ViewProps extends BaseProps {
  mode: "view";
  counts: readonly number[];
  /** Inscrits au total, pour l'intensité et le libellé. */
  total: number;
  picked?: number | null;
  /** Cases mises en avant (une fenêtre proposée). */
  highlight?: ReadonlySet<number>;
  onPick?: (cell: number) => void;
}

type Props = EditProps | ViewProps;

export function PlanningGrid(props: Props) {
  const lang = useLang();
  const { planning: p } = props;
  const headers = dayHeaders(p, lang);
  const labels = rowLabels(p, lang);
  const open = useMemo(() => openCellsOf(p), [p]);
  const rows = useMemo(() => visibleRows(p, open), [p, open]);
  const openRef = useRef(open);
  openRef.current = open;
  const paint = useRef<{ value: boolean; current: Set<number> } | null>(null);
  const editRef = useRef(props.mode === "edit" ? props : null);
  editRef.current = props.mode === "edit" ? props : null;

  useEffect(() => {
    const stop = () => {
      paint.current = null;
    };
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
    return () => {
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };
  }, []);

  function apply(cell: number) {
    const state = paint.current;
    const edit = editRef.current;
    if (!state || !edit || !openRef.current.has(cell)) return;
    if (state.current.has(cell) === state.value) return;
    const next = new Set(state.current);
    if (state.value) next.add(cell);
    else next.delete(cell);
    state.current = next;
    edit.onChange(next);
  }

  function down(e: PointerEvent<HTMLButtonElement>, cell: number) {
    const edit = editRef.current;
    if (!edit || e.button > 0 || !openRef.current.has(cell)) return;
    e.preventDefault();
    // Le doigt est capturé par la case de départ : la case survolée se retrouve par position.
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    paint.current = { value: !edit.selected.has(cell), current: new Set(edit.selected) };
    apply(cell);
  }

  function move(e: PointerEvent<HTMLDivElement>) {
    if (!paint.current) return;
    const el = document.elementFromPoint?.(e.clientX, e.clientY) as HTMLElement | null;
    const raw = el?.closest<HTMLElement>("[data-cell]")?.dataset.cell;
    if (raw !== undefined) apply(Number(raw));
  }

  const max = props.mode === "view" ? Math.max(1, ...props.counts) : 1;
  const columns = `3.25rem repeat(${p.dayCount}, minmax(2.5rem, 1fr))`;

  return (
    <div className="overflow-x-auto rounded-md border border-border" data-testid="planning-grid">
      <div
        role="grid"
        aria-label={t(props.mode === "edit" ? "planning.grid.editLabel" : "planning.grid.viewLabel")}
        aria-rowcount={rows.length + 1}
        onPointerMove={props.mode === "edit" ? move : undefined}
        className="grid min-w-max select-none"
        style={{ gridTemplateColumns: columns }}
      >
        <div role="row" className="contents">
          <div role="columnheader" className="sticky left-0 z-10 bg-surface-raised" />
          {headers.map((h, d) => (
            <div
              key={d}
              role="columnheader"
              aria-label={h.long}
              className="border-b border-l border-border bg-surface-raised px-1 py-1 text-center text-meta leading-tight"
            >
              <span className="block font-semibold text-ink-primary">{h.weekday}</span>
              {h.date && <span className="block text-ink-secondary">{h.date}</span>}
            </div>
          ))}
        </div>
        {rows.map((r, i) => {
          const label = labels[r];
          const jump = i > 0 && rows[i - 1] !== r - 1;
          const fullHour = label.endsWith(":00") || jump;
          // Quart d'heure : seules les heures et demi-heures portent leur libellé visible.
          const shown = fullHour || label.endsWith(":30");
          const height = p.slotMinutes < 30 ? "h-5" : "h-6";
          const end = (cell: number) => timeLabel(cellStart(p, cell) + p.slotMinutes * 60_000, lang);
          return (
            <div key={r} role="row" className="contents">
              <div
                role="rowheader"
                className={`sticky left-0 z-10 bg-surface-raised pr-1 text-right text-meta leading-none text-ink-secondary ${
                  jump ? "border-t-4 border-border pt-0.5" : fullHour ? "border-t border-border pt-0.5" : ""
                }`}
              >
                {shown ? label : <span className="sr-only">{label}</span>}
              </div>
              {headers.map((h, d) => {
                const cell = d * p.slotCount + r;
                const time = timeLabel(cellStart(p, cell), lang);
                const day = h.long;
                const top = jump
                  ? "border-t-4 border-t-border"
                  : fullHour
                    ? "border-t border-t-border"
                    : label.endsWith(":30")
                      ? "border-t border-t-border/60"
                      : "border-t border-t-border/25";
                const span = `${day} ${time} – ${end(cell)}`;
                if (!open.has(cell)) {
                  return (
                    <div
                      key={d}
                      role="gridcell"
                      aria-disabled="true"
                      aria-label={t("planning.grid.closed", { day, time })}
                      className={`${height} border-l border-l-border ${top} bg-[repeating-linear-gradient(135deg,var(--surface-raised)_0_4px,var(--border)_4px_5px)]`}
                    />
                  );
                }
                if (props.mode === "edit") {
                  const on = props.selected.has(cell);
                  return (
                    <button
                      key={d}
                      type="button"
                      role="gridcell"
                      data-cell={cell}
                      aria-pressed={on}
                      aria-label={`${day} ${time}`}
                      title={span}
                      onPointerDown={(e) => down(e, cell)}
                      onClick={(e) => {
                        // Clavier seulement : la souris et le doigt passent par `pointerdown`.
                        if (e.detail !== 0) return;
                        const next = new Set(props.selected);
                        if (on) next.delete(cell);
                        else next.add(cell);
                        props.onChange(next);
                      }}
                      className={`${height} touch-none border-l border-l-border ${top} ${on ? "bg-available" : "bg-surface-sunken"} focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent`}
                    />
                  );
                }
                const n = props.counts[cell] ?? 0;
                const pct = n === 0 ? 0 : Math.round(25 + (75 * n) / max);
                const picked = props.picked === cell;
                const lit = props.highlight?.has(cell);
                return (
                  <button
                    key={d}
                    type="button"
                    role="gridcell"
                    data-cell={cell}
                    aria-label={t("planning.grid.cell", { day, time, n, total: props.total })}
                    aria-current={picked ? "true" : undefined}
                    title={span}
                    onClick={() => props.onPick?.(cell)}
                    style={n > 0 ? { background: `color-mix(in srgb, var(--available) ${pct}%, var(--surface-sunken))` } : undefined}
                    className={`relative ${height} border-l border-l-border ${top} ${n === 0 ? "bg-surface-sunken" : ""} text-[11px] leading-none ${
                      n * 2 > max ? "text-on-accent" : "text-ink-secondary"
                    } ${picked ? "outline-2 -outline-offset-2 outline-ink-primary" : lit ? "outline-2 -outline-offset-2 outline-accent" : ""}`}
                  >
                    {n > 0 ? n : ""}
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
