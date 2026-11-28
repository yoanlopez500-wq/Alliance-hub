-- Multi-partida para plataformas aliadas: un evento/competición del
-- Batallón puede tener VARIAS partidas de Supremacy 1914 (una por grupo/
-- ronda). external_game_data pasa de 1 fila por evento (PK en
-- external_game_id) a una fila por (evento, game_id), clave compuesta.
-- Las filas existentes (1 game_id) siguen siendo válidas sin migración de
-- datos. Escritura sigue siendo exclusiva de partner-game-sync.

alter table public.external_game_data drop constraint external_game_data_pkey;
alter table public.external_game_data add primary key (external_game_id, game_id);

-- Sin cambios de RLS/grants: la tabla sigue sin politicas y sin grants a
-- anon/authenticated (solo service role via la edge function).
