//! Commandes et lecture des plannings de disponibilités. Même discipline que les événements : jeton
//! de formulaire et disjoncteur sur les routes publiques d'écriture, règles pures dans
//! `domain::planning`, une transaction par commande sur `db.write` (AD-16). Les secrets ne sont
//! jamais journalisés ; un planning l'est par son id public (AD-15).

use domain::Timestamp;
use domain::planning::{
    ENTRIES_MAX, GridShape, NewDetails, NewEntry, NewGrid, NewPlanning, PlanningError, remap_cells,
    validate_details, validate_entry, validate_grid, validate_new_planning,
};
use sqlx::Connection;

use crate::app::AppState;
use crate::http::errors::{Code, Problem};
use crate::http::form_token::{FormClass, FormEnvelope};
use crate::http::limits::Trip;
use crate::infra::ids::{PublicId, Secret};
use crate::infra::links;
use crate::infra::plannings::{self, EntryRow, PlanningRow};

/// Planning et toutes ses inscriptions : ce que voit quiconque a le lien.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlanningView {
    pub planning: PlanningRow,
    pub entries: Vec<EntryRow>,
}

/// Création : l'id public et le secret organisateur en clair, rendus une seule fois.
#[derive(Debug)]
pub struct CreatedPlanning {
    pub planning_id: PublicId,
    pub organizer: Secret,
}

/// Inscription créée : son id, son secret en clair (rendu une seule fois) et le planning à jour.
#[derive(Debug)]
pub struct CreatedEntry {
    pub entry_id: PublicId,
    pub secret: Secret,
    pub view: PlanningView,
}

fn db_error<'a>(
    command: &'static str,
    planning: &'a str,
) -> impl FnOnce(sqlx::Error) -> Problem + 'a {
    move |e| {
        tracing::error!(error = %e, planning, command, "planning command failed");
        Code::ServerInternal.into()
    }
}

/// Planning et inscriptions ; `planning.not_found` s'il n'existe pas.
pub async fn planning_view(state: &AppState, planning_id: &str) -> Result<PlanningView, Problem> {
    let read = async {
        let Some(planning) = plannings::find(&state.db.read, planning_id).await? else {
            return Ok(None);
        };
        let entries = plannings::entries(&state.db.read, planning_id).await?;
        Ok(Some(PlanningView { planning, entries }))
    };
    match read.await {
        Ok(Some(view)) => Ok(view),
        Ok(None) => Err(Code::PlanningNotFound.into()),
        Err(e) => Err(db_error("planning_view", planning_id)(e)),
    }
}

pub async fn create_planning(
    state: &AppState,
    body: FormEnvelope<NewPlanning>,
) -> Result<CreatedPlanning, Problem> {
    let now = state.clock.now();
    body.check(&state.form_tokens, FormClass::Create, now)?;
    let Some(reference) = state.reference.get() else {
        return Err(Code::ReferenceUnavailable.into());
    };
    let planning = validate_new_planning(&reference, body.data).map_err(Problem::fields)?;
    let created = CreatedPlanning {
        planning_id: state.ids.public_id(),
        organizer: state.ids.secret(),
    };
    let id = created.planning_id.as_str();
    let write = async {
        let mut conn = state.db.write.acquire().await?;
        let mut tx = conn.begin().await?;
        if let Err(p) = state.limits.breaker.check(Trip::Events) {
            return Ok(Err(p));
        }
        let hash = links::hash(created.organizer.expose());
        plannings::insert_planning(&mut tx, id, &hash, &planning, now).await?;
        tx.commit().await?;
        state.limits.breaker.record(Trip::Events);
        Ok::<Result<(), Problem>, sqlx::Error>(Ok(()))
    };
    write.await.map_err(db_error("create_planning", id))??;
    tracing::info!(planning = id, "planning created");
    Ok(created)
}

pub async fn add_entry(
    state: &AppState,
    planning_id: &str,
    body: FormEnvelope<NewEntry>,
) -> Result<CreatedEntry, Problem> {
    let now = state.clock.now();
    body.check(&state.form_tokens, FormClass::Candidature, now)?;
    let Some(reference) = state.reference.get() else {
        return Err(Code::ReferenceUnavailable.into());
    };
    let entry_id = state.ids.public_id();
    let secret = state.ids.secret();
    let write = async {
        let mut conn = state.db.write.acquire().await?;
        let mut tx = conn.begin().await?;
        let Some(planning) = plannings::find(&mut *tx, planning_id).await? else {
            return Ok(Err(Code::PlanningNotFound.into()));
        };
        let entry = match validate_entry(
            &reference,
            planning.day_count,
            planning.slot_count,
            planning.open_cells.as_deref(),
            body.data,
        ) {
            Ok(e) => e,
            Err(errors) => return Ok(Err(Problem::fields(errors))),
        };
        if plannings::count_entries(&mut tx, planning_id).await? >= ENTRIES_MAX as i64 {
            return Ok(Err(Code::PlanningEntryLimitReached.into()));
        }
        if let Err(p) = state.limits.breaker.check(Trip::Candidatures) {
            return Ok(Err(p));
        }
        let hash = links::hash(secret.expose());
        plannings::insert_entry(&mut tx, entry_id.as_str(), planning_id, &hash, &entry, now)
            .await?;
        tx.commit().await?;
        state.limits.breaker.record(Trip::Candidatures);
        Ok::<Result<(), Problem>, sqlx::Error>(Ok(()))
    };
    write.await.map_err(db_error("add_entry", planning_id))??;
    tracing::info!(planning = planning_id, "planning entry added");
    let view = planning_view(state, planning_id).await?;
    Ok(CreatedEntry {
        entry_id,
        secret,
        view,
    })
}

/// Le porteur du lien personnel remplace son inscription.
pub async fn update_entry(
    state: &AppState,
    planning_id: &str,
    entry_id: &str,
    input: NewEntry,
) -> Result<PlanningView, Problem> {
    let now = state.clock.now();
    let Some(reference) = state.reference.get() else {
        return Err(Code::ReferenceUnavailable.into());
    };
    let write = async {
        let mut conn = state.db.write.acquire().await?;
        let mut tx = conn.begin().await?;
        let Some(planning) = plannings::find(&mut *tx, planning_id).await? else {
            return Ok(Err(Code::PlanningNotFound.into()));
        };
        let entry = match validate_entry(
            &reference,
            planning.day_count,
            planning.slot_count,
            planning.open_cells.as_deref(),
            input,
        ) {
            Ok(e) => e,
            Err(errors) => return Ok(Err(Problem::fields(errors))),
        };
        if !plannings::update_entry(&mut tx, entry_id, &entry, now).await? {
            return Ok(Err(Code::PlanningEntryNotFound.into()));
        }
        tx.commit().await?;
        Ok::<Result<(), Problem>, sqlx::Error>(Ok(()))
    };
    write
        .await
        .map_err(db_error("update_entry", planning_id))??;
    planning_view(state, planning_id).await
}

/// Retire une inscription : par son porteur, ou par l'organisateur du planning.
pub async fn remove_entry(
    state: &AppState,
    planning_id: &str,
    entry_id: &str,
) -> Result<PlanningView, Problem> {
    let write = async {
        let mut conn = state.db.write.acquire().await?;
        let mut tx = conn.begin().await?;
        if !plannings::delete_entry(&mut tx, planning_id, entry_id).await? {
            return Ok(Err(Code::PlanningEntryNotFound.into()));
        }
        tx.commit().await?;
        Ok::<Result<(), Problem>, sqlx::Error>(Ok(()))
    };
    write
        .await
        .map_err(db_error("remove_entry", planning_id))??;
    planning_view(state, planning_id).await
}

/// L'organisateur change titre, instance, note et lien Discord ; la grille ne bouge pas.
pub async fn update_details(
    state: &AppState,
    planning_id: &str,
    input: NewDetails,
) -> Result<PlanningView, Problem> {
    let now: Timestamp = state.clock.now();
    let Some(reference) = state.reference.get() else {
        return Err(Code::ReferenceUnavailable.into());
    };
    let mut errors: Vec<(String, PlanningError)> = Vec::new();
    let details = validate_details(&reference, input, &mut errors);
    if !errors.is_empty() {
        return Err(Problem::fields(errors));
    }
    let write = async {
        let mut conn = state.db.write.acquire().await?;
        let mut tx = conn.begin().await?;
        if !plannings::update_details(&mut tx, planning_id, &details, now).await? {
            return Ok(Err(Code::PlanningNotFound.into()));
        }
        tx.commit().await?;
        Ok::<Result<(), Problem>, sqlx::Error>(Ok(()))
    };
    write
        .await
        .map_err(db_error("update_details", planning_id))??;
    planning_view(state, planning_id).await
}

/// L'organisateur change dates, durée et heures de début ; tout planning devient alors un planning
/// de raid (fenêtre de début). Le type (daté ou semaine type) ne change pas. Les dispos déjà données sont recalées sur la nouvelle grille par l'heure qu'elles couvrent ;
/// celles qui tombent hors de la nouvelle grille sont perdues.
pub async fn update_grid(
    state: &AppState,
    planning_id: &str,
    input: NewGrid,
) -> Result<PlanningView, Problem> {
    let now: Timestamp = state.clock.now();
    let write = async {
        let mut conn = state.db.write.acquire().await?;
        let mut tx = conn.begin().await?;
        let Some(old) = plannings::find(&mut *tx, planning_id).await? else {
            return Ok(Err(Code::PlanningNotFound.into()));
        };
        let grid = match validate_grid(NewGrid {
            recurring: old.recurring,
            ..input
        }) {
            Ok(g) => g,
            Err(errors) => return Ok(Err(Problem::fields(errors))),
        };
        let shape = GridShape {
            grid_start: old.grid_start,
            day_count: old.day_count,
            slot_count: old.slot_count,
            slot_minutes: old.slot_minutes,
            span_minutes: match (old.session_minutes, &old.start_cells) {
                (Some(m), None) => m,
                _ => old.slot_minutes,
            },
        };
        for entry in plannings::entries(&mut *tx, planning_id).await? {
            let cells = remap_cells(shape, &grid, &entry.cells);
            plannings::set_entry_cells(&mut tx, &entry.id, &cells).await?;
        }
        plannings::update_grid(&mut tx, planning_id, &grid, now).await?;
        tx.commit().await?;
        Ok::<Result<(), Problem>, sqlx::Error>(Ok(()))
    };
    write
        .await
        .map_err(db_error("update_grid", planning_id))??;
    tracing::info!(planning = planning_id, "planning grid changed");
    planning_view(state, planning_id).await
}

/// L'organisateur supprime le planning et toutes ses inscriptions ; les liens cessent de marcher.
pub async fn delete_planning(state: &AppState, planning_id: &str) -> Result<(), Problem> {
    let write = async {
        let mut conn = state.db.write.acquire().await?;
        let mut tx = conn.begin().await?;
        if !plannings::delete_planning(&mut tx, planning_id).await? {
            return Ok(Err(Code::PlanningNotFound.into()));
        }
        tx.commit().await?;
        Ok::<Result<(), Problem>, sqlx::Error>(Ok(()))
    };
    write
        .await
        .map_err(db_error("delete_planning", planning_id))??;
    tracing::info!(planning = planning_id, "planning deleted");
    Ok(())
}
