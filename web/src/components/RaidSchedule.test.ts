import { describe, expect, it } from "vitest";
import type { Planning } from "../api/plannings";
import { raidGridOf } from "../lib/planningGrid";
import { scheduleOf, scheduleState } from "./RaidSchedule";

const h = (n: number) => n * 60;

function planningOf(recurring: boolean, windows: Parameters<typeof raidGridOf>[1], now?: Date): Planning {
  const choice = { recurring, fromDate: "2026-12-05", toDate: "2026-12-07" };
  const g = raidGridOf(choice, windows, 120, now);
  if (typeof g === "string") throw new Error(g);
  return { id: "p".repeat(22), title: "", note: "", recurring, slotMinutes: 15, entries: [], ...g };
}

describe("horaires d'un planning existant", () => {
  it("relit dates, durée et fenêtres, minuit franchi compris", () => {
    const windows = [{ from: h(16), to: h(21) }, null, { from: h(23), to: h(0) + 30 }];
    const p = planningOf(false, windows);
    const { schedule, base } = scheduleOf(p);
    expect(schedule).toMatchObject({ recurring: false, fromDate: "2026-12-05", toDate: "2026-12-07", chosenDuration: 120 });
    expect(Object.values(schedule.windowsByDay)).toEqual(windows);
    // Sans changement, la grille renvoyée est la même.
    const state = scheduleState(schedule, base);
    expect(state.grid).toEqual(raidGridOf({ recurring: false, fromDate: "2026-12-05", toDate: "2026-12-07" }, windows, 120));
  });

  it("garde la semaine d'une semaine type", () => {
    const created = new Date(2026, 10, 28, 15);
    const p = planningOf(true, Array(7).fill({ from: h(20), to: h(21) }), created);
    const { schedule, base } = scheduleOf(p);
    expect(base.getDate()).toBe(23);
    const state = scheduleState(schedule, base);
    if (typeof state.grid === "string") throw new Error(state.grid);
    expect(state.grid.gridStart).toBe(p.gridStart);
  });

  it("donne des horaires à une grille libre créée avant", () => {
    // Samedi 16:00 → 23:00 en cases de 30 min, dimanche fermé ; raid de 2 h par défaut.
    const sat = new Date(2026, 11, 5, 16);
    const p: Planning = {
      id: "p".repeat(22), title: "", note: "", recurring: false, entries: [],
      gridStart: sat.toISOString(), dayCount: 2, slotCount: 14, slotMinutes: 30,
      openCells: Array.from({ length: 14 }, (_, i) => i),
    };
    const { schedule } = scheduleOf(p);
    expect(Object.values(schedule.windowsByDay)).toEqual([{ from: h(16), to: h(21) }, null]);
    expect(schedule.chosenDuration).toBe(120);
  });

  it("donne des horaires à un planning à séances", () => {
    const sat = new Date(2026, 11, 5, 19, 30);
    const p: Planning = {
      id: "p".repeat(22), title: "", note: "", recurring: false, entries: [],
      gridStart: sat.toISOString(), dayCount: 1, slotCount: 9, slotMinutes: 15,
      openCells: [0, 8], sessionMinutes: 120,
    };
    expect(Object.values(scheduleOf(p).schedule.windowsByDay)).toEqual([{ from: h(19) + 30, to: h(21) + 30 }]);
  });
});
