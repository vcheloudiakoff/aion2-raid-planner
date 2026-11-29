//! SQL des plannings de disponibilités. Écritures seulement dans la transaction d'une commande
//! (AD-16). Les secrets n'entrent ici que hachés (`links::hash`) ; ni pseudo ni hash journalisé.

use domain::Timestamp;
use domain::planning::{
    SLOT_MINUTES, ValidDetails, ValidEntry, ValidGrid, ValidPlanning, decode_cells, encode_cells,
};
use sqlx::SqliteConnection;
use sqlx::sqlite::SqlitePool;

use crate::infra::links::HASH_LEN;

/// Planning lu en base.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlanningRow {
    pub id: String,
    pub title: String,
    pub instance: Option<String>,
    pub note: String,
    pub discord_url: Option<String>,
    pub recurring: bool,
    pub grid_start: Timestamp,
    pub day_count: u32,
    pub slot_count: u32,
    pub slot_minutes: u32,
    /// Cases ouvertes ; `None` = toutes.
    pub open_cells: Option<Vec<u16>>,
    /// Planning à séances : durée d'une séance.
    pub session_minutes: Option<u32>,
    /// Planning de raid : heures de début permises.
    pub start_cells: Option<Vec<u16>>,
}

/// Inscription lue en base.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EntryRow {
    pub id: String,
    pub planning_id: String,
    pub pseudo: String,
    pub server: Option<String>,
    pub class: Option<String>,
    pub comment: String,
    pub cells: Vec<u16>,
}

pub async fn insert_planning(
    conn: &mut SqliteConnection,
    id: &str,
    organizer_hash: &[u8; HASH_LEN],
    p: &ValidPlanning,
    now: Timestamp,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO plannings (id, organizer_hash, title, instance, note, discord_url, recurring, \
         grid_start, day_count, slot_count, slot_minutes, open_cells, session_minutes, start_cells, created_at, updated_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(id)
    .bind(organizer_hash.as_slice())
    .bind(&p.details.title)
    .bind(&p.details.instance)
    .bind(&p.details.note)
    .bind(&p.details.discord_url)
    .bind(i64::from(p.recurring))
    .bind(p.grid_start)
    .bind(i64::from(p.day_count))
    .bind(i64::from(p.slot_count))
    .bind(i64::from(SLOT_MINUTES))
    .bind(p.open_cells.as_deref().map(encode_cells))
    .bind(p.session_minutes.map(i64::from))
    .bind(p.start_cells.as_deref().map(encode_cells))
    .bind(now)
    .bind(now)
    .execute(conn)
    .await?;
    Ok(())
}

pub async fn update_details(
    conn: &mut SqliteConnection,
    id: &str,
    d: &ValidDetails,
    now: Timestamp,
) -> Result<bool, sqlx::Error> {
    let done = sqlx::query(
        "UPDATE plannings SET title = ?, instance = ?, note = ?, discord_url = ?, updated_at = ? \
         WHERE id = ?",
    )
    .bind(&d.title)
    .bind(&d.instance)
    .bind(&d.note)
    .bind(&d.discord_url)
    .bind(now)
    .bind(id)
    .execute(conn)
    .await?;
    Ok(done.rows_affected() == 1)
}

/// Nouvelle grille (dates, durée, heures de début) ; les cases font désormais [`SLOT_MINUTES`].
pub async fn update_grid(
    conn: &mut SqliteConnection,
    id: &str,
    g: &ValidGrid,
    now: Timestamp,
) -> Result<bool, sqlx::Error> {
    let done = sqlx::query(
        "UPDATE plannings SET grid_start = ?, day_count = ?, slot_count = ?, slot_minutes = ?, \
         open_cells = ?, session_minutes = ?, start_cells = ?, updated_at = ? WHERE id = ?",
    )
    .bind(g.grid_start)
    .bind(i64::from(g.day_count))
    .bind(i64::from(g.slot_count))
    .bind(i64::from(SLOT_MINUTES))
    .bind(g.open_cells.as_deref().map(encode_cells))
    .bind(g.session_minutes.map(i64::from))
    .bind(g.start_cells.as_deref().map(encode_cells))
    .bind(now)
    .bind(id)
    .execute(conn)
    .await?;
    Ok(done.rows_affected() == 1)
}

/// Remplace les cases d'une inscription (grille changée) sans toucher à sa date de mise à jour.
pub async fn set_entry_cells(
    conn: &mut SqliteConnection,
    id: &str,
    cells: &[u16],
) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE planning_entries SET cells = ? WHERE id = ?")
        .bind(encode_cells(cells))
        .bind(id)
        .execute(conn)
        .await?;
    Ok(())
}

pub async fn delete_planning(conn: &mut SqliteConnection, id: &str) -> Result<bool, sqlx::Error> {
    let done = sqlx::query("DELETE FROM plannings WHERE id = ?")
        .bind(id)
        .execute(conn)
        .await?;
    Ok(done.rows_affected() == 1)
}

type PlanningColumns = (
    String,
    String,
    Option<String>,
    String,
    Option<String>,
    i64,
    Timestamp,
    i64,
    i64,
    i64,
    Option<String>,
    Option<i64>,
    Option<String>,
);

const PLANNING_COLUMNS: &str = "id, title, instance, note, discord_url, recurring, grid_start, \
                                day_count, slot_count, slot_minutes, open_cells, session_minutes, start_cells";

fn planning_row(c: PlanningColumns) -> Result<PlanningRow, sqlx::Error> {
    let small = |v: i64, col: &str| {
        u32::try_from(v)
            .map_err(|_| sqlx::Error::Decode(format!("invalid value in plannings.{col}").into()))
    };
    Ok(PlanningRow {
        id: c.0,
        title: c.1,
        instance: c.2,
        note: c.3,
        discord_url: c.4,
        recurring: c.5 != 0,
        grid_start: c.6,
        day_count: small(c.7, "day_count")?,
        slot_count: small(c.8, "slot_count")?,
        slot_minutes: small(c.9, "slot_minutes")?,
        open_cells: c.10.as_deref().map(decode_cells),
        session_minutes: c.11.map(|m| small(m, "session_minutes")).transpose()?,
        start_cells: c.12.as_deref().map(decode_cells),
    })
}

/// Planning par id public.
pub async fn find(
    conn: impl sqlx::SqliteExecutor<'_>,
    id: &str,
) -> Result<Option<PlanningRow>, sqlx::Error> {
    let row: Option<PlanningColumns> = sqlx::query_as(&format!(
        "SELECT {PLANNING_COLUMNS} FROM plannings WHERE id = ?"
    ))
    .bind(id)
    .fetch_optional(conn)
    .await?;
    row.map(planning_row).transpose()
}

/// Id du planning dont le lien organisateur a ce hash.
pub async fn find_by_organizer(
    pool: &SqlitePool,
    hash: &[u8; HASH_LEN],
) -> Result<Option<String>, sqlx::Error> {
    let row: Option<(String,)> =
        sqlx::query_as("SELECT id FROM plannings WHERE organizer_hash = ?")
            .bind(hash.as_slice())
            .fetch_optional(pool)
            .await?;
    Ok(row.map(|(id,)| id))
}

/// `(planning_id, entry_id)` de l'inscription dont le lien personnel a ce hash.
pub async fn find_by_edit(
    pool: &SqlitePool,
    hash: &[u8; HASH_LEN],
) -> Result<Option<(String, String)>, sqlx::Error> {
    sqlx::query_as("SELECT planning_id, id FROM planning_entries WHERE edit_hash = ?")
        .bind(hash.as_slice())
        .fetch_optional(pool)
        .await
}

pub async fn count_entries(
    conn: &mut SqliteConnection,
    planning_id: &str,
) -> Result<i64, sqlx::Error> {
    let (n,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM planning_entries WHERE planning_id = ?")
            .bind(planning_id)
            .fetch_one(conn)
            .await?;
    Ok(n)
}

pub async fn insert_entry(
    conn: &mut SqliteConnection,
    id: &str,
    planning_id: &str,
    edit_hash: &[u8; HASH_LEN],
    e: &ValidEntry,
    now: Timestamp,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO planning_entries (id, planning_id, edit_hash, pseudo, server, class, comment, \
         cells, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(id)
    .bind(planning_id)
    .bind(edit_hash.as_slice())
    .bind(&e.pseudo)
    .bind(&e.server)
    .bind(&e.class)
    .bind(&e.comment)
    .bind(encode_cells(&e.cells))
    .bind(now)
    .bind(now)
    .execute(conn)
    .await?;
    Ok(())
}

pub async fn update_entry(
    conn: &mut SqliteConnection,
    id: &str,
    e: &ValidEntry,
    now: Timestamp,
) -> Result<bool, sqlx::Error> {
    let done = sqlx::query(
        "UPDATE planning_entries SET pseudo = ?, server = ?, class = ?, comment = ?, cells = ?, \
         updated_at = ? WHERE id = ?",
    )
    .bind(&e.pseudo)
    .bind(&e.server)
    .bind(&e.class)
    .bind(&e.comment)
    .bind(encode_cells(&e.cells))
    .bind(now)
    .bind(id)
    .execute(conn)
    .await?;
    Ok(done.rows_affected() == 1)
}

/// Supprime l'inscription `id` du planning `planning_id` ; faux si elle n'y est pas.
pub async fn delete_entry(
    conn: &mut SqliteConnection,
    planning_id: &str,
    id: &str,
) -> Result<bool, sqlx::Error> {
    let done = sqlx::query("DELETE FROM planning_entries WHERE id = ? AND planning_id = ?")
        .bind(id)
        .bind(planning_id)
        .execute(conn)
        .await?;
    Ok(done.rows_affected() == 1)
}

/// `id, pseudo, server, class, comment, cells`.
type EntryColumns = (
    String,
    String,
    Option<String>,
    Option<String>,
    String,
    String,
);

/// Inscriptions d'un planning, dans l'ordre d'arrivée.
pub async fn entries(
    conn: impl sqlx::SqliteExecutor<'_>,
    planning_id: &str,
) -> Result<Vec<EntryRow>, sqlx::Error> {
    let rows: Vec<EntryColumns> = sqlx::query_as(
        "SELECT id, pseudo, server, class, comment, cells FROM planning_entries \
             WHERE planning_id = ? ORDER BY created_at, id",
    )
    .bind(planning_id)
    .fetch_all(conn)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(id, pseudo, server, class, comment, cells)| EntryRow {
            id,
            planning_id: planning_id.to_owned(),
            pseudo,
            server,
            class,
            comment,
            cells: decode_cells(&cells),
        })
        .collect())
}
