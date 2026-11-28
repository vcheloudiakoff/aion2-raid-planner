import { describe, expect, it } from "vitest";
import type { Planning } from "../api/plannings";
import { bestWindows, cellStart, counts, gridOf, mondayOf, rangesOf, slotCountOf, toCsv } from "./planningGrid";

function planning(entries: Planning["entries"], patch: Partial<Planning> = {}): Planning {
  return {
    id: "p".repeat(22),
    title: "",
    note: "",
    recurring: false,
    gridStart: "2026-11-28T17:00:00Z",
    dayCount: 2,
    slotCount: 4,
    slotMinutes: 30,
    entries,
    ...patch,
  };
}

const entry = (id: string, cells: number[], patch = {}) => ({ id, pseudo: id, comment: "", cells, ...patch });

describe("grille", () => {
  it("place une case par jour et par demi-heure", () => {
    const p = planning([]);
    expect(new Date(cellStart(p, 0)).toISOString()).toBe("2026-11-28T17:00:00.000Z");
    expect(new Date(cellStart(p, 3)).toISOString()).toBe("2026-11-28T18:30:00.000Z");
    expect(new Date(cellStart(p, 5)).toISOString()).toBe("2026-11-29T17:30:00.000Z");
  });

  it("compte les inscrits par case", () => {
    const p = planning([entry("a", [0, 1]), entry("b", [1, 7])]);
    expect(counts(p)).toEqual([1, 2, 0, 0, 0, 0, 0, 1]);
  });

  it("regroupe les cases en plages, sans traverser deux jours", () => {
    expect(rangesOf([3, 0, 1, 4, 5], 4)).toEqual([
      { day: 0, from: 0, to: 2 },
      { day: 0, from: 3, to: 4 },
      { day: 1, from: 0, to: 2 },
    ]);
  });

  it("classe les fenêtres par inscrits disponibles sur toute la durée", () => {
    const p = planning([entry("a", [0, 1, 2]), entry("b", [1, 2, 3]), entry("c", [5, 6])]);
    const w = bestWindows(p, 2);
    expect(w.map((x) => [x.day, x.from, x.entries.map((e) => e.id)])).toEqual([
      [0, 1, ["a", "b"]],
      [1, 1, ["c"]],
    ]);
    // Une fenêtre plus longue que la journée n'existe pas.
    expect(bestWindows(p, 5)).toEqual([]);
  });

  it("exporte une ligne par plage, et une ligne vide pour qui n'a rien coché", () => {
    const p = planning([entry("a", [0, 1], { server: "siel", comment: 'dit "ok", tard' }), entry("b", [])]);
    const csv = toCsv(p, "fr", { pseudo: "P", server: "S", class: "C", comment: "N", day: "J", start: "D", end: "F" });
    const lines = csv.trim().split("\r\n");
    expect(lines[0]).toBe("P,S,C,N,J,D,F");
    expect(lines[1]).toMatch(/^a,siel,,"dit ""ok"", tard",\d{4}-\d{2}-\d{2},\d{2}:\d{2},\d{2}:\d{2}$/);
    expect(lines[2]).toBe("b,,,,,,");
  });
});

describe("création", () => {
  it("compte les heures, minuit franchi compris", () => {
    expect(slotCountOf(18, 2)).toBe(16);
    expect(slotCountOf(14, 23)).toBe(18);
    expect(slotCountOf(0, 0)).toBe(48);
  });

  it("borne la période datée", () => {
    const base = { recurring: false, fromHour: 18, toHour: 2 };
    const g = gridOf({ ...base, fromDate: "2026-11-28", toDate: "2026-12-05" });
    expect(g).toMatchObject({ dayCount: 8, slotCount: 16 });
    if (typeof g !== "string") expect(new Date(g.gridStart).getHours()).toBe(18);
    expect(gridOf({ ...base, fromDate: "2026-11-28", toDate: "2026-11-27" })).toBe("range");
    expect(gridOf({ ...base, fromDate: "2026-11-28", toDate: "2026-12-12" })).toBe("range");
    expect(gridOf({ ...base, fromDate: "", toDate: "2026-12-05" })).toBe("dates");
  });

  it("part du lundi pour une semaine type", () => {
    const saturday = new Date(2026, 10, 28, 15);
    expect(mondayOf(saturday).getDate()).toBe(23);
    const g = gridOf({ recurring: true, fromDate: "", toDate: "", fromHour: 20, toHour: 23 }, saturday);
    expect(g).toMatchObject({ dayCount: 7, slotCount: 6 });
  });
});
