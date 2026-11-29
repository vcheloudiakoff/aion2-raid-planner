-- Créneaux propres à chaque jour : la grille couvre l'union des plages, `open_cells` liste les cases
-- ouvertes (indices décimaux triés, séparés par des virgules, comme `planning_entries.cells`).
-- NULL = toutes les cases sont ouvertes (plannings créés avant).
ALTER TABLE plannings ADD COLUMN open_cells TEXT;
