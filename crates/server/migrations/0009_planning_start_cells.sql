-- Plannings de raid : heures où le raid peut commencer (indices de cases, triés, séparés par des
-- virgules). Avec `session_minutes` (durée du raid), les joueurs cochent leurs dispos libres et
-- l'outil cherche le début qui convient au plus grand nombre. NULL = pas de fenêtre de début.
ALTER TABLE plannings ADD COLUMN start_cells TEXT;
