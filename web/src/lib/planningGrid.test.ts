import { describe, expect, it } from "vitest";
import type { Planning } from "../api/plannings";
import { addRange, bestWindows, durationText, cellStart, copyDay, counts, gridOf, mondayOf, rangesOf, toCsv, visibleRows } from "./planningGrid";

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

it("écrit une durée en heures et minutes", () => {
  expect([45, 120, 225].map(durationText)).toEqual(["45 min", "2 h", "3 h 45"]);
});

describe("cases ouvertes", () => {
  it("masque les rangs fermés tous les jours et recopie un jour sur les autres", () => {
    // 2 jours × 4 rangs : jour 0 rangs 0-1, jour 1 rangs 1 et 3 ; le rang 2 n'est ouvert nulle part.
    const p = planning([], { openCells: [0, 1, 5, 7] });
    expect(visibleRows(p)).toEqual([0, 1, 3]);
    expect([...copyDay(p, new Set([0, 1]), 0)].sort()).toEqual([0, 1, 5]);
    expect([...copyDay(planning([]), new Set([1, 3]), 0)].sort()).toEqual([1, 3, 5, 7]);
  });

  it("coche une plage sur les seules cases ouvertes du jour", () => {
    const p = planning([], { openCells: [0, 1, 5, 7] });
    const { next, added } = addRange(p, new Set([0]), 1, 0, 4);
    expect(added).toBe(2);
    expect([...next].sort()).toEqual([0, 5, 7]);
    expect(addRange(p, new Set(), 1, 0, 1).added).toBe(0);
  });
});

describe("création", () => {
  const h = (n: number) => n * 60;
  const dated = { recurring: false, fromDate: "2026-11-28", toDate: "2026-12-05" };

  it("borne la période datée", () => {
    const evening = [{ from: h(18), to: h(2) }];
    const g = gridOf(dated, Array(8).fill(evening));
    expect(g).toMatchObject({ dayCount: 8, slotCount: 32 });
    expect(g).not.toHaveProperty("openCells");
    if (typeof g !== "string") expect(new Date(g.gridStart).getHours()).toBe(18);
    expect(gridOf({ ...dated, toDate: "2026-11-27" }, [evening])).toBe("range");
    expect(gridOf({ ...dated, toDate: "2026-12-12" }, [evening])).toBe("range");
    expect(gridOf({ ...dated, fromDate: "" }, [evening])).toBe("dates");
    expect(gridOf(dated, [])).toBe("empty");
  });

  it("couvre l'union des créneaux de chaque jour et ferme le reste", () => {
    const one = { ...dated, toDate: "2026-11-29" };
    // Samedi 19:00 → 21:00 et 22:00 → 23:00 ; dimanche 20:30 → 21:30.
    const g = gridOf(one, [
      [
        { from: h(19), to: h(21) },
        { from: h(22), to: h(23) },
      ],
      [{ from: h(20) + 30, to: h(21) + 30 }],
    ]);
    if (typeof g === "string") throw new Error(g);
    expect(g.slotCount).toBe(16);
    expect(new Date(g.gridStart).getHours()).toBe(19);
    expect(g.openCells).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 12, 13, 14, 15, 22, 23, 24, 25]);
    // Un jour fermé, un créneau qui passe minuit.
    const night = gridOf(one, [[], [{ from: h(23), to: h(1) }]]);
    expect(night).toMatchObject({ slotCount: 8, openCells: [8, 9, 10, 11, 12, 13, 14, 15] });
    // Plus de 24 h entre le premier début et la dernière fin.
    expect(gridOf(one, [[{ from: h(8), to: h(10) }], [{ from: h(20), to: h(9) }]])).toBe("span");
  });

  it("part du lundi pour une semaine type", () => {
    const saturday = new Date(2026, 10, 28, 15);
    expect(mondayOf(saturday).getDate()).toBe(23);
    const g = gridOf({ recurring: true, fromDate: "", toDate: "" }, Array(7).fill([{ from: h(20), to: h(23) }]), saturday);
    expect(g).toMatchObject({ dayCount: 7, slotCount: 12 });
  });
});
