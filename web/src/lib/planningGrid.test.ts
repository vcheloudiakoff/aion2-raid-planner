import { describe, expect, it } from "vitest";
import type { Planning } from "../api/plannings";
import { addRange, bestWindows, cellStart, copyDay, counts, durationText, mondayOf, rangesOf, sessionGridOf, sessionsOf, toCsv, visibleRows } from "./planningGrid";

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

describe("séances", () => {
  it("lit chaque case ouverte comme le début d'une séance", () => {
    // 2 jours × 4 rangs de 30 min, séances de 2 h à 17:00 le samedi et 18:00 le dimanche.
    const p = planning([entry("a", [6])], { openCells: [0, 6], sessionMinutes: 120 });
    const s = sessionsOf(p);
    expect(s.map((x) => [x.cell, x.day, x.range.from, x.range.to])).toEqual([
      [0, 0, 0, 4],
      [6, 1, 2, 6],
    ]);
    const csv = toCsv(p, "fr", { pseudo: "P", server: "S", class: "C", comment: "N", day: "J", start: "D", end: "F" });
    // 18:00 UTC + 2 h, relu en heure locale : seule la durée est vérifiée ici.
    const [, , , , , start, end] = csv.trim().split("\r\n")[1].split(",");
    const minutes = (v: string) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3));
    expect((minutes(end) - minutes(start) + 1440) % 1440).toBe(120);
  });
});

describe("création", () => {
  const h = (n: number) => n * 60;
  const dated = { recurring: false, fromDate: "2026-11-28", toDate: "2026-12-05" };

  it("borne la période datée", () => {
    expect(sessionGridOf({ ...dated, toDate: "2026-11-27" }, [[h(20)]], 120)).toBe("range");
    expect(sessionGridOf({ ...dated, toDate: "2026-12-12" }, [[h(20)]], 120)).toBe("range");
    expect(sessionGridOf({ ...dated, fromDate: "" }, [[h(20)]], 120)).toBe("dates");
    expect(sessionGridOf(dated, [], 120)).toBe("empty");
  });

  it("ouvre une case par heure de début, de la première à la dernière", () => {
    const one = { ...dated, toDate: "2026-11-29" };
    // Samedi 19:30 et 21:30, dimanche 16:00.
    const g = sessionGridOf(one, [[h(19) + 30, h(21) + 30], [h(16)]], 120);
    if (typeof g === "string") throw new Error(g);
    expect(g.sessionMinutes).toBe(120);
    expect(new Date(g.gridStart).getHours()).toBe(16);
    expect(g.slotCount).toBe(23);
    expect(g.openCells).toEqual([14, 22, 23]);
  });

  it("part du lundi pour une semaine type", () => {
    const saturday = new Date(2026, 10, 28, 15);
    expect(mondayOf(saturday).getDate()).toBe(23);
    const g = sessionGridOf({ recurring: true, fromDate: "", toDate: "" }, Array(7).fill([h(20)]), 120, saturday);
    expect(g).toMatchObject({ dayCount: 7, slotCount: 1 });
    expect(g).not.toHaveProperty("openCells");
  });
});
