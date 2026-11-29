// Écran `/plan/new` : créer un planning de disponibilités. Un seul écran : titre, semaine datée (du
// … au …) ou semaine type récurrente, créneaux de chaque jour (plusieurs par jour, à la demi-heure,
// recopiables sur tous les jours ; aucun = jour fermé), puis options facultatives
// (instance, note, Discord). Ensuite l'étape « Liens créés » : lien privé de l'organisateur et lien à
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
import { DAY_COUNT_MAX, SLOT_MINUTES, daysOf, gridOf, localDateInput, slotEnd, type Slot } from "../lib/planningGrid";
import { timeZoneLabel } from "../lib/time";

export const TITLE_MAX = 60;
const TIMES = Array.from({ length: 1440 / SLOT_MINUTES }, (_, i) => i * SLOT_MINUTES);
const timeText = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const DEFAULT_SLOTS: readonly Slot[] = [{ from: 18 * 60, to: 2 * 60 }];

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
  const [recurring, setRecurring] = useState(false);
  const [fromDate, setFromDate] = useState(() => localDateInput(today));
  const [toDate, setToDate] = useState(() => {
    const d = new Date(today);
    d.setDate(d.getDate() + 7);
    return localDateInput(d);
  });
  // Créneaux par jour, rangés par date (planning daté) ou par jour de semaine : changer les dates
  // garde ce qui a été saisi pour les jours restants. Un jour jamais touché a les créneaux par défaut.
  const [slotsByDay, setSlotsByDay] = useState<Record<string, readonly Slot[]>>({});
  const [instance, setInstance] = useState("");
  const [note, setNote] = useState("");
  const [discordUrl, setDiscordUrl] = useState("");
  const [website, setWebsite] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const errors = useFieldErrors(ids);
  const { setFields, errorLine, invalid, clearField } = errors;
  const instances = reference?.instances.filter((i) => i.enabled) ?? [];

  const choice = { recurring, fromDate, toDate };
  const daysOrReason = daysOf(choice, today);
  const days = typeof daysOrReason === "string" ? [] : daysOrReason;
  const keys = days.map((d, i) => (recurring ? `w${i}` : localDateInput(d)));
  const slots = keys.map((k) => slotsByDay[k] ?? DEFAULT_SLOTS);
  const setSlots = (key: string, next: readonly Slot[]) => setSlotsByDay((all) => ({ ...all, [key]: next }));
  const copyToAll = (from: readonly Slot[]) => setSlotsByDay((all) => ({ ...all, ...Object.fromEntries(keys.map((k) => [k, from])) }));
  const dayLabel = new Intl.DateTimeFormat(lang, recurring ? { weekday: "long" } : { weekday: "long", day: "numeric", month: "long" });

  const grid = gridOf(choice, slots, today);
  let reason: MessageKey | null = null;
  if (grid === "dates") reason = "planning.new.reason.dates";
  else if (grid === "range") reason = "planning.new.reason.range";
  else if (grid === "empty") reason = "planning.new.reason.empty";
  else if (grid === "span") reason = "planning.new.reason.span";
  else if (chars(title) > TITLE_MAX) reason = "planning.new.reason.title";
  else if (chars(note) > NOTE_MAX) reason = "new.reason.note";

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
          recurring,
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

  const radio =
    "flex min-h-tap items-center justify-center rounded-md border border-border px-2 text-center text-label text-ink-primary has-checked:border-2 has-checked:border-accent has-focus-visible:outline-2 has-focus-visible:outline-accent";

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

        <fieldset>
          <legend className={labelClass}>{t("planning.new.kind")}</legend>
          <div className="mt-1 grid grid-cols-2 gap-2">
            <label className={radio}>
              <input
                type="radio"
                name={`${ids}-kind`}
                checked={!recurring}
                onChange={() => setRecurring(false)}
                className="sr-only"
              />
              {t("planning.new.kind.dated")}
            </label>
            <label className={radio}>
              <input
                type="radio"
                name={`${ids}-kind`}
                checked={recurring}
                onChange={() => setRecurring(true)}
                className="sr-only"
              />
              {t("planning.new.kind.recurring")}
            </label>
          </div>
          <p className="mt-2 text-meta text-ink-secondary">
            {recurring ? t("planning.new.kind.recurringHint") : t("planning.new.kind.datedHint", { max: DAY_COUNT_MAX })}
          </p>
        </fieldset>

        {!recurring && (
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor={`${ids}-from`} className={labelClass}>
                {t("planning.new.fromDate")}
              </label>
              <input
                id={`${ids}-from`}
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                className={controlClass}
              />
            </div>
            <div>
              <label htmlFor={`${ids}-to`} className={labelClass}>
                {t("planning.new.toDate")}
              </label>
              <input
                id={`${ids}-to`}
                type="date"
                value={toDate}
                min={fromDate}
                onChange={(e) => setToDate(e.target.value)}
                className={controlClass}
              />
            </div>
          </div>
        )}

        <fieldset>
          <legend className={labelClass}>{t("planning.new.hours")}</legend>
          <p className="text-meta text-ink-secondary">{t("new.timezone", { zone: timeZoneLabel(lang) })}</p>
          <p className="mt-1 text-meta text-ink-secondary">{t("planning.new.hoursHint")}</p>
          <ul className="mt-2 flex flex-col gap-2">
            {days.map((date, d) => {
              const key = keys[d];
              const daySlots = slots[d];
              const day = dayLabel.format(date);
              const change = (n: number, patch: Partial<Slot>) =>
                setSlots(
                  key,
                  daySlots.map((s, k) => (k === n ? { ...s, ...patch } : s)),
                );
              return (
                <li key={key} data-testid="planning-day" className="rounded-md border border-border p-2">
                  <div className="flex min-h-tap items-center justify-between gap-2">
                    <span className="text-label first-letter:uppercase">{day}</span>
                    {daySlots.length === 0 && <span className="text-meta text-ink-secondary">{t("planning.new.dayClosed")}</span>}
                  </div>
                  {daySlots.map((s, n) => {
                    const label = { n: n + 1, day };
                    return (
                      <div key={n} className="mt-2 flex items-center gap-2">
                        <select
                          aria-label={t("planning.new.slotFrom", label)}
                          value={s.from}
                          onChange={(e) => change(n, { from: Number(e.target.value) })}
                          className={`${controlClass.replace("mt-1 ", "")} flex-1`}
                        >
                          {TIMES.map((m) => (
                            <option key={m} value={m}>
                              {timeText(m)}
                            </option>
                          ))}
                        </select>
                        <span aria-hidden="true">→</span>
                        <select
                          aria-label={t("planning.new.slotTo", label)}
                          value={s.to}
                          onChange={(e) => change(n, { to: Number(e.target.value) })}
                          className={`${controlClass.replace("mt-1 ", "")} flex-1`}
                        >
                          {TIMES.map((m) => (
                            <option key={m} value={m}>
                              {timeText(m)}
                              {m <= s.from ? ` (${t("planning.new.nextDay")})` : ""}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          aria-label={t("planning.new.slotRemove", label)}
                          onClick={() => setSlots(key, daySlots.filter((_, k) => k !== n))}
                          className="min-h-tap min-w-tap shrink-0 rounded-md border border-border text-label text-ink-secondary"
                        >
                          ✕
                        </button>
                      </div>
                    );
                  })}
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const last = daySlots[daySlots.length - 1];
                        const from = last ? slotEnd(last) % 1440 : DEFAULT_SLOTS[0].from;
                        setSlots(key, [...daySlots, last ? { from, to: (from + 60) % 1440 } : DEFAULT_SLOTS[0]]);
                      }}
                      className="min-h-tap rounded-md border border-border px-2 text-label text-ink-primary"
                    >
                      {t("planning.new.slotAdd")}
                    </button>
                    {days.length > 1 && (
                      <button
                        type="button"
                        onClick={() => copyToAll(daySlots)}
                        className="min-h-tap rounded-md border border-border px-2 text-label text-ink-primary"
                      >
                        {t("planning.new.copyAll")}
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </fieldset>

        <details className="rounded-md border border-border px-3">
          <summary className="flex min-h-tap cursor-pointer items-center text-label">{t("planning.new.options")}</summary>
          <div className="flex flex-col gap-4 pb-4">
            <div>
              <label htmlFor={`${ids}-instance`} className={labelClass}>
                {t("new.instance")}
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
