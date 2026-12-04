-- Seguridad M1, M2, M3, M5 (3 dic 2026, plan de mitigacion)
-- Sin cambiar el flujo: solo se achica quien puede borrar o insertar.
-- M1: un oficial podia borrar a otros oficiales de su alianza (el USING de
--     alliance_officers_leader_manage incluia is_alliance_manager; en DELETE
--     solo manda el USING). Se parte por comando: borrar solo el lider.
-- M2: cualquiera sin login podia borrar solicitudes de ingreso pendientes.
-- M3: cualquiera sin login podia borrar todas las suscripciones push
--     (DELETE con qual=true). Ahora solo el dueno (via RPC, el endpoint ES la
--     prueba) o el staff. El flujo de suscribirse/desubscribirse sigue igual.
-- M5: insertar resultados pedia menos que editarlos/borrarlos. Ahora insertar
--     pide lo mismo: lider verificado de la partida (o staff).

-- ============ M1: borrar oficiales solo lo hace el lider ============
DROP POLICY IF EXISTS alliance_officers_leader_manage ON public.alliance_officers;
CREATE POLICY alliance_officers_leader_manage_select ON public.alliance_officers
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.admin_users au
      WHERE au.id = auth.uid() AND au.status = 'active'
        AND au.role = 'alliance_leader' AND au.alliance_id = alliance_officers.alliance_id
    )
    OR public.is_alliance_manager(alliance_officers.alliance_id)
  );
CREATE POLICY alliance_officers_leader_manage_insert ON public.alliance_officers
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.admin_users au
      WHERE au.id = auth.uid() AND au.status = 'active'
        AND au.role = 'alliance_leader' AND au.alliance_id = alliance_officers.alliance_id
    )
  );
CREATE POLICY alliance_officers_leader_manage_update ON public.alliance_officers
  FOR UPDATE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.admin_users au
      WHERE au.id = auth.uid() AND au.status = 'active'
        AND au.role = 'alliance_leader' AND au.alliance_id = alliance_officers.alliance_id
    )
    OR public.is_alliance_manager(alliance_officers.alliance_id)
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.admin_users au
      WHERE au.id = auth.uid() AND au.status = 'active'
        AND au.role = 'alliance_leader' AND au.alliance_id = alliance_officers.alliance_id
    )
  );
CREATE POLICY alliance_officers_leader_manage_delete ON public.alliance_officers
  FOR DELETE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.admin_users au
      WHERE au.id = auth.uid() AND au.status = 'active'
        AND au.role = 'alliance_leader' AND au.alliance_id = alliance_officers.alliance_id
    )
  );

-- ============ M2: borrar solicitudes solo staff o colider verificado ============
DROP POLICY IF EXISTS alliance_memberships_delete_own_request ON public.alliance_memberships;
CREATE POLICY alliance_memberships_delete_own_request ON public.alliance_memberships
  FOR DELETE TO authenticated
  USING (public.is_staff() OR public.is_verified_alliance_coleader(alliance_id));

-- ============ M3: desuscribirse solo con tu propio endpoint ============
-- La posesion del endpoint ES la prueba: es una URL larga y aleatoria que
-- solo tiene el navegador suscrito. El DELETE directo queda solo para staff;
-- el flujo normal ya usaba la RPC delete_push_subscription (que borra solo
-- ese endpoint exacto) y el frontend pasa a usar solo esa RPC.
DROP POLICY IF EXISTS push_subscriptions_delete_public ON public.push_subscriptions;

-- ============ L4: crear jugadores solo lo hace el staff o el login ============
-- player_login ya crea la fila del jugador con SECURITY DEFINER, asi que el
-- INSERT directo desde el cliente no hace falta para entrar. Queda solo para
-- el staff (AdminMatchDetailPage crea jugadores al registrar a mano).
DROP POLICY IF EXISTS players_insert ON public.players;
CREATE POLICY players_insert ON public.players
  FOR INSERT TO authenticated
  WITH CHECK (public.is_staff() AND status = 'active' AND current_alliance_id IS NULL);

DROP POLICY IF EXISTS match_results_insert ON public.match_results;
CREATE POLICY match_results_insert ON public.match_results
  FOR INSERT TO authenticated
  WITH CHECK (public.is_staff() OR (public.is_internal_match(match_id) AND public.is_verified_match_coleader(match_id)));

DROP POLICY IF EXISTS match_result_units_insert ON public.match_result_units;
CREATE POLICY match_result_units_insert ON public.match_result_units
  FOR INSERT TO authenticated
  WITH CHECK (public.is_staff() OR (public.is_internal_match(match_id) AND public.is_verified_match_coleader(match_id)));
