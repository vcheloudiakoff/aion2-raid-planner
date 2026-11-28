// Accueil (CAP-10, CAP-6) : état vide sans faux contenu, « Créer un planning » (disponibilités sur une
// semaine) puis « Créer un raid » (2-1), puis « Mes plannings » et « Sur cet appareil », masqués
// quand ce navigateur ne garde rien. La liste publique arrive avec l'epic 5.

import { useRef } from "react";
import { Link } from "react-router";
import { readPlanningLinks } from "../api/plannings";
import type { ReferenceSet } from "../api/types";
import { OnThisDevice } from "../components/OnThisDevice";
import { t, useLang } from "../i18n";

interface Props {
  reference: ReferenceSet | null;
  now?: () => number;
}

export function Home({ reference, now }: Props) {
  useLang();
  const heading = useRef<HTMLHeadingElement>(null);
  return (
    <main className="mx-auto max-w-content px-3 py-6 min-[360px]:px-4">
      <h1 ref={heading} tabIndex={-1} className="text-title outline-none">
        {t("home.title")}
      </h1>
      <p className="mt-4 text-ink-secondary">{t("home.empty")}</p>
      <Link
        to="/plan/new"
        className="mt-6 flex min-h-tap w-full items-center justify-center rounded-md bg-accent px-4 text-label text-on-accent no-underline"
      >
        {t("home.createPlanning")}
      </Link>
      <p className="mt-2 text-meta text-ink-secondary">{t("home.createPlanningHint")}</p>
      <Link
        to="/new"
        className="mt-4 flex min-h-tap w-full items-center justify-center rounded-md border border-border px-4 text-label text-ink-primary no-underline"
      >
        {t("home.create")}
      </Link>
      <MyPlannings />
      <OnThisDevice reference={reference} fallbackFocus={heading} now={now} />
    </main>
  );
}

/** Plannings gardés sur cet appareil, depuis le stockage seul : aucune requête, aucun secret envoyé. */
function MyPlannings() {
  const links = Object.entries(readPlanningLinks());
  if (links.length === 0) return null;
  return (
    <section data-testid="my-plannings" className="mt-8">
      <h2 className="text-label text-ink-secondary">{t("home.device.plannings")}</h2>
      <ul className="mt-2 flex flex-col">
        {links.map(([id, l]) => (
          <li key={id} className="border-b border-border py-1">
            <Link
              to={l.organizer ? `/po/${l.organizer}` : `/pl/${id}`}
              className="flex min-h-tap flex-col justify-center py-1 text-ink-primary no-underline"
            >
              <span className="text-meta text-ink-secondary">
                {t(l.organizer ? "home.device.planningOrganizer" : "home.device.planningEntry")}
              </span>
              <span className="text-body break-words">{l.title || t("planning.untitled")}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
