//! Planning de disponibilités : une semaine de sept jours découpée en cases d'un quart d'heure, où
//! chaque joueur coche les cases où il peut jouer. Sans verrouillage ni composition : l'outil montre
//! les recouvrements, l'organisateur tranche.
//!
//! La grille est entièrement en UTC : la case `(jour d, rang r)` commence à
//! `grid_start + d × 24 h + r × slot_minutes`. Le navigateur de l'organisateur calcule `grid_start`
//! depuis son heure locale (début de la plage horaire du premier jour) ; chaque visiteur relit les
//! cases dans son propre fuseau. Une case porte l'indice `d × slot_count + r`. Un planning
//! `recurring` décrit une semaine type : `grid_start` n'y sert que de référence (lundi), les dates
//! ne s'affichent pas.
//!
//! Chaque jour peut avoir ses propres créneaux (19 h un jour, 20 h le lendemain, deux plages le
//! samedi…) : la grille couvre alors l'union des plages, et `open_cells` liste les cases ouvertes.
//! Absent, toutes les cases le sont. Un joueur ne coche que des cases ouvertes.
//!
//! Un planning à séances (`session_minutes`) ne demande plus des dispos libres : chaque case ouverte
//! est l'heure de début d'une séance de `session_minutes` (rendez-vous à 19 h 30 pour 2 h de Ludra),
//! et un joueur coche les séances qu'il peut faire.
//!
//! Un planning de raid (`session_minutes` et `start_cells`) revient aux dispos libres : le joueur
//! coche ses plages dans les cases ouvertes, et `start_cells` liste les heures où le raid peut
//! commencer ; chacune laisse `session_minutes` de cases ouvertes devant elle, le même jour.

use std::collections::BTreeSet;

use crate::Timestamp;
use crate::reference::ReferenceSet;
use crate::validate;

/// Jours d'un planning récurrent (semaine type, du lundi au dimanche).
pub const WEEK_DAYS: u32 = 7;
/// Jours au plus d'un planning daté.
pub const DAY_COUNT_MAX: u32 = 14;
/// Durée d'une case des nouveaux plannings, en minutes (les plus anciens gardent 30).
pub const SLOT_MINUTES: u32 = 15;
/// Cases par jour : de 1 (un quart d'heure) à 96 (la journée entière).
pub const SLOT_COUNT_MAX: u32 = 24 * 60 / SLOT_MINUTES;
/// Titre : au plus 60 caractères.
pub const TITLE_MAX_CHARS: usize = 60;
/// Durée d'une séance : d'un quart d'heure à 12 h, au quart d'heure.
pub const SESSION_MINUTES_MAX: u32 = 12 * 60;
/// Inscriptions au plus par planning.
pub const ENTRIES_MAX: usize = 200;

#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum PlanningError {
    #[error("title is too long or contains a URL or a control character")]
    TitleInvalid,
    #[error("note is invalid")]
    NoteInvalid,
    #[error("discord URL is invalid")]
    DiscordUrlInvalid,
    #[error("unknown or disabled reference entry")]
    ReferenceUnknown,
    #[error("grid start or size is invalid")]
    GridInvalid,
    #[error("pseudo is invalid")]
    PseudoInvalid,
    #[error("a cell is outside the grid or closed")]
    CellsInvalid,
    #[error("open cells are empty or outside the grid")]
    OpenCellsInvalid,
    #[error("session length is not a quarter hour between 15 min and 12 h")]
    SessionMinutesInvalid,
    #[error("start cells are empty, without a session length, or leave no room for the session")]
    StartCellsInvalid,
}

/// Chemin camelCase du champ fautif et son erreur.
pub type PlanningErrors = Vec<(String, PlanningError)>;

/// Réglages modifiables d'un planning, à la création comme ensuite.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct NewDetails {
    pub title: String,
    pub instance: Option<String>,
    pub note: String,
    pub discord_url: Option<String>,
}

/// Saisie de création.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewPlanning {
    pub details: NewDetails,
    pub recurring: bool,
    pub grid_start: Timestamp,
    pub day_count: i64,
    pub slot_count: i64,
    /// Cases ouvertes ; `None` = toutes.
    pub open_cells: Option<Vec<i64>>,
    /// Planning à séances : durée d'une séance ; les cases ouvertes en sont les débuts.
    pub session_minutes: Option<i64>,
    /// Planning de raid : heures de début permises (avec `session_minutes`).
    pub start_cells: Option<Vec<i64>>,
}

/// Grille seule : à la création, ou quand l'organisateur change dates, durée et heures de début.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewGrid {
    pub recurring: bool,
    pub grid_start: Timestamp,
    pub day_count: i64,
    pub slot_count: i64,
    pub open_cells: Option<Vec<i64>>,
    pub session_minutes: Option<i64>,
    pub start_cells: Option<Vec<i64>>,
}

/// Grille validée ; ses cases font [`SLOT_MINUTES`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidGrid {
    pub recurring: bool,
    pub grid_start: Timestamp,
    pub day_count: u32,
    pub slot_count: u32,
    pub open_cells: Option<Vec<u16>>,
    pub session_minutes: Option<u32>,
    pub start_cells: Option<Vec<u16>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidDetails {
    pub title: String,
    pub instance: Option<String>,
    pub note: String,
    pub discord_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidPlanning {
    pub details: ValidDetails,
    pub recurring: bool,
    pub grid_start: Timestamp,
    pub day_count: u32,
    pub slot_count: u32,
    /// Cases ouvertes, triées sans doublon ; `None` = toutes.
    pub open_cells: Option<Vec<u16>>,
    pub session_minutes: Option<u32>,
    /// Heures de début permises, triées sans doublon.
    pub start_cells: Option<Vec<u16>>,
}

/// Titre : au plus 60 caractères, sans caractère de contrôle ni URL. Vide admis (l'interface affiche
/// un titre par défaut).
pub fn title(value: &str) -> bool {
    value.chars().count() <= TITLE_MAX_CHARS
        && !value.chars().any(char::is_control)
        && validate::note(value).is_ok()
}

/// Réglages : titre, instance facultative (activée), note et lien Discord aux règles des événements.
pub fn validate_details(
    reference: &ReferenceSet,
    input: NewDetails,
    errors: &mut PlanningErrors,
) -> ValidDetails {
    let title_value = input.title.trim().to_owned();
    if !title(&title_value) {
        errors.push(("title".into(), PlanningError::TitleInvalid));
    }
    let instance = input.instance.filter(|i| !i.is_empty());
    if let Some(id) = &instance
        && !reference.instances.iter().any(|i| i.enabled && &i.id == id)
    {
        errors.push(("instance".into(), PlanningError::ReferenceUnknown));
    }
    if validate::note(&input.note).is_err() {
        errors.push(("note".into(), PlanningError::NoteInvalid));
    }
    let discord_url = input.discord_url.filter(|u| !u.is_empty());
    if let Some(url) = &discord_url
        && validate::discord_url(url).is_err()
    {
        errors.push(("discordUrl".into(), PlanningError::DiscordUrlInvalid));
    }
    ValidDetails {
        title: title_value,
        instance,
        note: input.note,
        discord_url,
    }
}

/// Création : réglages, puis grille ([`validate_grid`]).
pub fn validate_new_planning(
    reference: &ReferenceSet,
    input: NewPlanning,
) -> Result<ValidPlanning, PlanningErrors> {
    let mut errors = Vec::new();
    let details = validate_details(reference, input.details, &mut errors);
    let grid = validate_grid(NewGrid {
        recurring: input.recurring,
        grid_start: input.grid_start,
        day_count: input.day_count,
        slot_count: input.slot_count,
        open_cells: input.open_cells,
        session_minutes: input.session_minutes,
        start_cells: input.start_cells,
    });
    let grid = match grid {
        Ok(g) if errors.is_empty() => g,
        Ok(_) => return Err(errors),
        Err(more) => {
            errors.extend(more);
            return Err(errors);
        }
    };
    Ok(ValidPlanning {
        details,
        recurring: grid.recurring,
        grid_start: grid.grid_start,
        day_count: grid.day_count,
        slot_count: grid.slot_count,
        open_cells: grid.open_cells,
        session_minutes: grid.session_minutes,
        start_cells: grid.start_cells,
    })
}

/// Grille : `grid_start` tombe sur un quart d'heure pile (tous les fuseaux usuels le sont) ;
/// `slot_count` entre 1 et 96 ; `day_count` vaut 7 pour un planning récurrent, 1 à 14 pour un
/// planning daté ; cases ouvertes, durée de séance et heures de début cohérentes.
pub fn validate_grid(input: NewGrid) -> Result<ValidGrid, PlanningErrors> {
    let mut errors = Vec::new();
    if input.grid_start.unix_seconds().rem_euclid(15 * 60) != 0 {
        errors.push(("gridStart".into(), PlanningError::GridInvalid));
    }
    let slot_count = u32::try_from(input.slot_count)
        .ok()
        .filter(|n| (1..=SLOT_COUNT_MAX).contains(n));
    if slot_count.is_none() {
        errors.push(("slotCount".into(), PlanningError::GridInvalid));
    }
    let day_count = u32::try_from(input.day_count).ok().filter(|n| {
        if input.recurring {
            *n == WEEK_DAYS
        } else {
            (1..=DAY_COUNT_MAX).contains(n)
        }
    });
    if day_count.is_none() {
        errors.push(("dayCount".into(), PlanningError::GridInvalid));
    }
    let mut open_cells = None;
    if let (Some(days), Some(slots), Some(raw)) = (day_count, slot_count, &input.open_cells) {
        let max = i64::from(cell_count(days, slots));
        let set: Option<BTreeSet<u16>> = raw
            .iter()
            // Borné par `max` ≤ 1344.
            .map(|c| (0..max).contains(c).then_some(*c as u16))
            .collect();
        match set {
            Some(set) if !set.is_empty() => open_cells = Some(set.into_iter().collect()),
            _ => errors.push(("openCells".into(), PlanningError::OpenCellsInvalid)),
        }
    }
    let session_minutes = match input.session_minutes {
        None => None,
        Some(m) => {
            let valid = u32::try_from(m)
                .ok()
                .filter(|m| (15..=SESSION_MINUTES_MAX).contains(m) && m % 15 == 0);
            if valid.is_none() {
                errors.push((
                    "sessionMinutes".into(),
                    PlanningError::SessionMinutesInvalid,
                ));
            }
            valid
        }
    };
    let start_cells = match (&input.start_cells, day_count, slot_count) {
        (None, ..) => None,
        (Some(raw), Some(days), Some(slots)) => {
            let starts = valid_starts(raw, days, slots, session_minutes, open_cells.as_deref());
            if starts.is_none() {
                errors.push(("startCells".into(), PlanningError::StartCellsInvalid));
            }
            starts
        }
        _ => None,
    };
    if !errors.is_empty() {
        return Err(errors);
    }
    // Toutes les cases ouvertes : rien à retenir.
    let day_count = day_count.unwrap_or(1);
    let slot_count = slot_count.unwrap_or(1);
    let open_cells =
        open_cells.filter(|o: &Vec<u16>| o.len() < cell_count(day_count, slot_count) as usize);
    Ok(ValidGrid {
        recurring: input.recurring,
        grid_start: input.grid_start,
        day_count,
        slot_count,
        open_cells,
        session_minutes,
        start_cells,
    })
}

/// Forme d'une grille déjà en base, pour recaler ses cases sur une autre.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GridShape {
    pub grid_start: Timestamp,
    pub day_count: u32,
    pub slot_count: u32,
    pub slot_minutes: u32,
    /// Durée couverte par une case cochée : `slot_minutes`, ou la séance entière pour un planning à
    /// séances à cocher (une case cochée y dit « je fais la séance qui commence ici »).
    pub span_minutes: u32,
}

/// Recale des cases cochées sur une nouvelle grille, par l'heure réelle qu'elles couvrent : une case
/// garde les cases de la nouvelle grille qui tombent dans son intervalle, si elles y sont ouvertes.
/// Le reste (jour retiré, heure hors fenêtre) est perdu : ces dispos ne servent plus.
pub fn remap_cells(old: GridShape, new: &ValidGrid, cells: &[u16]) -> Vec<u16> {
    let new_slot = i64::from(SLOT_MINUTES) * 60;
    let start = new.grid_start.unix_seconds();
    let max = cell_count(new.day_count, new.slot_count);
    let mut out = BTreeSet::new();
    for &c in cells {
        let c = u32::from(c);
        if c >= cell_count(old.day_count, old.slot_count) {
            continue;
        }
        let (d, r) = (c / old.slot_count, c % old.slot_count);
        let t0 = old.grid_start.unix_seconds()
            + i64::from(d) * 86_400
            + i64::from(r) * i64::from(old.slot_minutes) * 60;
        let t1 = t0 + i64::from(old.span_minutes) * 60;
        let mut t = t0;
        while t < t1 {
            let offset = t - start;
            t += new_slot;
            if offset < 0 {
                continue;
            }
            let (day, rest) = (offset / 86_400, offset % 86_400);
            if rest % new_slot != 0 || day >= i64::from(new.day_count) {
                continue;
            }
            let row = rest / new_slot;
            if row >= i64::from(new.slot_count) {
                continue;
            }
            // Borné par `max` ≤ 1344.
            let cell = (day * i64::from(new.slot_count) + row) as u32;
            let open = new
                .open_cells
                .as_ref()
                .is_none_or(|o| o.binary_search(&(cell as u16)).is_ok());
            if cell < max && open {
                out.insert(cell as u16);
            }
        }
    }
    out.into_iter().collect()
}

/// Heures de début d'un planning de raid : au moins une, et chacune suivie, le même jour, de
/// `session_minutes` de cases ouvertes (cases de [`SLOT_MINUTES`], celles des nouveaux plannings).
fn valid_starts(
    raw: &[i64],
    day_count: u32,
    slot_count: u32,
    session_minutes: Option<u32>,
    open: Option<&[u16]>,
) -> Option<Vec<u16>> {
    let minutes = session_minutes?;
    let length = minutes / SLOT_MINUTES;
    let max = i64::from(cell_count(day_count, slot_count));
    let is_open = |c: u32| open.is_none_or(|o| o.binary_search(&(c as u16)).is_ok());
    let mut starts = BTreeSet::new();
    for c in raw {
        if !(0..max).contains(c) {
            return None;
        }
        // Borné par `max` ≤ 1344.
        let c = *c as u32;
        let (row, fits) = (c % slot_count, c % slot_count + length <= slot_count);
        if !fits || !(row..row + length).all(|r| is_open(c - row + r)) {
            return None;
        }
        starts.insert(c as u16);
    }
    (!starts.is_empty()).then(|| starts.into_iter().collect())
}

/// Saisie d'une inscription : pseudo, serveur et classe facultatifs, cases cochées, commentaire.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct NewEntry {
    pub pseudo: String,
    pub server: Option<String>,
    pub class: Option<String>,
    pub comment: String,
    pub cells: Vec<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidEntry {
    pub pseudo: String,
    pub server: Option<String>,
    pub class: Option<String>,
    pub comment: String,
    /// Indices triés, sans doublon.
    pub cells: Vec<u16>,
}

/// Nombre de cases d'une grille de `day_count` jours de `slot_count` cases.
pub fn cell_count(day_count: u32, slot_count: u32) -> u32 {
    day_count * slot_count
}

/// Inscription dans une grille de `day_count` jours de `slot_count` cases, dont seules `open` sont
/// ouvertes (`None` = toutes). Aucune case cochée est admis : « pas dispo cette semaine » est une
/// réponse.
pub fn validate_entry(
    reference: &ReferenceSet,
    day_count: u32,
    slot_count: u32,
    open: Option<&[u16]>,
    input: NewEntry,
) -> Result<ValidEntry, PlanningErrors> {
    let mut errors = Vec::new();
    let pseudo = input.pseudo.trim().to_owned();
    if validate::pseudo(&pseudo).is_err() {
        errors.push(("pseudo".into(), PlanningError::PseudoInvalid));
    }
    let server = input.server.filter(|s| !s.is_empty());
    if let Some(id) = &server
        && !reference.servers.iter().any(|s| s.enabled && &s.id == id)
    {
        errors.push(("server".into(), PlanningError::ReferenceUnknown));
    }
    let class = input.class.filter(|c| !c.is_empty());
    if let Some(id) = &class
        && !reference.classes.iter().any(|c| c.enabled && &c.id == id)
    {
        errors.push(("class".into(), PlanningError::ReferenceUnknown));
    }
    if validate::note(&input.comment).is_err() {
        errors.push(("comment".into(), PlanningError::NoteInvalid));
    }
    let max = i64::from(cell_count(day_count, slot_count));
    let mut cells = BTreeSet::new();
    for c in &input.cells {
        // Borné par `max` ≤ 1344.
        let closed = open.is_some_and(|o| o.binary_search(&(*c as u16)).is_err());
        if !(0..max).contains(c) || closed {
            errors.push(("cells".into(), PlanningError::CellsInvalid));
            break;
        }
        cells.insert(*c as u16);
    }
    if !errors.is_empty() {
        return Err(errors);
    }
    Ok(ValidEntry {
        pseudo,
        server,
        class,
        comment: input.comment,
        cells: cells.into_iter().collect(),
    })
}

/// Forme stockée des cases : indices décimaux séparés par des virgules, triés.
pub fn encode_cells(cells: &[u16]) -> String {
    cells
        .iter()
        .map(u16::to_string)
        .collect::<Vec<_>>()
        .join(",")
}

/// Relit la forme stockée ; une valeur illisible est ignorée (la base n'en contient pas).
pub fn decode_cells(raw: &str) -> Vec<u16> {
    raw.split(',').filter_map(|s| s.parse().ok()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::reference::{
        Class, Faction, FactionEntry, Factions, Instance, InstanceKind, Label, Region, Server,
    };

    fn label(s: &str) -> Label {
        Label {
            en: s.into(),
            fr: None,
        }
    }

    fn reference() -> ReferenceSet {
        ReferenceSet {
            regions: vec![Region {
                id: "eu".into(),
                label: label("Europe"),
                enabled: true,
            }],
            factions: Factions {
                elyos: FactionEntry {
                    label: label("Élyséens"),
                },
                asmodian: FactionEntry {
                    label: label("Asmodiens"),
                },
            },
            servers: vec![Server {
                id: "s1".into(),
                region: "eu".into(),
                faction: Faction::Elyos,
                tag: "S1".into(),
                label: label("S1"),
                enabled: true,
            }],
            room_label_charset: String::new(),
            room_label_max: 0,
            instances: vec![Instance {
                id: "ludra".into(),
                kind: InstanceKind::Sanctuary,
                parties: 2,
                party_size: 5,
                duration_min: 120,
                cross_faction: true,
                room_label: "x".into(),
                label: label("Ludra"),
                enabled: true,
            }],
            classes: vec![Class {
                id: "cleric".into(),
                role: "heal".into(),
                default_min: 0,
                default_max: 2,
                icon: None,
                color: None,
                label: label("Clerc"),
                enabled: true,
            }],
            roles: vec![],
        }
    }

    fn ts(s: &str) -> Timestamp {
        s.parse().unwrap()
    }

    fn planning(slot_count: i64, start: &str) -> NewPlanning {
        NewPlanning {
            details: NewDetails::default(),
            recurring: false,
            grid_start: ts(start),
            day_count: 7,
            slot_count,
            open_cells: None,
            session_minutes: None,
            start_cells: None,
        }
    }

    #[test]
    fn grid_bounds() {
        let r = reference();
        assert!(validate_new_planning(&r, planning(1, "2026-11-28T17:00:00Z")).is_ok());
        assert!(validate_new_planning(&r, planning(96, "2026-11-28T17:45:00Z")).is_ok());
        for (n, start) in [
            (0, "2026-11-28T17:00:00Z"),
            (97, "2026-11-28T17:00:00Z"),
            (4, "2026-11-28T17:10:00Z"),
        ] {
            assert!(
                validate_new_planning(&r, planning(n, start)).is_err(),
                "{n} {start}"
            );
        }
    }

    #[test]
    fn open_cells_rules() {
        let r = reference();
        let mut p = planning(4, "2026-11-28T17:00:00Z");
        p.open_cells = Some(vec![5, 1, 1]);
        assert_eq!(
            validate_new_planning(&r, p.clone()).unwrap().open_cells,
            Some(vec![1, 5])
        );
        // Toutes ouvertes : rien à retenir.
        p.open_cells = Some((0..28).collect());
        assert_eq!(
            validate_new_planning(&r, p.clone()).unwrap().open_cells,
            None
        );
        for bad in [vec![], vec![28], vec![-1]] {
            p.open_cells = Some(bad.clone());
            let errs = validate_new_planning(&r, p.clone()).unwrap_err();
            assert_eq!(errs[0].1, PlanningError::OpenCellsInvalid, "{bad:?}");
        }

        let entry = |cells| NewEntry {
            pseudo: "Kael".into(),
            cells,
            ..Default::default()
        };
        let open = [1u16, 5];
        assert!(validate_entry(&r, 7, 4, Some(&open), entry(vec![5, 1])).is_ok());
        let closed = validate_entry(&r, 7, 4, Some(&open), entry(vec![2])).unwrap_err();
        assert_eq!(closed[0].1, PlanningError::CellsInvalid);
    }

    #[test]
    fn session_minutes_rules() {
        let r = reference();
        let mut p = planning(4, "2026-11-28T17:00:00Z");
        p.session_minutes = Some(120);
        assert_eq!(
            validate_new_planning(&r, p.clone())
                .unwrap()
                .session_minutes,
            Some(120)
        );
        for bad in [0, 10, 125, 735, -15] {
            p.session_minutes = Some(bad);
            let errs = validate_new_planning(&r, p.clone()).unwrap_err();
            assert_eq!(errs[0].1, PlanningError::SessionMinutesInvalid, "{bad}");
        }
    }

    #[test]
    fn start_cells_rules() {
        let r = reference();
        // 7 jours × 12 cases de 15 min (3 h), raid de 2 h = 8 cases : débuts possibles 0 à 4.
        let mut p = planning(12, "2026-11-28T15:00:00Z");
        p.session_minutes = Some(120);
        p.start_cells = Some(vec![4, 0, 12]);
        assert_eq!(
            validate_new_planning(&r, p.clone()).unwrap().start_cells,
            Some(vec![0, 4, 12])
        );
        for bad in [vec![], vec![5], vec![84]] {
            p.start_cells = Some(bad.clone());
            let errs = validate_new_planning(&r, p.clone()).unwrap_err();
            assert_eq!(errs[0].1, PlanningError::StartCellsInvalid, "{bad:?}");
        }
        // Une case fermée dans la durée du raid.
        p.open_cells = Some((0..7).chain(8..84).collect());
        p.start_cells = Some(vec![0]);
        assert!(validate_new_planning(&r, p.clone()).is_err());
        // Sans durée de séance.
        p.open_cells = None;
        p.session_minutes = None;
        assert!(validate_new_planning(&r, p).is_err());
    }

    #[test]
    fn remap_follows_real_time() {
        // Ancienne grille : 1 jour de 4 cases de 30 min à 17:00. Nouvelle : 2 jours de 8 cases de
        // 15 min à 17:30, le jour 0 fermé après 18:00.
        let old = GridShape {
            grid_start: ts("2026-11-28T17:00:00Z"),
            day_count: 1,
            slot_count: 4,
            slot_minutes: 30,
            span_minutes: 30,
        };
        let new = ValidGrid {
            recurring: false,
            grid_start: ts("2026-11-28T17:30:00Z"),
            day_count: 2,
            slot_count: 8,
            open_cells: Some((0..2).chain(8..16).collect()),
            session_minutes: Some(30),
            start_cells: Some(vec![0]),
        };
        // 17:00 hors grille ; 17:30 → 0 et 1 ; 18:00 fermé ; 18:30 fermé.
        assert_eq!(remap_cells(old, &new, &[0, 1, 2, 3]), [0, 1]);
        // Séance cochée à 17:00 pour 1 h : couvre 17:30 → 0 et 1.
        let session = GridShape {
            span_minutes: 60,
            ..old
        };
        assert_eq!(remap_cells(session, &new, &[0]), [0, 1]);
    }

    #[test]
    fn details_rules() {
        let r = reference();
        let mut p = planning(4, "2026-11-28T17:00:00Z");
        p.details = NewDetails {
            title: "a".repeat(61),
            instance: Some("nope".into()),
            note: "voir https://x".into(),
            discord_url: Some("http://discord.gg/x".into()),
        };
        let errs = validate_new_planning(&r, p).unwrap_err();
        let paths: Vec<_> = errs.iter().map(|(p, _)| p.as_str()).collect();
        assert_eq!(paths, ["title", "instance", "note", "discordUrl"]);

        let mut ok = planning(4, "2026-11-28T17:00:00Z");
        ok.details.title = "  Ludra du week-end ".into();
        ok.details.instance = Some("ludra".into());
        let v = validate_new_planning(&r, ok).unwrap();
        assert_eq!(v.details.title, "Ludra du week-end");
    }

    #[test]
    fn entry_cells_sorted_and_bounded() {
        let r = reference();
        let e = validate_entry(
            &r,
            7,
            4,
            None,
            NewEntry {
                pseudo: "Kael".into(),
                server: Some("s1".into()),
                class: Some("cleric".into()),
                cells: vec![27, 3, 3, 0],
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(e.cells, [0, 3, 27]);
        assert_eq!(decode_cells(&encode_cells(&e.cells)), e.cells);
        assert!(decode_cells("").is_empty());

        let bad = validate_entry(
            &r,
            7,
            4,
            None,
            NewEntry {
                pseudo: "Kael".into(),
                cells: vec![28],
                ..Default::default()
            },
        );
        assert_eq!(bad.unwrap_err()[0].1, PlanningError::CellsInvalid);
    }

    #[test]
    fn entry_fields() {
        let r = reference();
        let errs = validate_entry(
            &r,
            7,
            4,
            None,
            NewEntry {
                pseudo: "Kael 2".into(),
                server: Some("zz".into()),
                class: Some("zz".into()),
                comment: "www.x".into(),
                cells: vec![],
            },
        )
        .unwrap_err();
        let paths: Vec<_> = errs.iter().map(|(p, _)| p.as_str()).collect();
        assert_eq!(paths, ["pseudo", "server", "class", "comment"]);
        // Sans serveur ni classe ni case : admis.
        assert!(
            validate_entry(
                &r,
                7,
                4,
                None,
                NewEntry {
                    pseudo: "Kael".into(),
                    ..Default::default()
                }
            )
            .is_ok()
        );
    }
}
