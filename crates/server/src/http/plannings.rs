//! Plannings de disponibilités : routes, DTO et liens secrets propres au planning.
//!
//! - `POST /api/plannings` : classe `create`, jeton `create` → 201 `CreatedPlanning` ;
//! - `GET /api/plannings/{planning_id}` : classe `read` → `PlanningDto` ;
//! - `POST /api/plannings/{planning_id}/entries` : classe `candidature`, jeton `candidature` → 201
//!   `CreatedEntryDto` (secret personnel rendu une seule fois) ;
//! - `GET /api/planning-entry`, `POST /api/planning-entry`, `POST /api/planning-entry/removal` :
//!   sous le lien personnel ([`EntryLink`]) ;
//! - `GET /api/planning-organizer`, `POST /api/planning-organizer/settings`,
//!   `.../grid`, `.../entry-removal`, `.../deletion` : sous le lien organisateur
//!   ([`PlanningOrganizerLink`]).
//!
//! Le secret ne passe que dans `X-Link-Secret` (AD-3) : en-tête absent = 401 `auth.missing`, mal
//! formé ou inconnu = 404 `auth.not_found`. Ni la valeur ni son hash ne sont journalisés.
//!
//! Quiconque a le lien d'un planning voit les inscriptions (pseudo, serveur, classe, commentaire,
//! cases) : trouver un compromis à plusieurs est le but de la page.

use axum::Json;
use axum::extract::{FromRequestParts, Path, State};
use axum::http::StatusCode;
use axum::http::request::Parts;
use axum::response::{IntoResponse, Response};
use domain::Timestamp;
use domain::planning::{NewDetails, NewEntry, NewGrid, NewPlanning};
use serde::{Deserialize, Serialize};

use crate::app::AppState;
use crate::app::plannings::{self as app, PlanningView};
use crate::http::errors::{Code, Problem};
use crate::http::form_token::{FormEnvelope, FormJson};
use crate::http::links::{X_LINK_SECRET, well_formed};
use crate::infra::links;
use crate::infra::plannings as infra;

// ---------------------------------------------------------------------------------------------
// DTO

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanningDetailsInput {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub instance: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub discord_url: Option<String>,
}

impl From<PlanningDetailsInput> for NewDetails {
    fn from(d: PlanningDetailsInput) -> Self {
        Self {
            title: d.title.unwrap_or_default(),
            instance: d.instance,
            note: d.note.unwrap_or_default(),
            discord_url: d.discord_url,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatePlanning {
    #[serde(flatten)]
    pub details: PlanningDetailsInput,
    pub recurring: bool,
    pub grid_start: Timestamp,
    pub day_count: i64,
    pub slot_count: i64,
    #[serde(default)]
    pub open_cells: Option<Vec<i64>>,
    #[serde(default)]
    pub session_minutes: Option<i64>,
    #[serde(default)]
    pub start_cells: Option<Vec<i64>>,
}

impl From<CreatePlanning> for NewPlanning {
    fn from(c: CreatePlanning) -> Self {
        Self {
            details: c.details.into(),
            recurring: c.recurring,
            grid_start: c.grid_start,
            day_count: c.day_count,
            slot_count: c.slot_count,
            open_cells: c.open_cells,
            session_minutes: c.session_minutes,
            start_cells: c.start_cells,
        }
    }
}

/// Nouvelle grille d'un planning existant ; le type (daté ou semaine type) ne change pas.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GridInput {
    pub grid_start: Timestamp,
    pub day_count: i64,
    pub slot_count: i64,
    #[serde(default)]
    pub open_cells: Option<Vec<i64>>,
    #[serde(default)]
    pub session_minutes: Option<i64>,
    #[serde(default)]
    pub start_cells: Option<Vec<i64>>,
}

impl From<GridInput> for NewGrid {
    fn from(g: GridInput) -> Self {
        Self {
            // Remplacé par celui du planning en base.
            recurring: false,
            grid_start: g.grid_start,
            day_count: g.day_count,
            slot_count: g.slot_count,
            open_cells: g.open_cells,
            session_minutes: g.session_minutes,
            start_cells: g.start_cells,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntryInput {
    pub pseudo: String,
    #[serde(default)]
    pub server: Option<String>,
    #[serde(default)]
    pub class: Option<String>,
    #[serde(default)]
    pub comment: Option<String>,
    pub cells: Vec<i64>,
}

impl From<EntryInput> for NewEntry {
    fn from(e: EntryInput) -> Self {
        Self {
            pseudo: e.pseudo,
            server: e.server,
            class: e.class,
            comment: e.comment.unwrap_or_default(),
            cells: e.cells,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntryRemoval {
    pub entry_id: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Empty {}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EntryDto {
    pub id: String,
    pub pseudo: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub server: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub class: Option<String>,
    pub comment: String,
    pub cells: Vec<u16>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanningDto {
    pub id: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub instance: Option<String>,
    pub note: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub discord_url: Option<String>,
    pub recurring: bool,
    pub grid_start: Timestamp,
    pub day_count: u32,
    pub slot_count: u32,
    pub slot_minutes: u32,
    /// Cases ouvertes ; absent = toutes.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub open_cells: Option<Vec<u16>>,
    /// Planning à séances : durée d'une séance, les cases ouvertes en sont les débuts.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_minutes: Option<u32>,
    /// Planning de raid : heures où le raid peut commencer.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start_cells: Option<Vec<u16>>,
    pub entries: Vec<EntryDto>,
}

impl From<PlanningView> for PlanningDto {
    fn from(v: PlanningView) -> Self {
        let p = v.planning;
        Self {
            id: p.id,
            title: p.title,
            instance: p.instance,
            note: p.note,
            discord_url: p.discord_url,
            recurring: p.recurring,
            grid_start: p.grid_start,
            day_count: p.day_count,
            slot_count: p.slot_count,
            slot_minutes: p.slot_minutes,
            open_cells: p.open_cells,
            session_minutes: p.session_minutes,
            start_cells: p.start_cells,
            entries: v
                .entries
                .into_iter()
                .map(|e| EntryDto {
                    id: e.id,
                    pseudo: e.pseudo,
                    server: e.server,
                    class: e.class,
                    comment: e.comment,
                    cells: e.cells,
                })
                .collect(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatedPlanningDto {
    pub planning_id: String,
    pub organizer_secret: String,
    pub links: CreatedPlanningLinks,
}

#[derive(Debug, Clone, Serialize)]
pub struct CreatedPlanningLinks {
    pub organizer: String,
    pub public: String,
}

/// Vue sous un lien personnel : le planning et l'inscription du porteur.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EntryView {
    pub entry_id: String,
    pub planning: PlanningDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatedEntryDto {
    pub entry_id: String,
    pub edit_secret: String,
    pub planning: PlanningDto,
}

// ---------------------------------------------------------------------------------------------
// Liens

/// Secret lu dans `X-Link-Secret`, puis haché.
fn secret_hash(parts: &Parts) -> Result<[u8; links::HASH_LEN], Code> {
    let mut values = parts.headers.get_all(X_LINK_SECRET).iter();
    let value = match (values.next(), values.next()) {
        (None, _) => return Err(Code::AuthMissing),
        (Some(_), Some(_)) => return Err(Code::AuthNotFound),
        (Some(value), None) => value.as_bytes(),
    };
    if !well_formed(value) {
        return Err(Code::AuthNotFound);
    }
    let secret = std::str::from_utf8(value).map_err(|_| Code::AuthNotFound)?;
    Ok(links::hash(secret))
}

/// Lien organisateur d'un planning (`/po/<secret>`).
#[derive(Debug)]
pub struct PlanningOrganizerLink {
    planning_id: String,
}

impl FromRequestParts<AppState> for PlanningOrganizerLink {
    type Rejection = Code;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, Code> {
        let hash = secret_hash(parts)?;
        match infra::find_by_organizer(&state.db.read, &hash).await {
            Ok(Some(planning_id)) => Ok(Self { planning_id }),
            Ok(None) => Err(Code::AuthNotFound),
            Err(e) => {
                tracing::error!(error = %e, "planning organizer link lookup failed");
                Err(Code::ServerInternal)
            }
        }
    }
}

/// Lien personnel d'une inscription (`/pe/<secret>`).
#[derive(Debug)]
pub struct EntryLink {
    planning_id: String,
    entry_id: String,
}

impl FromRequestParts<AppState> for EntryLink {
    type Rejection = Code;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, Code> {
        let hash = secret_hash(parts)?;
        match infra::find_by_edit(&state.db.read, &hash).await {
            Ok(Some((planning_id, entry_id))) => Ok(Self {
                planning_id,
                entry_id,
            }),
            Ok(None) => Err(Code::AuthNotFound),
            Err(e) => {
                tracing::error!(error = %e, "planning entry link lookup failed");
                Err(Code::ServerInternal)
            }
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Handlers

fn respond(result: Result<PlanningView, Problem>) -> Response {
    match result {
        Ok(view) => Json(PlanningDto::from(view)).into_response(),
        Err(p) => p.into_response(),
    }
}

/// Forme d'un id public, vérifiée avant toute requête.
fn is_public_id(id: &str) -> bool {
    id.len() == crate::infra::ids::ID_LEN
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}

pub async fn post_planning(
    State(state): State<AppState>,
    FormJson(body): FormJson<FormEnvelope<CreatePlanning>>,
) -> Response {
    let body = FormEnvelope {
        form_token: body.form_token,
        website: body.website,
        data: NewPlanning::from(body.data),
    };
    match app::create_planning(&state, body).await {
        Ok(c) => {
            let (id, secret) = (c.planning_id.to_string(), c.organizer.expose().to_owned());
            let dto = CreatedPlanningDto {
                links: CreatedPlanningLinks {
                    organizer: format!("/po/{secret}"),
                    public: format!("/pl/{id}"),
                },
                planning_id: id,
                organizer_secret: secret,
            };
            (StatusCode::CREATED, Json(dto)).into_response()
        }
        Err(p) => p.into_response(),
    }
}

pub async fn get_planning(
    State(state): State<AppState>,
    Path(planning_id): Path<String>,
) -> Response {
    if !is_public_id(&planning_id) {
        return Code::PlanningNotFound.into_response();
    }
    respond(app::planning_view(&state, &planning_id).await)
}

pub async fn post_entry(
    State(state): State<AppState>,
    Path(planning_id): Path<String>,
    FormJson(body): FormJson<FormEnvelope<EntryInput>>,
) -> Response {
    if !is_public_id(&planning_id) {
        return Code::PlanningNotFound.into_response();
    }
    let body = FormEnvelope {
        form_token: body.form_token,
        website: body.website,
        data: NewEntry::from(body.data),
    };
    match app::add_entry(&state, &planning_id, body).await {
        Ok(c) => {
            let dto = CreatedEntryDto {
                entry_id: c.entry_id.to_string(),
                edit_secret: c.secret.expose().to_owned(),
                planning: c.view.into(),
            };
            (StatusCode::CREATED, Json(dto)).into_response()
        }
        Err(p) => p.into_response(),
    }
}

pub async fn get_entry(State(state): State<AppState>, link: EntryLink) -> Response {
    match app::planning_view(&state, &link.planning_id).await {
        Ok(view) => Json(EntryView {
            entry_id: link.entry_id,
            planning: view.into(),
        })
        .into_response(),
        Err(p) => p.into_response(),
    }
}

pub async fn post_entry_update(
    State(state): State<AppState>,
    link: EntryLink,
    FormJson(body): FormJson<EntryInput>,
) -> Response {
    respond(app::update_entry(&state, &link.planning_id, &link.entry_id, body.into()).await)
}

pub async fn post_entry_removal(
    State(state): State<AppState>,
    link: EntryLink,
    FormJson(Empty {}): FormJson<Empty>,
) -> Response {
    respond(app::remove_entry(&state, &link.planning_id, &link.entry_id).await)
}

pub async fn get_organizer(State(state): State<AppState>, link: PlanningOrganizerLink) -> Response {
    respond(app::planning_view(&state, &link.planning_id).await)
}

pub async fn post_organizer_settings(
    State(state): State<AppState>,
    link: PlanningOrganizerLink,
    FormJson(body): FormJson<PlanningDetailsInput>,
) -> Response {
    respond(app::update_details(&state, &link.planning_id, body.into()).await)
}

pub async fn post_organizer_grid(
    State(state): State<AppState>,
    link: PlanningOrganizerLink,
    FormJson(body): FormJson<GridInput>,
) -> Response {
    respond(app::update_grid(&state, &link.planning_id, body.into()).await)
}

pub async fn post_organizer_entry_removal(
    State(state): State<AppState>,
    link: PlanningOrganizerLink,
    FormJson(body): FormJson<EntryRemoval>,
) -> Response {
    respond(app::remove_entry(&state, &link.planning_id, &body.entry_id).await)
}

pub async fn post_organizer_deletion(
    State(state): State<AppState>,
    link: PlanningOrganizerLink,
    FormJson(Empty {}): FormJson<Empty>,
) -> Response {
    match app::delete_planning(&state, &link.planning_id).await {
        Ok(()) => Json(serde_json::json!({})).into_response(),
        Err(p) => p.into_response(),
    }
}
