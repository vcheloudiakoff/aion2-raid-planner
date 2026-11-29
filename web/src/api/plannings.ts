// Plannings de disponibilités : types, appels d'API et liens gardés sur cet appareil.
//
// Liens sous le schéma `plannings.v1` : `{ [planningId]: { title, organizer?, entry?: {id, secret} } }`.
// Le titre n'y est qu'un rappel pour l'accueil ; rien ici n'envoie un secret ailleurs que dans
// l'en-tête `X-Link-Secret` de la page courante (AD-3).

import { getJson, postJson } from "./client";
import { getFormToken, postForm } from "./events";
import { isPublicId, isSecret } from "./links";
import { readJson, writeJson } from "../lib/storage";

export interface PlanningEntry {
  id: string;
  pseudo: string;
  server?: string;
  class?: string;
  comment: string;
  /** Indices des cases cochées, triés. */
  cells: number[];
}

export interface Planning {
  id: string;
  title: string;
  instance?: string;
  note: string;
  discordUrl?: string;
  recurring: boolean;
  /** Début UTC de la première case du premier jour. */
  gridStart: string;
  dayCount: number;
  slotCount: number;
  slotMinutes: number;
  /** Cases ouvertes, triées ; absent = toutes. */
  openCells?: number[];
  /** Planning à séances : durée d'une séance ; chaque case ouverte en est l'heure de début. */
  sessionMinutes?: number;
  /** Planning de raid : heures où le raid (`sessionMinutes`) peut commencer ; les joueurs cochent
   * alors leurs dispos libres. */
  startCells?: number[];
  entries: PlanningEntry[];
}

export interface PlanningDetails {
  title: string;
  instance?: string;
  note: string;
  discordUrl?: string;
}

export interface CreatePlanning extends PlanningDetails {
  recurring: boolean;
  gridStart: string;
  dayCount: number;
  slotCount: number;
  openCells?: number[];
  sessionMinutes?: number;
  startCells?: number[];
}

export interface CreatedPlanning {
  planningId: string;
  organizerSecret: string;
  links: { organizer: string; public: string };
}

export interface EntryInput {
  pseudo: string;
  server?: string;
  class?: string;
  comment: string;
  cells: number[];
}

export interface CreatedEntry {
  entryId: string;
  editSecret: string;
  planning: Planning;
}

export interface EntryView {
  entryId: string;
  planning: Planning;
}

export const PLANNINGS_URL = "/api/plannings";

export function getPlanning(id: string): Promise<Planning> {
  return getJson<Planning>(`${PLANNINGS_URL}/${encodeURIComponent(id)}`);
}

export function getPlanningAsOrganizer(secret: string): Promise<Planning> {
  return getJson<Planning>("/api/planning-organizer", { linkSecret: secret });
}

export function getPlanningEntry(secret: string): Promise<EntryView> {
  return getJson<EntryView>("/api/planning-entry", { linkSecret: secret });
}

export async function createPlanning(input: CreatePlanning, website = ""): Promise<CreatedPlanning> {
  const token = await getFormToken("create");
  return postForm<CreatedPlanning>({ url: PLANNINGS_URL, formClass: "create" }, input, token, website);
}

export async function addEntry(planningId: string, input: EntryInput, token: string, website = ""): Promise<CreatedEntry> {
  return postForm<CreatedEntry>(
    { url: `${PLANNINGS_URL}/${encodeURIComponent(planningId)}/entries`, formClass: "candidature" },
    input,
    token,
    website,
  );
}

export function updateEntry(secret: string, input: EntryInput): Promise<Planning> {
  return postJson<Planning>("/api/planning-entry", input, { linkSecret: secret });
}

export function removeOwnEntry(secret: string): Promise<Planning> {
  return postJson<Planning>("/api/planning-entry/removal", {}, { linkSecret: secret });
}

export function updatePlanningDetails(secret: string, details: PlanningDetails): Promise<Planning> {
  return postJson<Planning>("/api/planning-organizer/settings", details, { linkSecret: secret });
}

/** Nouvelle grille d'un planning de raid ; le serveur recale les dispos déjà données. */
export interface GridChange {
  gridStart: string;
  dayCount: number;
  slotCount: number;
  openCells?: number[];
  sessionMinutes?: number;
  startCells?: number[];
}

export function updatePlanningGrid(secret: string, grid: GridChange): Promise<Planning> {
  return postJson<Planning>("/api/planning-organizer/grid", grid, { linkSecret: secret });
}

export function removeEntryAsOrganizer(secret: string, entryId: string): Promise<Planning> {
  return postJson<Planning>("/api/planning-organizer/entry-removal", { entryId }, { linkSecret: secret });
}

export function deletePlanning(secret: string): Promise<unknown> {
  return postJson<unknown>("/api/planning-organizer/deletion", {}, { linkSecret: secret });
}

// ---------------------------------------------------------------------------------------------
// Liens gardés

export const PLANNING_LINKS_KEY = "plannings.v1";

export interface PlanningLinks {
  title: string;
  organizer?: string;
  entry?: { id: string; secret: string };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Tous les liens valides gardés ; une entrée illisible est ignorée. */
export function readPlanningLinks(): Record<string, PlanningLinks> {
  const raw = readJson(PLANNING_LINKS_KEY);
  const out: Record<string, PlanningLinks> = {};
  if (!isRecord(raw)) return out;
  for (const [id, v] of Object.entries(raw)) {
    if (!isPublicId(id) || !isRecord(v)) continue;
    const entry: PlanningLinks = { title: typeof v.title === "string" ? v.title.slice(0, 80) : "" };
    if (isSecret(v.organizer)) entry.organizer = v.organizer;
    if (isRecord(v.entry) && isPublicId(v.entry.id) && isSecret(v.entry.secret)) {
      entry.entry = { id: v.entry.id, secret: v.entry.secret };
    }
    if (entry.organizer || entry.entry) out[id] = entry;
  }
  return out;
}

/** Modifie les liens d'un planning ; une entrée sans aucun lien est retirée. Vrai si écrit. */
export function updatePlanningLinks(id: string, change: (e: PlanningLinks) => void): boolean {
  if (!isPublicId(id)) return false;
  const all = readPlanningLinks();
  const entry = all[id] ?? { title: "" };
  change(entry);
  if (entry.organizer || entry.entry) all[id] = entry;
  else delete all[id];
  return writeJson(PLANNING_LINKS_KEY, all);
}

export function forgetPlanning(id: string): boolean {
  return updatePlanningLinks(id, (e) => {
    delete e.organizer;
    delete e.entry;
  });
}
