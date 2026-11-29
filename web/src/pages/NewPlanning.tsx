// Écran `/plan/new` : créer un planning de raid. Un seul écran : titre, semaine datée (du … au …) ou
// semaine type récurrente, instance facultative, durée du raid (celle de l'instance par défaut),
// fenêtre de début de chaque jour (« le raid commence entre 16:00 et 21:00 », au quart d'heure,
// recopiable sur tous les jours ; aucune = pas de raid ce jour-là), puis options facultatives (note,
// Discord). Les joueurs cocheront ensuite leurs dispos, de la première heure de début à la dernière
// plus la durée du raid. Ensuite l'étape « Liens créés » : lien privé de l'organisateur et lien à
// partager. Les liens sont gardés sur cet appareil (`plannings.v1`). Heures saisies en heure locale,
// envoyées en UTC (AD-11).

import { useId, useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { ApiError } from "../api/client";
import { createPlanning, updatePlanningLinks, type CreatedPlanning } from "../api/plannings";
import { labelOf } from "../api/reference";
import type { ReferenceSet } from "../api/types";
import { CopyChip } from "../components/CopyChip";
import { DiscordField, NoteField, controlClass, labelClass } from "../components/EventFields";
import { t, useLang, type MessageKey } from "../i18n";
import { NOTE_MAX, chars, errorText, useFieldErrors } from "../lib/form";
import { RaidScheduleFields, newSchedule, scheduleState } from "../components/RaidSchedule";
import { DAY_COUNT_MAX } from "../lib/planningGrid";

export const TITLE_MAX = 60;

interface Props {
  reference: ReferenceSet | null;
  now?: () => Date;
}

export function NewPlanning({ reference, now = () => new Date() }: Props) {
  const [created, setCreated] = useState<{ planning: CreatedPlanning; stored: boolean } | null>(null);
  if (created) return <PlanningLinks created={created.planning} stored={created.stored} />;
  return (
    <Form
      reference={reference}
      now={now}
      onCreated={(planning, title) => {
        const stored = updatePlanningLinks(planning.planningId, (e) => {
          e.title = title;
          e.organizer = planning.organizerSecret;
        });
        setCreated({ planning, stored });
        window.scrollTo?.(0, 0);
      }}
    />
  );
}

interface FormProps {
  reference: ReferenceSet | null;
  now: () => Date;
  onCreated: (planning: CreatedPlanning, title: string) => void;
}

function Form({ reference, now, onCreated }: FormProps) {
  const lang = useLang();
  const ids = useId();
  const [today] = useState(() => now());
  const [title, setTitle] = useState("");
  const [schedule, setSchedule] = useState(() => newSchedule(today));
  const [instance, setInstance] = useState("");
  const [note, setNote] = useState("");
  const [discordUrl, setDiscordUrl] = useState("");
  const [website, setWebsite] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const errors = useFieldErrors(ids);
  const { setFields, errorLine, invalid, clearField } = errors;
  const instances = reference?.instances.filter((i) => i.enabled) ?? [];

  const plan = scheduleState(schedule, today, instances.find((i) => i.id === instance)?.durationMin);
  const grid = plan.grid;
  // La raison de la grille passe d'abord.
  const reason: MessageKey | null =
    plan.reason ?? (chars(title) > TITLE_MAX ? "planning.new.reason.title" : chars(note) > NOTE_MAX ? "new.reason.note" : null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (reason || sending || typeof grid === "string") return;
    setSending(true);
    setError(null);
    setFields({});
    try {
      const planning = await createPlanning(
        {
          title: title.trim(),
          note,
          recurring: schedule.recurring,
          ...grid,
          ...(instance && { instance }),
          ...(discordUrl.trim() && { discordUrl: discordUrl.trim() }),
        },
        website,
      );
      onCreated(planning, title.trim());
    } catch (err) {
      const api = err instanceof ApiError ? err : new ApiError(0);
      setError(api.code === "limit.paused" ? t("new.paused") : errorText(api.code));
      setFields(api.fields);
      setSending(false);
    }
  }

  return (
    <main className="mx-auto max-w-content px-3 py-6 min-[360px]:px-4">
      <h1 className="text-title">{t("planning.new.title")}</h1>
      <p className="mt-2 text-meta text-ink-secondary">{t("planning.new.intro")}</p>
      <form noValidate onSubmit={submit} className="mt-4 flex flex-col gap-5">
        <div>
          <label htmlFor={`${ids}-title`} className={labelClass}>
            {t("planning.new.name")}
          </label>
          <input
            id={`${ids}-title`}
            type="text"
            value={title}
            maxLength={TITLE_MAX * 2}
            placeholder={t("planning.new.namePlaceholder")}
            onChange={(e) => {
              setTitle(e.target.value);
              clearField("title");
            }}
            className={controlClass}
            {...invalid("title")}
          />
          {errorLine("title")}
        </div>

        <div>
          <label htmlFor={`${ids}-instance`} className={labelClass}>
            {t("planning.new.instance")}
          </label>
          <select
            id={`${ids}-instance`}
            value={instance}
            onChange={(e) => {
              setInstance(e.target.value);
              clearField("instance");
            }}
            className={controlClass}
            {...invalid("instance")}
          >
            <option value="">{t("planning.new.noInstance")}</option>
            {instances.map((i) => (
              <option key={i.id} value={i.id}>
                {labelOf(i.label, lang)}
              </option>
            ))}
          </select>
          {errorLine("instance")}
        </div>

        <RaidScheduleFields ids={ids} schedule={schedule} onChange={setSchedule} state={plan} errorLine={errorLine} />


        <details className="rounded-md border border-border px-3">
          <summary className="flex min-h-tap cursor-pointer items-center text-label">{t("planning.new.options")}</summary>
          <div className="flex flex-col gap-4 pb-4">
            <NoteField id={`${ids}-note`} value={note} onChange={setNote} errors={errors} />
            <DiscordField id={`${ids}-discord`} value={discordUrl} onChange={setDiscordUrl} errors={errors} />
          </div>
        </details>

        {/* Honeypot : invisible et hors du parcours clavier, laissé vide par un humain. */}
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

        <div>
          <button
            type="submit"
            disabled={!!reason || sending}
            aria-describedby={reason ? `${ids}-reason` : undefined}
            className="min-h-tap w-full rounded-md bg-accent px-4 text-label text-on-accent disabled:bg-surface-sunken disabled:text-ink-disabled"
          >
            {sending ? t("new.sending") : t("planning.new.create")}
          </button>
          {reason && (
            <p id={`${ids}-reason`} className="mt-2 text-meta text-ink-secondary">
              {t(reason, { max: reason === "new.reason.note" ? NOTE_MAX : reason === "planning.new.reason.title" ? TITLE_MAX : DAY_COUNT_MAX })}
            </p>
          )}
          {errorLine("gridStart")}
          {errorLine("dayCount")}
          {errorLine("slotCount")}
          {errorLine("openCells")}
          {error && (
            <p role="alert" className="mt-2 text-label text-danger">
              {error}
            </p>
          )}
        </div>
      </form>
    </main>
  );
}

function PlanningLinks({ created, stored, origin = window.location.origin }: { created: CreatedPlanning; stored: boolean; origin?: string }) {
  useLang();
  const navigate = useNavigate();
  return (
    <main className="mx-auto max-w-content px-3 py-6 min-[360px]:px-4">
      <h1 className="text-title">{t("links.title")}</h1>
      {!stored && (
        <p role="alert" className="mt-4 rounded-md border border-danger px-3 py-2 text-label text-danger">
          {t("links.noStorage")}
        </p>
      )}
      <section className="mt-5">
        <h2 className="text-label">{t("planning.links.organizer")}</h2>
        <p className="mt-1 text-meta text-ink-secondary">{t("planning.links.organizerHint")}</p>
        <div className="mt-2">
          <CopyChip value={origin + created.links.organizer} label={t("planning.links.organizer")} />
        </div>
      </section>
      <section className="mt-5">
        <h2 className="text-label">{t("planning.links.public")}</h2>
        <p className="mt-1 text-meta text-ink-secondary">{t("planning.links.publicHint")}</p>
        <div className="mt-2">
          <CopyChip value={origin + created.links.public} label={t("planning.links.public")} />
        </div>
      </section>
      <button
        type="button"
        onClick={() => navigate(created.links.organizer)}
        className="mt-6 min-h-tap w-full rounded-md bg-accent px-4 text-label text-on-accent"
      >
        {t("planning.links.open")}
      </button>
    </main>
  );
}
