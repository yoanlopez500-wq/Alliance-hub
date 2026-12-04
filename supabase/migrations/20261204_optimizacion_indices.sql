-- ============================================================
-- AllianceHub — optimizacion backend (indices + RPC rankings)
-- Fecha: 2026-12-04. Solo rendimiento, sin cambio de comportamiento.
--
-- Verificado contra la BD en vivo (proyecto Supremacy_proyect) en
-- modo solo lectura antes de escribir esta migracion:
--  * Los 4 indices/constraint duplicados de la seccion 1 existen.
--  * Las 6 columnas de la seccion 2 existen y NO tenian indice.
--  * match_results(player_id, kills, deaths) no existia.
--  * public_rankings_view existe con las columnas que usa la RPC.
--
-- Que NO hace esta migracion (a proposito):
--  * No borra ningun otro indice ni cambia ninguna politica RLS.
--  * No crea vistas materializadas ni cambia ninguna vista existente.
--  * No toca el frontend: la RPC get_rankings_summary queda creada
--    y disponible, pero RankingsPage sigue leyendo
--    public_rankings_view como hasta ahora.
-- ============================================================

-- ---------- 1) Eliminar indices duplicados (solo estos 4) ----------
-- Cada par tenia dos estructuras identicas; se conserva la primera /
-- la que ya esta en el historial de migraciones del repo.

-- admin_invites(code): se conserva el UNIQUE admin_invites_code_key1,
-- que ya hace cumplir la unicidad y sirve las mismas busquedas.
DROP INDEX IF EXISTS public.admin_invites_code_idx;

-- alliance_officers(alliance_id) WHERE is_active = true: identico a
-- alliance_officers_alliance_idx (creado en 20261002_no_server.sql).
-- Se conserva ese y se borra el duplicado.
DROP INDEX IF EXISTS public.idx_alliance_officers_alliance;

-- match_results(match_id, player_id): OJO, unique_match_player NO es
-- un indice suelto, es el indice que respalda una constraint UNIQUE
-- (por eso aqui va DROP CONSTRAINT y no DROP INDEX: un DROP INDEX
-- directo fallaria). La unicidad sigue garantizada por la constraint
-- gemela match_results_match_id_player_id_key, con las mismas columnas.
ALTER TABLE public.match_results
  DROP CONSTRAINT IF EXISTS unique_match_player;

-- player_strikes(match_id): identico a player_strikes_match_id_idx.
-- Se conserva ese y se borra el duplicado.
DROP INDEX IF EXISTS public.idx_player_strikes_match;

-- ---------- 2) Indices en claves foraneas sin indice ----------
CREATE INDEX IF NOT EXISTS idx_matches_rules_alliance_id
  ON public.matches (rules_alliance_id);
CREATE INDEX IF NOT EXISTS idx_matches_winner_alliance_id
  ON public.matches (winner_alliance_id);
CREATE INDEX IF NOT EXISTS idx_player_strikes_applied_by
  ON public.player_strikes (applied_by);
CREATE INDEX IF NOT EXISTS idx_player_strikes_report_id
  ON public.player_strikes (report_id);
CREATE INDEX IF NOT EXISTS idx_strike_types_rule_section_id
  ON public.strike_types (rule_section_id);
CREATE INDEX IF NOT EXISTS idx_player_reports_resolved_by
  ON public.player_reports (resolved_by);

-- ---------- 3) Indice covering para el ranking por jugador ----------
-- public_rankings_view agrupa match_results por player_id y suma
-- kills/deaths; este indice cubre esa agregacion sin ir a la tabla.
CREATE INDEX IF NOT EXISTS idx_match_results_player_kills_deaths
  ON public.match_results (player_id, kills, deaths);

-- ---------- 4) RPC get_rankings_summary (solo lectura) ----------
-- Devuelve el mismo resumen por jugador que hoy calcula el cliente
-- en RankingsPage a partir de public_rankings_view: SUM(kills),
-- SUM(deaths) y COUNT(*) por jugador, con su usuario y alianza
-- actuales. Lee directamente de la vista, asi no duplica su logica
-- (join con match_registrations, solo partidas oficiales) y no puede
-- desviarse de ella si la vista cambia.
-- Orden por defecto: total_kills descendente.
-- p_limit NULL (valor por defecto) = sin limite.
-- SECURITY DEFINER + STABLE, como las demas RPC de lectura del repo.
-- NO conectada al frontend: RankingsPage sigue usando la vista.
CREATE OR REPLACE FUNCTION public.get_rankings_summary(p_limit integer DEFAULT NULL)
RETURNS TABLE (
  player_id bigint,
  current_username text,
  current_alliance_id uuid,
  alliance_name text,
  alliance_tag text,
  total_kills bigint,
  total_deaths bigint,
  games_played bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
  SELECT v.player_id, v.current_username, v.current_alliance_id,
         v.alliance_name, v.alliance_tag,
         v.total_kills, v.total_deaths, v.games_played
  FROM public.public_rankings_view v
  ORDER BY v.total_kills DESC
  LIMIT p_limit;
$function$;

COMMENT ON FUNCTION public.get_rankings_summary(integer) IS
  'Resumen de ranking por jugador (mismo SUM(kills), SUM(deaths) y COUNT que public_rankings_view). Solo lectura. Sin cablear al frontend todavia.';

-- La vista ya es legible por el cliente publico; la RPC hereda ese acceso.
GRANT EXECUTE ON FUNCTION public.get_rankings_summary(integer) TO anon, authenticated;
