-- Cases d'un quart d'heure : `slot_minutes` admet 15 (nouveaux plannings) ou 30 (plannings créés
-- avant), `slot_count` monte à 96. SQLite ne modifie pas une contrainte CHECK : la table est
-- reconstruite. sqlx passe chaque migration SQLite dans une transaction, où `PRAGMA foreign_keys`
-- est sans effet ; supprimer `plannings` effacerait alors les inscriptions en cascade. Les
-- inscriptions sont donc mises de côté, leur table supprimée d'abord, puis tout est recréé et recopié.
-- Les inscriptions gardent leurs indices : une case reste une case de `slot_minutes` de son planning.
CREATE TEMP TABLE planning_entries_keep AS SELECT * FROM planning_entries;
DROP TABLE planning_entries;

CREATE TEMP TABLE plannings_keep AS SELECT * FROM plannings;
DROP TABLE plannings;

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
    slot_count INTEGER NOT NULL CHECK (slot_count BETWEEN 1 AND 96),
    slot_minutes INTEGER NOT NULL CHECK (slot_minutes IN (15, 30)),
    -- Cases ouvertes (0006) ; NULL = toutes.
    open_cells TEXT,
    created_at TEXT NOT NULL CHECK (length(created_at) = 20),
    updated_at TEXT NOT NULL CHECK (length(updated_at) = 20)
) STRICT;

INSERT INTO plannings (id, organizer_hash, title, instance, note, discord_url, recurring,
    grid_start, day_count, slot_count, slot_minutes, open_cells, created_at, updated_at)
SELECT id, organizer_hash, title, instance, note, discord_url, recurring,
    grid_start, day_count, slot_count, slot_minutes, open_cells, created_at, updated_at
FROM plannings_keep;

-- Même définition qu'en 0005.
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

INSERT INTO planning_entries (id, planning_id, edit_hash, pseudo, server, class, comment, cells,
    created_at, updated_at)
SELECT id, planning_id, edit_hash, pseudo, server, class, comment, cells, created_at, updated_at
FROM planning_entries_keep;

CREATE INDEX planning_entries_planning_id ON planning_entries (planning_id);

DROP TABLE plannings_keep;
DROP TABLE planning_entries_keep;
