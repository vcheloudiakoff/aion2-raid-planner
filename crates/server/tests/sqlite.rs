//! Pragmas, tailles de pools, migrations et `Timestamp` en base (CAP-2).

mod common;

use common::*;
use domain::Timestamp;
use server::infra::sqlite::{self, Db, READ_POOL_SIZE, WRITE_POOL_SIZE};
use sqlx::SqlitePool;

async fn pragma(pool: &SqlitePool, name: &str) -> String {
    let row: (String,) = sqlx::query_as(&format!(
        "SELECT CAST(({}) AS TEXT)",
        format_args!("SELECT * FROM pragma_{name}")
    ))
    .fetch_one(pool)
    .await
    .unwrap();
    row.0
}

#[tokio::test]
async fn file_database_has_required_pragmas_and_pool_sizes() {
    let dir = TempDir::new("pragmas");
    let db = Db::open(sqlite::file_options(&dir.0.join("app.db")))
        .await
        .unwrap();
    db.migrate().await.unwrap();

    assert_eq!(db.write.options().get_max_connections(), WRITE_POOL_SIZE);
    assert_eq!(WRITE_POOL_SIZE, 1);
    assert_eq!(db.read.options().get_max_connections(), READ_POOL_SIZE);
    assert_eq!(READ_POOL_SIZE, 4);

    for pool in [&db.write, &db.read] {
        assert_eq!(pragma(pool, "journal_mode").await, "wal");
        assert_eq!(pragma(pool, "synchronous").await, "1", "NORMAL");
        assert_eq!(pragma(pool, "foreign_keys").await, "1");
        assert_eq!(pragma(pool, "busy_timeout").await, "5000");
    }
    db.close().await;
}

#[tokio::test]
async fn memory_database_shares_one_base_across_pools() {
    let db = memory_db("shared_memory").await;
    // Les migrations passées par le pool d'écriture sont visibles du pool de lecture.
    let (n,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM sqlite_master WHERE name = '_sqlx_migrations'")
            .fetch_one(&db.read)
            .await
            .unwrap();
    assert_eq!(n, 1);
    for pool in [&db.write, &db.read] {
        assert_eq!(pragma(pool, "foreign_keys").await, "1");
        assert_eq!(pragma(pool, "busy_timeout").await, "5000");
    }
}

#[tokio::test]
async fn tables_are_links_the_epic_2_model_and_groups() {
    // Liens secrets (1-6), le modèle de l'epic 2 (2-1), puis groupes et placements (3-2) ; les
    // confirmations arrivent avec l'epic 5.
    let db = memory_db("epic_3_tables").await;
    let tables: Vec<(String,)> = sqlx::query_as(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' \
         ORDER BY name",
    )
    .fetch_all(&db.read)
    .await
    .unwrap();
    let names: Vec<_> = tables.iter().map(|(n,)| n.as_str()).collect();
    assert_eq!(
        names,
        [
            "_sqlx_migrations",
            "assignments",
            "availabilities",
            "candidatures",
            "class_bounds",
            "events",
            "groups",
            "links",
            "planning_entries",
            "plannings",
            "slots",
        ]
    );
}

#[tokio::test]
async fn timestamp_round_trips_as_canonical_text() {
    let db = memory_db("timestamp_round_trip").await;
    let ts: Timestamp = "2026-11-06T10:00:00Z".parse().unwrap();
    let (back, text, kind): (Timestamp, String, String) =
        sqlx::query_as("SELECT ?1, ?1, typeof(?1)")
            .bind(ts)
            .fetch_one(&db.read)
            .await
            .unwrap();
    assert_eq!(back, ts);
    assert_eq!(text, "2026-11-06T10:00:00Z");
    assert_eq!(kind, "text");

    let bad: Result<(Timestamp,), _> = sqlx::query_as("SELECT '2026-11-06T10:00:00+00:00'")
        .fetch_one(&db.read)
        .await;
    assert!(bad.is_err(), "non-canonical text is rejected on decode");
}

/// 0007 reconstruit `plannings` : un planning de 30 min et ses inscriptions passent intacts, la
/// cascade vers `planning_entries` tient toujours et les clés étrangères restent actives.
#[tokio::test]
async fn planning_rebuild_keeps_entries_and_cascade() {
    use sqlx::migrate::Migrator;
    use std::borrow::Cow;

    let db = Db::open(sqlite::shared_memory_options("planning_rebuild"))
        .await
        .unwrap();
    let before = Migrator {
        migrations: Cow::Owned(
            sqlite::MIGRATOR
                .iter()
                .filter(|m| m.version < 7)
                .cloned()
                .collect(),
        ),
        ..Migrator::DEFAULT
    };
    before.run(&db.write).await.unwrap();
    let now = "2026-11-28T10:00:00Z";
    sqlx::query(
        "INSERT INTO plannings (id, organizer_hash, recurring, grid_start, day_count, slot_count, \
         slot_minutes, created_at, updated_at) VALUES (?, ?, 0, ?, 7, 48, 30, ?, ?)",
    )
    .bind("p".repeat(22))
    .bind(vec![1u8; 32])
    .bind(now)
    .bind(now)
    .bind(now)
    .execute(&db.write)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO planning_entries (id, planning_id, edit_hash, pseudo, cells, created_at, \
         updated_at) VALUES (?, ?, ?, 'Kael', '0,1', ?, ?)",
    )
    .bind("e".repeat(22))
    .bind("p".repeat(22))
    .bind(vec![2u8; 32])
    .bind(now)
    .bind(now)
    .execute(&db.write)
    .await
    .unwrap();

    db.migrate().await.unwrap();

    assert_eq!(pragma(&db.write, "foreign_keys").await, "1");
    let (minutes, cells): (i64, String) = sqlx::query_as(
        "SELECT p.slot_minutes, e.cells FROM plannings p JOIN planning_entries e \
         ON e.planning_id = p.id",
    )
    .fetch_one(&db.write)
    .await
    .unwrap();
    assert_eq!((minutes, cells.as_str()), (30, "0,1"));
    sqlx::query("DELETE FROM plannings")
        .execute(&db.write)
        .await
        .unwrap();
    let (n,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM planning_entries")
        .fetch_one(&db.write)
        .await
        .unwrap();
    assert_eq!(n, 0, "la cascade suit la table reconstruite");
}
