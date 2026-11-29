-- Plannings à séances : durée d'une séance ; les cases ouvertes (`open_cells`) en sont les heures de
-- début et chaque joueur coche les séances qu'il peut faire. NULL = planning de dispos libres.
ALTER TABLE plannings ADD COLUMN session_minutes INTEGER
    CHECK (session_minutes IS NULL OR (session_minutes BETWEEN 15 AND 720 AND session_minutes % 15 = 0));
