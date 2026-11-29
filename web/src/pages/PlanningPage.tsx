// Page d'un planning de disponibilités, sous trois adresses :
// - `/pl/<id>` : lien à partager. On y voit la carte de chaleur et les inscrits, et on y ajoute ses
//   dispos ; si cet appareil garde un lien personnel ou organisateur pour ce planning, il sert.
// - `/pe/<secret>` : lien personnel d'un inscrit, pour modifier ses dispos depuis n'importe quel
//   appareil ; gardé sur l'appareil à l'ouverture.
// - `/po/<secret>` : lien privé de l'organisateur ; en plus, réglages, retrait d'un inscrit et
//   suppression du planning. Gardé sur l'appareil à l'ouverture.
// Le planning n'expire pas ; l'export CSV permet d'en garder une copie hors du site. La page se
// relit toutes les 30 s tant qu'on ne saisit pas ses dispos.

import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { ApiError } from "../api/client";
import { getFormToken } from "../api/events";
import {
  addEntry,
  deletePlanning,
  forgetPlanning,
  getPlanning,
  getPlanningAsOrganizer,
  getPlanningEntry,
  readPlanningLinks,
  removeEntryAsOrganizer,
  removeOwnEntry,
  updateEntry,
  updatePlanningDetails,
  updatePlanningLinks,
  type EntryInput,
  type Planning,
  type PlanningEntry,
} from "../api/plannings";
import { labelOf } from "../api/reference";
import type { ReferenceSet } from "../api/types";
import { isPseudo, PSEUDO_MAX } from "../components/CandidatureForm";
import { ClassIcon } from "../components/ClassIcon";
import { ConfirmSheet } from "../components/ConfirmSheet";
import { CopyChip } from "../components/CopyChip";
import { DeadLink } from "../components/DeadLink";
import { DiscordField, NoteField, controlClass, labelClass } from "../components/EventFields";
import { PlanningGrid } from "../components/PlanningGrid";
import { MyRanges, RangeAdder } from "../components/PlanningRanges";
import { SessionOverview, SessionPicker } from "../components/PlanningSessions";
import { RaidScheduleEditor, openScheduleEditor } from "../components/RaidSchedule";

const SCHEDULE_EDITOR_ID = "planning-schedule-editor";
import { t, useLang } from "../i18n";
import { NOTE_MAX, chars, errorText, useFieldErrors } from "../lib/form";
import { instanceLabel } from "../lib/labels";
import { bestWindows, copyDay, durationText, counts, dayHeaders, entryRanges, isSessionList, openCellsOf, rangeLabel, toCsv, type Window } from "../lib/planningGrid";
import { readCandidatePrefs, writeCandidatePrefs } from "../lib/storage";
import { timeZoneLabel } from "../lib/time";
import { TITLE_MAX } from "./NewPlanning";

export const REFRESH_MS = 30_000;
const GONE = new Set(["planning.not_found", "auth.not_found", "auth.missing"]);

type Kind = "public" | "entry" | "organizer";

interface Props {
  reference: ReferenceSet | null;
  kind: Kind;
}

interface Mine {
  id: string;
  secret: string;
}

function serverTag(reference: ReferenceSet | null, id?: string): string {
  if (!id) return "";
  const s = reference?.servers.find((x) => x.id === id);
  return s ? s.tag : id;
}

function className(reference: ReferenceSet | null, id: string | undefined, lang: string): string {
  if (!id) return "";
  const c = reference?.classes.find((x) => x.id === id);
  return c ? labelOf(c.label, lang) : id;
}

export function displayName(e: PlanningEntry, reference: ReferenceSet | null): string {
  const tag = serverTag(reference, e.server);
  return tag ? `${e.pseudo}[${tag}]` : e.pseudo;
}

export default function PlanningPage({ reference, kind }: Props) {
  const lang = useLang();
  const params = useParams();
  const navigate = useNavigate();
  const [planning, setPlanning] = useState<Planning | null>(null);
  const [dead, setDead] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [mine, setMine] = useState<Mine | null>(null);
  const [organizer, setOrganizer] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const editingRef = useRef(false);
  editingRef.current = editing;

  const load = useCallback(async () => {
    try {
      let p: Planning;
      if (kind === "organizer") {
        const secret = params.secret ?? "";
        p = await getPlanningAsOrganizer(secret);
        setOrganizer(secret);
        updatePlanningLinks(p.id, (e) => {
          e.title = p.title;
          e.organizer = secret;
        });
        const stored = readPlanningLinks()[p.id]?.entry;
        if (stored) setMine(stored);
      } else if (kind === "entry") {
        const secret = params.secret ?? "";
        const view = await getPlanningEntry(secret);
        p = view.planning;
        const me = { id: view.entryId, secret };
        setMine(me);
        updatePlanningLinks(p.id, (e) => {
          e.title = p.title;
          e.entry = me;
        });
        const org = readPlanningLinks()[p.id]?.organizer;
        if (org) setOrganizer(org);
      } else {
        const id = params.id ?? "";
        p = await getPlanning(id);
        const stored = readPlanningLinks()[id];
        // Un lien personnel gardé dont l'inscription a disparu ne sert plus.
        if (stored?.entry && !p.entries.some((e) => e.id === stored.entry?.id)) {
          updatePlanningLinks(id, (e) => {
            delete e.entry;
          });
        } else if (stored?.entry) setMine(stored.entry);
        if (stored?.organizer) setOrganizer(stored.organizer);
      }
      setPlanning(p);
      setLoadError(null);
    } catch (err) {
      const code = err instanceof ApiError ? err.code : undefined;
      if (code && GONE.has(code)) {
        if (kind === "public" && params.id) forgetPlanning(params.id);
        setDead(true);
        return;
      }
      setLoadError(errorText(code));
    }
  }, [kind, params.id, params.secret]);

  useEffect(() => {
    void load();
    const id = setInterval(() => {
      if (!editingRef.current && document.visibilityState !== "hidden") void load();
    }, REFRESH_MS);
    return () => clearInterval(id);
  }, [load]);

  useEffect(() => {
    if (planning) document.title = `${planning.title || t("planning.untitled")} · ${t("app.name")}`;
  }, [planning, lang]);

  if (dead) return <DeadLink />;
  if (!planning) {
    return (
      <main className="mx-auto max-w-content px-3 py-6 min-[360px]:px-4" aria-busy="true">
        {loadError ? (
          <p role="alert" className="text-label text-danger">
            {loadError}
          </p>
        ) : (
          <p className="text-ink-secondary">{t("planning.loading")}</p>
        )}
      </main>
    );
  }

  const myEntry = mine ? planning.entries.find((e) => e.id === mine.id) : undefined;

  return (
    <main className="mx-auto max-w-content px-3 py-6 min-[360px]:px-4">
      <Summary planning={planning} reference={reference} />
      {organizer && kind === "organizer" && (
        <button
          type="button"
          onClick={() => openScheduleEditor(SCHEDULE_EDITOR_ID)}
          className="mt-3 flex min-h-tap w-full items-center justify-center rounded-md border border-border px-4 text-label text-ink-primary"
        >
          {t("planning.schedule.edit")}
        </button>
      )}
      {organizer && kind !== "organizer" && (
        <Link
          to={`/po/${organizer}`}
          className="mt-3 flex min-h-tap items-center justify-center rounded-md border border-border px-4 text-label text-ink-primary no-underline"
        >
          {t("planning.manage")}
        </Link>
      )}

      {editing ? (
        <EntryEditor
          planning={planning}
          reference={reference}
          entry={myEntry}
          onCancel={() => setEditing(false)}
          onSaved={(p, me) => {
            setPlanning(p);
            if (me) {
              setMine(me);
              updatePlanningLinks(p.id, (e) => {
                e.title = p.title;
                e.entry = me;
              });
            }
            setEditing(false);
          }}
          onRemoved={(p) => {
            setPlanning(p);
            setMine(null);
            updatePlanningLinks(p.id, (e) => {
              delete e.entry;
            });
            setEditing(false);
            if (kind === "entry") navigate(`/pl/${p.id}`, { replace: true });
          }}
          mine={mine}
        />
      ) : (
        <div className="mt-5">
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="min-h-tap w-full rounded-md bg-accent px-4 text-label text-on-accent"
          >
            {myEntry ? t("planning.edit") : t("planning.add")}
          </button>
          {mine && myEntry && (
            <div className="mt-3">
              <p className="text-meta text-ink-secondary">{t("planning.myLinkHint")}</p>
              <div className="mt-1">
                <CopyChip value={`${window.location.origin}/pe/${mine.secret}`} label={t("planning.myLink")} />
              </div>
            </div>
          )}
        </div>
      )}

      <Overview planning={planning} reference={reference} />

      <Entries
        planning={planning}
        reference={reference}
        mineId={mine?.id}
        organizer={organizer}
        onChanged={setPlanning}
      />

      <Export planning={planning} reference={reference} />

      {organizer && kind === "organizer" && (
        <OrganizerTools
          planning={planning}
          reference={reference}
          secret={organizer}
          onChanged={setPlanning}
          onDeleted={() => {
            forgetPlanning(planning.id);
            navigate("/", { replace: true });
          }}
        />
      )}
    </main>
  );
}

function Summary({ planning: p, reference }: { planning: Planning; reference: ReferenceSet | null }) {
  const lang = useLang();
  const headers = dayHeaders(p, lang);
  const first = headers[0];
  const last = headers[headers.length - 1];
  return (
    <header>
      <h1 className="text-title break-words">{p.title || t("planning.untitled")}</h1>
      <p className="mt-1 text-meta text-ink-secondary">
        {p.instance && <>{instanceLabel(reference, p.instance, lang)} · </>}
        {p.recurring
          ? t("planning.kind.recurring")
          : t("planning.kind.dated", { from: `${first.weekday} ${first.date ?? ""}`, to: `${last.weekday} ${last.date ?? ""}` })}
      </p>
      <p className="mt-1 text-meta text-ink-secondary">{t("new.timezone", { zone: timeZoneLabel(lang) })}</p>
      {p.note && <p className="mt-3 whitespace-pre-line text-body break-words">{p.note}</p>}
      {p.discordUrl && (
        <a href={p.discordUrl} rel="noopener noreferrer" target="_blank" className="mt-2 inline-block text-label text-accent">
          {t("planning.discord")}
        </a>
      )}
    </header>
  );
}

interface EditorProps {
  planning: Planning;
  reference: ReferenceSet | null;
  entry?: PlanningEntry;
  mine: Mine | null;
  onCancel: () => void;
  onSaved: (p: Planning, me?: Mine) => void;
  onRemoved: (p: Planning) => void;
}

function EntryEditor({ planning, reference, entry, mine, onCancel, onSaved, onRemoved }: EditorProps) {
  const lang = useLang();
  const ids = useId();
  const [prefs] = useState(() => readCandidatePrefs());
  const [pseudo, setPseudo] = useState(entry?.pseudo ?? prefs.pseudo ?? "");
  const [server, setServer] = useState(entry?.server ?? prefs.server ?? "");
  const [klass, setKlass] = useState(entry?.class ?? prefs.class ?? "");
  const [comment, setComment] = useState(entry?.comment ?? "");
  const [cells, setCells] = useState<Set<number>>(() => new Set(entry?.cells ?? []));
  const [website, setWebsite] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const removeButton = useRef<HTMLButtonElement>(null);
  const token = useRef<Promise<string> | null>(null);
  const errors = useFieldErrors(ids);
  const { setFields, errorLine, invalid, clearField } = errors;

  useEffect(() => {
    if (entry) return;
    const p = getFormToken("candidature");
    p.catch(() => {});
    token.current = p;
  }, [entry]);

  const regions = reference?.regions.filter((r) => r.enabled) ?? [];
  const servers = reference?.servers.filter((s) => s.enabled || s.id === entry?.server) ?? [];
  const classes = reference?.classes.filter((c) => c.enabled || c.id === entry?.class) ?? [];
  const pseudoOk = isPseudo(pseudo.trim()) && pseudo.trim() !== "";
  const commentOk = chars(comment) <= NOTE_MAX;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!pseudoOk || !commentOk || sending) return;
    const input: EntryInput = {
      pseudo: pseudo.trim(),
      comment,
      cells: [...cells].sort((a, b) => a - b),
      ...(server && { server }),
      ...(klass && { class: klass }),
    };
    setSending(true);
    setError(null);
    setFields({});
    try {
      if (entry && mine) {
        onSaved(await updateEntry(mine.secret, input));
      } else {
        let formToken: string;
        try {
          formToken = await (token.current ?? getFormToken("candidature"));
        } catch {
          formToken = await getFormToken("candidature");
        }
        const created = await addEntry(planning.id, input, formToken, website);
        onSaved(created.planning, { id: created.entryId, secret: created.editSecret });
      }
      writeCandidatePrefs({ pseudo: input.pseudo, server, class: klass });
    } catch (err) {
      const api = err instanceof ApiError ? err : new ApiError(0);
      setError(errorText(api.code));
      setFields(api.fields);
      setSending(false);
    }
  }

  async function remove() {
    if (!mine) return;
    try {
      onRemoved(await removeOwnEntry(mine.secret));
    } catch (err) {
      setError(errorText(err instanceof ApiError ? err.code : undefined));
      setConfirmRemove(false);
    }
  }

  // Toute la semaine d'un coup, puis « recopier un jour » : les deux évitent de tout repeindre.
  const open = openCellsOf(planning);
  const days = dayHeaders(planning, lang);
  const [copyFrom, setCopyFrom] = useState(0);

  return (
    <section className="mt-5 rounded-md border border-border p-3" aria-labelledby={`${ids}-h`}>
      <h2 id={`${ids}-h`} className="text-label">
        {entry ? t("planning.edit") : t("planning.add")}
      </h2>
      <form noValidate onSubmit={submit} className="mt-3 flex flex-col gap-4">
        <div>
          <label htmlFor={`${ids}-pseudo`} className={labelClass}>
            {t("event.pseudo")}
          </label>
          <input
            id={`${ids}-pseudo`}
            type="text"
            autoComplete="nickname"
            maxLength={PSEUDO_MAX * 2}
            value={pseudo}
            onChange={(e) => {
              setPseudo(e.target.value);
              clearField("pseudo");
            }}
            className={controlClass}
            {...invalid("pseudo")}
          />
          {pseudo.trim() !== "" && !pseudoOk && <p className="mt-1 text-meta text-danger">{t("errors.candidature.pseudo_invalid")}</p>}
          {errorLine("pseudo")}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor={`${ids}-server`} className={labelClass}>
              {t("planning.form.server")}
            </label>
            <select
              id={`${ids}-server`}
              value={server}
              onChange={(e) => {
                setServer(e.target.value);
                clearField("server");
              }}
              className={controlClass}
              {...invalid("server")}
            >
              <option value="">—</option>
              {regions.map((r) => (
                <optgroup key={r.id} label={labelOf(r.label, lang)}>
                  {servers
                    .filter((s) => s.region === r.id)
                    .map((s) => (
                      <option key={s.id} value={s.id}>
                        {labelOf(s.label, lang)} [{s.tag}]
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>
            {errorLine("server")}
          </div>
          <div>
            <label htmlFor={`${ids}-class`} className={labelClass}>
              {t("planning.form.class")}
            </label>
            <select
              id={`${ids}-class`}
              value={klass}
              onChange={(e) => {
                setKlass(e.target.value);
                clearField("class");
              }}
              className={controlClass}
              {...invalid("class")}
            >
              <option value="">—</option>
              {classes.map((c) => (
                <option key={c.id} value={c.id}>
                  {labelOf(c.label, lang)}
                </option>
              ))}
            </select>
            {errorLine("class")}
          </div>
        </div>
        <div>
          <label htmlFor={`${ids}-comment`} className={labelClass}>
            {t("planning.form.comment")}
          </label>
          <input
            id={`${ids}-comment`}
            type="text"
            value={comment}
            placeholder={t("planning.form.commentPlaceholder")}
            onChange={(e) => {
              setComment(e.target.value);
              clearField("comment");
            }}
            className={controlClass}
            {...invalid("comment")}
          />
          {errorLine("comment")}
        </div>

        <div>
          <p className={labelClass}>{t(isSessionList(planning) ? "planning.sessions.label" : "planning.form.cells")}</p>
          {planning.sessionMinutes && isSessionList(planning) ? (
            <>
              <p className="mt-1 text-meta text-ink-secondary">
                {t("planning.sessions.hint", { duration: durationText(planning.sessionMinutes) })}
              </p>
              <SessionPicker planning={planning} selected={cells} onChange={setCells} />
              <p className="mt-2 text-meta text-ink-secondary">{t("planning.sessions.selected", { n: cells.size })}</p>
            </>
          ) : (
            <>
          {planning.sessionMinutes && (
            <p className="mt-1 text-meta text-ink-secondary">{t("planning.raid.hint", { duration: durationText(planning.sessionMinutes) })}</p>
          )}
          <p className="mt-1 text-meta text-ink-secondary">{t("planning.form.cellsHint", { minutes: planning.slotMinutes })}</p>
          <div className="mt-2">
            <RangeAdder planning={planning} selected={cells} onChange={setCells} />
          </div>
          <div className="mt-2">
            <PlanningGrid mode="edit" planning={planning} selected={cells} onChange={setCells} />
          </div>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              onClick={() => setCells(new Set(open))}
              className="min-h-tap flex-1 rounded-md border border-border px-3 text-label text-ink-primary"
            >
              {t("planning.form.all")}
            </button>
            <button
              type="button"
              onClick={() => setCells(new Set())}
              className="min-h-tap flex-1 rounded-md border border-border px-3 text-label text-ink-primary"
            >
              {t("planning.form.none")}
            </button>
          </div>
          {planning.dayCount > 1 && (
            <div className="mt-2 flex gap-2">
              <select
                aria-label={t("planning.form.copyFrom")}
                value={copyFrom}
                onChange={(e) => setCopyFrom(Number(e.target.value))}
                className={`${controlClass.replace("mt-1 ", "")} flex-1`}
              >
                {days.map((h, d) => (
                  <option key={d} value={d}>
                    {h.date ? `${h.weekday} ${h.date}` : h.long}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => setCells(copyDay(planning, cells, copyFrom))}
                className="min-h-tap flex-1 rounded-md border border-border px-3 text-label text-ink-primary"
              >
                {t("planning.form.copyDay")}
              </button>
            </div>
          )}
          <MyRanges planning={planning} selected={cells} onChange={setCells} />
          <p className="mt-2 text-meta text-ink-secondary">
            {t("planning.form.selected", { duration: durationText(cells.size * planning.slotMinutes) })}
          </p>
            </>
          )}
          {errorLine("cells")}
        </div>

        {!entry && (
          <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px overflow-hidden">
            <label>
              {t("new.honeypot")}
              <input
                type="text"
                name="website"
                tabIndex={-1}
                autoComplete="off"
                value={website}
                onChange={(e) => setWebsite(e.target.value)}
              />
            </label>
          </div>
        )}

        <div className="flex gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="min-h-tap flex-1 rounded-md border border-border px-4 text-label text-ink-primary"
          >
            {t("planning.cancel")}
          </button>
          <button
            type="submit"
            disabled={!pseudoOk || !commentOk || sending}
            className="min-h-tap flex-[2] rounded-md bg-accent px-4 text-label text-on-accent disabled:bg-surface-sunken disabled:text-ink-disabled"
          >
            {sending ? t("new.sending") : t("planning.save")}
          </button>
        </div>
        {error && (
          <p role="alert" className="text-label text-danger">
            {error}
          </p>
        )}
        {entry && mine && (
          <button
            ref={removeButton}
            type="button"
            onClick={() => setConfirmRemove(true)}
            className="min-h-tap rounded-md border border-danger px-4 text-label text-danger"
          >
            {t("planning.removeMe")}
          </button>
        )}
      </form>
      {confirmRemove && (
        <ConfirmSheet
          message={t("planning.removeMe.confirm")}
          confirmLabel={t("planning.removeMe")}
          cancelLabel={t("planning.cancel")}
          busyLabel={t("planning.removeMe")}
          error={null}
          onConfirm={remove}
          onClose={() => setConfirmRemove(false)}
          trigger={removeButton}
        />
      )}
    </section>
  );
}

/** Durées proposées pour les meilleurs créneaux, en minutes. */
const DURATIONS = [30, 60, 90, 120, 150, 180, 240];

function Overview({ planning: p, reference }: { planning: Planning; reference: ReferenceSet | null }) {
  const lang = useLang();
  const ids = useId();
  const [picked, setPicked] = useState<number | null>(null);
  const instance = reference?.instances.find((i) => i.id === p.instance);
  const [chosenLength, setLength] = useState(() =>
    Math.min(p.slotCount, Math.max(1, Math.round((instance?.durationMin ?? 120) / p.slotMinutes))),
  );
  // Planning de raid : durée fixée par l'organisateur, débuts limités à sa fenêtre.
  const raid = !!p.sessionMinutes && !!p.startCells;
  const length = raid ? (p.sessionMinutes ?? 0) / p.slotMinutes : chosenLength;
  const [chosen, setChosen] = useState<Window | null>(null);
  const heat = useMemo(() => counts(p), [p]);
  const windows = useMemo(
    () => bestWindows(p, length, 5, p.startCells ? new Set(p.startCells) : undefined),
    [p, length],
  );
  const headers = dayHeaders(p, lang);
  const highlight = useMemo(() => {
    if (!chosen) return undefined;
    const s = new Set<number>();
    for (let r = chosen.from; r < chosen.to; r++) s.add(chosen.day * p.slotCount + r);
    return s;
  }, [chosen, p.slotCount]);

  const total = p.entries.length;
  const pickedRange = picked === null ? null : { day: Math.floor(picked / p.slotCount), from: picked % p.slotCount, to: (picked % p.slotCount) + 1 };
  const here = picked === null ? [] : p.entries.filter((e) => e.cells.includes(picked));
  const away = picked === null ? [] : p.entries.filter((e) => !e.cells.includes(picked));

  return (
    <section className="mt-8" aria-labelledby={`${ids}-h`}>
      <h2 id={`${ids}-h`} className="text-label">
        {t("planning.overview", { n: total })}
      </h2>
      {total === 0 ? (
        <p className="mt-2 text-meta text-ink-secondary">{t("planning.empty")}</p>
      ) : isSessionList(p) ? (
        <SessionOverview planning={p} names={(entries) => <NameList entries={entries} reference={reference} />} />
      ) : (
        <>
          <p className="mt-1 text-meta text-ink-secondary">{t("planning.overviewHint")}</p>
          <div className="mt-2">
            <PlanningGrid
              mode="view"
              planning={p}
              counts={heat}
              total={total}
              picked={picked}
              highlight={highlight}
              onPick={(c) => setPicked((x) => (x === c ? null : c))}
            />
          </div>
          {pickedRange && (
            <div role="status" className="mt-3 rounded-md border border-border p-3">
              <p className="text-label">{rangeLabel(p, pickedRange, lang, headers)}</p>
              <p className="mt-2 text-meta text-available">{t("planning.here", { n: here.length })}</p>
              <NameList entries={here} reference={reference} />
              {away.length > 0 && (
                <>
                  <p className="mt-2 text-meta text-ink-secondary">{t("planning.away", { n: away.length })}</p>
                  <NameList entries={away} reference={reference} muted />
                </>
              )}
            </div>
          )}

          <h3 className="mt-6 text-label">{t(raid ? "planning.raid.best" : "planning.best")}</h3>
          {raid ? (
            <p className="mt-1 text-meta text-ink-secondary">{t("planning.raid.bestHint", { duration: durationText(p.sessionMinutes ?? 0) })}</p>
          ) : (
          <label className="mt-2 flex items-center gap-2 text-meta text-ink-secondary">
            {t("planning.best.duration")}
            <select
              value={length}
              onChange={(e) => {
                setLength(Number(e.target.value));
                setChosen(null);
              }}
              className="min-h-tap rounded-md border border-border bg-surface-sunken px-2 text-body text-ink-primary"
            >
              {DURATIONS.map((m) => m / p.slotMinutes)
                .filter((n) => Number.isInteger(n) && n <= p.slotCount)
                .concat(DURATIONS.includes(length * p.slotMinutes) ? [] : [length])
                .sort((a, b) => a - b)
                .map((n) => (
                  <option key={n} value={n}>
                    {durationText(n * p.slotMinutes)}
                  </option>
                ))}
            </select>
          </label>
          )}
          {windows.length === 0 ? (
            <p className="mt-2 text-meta text-ink-secondary">{t("planning.best.none")}</p>
          ) : (
            <ol className="mt-2 flex flex-col gap-2">
              {windows.map((w) => {
                const on = chosen !== null && chosen.day === w.day && chosen.from === w.from && chosen.to === w.to;
                return (
                  <li key={`${w.day}-${w.from}`}>
                    <button
                      type="button"
                      aria-pressed={on}
                      onClick={() => setChosen(on ? null : w)}
                      className={`flex w-full flex-col rounded-md border px-3 py-2 text-left ${on ? "border-2 border-accent" : "border-border"}`}
                    >
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="text-label">{rangeLabel(p, w, lang, headers)}</span>
                        <span className="text-meta tabular-nums text-available">{t("planning.best.count", { n: w.entries.length, total })}</span>
                      </span>
                      <span className="mt-1 text-meta text-ink-secondary break-words">
                        {w.entries.map((e) => displayName(e, reference)).join(", ")}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          )}
        </>
      )}
    </section>
  );
}

function NameList({ entries, reference, muted = false }: { entries: PlanningEntry[]; reference: ReferenceSet | null; muted?: boolean }) {
  if (entries.length === 0) return null;
  return (
    <ul className={`mt-1 flex flex-wrap gap-x-3 gap-y-1 text-meta ${muted ? "text-ink-secondary" : "text-ink-primary"}`}>
      {entries.map((e) => (
        <li key={e.id} className="flex items-center gap-1">
          {e.class && !muted && <ClassIcon classId={e.class} reference={reference} />}
          {displayName(e, reference)}
        </li>
      ))}
    </ul>
  );
}

interface EntriesProps {
  planning: Planning;
  reference: ReferenceSet | null;
  mineId?: string;
  organizer: string | null;
  onChanged: (p: Planning) => void;
}

function Entries({ planning: p, reference, mineId, organizer, onChanged }: EntriesProps) {
  const lang = useLang();
  const ids = useId();
  const headers = dayHeaders(p, lang);
  const [removing, setRemoving] = useState<PlanningEntry | null>(null);
  const [error, setError] = useState<string | null>(null);
  const trigger = useRef<HTMLElement | null>(null);
  if (p.entries.length === 0) return null;

  async function remove() {
    if (!removing || !organizer) return;
    try {
      onChanged(await removeEntryAsOrganizer(organizer, removing.id));
      setRemoving(null);
    } catch (err) {
      setError(errorText(err instanceof ApiError ? err.code : undefined));
    }
  }

  return (
    <section className="mt-8" aria-labelledby={`${ids}-h`}>
      <h2 id={`${ids}-h`} className="text-label">
        {t("planning.entries")}
      </h2>
      <ul className="mt-2 flex flex-col">
        {p.entries.map((e) => {
          const ranges = entryRanges(p, e.cells);
          return (
            <li key={e.id} className="flex items-start gap-2 border-b border-border py-2">
              {e.class ? <ClassIcon classId={e.class} reference={reference} /> : <span className="size-7 shrink-0" />}
              <div className="min-w-0 flex-1">
                <p className="text-body break-words">
                  {displayName(e, reference)}
                  {e.class && <span className="text-meta text-ink-secondary"> · {className(reference, e.class, lang)}</span>}
                  {e.id === mineId && <span className="text-meta text-accent"> · {t("planning.me")}</span>}
                </p>
                {e.comment && <p className="text-meta text-ink-secondary break-words">« {e.comment} »</p>}
                <p className="mt-1 text-meta text-ink-secondary break-words">
                  {ranges.length === 0 ? t("planning.noCells") : ranges.map((r) => rangeLabel(p, r, lang, headers)).join(" · ")}
                </p>
              </div>
              {organizer && (
                <button
                  type="button"
                  onClick={(ev) => {
                    trigger.current = ev.currentTarget;
                    setError(null);
                    setRemoving(e);
                  }}
                  aria-label={t("planning.removeEntry.label", { name: e.pseudo })}
                  className="min-h-tap shrink-0 rounded-md border border-border px-3 text-label text-ink-secondary"
                >
                  {t("planning.removeEntry")}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {removing && (
        <ConfirmSheet
          message={t("planning.removeEntry.confirm", { name: removing.pseudo })}
          confirmLabel={t("planning.removeEntry")}
          cancelLabel={t("planning.cancel")}
          busyLabel={t("planning.removeEntry")}
          error={error}
          onConfirm={remove}
          onClose={() => setRemoving(null)}
          trigger={trigger}
        />
      )}
    </section>
  );
}

function Export({ planning: p, reference }: { planning: Planning; reference: ReferenceSet | null }) {
  const lang = useLang();
  if (p.entries.length === 0) return null;

  function download() {
    const csv = toCsv(
      p,
      lang,
      {
        pseudo: t("planning.csv.pseudo"),
        server: t("planning.csv.server"),
        class: t("planning.csv.class"),
        comment: t("planning.csv.comment"),
        day: t("planning.csv.day"),
        start: t("planning.csv.start"),
        end: t("planning.csv.end"),
      },
      { server: (id) => serverTag(reference, id), class: (id) => className(reference, id, lang) },
    );
    // BOM : Excel lit alors l'UTF-8 sans casser les accents.
    const blob = new Blob(["﻿", csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    const slug = (p.title || "planning").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 40) || "planning";
    a.download = `${slug}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <section className="mt-8">
      <h2 className="text-label">{t("planning.export")}</h2>
      <p className="mt-1 text-meta text-ink-secondary">{t("planning.exportHint")}</p>
      <button
        type="button"
        onClick={download}
        className="mt-2 min-h-tap w-full rounded-md border border-border px-4 text-label text-ink-primary"
      >
        {t("planning.exportCsv")}
      </button>
    </section>
  );
}

interface ToolsProps {
  planning: Planning;
  reference: ReferenceSet | null;
  secret: string;
  onChanged: (p: Planning) => void;
  onDeleted: () => void;
}

function OrganizerTools({ planning: p, reference, secret, onChanged, onDeleted }: ToolsProps) {
  const lang = useLang();
  const ids = useId();
  const [title, setTitle] = useState(p.title);
  const [instance, setInstance] = useState(p.instance ?? "");
  const [note, setNote] = useState(p.note);
  const [discordUrl, setDiscordUrl] = useState(p.discordUrl ?? "");
  const [sending, setSending] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const errors = useFieldErrors(ids);
  const instances = reference?.instances.filter((i) => i.enabled || i.id === p.instance) ?? [];
  const origin = window.location.origin;

  async function save(e: FormEvent) {
    e.preventDefault();
    if (sending || chars(title) > TITLE_MAX || chars(note) > NOTE_MAX) return;
    setSending(true);
    setSaved(false);
    setError(null);
    errors.setFields({});
    try {
      const next = await updatePlanningDetails(secret, {
        title: title.trim(),
        note,
        ...(instance && { instance }),
        ...(discordUrl.trim() && { discordUrl: discordUrl.trim() }),
      });
      onChanged(next);
      updatePlanningLinks(next.id, (x) => {
        x.title = next.title;
      });
      setSaved(true);
    } catch (err) {
      const api = err instanceof ApiError ? err : new ApiError(0);
      setError(errorText(api.code));
      errors.setFields(api.fields);
    } finally {
      setSending(false);
    }
  }

  async function remove() {
    try {
      await deletePlanning(secret);
      onDeleted();
    } catch (err) {
      setDeleteError(errorText(err instanceof ApiError ? err.code : undefined));
    }
  }

  return (
    <section className="mt-10 border-t border-border pt-6" aria-labelledby={`${ids}-h`}>
      <h2 id={`${ids}-h`} className="text-title">
        {t("planning.organizer")}
      </h2>
      <div className="mt-4">
        <h3 className="text-label">{t("planning.links.public")}</h3>
        <p className="mt-1 text-meta text-ink-secondary">{t("planning.links.publicHint")}</p>
        <div className="mt-2">
          <CopyChip value={`${origin}/pl/${p.id}`} label={t("planning.links.public")} />
        </div>
      </div>
      <div className="mt-4">
        <h3 className="text-label">{t("planning.links.organizer")}</h3>
        <p className="mt-1 text-meta text-ink-secondary">{t("planning.links.organizerHint")}</p>
        <div className="mt-2">
          <CopyChip value={`${origin}/po/${secret}`} label={t("planning.links.organizer")} />
        </div>
      </div>

      <RaidScheduleEditor id={SCHEDULE_EDITOR_ID} planning={p} secret={secret} onChanged={onChanged} />

      <form noValidate onSubmit={save} className="mt-6 flex flex-col gap-4">
        <h3 className="text-label">{t("planning.settings")}</h3>
        <div>
          <label htmlFor={`${ids}-title`} className={labelClass}>
            {t("planning.new.name")}
          </label>
          <input
            id={`${ids}-title`}
            type="text"
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              setSaved(false);
              errors.clearField("title");
            }}
            className={controlClass}
            {...errors.invalid("title")}
          />
          {errors.errorLine("title")}
        </div>
        <div>
          <label htmlFor={`${ids}-instance`} className={labelClass}>
            {t("new.instance")}
          </label>
          <select
            id={`${ids}-instance`}
            value={instance}
            onChange={(e) => {
              setInstance(e.target.value);
              setSaved(false);
            }}
            className={controlClass}
            {...errors.invalid("instance")}
          >
            <option value="">{t("planning.new.noInstance")}</option>
            {instances.map((i) => (
              <option key={i.id} value={i.id}>
                {labelOf(i.label, lang)}
              </option>
            ))}
          </select>
          {errors.errorLine("instance")}
        </div>
        <NoteField
          id={`${ids}-note`}
          value={note}
          onChange={(v) => {
            setNote(v);
            setSaved(false);
          }}
          errors={errors}
        />
        <DiscordField
          id={`${ids}-discord`}
          value={discordUrl}
          onChange={(v) => {
            setDiscordUrl(v);
            setSaved(false);
          }}
          errors={errors}
        />
        <button
          type="submit"
          disabled={sending}
          className="min-h-tap rounded-md bg-accent px-4 text-label text-on-accent disabled:bg-surface-sunken disabled:text-ink-disabled"
        >
          {sending ? t("new.sending") : t("planning.save")}
        </button>
        {saved && (
          <p role="status" className="text-meta text-available">
            {t("planning.saved")}
          </p>
        )}
        {error && (
          <p role="alert" className="text-label text-danger">
            {error}
          </p>
        )}
      </form>

      <button
        ref={deleteButton}
        type="button"
        onClick={() => {
          setDeleteError(null);
          setConfirmDelete(true);
        }}
        className="mt-8 min-h-tap w-full rounded-md border border-danger px-4 text-label text-danger"
      >
        {t("planning.delete")}
      </button>
      {confirmDelete && (
        <ConfirmSheet
          message={t("planning.delete.confirm")}
          confirmLabel={t("planning.delete")}
          cancelLabel={t("planning.cancel")}
          busyLabel={t("planning.delete")}
          error={deleteError}
          onConfirm={remove}
          onClose={() => setConfirmDelete(false)}
          trigger={deleteButton}
        />
      )}
    </section>
  );
}
