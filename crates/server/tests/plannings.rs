//! Plannings de disponibilités : création, inscription, lien personnel, lien organisateur, refus.

mod common;

use axum::http::{Method, StatusCode};
use common::*;
use domain::Timestamp;
use serde_json::{Value, json};
use server::app::AppState;
use server::http::form_token::FormClass;

const NOW: &str = "2026-11-06T10:00:00Z";

fn token(state: &AppState, class: FormClass) -> String {
    let issued =
        Timestamp::from_unix_seconds(NOW.parse::<Timestamp>().unwrap().unix_seconds() - 10)
            .unwrap();
    state.form_tokens.issue(class, issued, [7; 16])
}

async fn create(router: &axum::Router, state: &AppState, patch: Value) -> (StatusCode, Value) {
    let mut body = json!({
        "formToken": token(state, FormClass::Create),
        "website": "",
        "title": "Ludra du week-end",
        "instance": "ludra",
        "recurring": false,
        "gridStart": "2026-11-28T17:00:00Z",
        "dayCount": 7,
        "slotCount": 16,
    });
    for (k, v) in patch.as_object().unwrap() {
        body[k] = v.clone();
    }
    let (res, text) = post_json(router, "/api/plannings", &body).await;
    (res.status(), serde_json::from_str(&text).unwrap())
}

async fn add(
    router: &axum::Router,
    state: &AppState,
    id: &str,
    entry: Value,
) -> (StatusCode, Value) {
    let mut body = entry;
    body["formToken"] = json!(token(state, FormClass::Candidature));
    body["website"] = json!("");
    let (res, text) = post_json(router, &format!("/api/plannings/{id}/entries"), &body).await;
    (res.status(), serde_json::from_str(&text).unwrap())
}

async fn get_with(router: &axum::Router, uri: &str, secret: &str) -> (StatusCode, Value) {
    let (res, text) = send_with(router, Method::GET, uri, &[("x-link-secret", secret)]).await;
    (res.status(), serde_json::from_str(&text).unwrap())
}

async fn post_with(
    router: &axum::Router,
    uri: &str,
    body: Value,
    secret: &str,
) -> (StatusCode, Value) {
    let (res, text) = post_json_with(router, uri, &body, &[("x-link-secret", secret)]).await;
    (res.status(), serde_json::from_str(&text).unwrap())
}

#[tokio::test]
async fn full_flow() {
    let state = memory_state("plannings_full_flow").await;
    let router = fixture_router(state.clone());

    let (status, created) = create(&router, &state, json!({})).await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    let id = created["planningId"].as_str().unwrap().to_owned();
    let organizer = created["organizerSecret"].as_str().unwrap().to_owned();
    assert_eq!(created["links"]["public"], format!("/pl/{id}"));
    assert_eq!(created["links"]["organizer"], format!("/po/{organizer}"));

    let (res, text) = send(&router, Method::GET, &format!("/api/plannings/{id}")).await;
    assert_eq!(res.status(), StatusCode::OK);
    let public: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(public["title"], "Ludra du week-end");
    assert_eq!(public["slotCount"], 16);
    assert_eq!(public["dayCount"], 7);
    assert_eq!(public["slotMinutes"], 15);
    assert_eq!(public["gridStart"], "2026-11-28T17:00:00Z");
    assert_eq!(public["entries"], json!([]));

    let (status, entry) = add(
        &router,
        &state,
        &id,
        json!({"pseudo": "Kael", "server": "siel", "class": "templar", "cells": [5, 1, 1]}),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{entry}");
    let entry_id = entry["entryId"].as_str().unwrap().to_owned();
    let edit = entry["editSecret"].as_str().unwrap().to_owned();
    assert_eq!(entry["planning"]["entries"][0]["cells"], json!([1, 5]));
    assert_eq!(entry["planning"]["entries"][0]["id"], entry_id.as_str());

    // Lien personnel : lecture, modification, sans serveur ni classe.
    let (status, mine) = get_with(&router, "/api/planning-entry", &edit).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(mine["entryId"], entry_id.as_str());
    assert_eq!(mine["planning"]["id"], id.as_str());
    let (status, updated) = post_with(
        &router,
        "/api/planning-entry",
        json!({"pseudo": "Kael", "comment": "plutôt tard", "cells": [0, 111]}),
        &edit,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{updated}");
    let e = &updated["entries"][0];
    assert_eq!(e["cells"], json!([0, 111]));
    assert_eq!(e["comment"], "plutôt tard");
    assert!(e.get("server").is_none());

    // Case hors grille : 7 × 16 = 112 cases.
    let (status, refused) = post_with(
        &router,
        "/api/planning-entry",
        json!({"pseudo": "Kael", "cells": [112]}),
        &edit,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(refused["code"], "planning.cells_invalid");

    // Organisateur : réglages, retrait d'une inscription, suppression.
    let (status, view) = get_with(&router, "/api/planning-organizer", &organizer).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(view["entries"].as_array().unwrap().len(), 1);
    let (status, view) = post_with(
        &router,
        "/api/planning-organizer/settings",
        json!({"title": "Ludra", "note": "Vocal obligatoire"}),
        &organizer,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{view}");
    assert_eq!(view["title"], "Ludra");
    assert!(view.get("instance").is_none());

    let (_, second) = add(&router, &state, &id, json!({"pseudo": "Mira", "cells": []})).await;
    let second_id = second["entryId"].as_str().unwrap();
    let (status, view) = post_with(
        &router,
        "/api/planning-organizer/entry-removal",
        json!({"entryId": second_id}),
        &organizer,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(view["entries"].as_array().unwrap().len(), 1);

    // Le secret personnel n'ouvre pas l'organisateur, et inversement.
    let (status, p) = get_with(&router, "/api/planning-organizer", &edit).await;
    assert_eq!(
        (status, p["code"].as_str()),
        (StatusCode::NOT_FOUND, Some("auth.not_found"))
    );
    let (status, p) = get_with(&router, "/api/planning-entry", &organizer).await;
    assert_eq!(
        (status, p["code"].as_str()),
        (StatusCode::NOT_FOUND, Some("auth.not_found"))
    );
    let (res, _) = send(&router, Method::GET, "/api/planning-entry").await;
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);

    // Retrait par le porteur.
    let (status, view) = post_with(&router, "/api/planning-entry/removal", json!({}), &edit).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(view["entries"], json!([]));
    let (status, _) = get_with(&router, "/api/planning-entry", &edit).await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    let (status, _) = post_with(
        &router,
        "/api/planning-organizer/deletion",
        json!({}),
        &organizer,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (res, text) = send(&router, Method::GET, &format!("/api/plannings/{id}")).await;
    assert_eq!(res.status(), StatusCode::NOT_FOUND);
    assert!(text.contains("planning.not_found"));
}

#[tokio::test]
async fn refusals() {
    let state = memory_state("plannings_refusals").await;
    let router = fixture_router(state.clone());

    let (status, p) = create(&router, &state, json!({"slotCount": 97})).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(p["fields"]["slotCount"], "planning.grid_invalid");

    let (status, p) = create(
        &router,
        &state,
        json!({"gridStart": "2026-11-28T17:05:00Z"}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(p["fields"]["gridStart"], "planning.grid_invalid");

    let (status, p) = create(&router, &state, json!({"instance": "nope", "website": "x"})).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(p["code"], "form.rejected");

    let (status, p) = create(&router, &state, json!({"formToken": "bad"})).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(p["code"], "form.token_invalid");

    let (_, created) = create(&router, &state, json!({"recurring": true})).await;
    let id = created["planningId"].as_str().unwrap();
    let (status, p) = add(&router, &state, id, json!({"pseudo": "a b", "cells": [0]})).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(p["fields"]["pseudo"], "candidature.pseudo_invalid");

    let (status, p) = add(
        &router,
        &state,
        "aaaaaaaaaaaaaaaaaaaaaa",
        json!({"pseudo": "Kael", "cells": [0]}),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(p["code"], "planning.not_found");

    let (res, _) = send(&router, Method::GET, "/api/plannings/short").await;
    assert_eq!(res.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn open_cells() {
    let state = memory_state("plannings_open_cells").await;
    let router = fixture_router(state.clone());

    // Grille 2 jours × 4 cases : jour 0 entier, jour 1 seulement ses deux dernières cases.
    let grid = json!({"dayCount": 2, "slotCount": 4, "openCells": [7, 0, 1, 2, 3, 6, 6]});
    let (status, created) = create(&router, &state, grid).await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    let id = created["planningId"].as_str().unwrap().to_owned();
    let (_, text) = send(&router, Method::GET, &format!("/api/plannings/{id}")).await;
    let public: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(public["openCells"], json!([0, 1, 2, 3, 6, 7]));

    let (status, p) = add(
        &router,
        &state,
        &id,
        json!({"pseudo": "Kael", "cells": [4]}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(p["fields"]["cells"], "planning.cells_invalid");
    let (status, _) = add(
        &router,
        &state,
        &id,
        json!({"pseudo": "Kael", "cells": [3, 6]}),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);

    // Toutes ouvertes : la grille n'en garde pas la liste.
    let all = json!({"dayCount": 1, "slotCount": 2, "openCells": [0, 1]});
    let (_, created) = create(&router, &state, all).await;
    let id = created["planningId"].as_str().unwrap();
    let (_, text) = send(&router, Method::GET, &format!("/api/plannings/{id}")).await;
    assert!(!text.contains("openCells"), "{text}");

    for bad in [json!([]), json!([8])] {
        let grid = json!({"dayCount": 2, "slotCount": 4, "openCells": bad});
        let (status, p) = create(&router, &state, grid).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(p["fields"]["openCells"], "planning.grid_invalid");
    }
}

#[tokio::test]
async fn sessions() {
    let state = memory_state("plannings_sessions").await;
    let router = fixture_router(state.clone());

    // Deux séances de 2 h : jour 0 à la case 0, jour 1 à la case 6.
    let grid = json!({"dayCount": 2, "slotCount": 8, "openCells": [0, 14], "sessionMinutes": 120});
    let (status, created) = create(&router, &state, grid).await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    let id = created["planningId"].as_str().unwrap().to_owned();
    let (_, text) = send(&router, Method::GET, &format!("/api/plannings/{id}")).await;
    let public: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(public["sessionMinutes"], 120);
    let (status, _) = add(
        &router,
        &state,
        &id,
        json!({"pseudo": "Kael", "cells": [14]}),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let (status, _) = add(
        &router,
        &state,
        &id,
        json!({"pseudo": "Mira", "cells": [1]}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let (status, p) = create(&router, &state, json!({"sessionMinutes": 125})).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(p["fields"]["sessionMinutes"], "planning.grid_invalid");
}

#[tokio::test]
async fn raid_start_window() {
    let state = memory_state("plannings_raid_start").await;
    let router = fixture_router(state.clone());

    // 1 jour de 16:00 à 23:00 (28 cases), raid de 2 h, début entre 16:00 et 21:00.
    let starts: Vec<u16> = (0..=20).collect();
    let grid = json!({"dayCount": 1, "slotCount": 28, "sessionMinutes": 120, "startCells": starts});
    let (status, created) = create(&router, &state, grid).await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    let id = created["planningId"].as_str().unwrap().to_owned();
    let (_, text) = send(&router, Method::GET, &format!("/api/plannings/{id}")).await;
    let public: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(public["startCells"], json!(starts));
    // Les dispos sont libres dans les cases ouvertes.
    let cells: Vec<u16> = (0..12).collect();
    let (status, _) = add(
        &router,
        &state,
        &id,
        json!({"pseudo": "Kael", "cells": cells}),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);

    // Un début à 21:15 ne laisse pas 2 h avant la fin de la grille.
    let grid = json!({"dayCount": 1, "slotCount": 28, "sessionMinutes": 120, "startCells": [21]});
    let (status, p) = create(&router, &state, grid).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(p["fields"]["startCells"], "planning.grid_invalid");
}

#[tokio::test]
async fn organizer_changes_the_grid() {
    let state = memory_state("plannings_grid_change").await;
    let router = fixture_router(state.clone());

    // 1 jour, 16:00 → 23:00, raid de 2 h, début 16:00 à 21:00.
    let starts: Vec<u16> = (0..=20).collect();
    let grid = json!({
        "gridStart": "2026-11-28T15:00:00Z", "dayCount": 1, "slotCount": 28,
        "sessionMinutes": 120, "startCells": starts,
    });
    let (_, created) = create(&router, &state, grid).await;
    let id = created["planningId"].as_str().unwrap().to_owned();
    let organizer = created["organizerSecret"].as_str().unwrap().to_owned();
    // Dispo de 16:00 à 19:00 (cases 0 à 11).
    let cells: Vec<u16> = (0..12).collect();
    let (status, _) = add(
        &router,
        &state,
        &id,
        json!({"pseudo": "Kael", "cells": cells}),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);

    // Nouvelle grille : début entre 17:00 et 20:00, donc dispos de 17:00 à 22:00 (20 cases).
    let next = json!({
        "gridStart": "2026-11-28T16:00:00Z", "dayCount": 1, "slotCount": 20,
        "sessionMinutes": 120, "startCells": (0..=12).collect::<Vec<u16>>(),
    });
    let (status, p) = post_with(&router, "/api/planning-organizer/grid", next, &organizer).await;
    assert_eq!(status, StatusCode::OK, "{p}");
    assert_eq!(p["slotCount"], 20);
    // 16:00-17:00 tombe hors de la grille ; 17:00-19:00 reste (cases 0 à 7).
    assert_eq!(
        p["entries"][0]["cells"],
        json!((0..8).collect::<Vec<u16>>())
    );

    let bad = json!({"gridStart": "2026-11-28T16:00:00Z", "dayCount": 1, "slotCount": 20,
        "sessionMinutes": 120, "startCells": [19]});
    let (status, p) = post_with(&router, "/api/planning-organizer/grid", bad, &organizer).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(p["fields"]["startCells"], "planning.grid_invalid");
    let (status, _) = post_with(
        &router,
        "/api/planning-organizer/grid",
        json!({}),
        "x".repeat(43).as_str(),
    )
    .await;
    assert_ne!(status, StatusCode::OK);
}
