-- Plannings de disponibilités : indépendants des événements, sans expiration. Chaque planning a un
-- lien organisateur, chaque inscription un lien personnel ; seuls les `SHA-256` des secrets sont
-- stockés (même règle que `links`, AD-3), dans la ligne de l'objet qu'ils ouvrent. La grille est en
-- UTC : case `d × slot_count + r` = `grid_start + d jours + r × slot_minutes` (`domain::planning`).
CREATE TABLE plannings (
    id TEXT PRIMARY KEY CHECK (length(id) = 22),
    organizer_hash BLOB NOT NULL UNIQUE CHECK (length(organizer_hash) = 32),
    title TEXT NOT NULL DEFAULT '',
    instance TEXT,
    note TEXT NOT NULL DEFAULT '',
    discord_url TEXT,
    recurring INTEGER NOT NULL CHECK (recurring IN (0, 1)),
    grid_start TEXT NOT NULL CHECK (length(grid_start) = 20),
    day_count INTEGER NOT NULL CHECK (day_count BETWEEN 1 AND 14),
    slot_count INTEGER NOT NULL CHECK (slot_count BETWEEN 1 AND 48),
    slot_minutes INTEGER NOT NULL CHECK (slot_minutes = 30),
    created_at TEXT NOT NULL CHECK (length(created_at) = 20),
    updated_at TEXT NOT NULL CHECK (length(updated_at) = 20)
) STRICT;

-- `cells` : indices décimaux triés, séparés par des virgules ; vide = aucune case.
CREATE TABLE planning_entries (
    id TEXT PRIMARY KEY CHECK (length(id) = 22),
    planning_id TEXT NOT NULL REFERENCES plannings (id) ON DELETE CASCADE,
    edit_hash BLOB NOT NULL UNIQUE CHECK (length(edit_hash) = 32),
    pseudo TEXT NOT NULL,
    server TEXT,
    class TEXT,
    comment TEXT NOT NULL DEFAULT '',
    cells TEXT NOT NULL,
    created_at TEXT NOT NULL CHECK (length(created_at) = 20),
    updated_at TEXT NOT NULL CHECK (length(updated_at) = 20)
) STRICT;

CREATE INDEX planning_entries_planning_id ON planning_entries (planning_id);
