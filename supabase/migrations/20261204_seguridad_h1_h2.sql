-- Seguridad H1 + H2 (3 dic 2026, plan de mitigacion)
-- H1: get_player_invite regalaba codigos sin login; get_player_invite_status
--     devolvia el codigo a cualquiera que conociera un player_id.
-- H2: is_admin() / is_active_admin() eran verdad para CUALQUIER lider activo,
--     verificado o no, y 28 politicas RLS (mas varias con EXISTS en linea) les
--     daban poderes de staff. Se separan "lider" y "staff": solo
--     superadmin / event_admin / moderator son staff (igual que is_staff()).
-- No cambia el login sin contrasena ni como se consiguen lider/oficial/invites.
-- Los lideres conservan sus politicas acotadas a su alianza
-- (is_verified_alliance_*, is_alliance_leader/co_leader, is_match_coleader).

-- ============ H2: is_admin() e is_active_admin() solo para staff ============
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
AS $function$
BEGIN
    RETURN EXISTS (
        SELECT 1 FROM public.admin_users
        WHERE id = auth.uid() AND status = 'active'
          AND role IN ('superadmin', 'event_admin', 'moderator')
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.is_active_admin()
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.admin_users
    WHERE id = auth.uid()
      AND status = 'active'
      AND role IN ('superadmin', 'event_admin', 'moderator')
  );
$function$;

-- Las 28 politicas que usan is_admin()/is_active_admin() heredan el arreglo:
-- admin_audit_log_staff_insert, admin_users_select_admin, duel_teams_admin_all,
-- alliance_memberships_insert_admin, alliance_officers_admin_all,
-- chat_channels_read_admin, chat_messages_delete/insert/select_admin,
-- chat_reports_admin_only/select_admin, direct_messages_insert/select/update_admin,
-- leader_transfer_log_admin_all, match_registrations_admin_all,
-- match_types_write_admin, matches_insert_admin, evidence_select_admin,
-- player_notes_insert/select, player_reports_select/update_admin,
-- push_log_admin_read, push_subscriptions_admin_all, rule_sections_write_admin,
-- strike_types_write_admin, training_progress_admin_all.
-- Todas son *_admin/*_staff: ninguna es el acceso propio de un lider a su
-- alianza (ese va por is_verified_alliance_*, is_alliance_leader/co_leader).
-- direct_messages_select_own/update_own tenian ademas una condicion
-- tautologica (is_admin() AND (... OR is_admin()) = is_admin()): se reescriben
-- para que un admin vea solo sus propios mensajes, y el staff todos.
DROP POLICY IF EXISTS direct_messages_select_own ON public.direct_messages;
CREATE POLICY direct_messages_select_own ON public.direct_messages
  FOR SELECT TO authenticated
  USING (sender_admin_id = auth.uid() OR recipient_admin_id = auth.uid() OR public.is_staff());

DROP POLICY IF EXISTS direct_messages_update_own ON public.direct_messages;
CREATE POLICY direct_messages_update_own ON public.direct_messages
  FOR UPDATE TO authenticated
  USING (recipient_admin_id = auth.uid() OR public.is_staff())
  WITH CHECK (recipient_admin_id = auth.uid() OR public.is_staff());

-- ============ H2 (continuacion): politicas con EXISTS en linea, sin rol ============
-- Mismo agujero que is_admin() pero escrito a mano: cualquier admin_users activo
-- (incluido un lider sin verificar) pasaba. Todas son *_admin: solo staff.
DROP POLICY IF EXISTS alliance_leader_requests_delete_admin ON public.alliance_leader_requests;
CREATE POLICY alliance_leader_requests_delete_admin ON public.alliance_leader_requests
  FOR DELETE TO authenticated USING (public.is_staff());

DROP POLICY IF EXISTS alliance_leader_requests_update_admin ON public.alliance_leader_requests;
CREATE POLICY alliance_leader_requests_update_admin ON public.alliance_leader_requests
  FOR UPDATE TO authenticated USING (public.is_staff()) WITH CHECK (public.is_staff());

DROP POLICY IF EXISTS alliances_insert_admin ON public.alliances;
CREATE POLICY alliances_insert_admin ON public.alliances
  FOR INSERT TO authenticated WITH CHECK (public.is_staff());

DROP POLICY IF EXISTS app_settings_insert_admin ON public.app_settings;
CREATE POLICY app_settings_insert_admin ON public.app_settings
  FOR INSERT TO authenticated WITH CHECK (public.is_staff());

DROP POLICY IF EXISTS app_settings_update_admin ON public.app_settings;
CREATE POLICY app_settings_update_admin ON public.app_settings
  FOR UPDATE TO authenticated USING (public.is_staff()) WITH CHECK (public.is_staff());

DROP POLICY IF EXISTS match_registrations_delete_admin ON public.match_registrations;
CREATE POLICY match_registrations_delete_admin ON public.match_registrations
  FOR DELETE TO authenticated USING (public.is_staff());

DROP POLICY IF EXISTS match_registrations_update_admin ON public.match_registrations;
CREATE POLICY match_registrations_update_admin ON public.match_registrations
  FOR UPDATE TO authenticated USING (public.is_staff()) WITH CHECK (public.is_staff());

DROP POLICY IF EXISTS players_update_admin ON public.players;
CREATE POLICY players_update_admin ON public.players
  FOR UPDATE TO authenticated USING (public.is_staff()) WITH CHECK (public.is_staff());

-- Storage: evidence_delete/update_admin ni siquiera pedian status='active'.
DROP POLICY IF EXISTS evidence_delete_admin ON storage.objects;
CREATE POLICY evidence_delete_admin ON storage.objects
  FOR DELETE TO authenticated USING (bucket_id = 'evidence' AND public.is_staff());

DROP POLICY IF EXISTS evidence_update_admin ON storage.objects;
CREATE POLICY evidence_update_admin ON storage.objects
  FOR UPDATE TO authenticated USING (bucket_id = 'evidence' AND public.is_staff())
  WITH CHECK (bucket_id = 'evidence' AND public.is_staff());

DROP POLICY IF EXISTS report_evidence_admin_delete ON storage.objects;
CREATE POLICY report_evidence_admin_delete ON storage.objects
  FOR DELETE TO authenticated USING (bucket_id = 'report-evidence' AND public.is_staff());

-- ============ H1: get_player_invite solo para quien lo genero o staff ============
-- Nadie en el codigo llama a esta funcion (los signups usan service_role
-- directo sobre admin_invites; la pagina de invites lee la tabla con RLS).
-- Se cierra en dos capas: la funcion solo devuelve filas al staff o al lider
-- que genero el codigo (created_by o lider de esa alianza), y anon deja de
-- poder ejecutarla.
CREATE OR REPLACE FUNCTION public.get_player_invite(p_player_id bigint)
RETURNS TABLE(code text, role text, alliance_id uuid, created_at timestamp with time zone)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT (
    public.is_staff()
    OR EXISTS (
      SELECT 1 FROM public.admin_invites ai
      WHERE ai.player_id = p_player_id AND ai.created_by = auth.uid()
    )
    OR EXISTS (
      SELECT 1 FROM public.admin_invites ai
      JOIN public.admin_users au ON au.alliance_id = ai.alliance_id
      WHERE ai.player_id = p_player_id AND au.id = auth.uid()
        AND au.status = 'active' AND au.role = 'alliance_leader'
    )
  ) THEN
    RETURN;
  END IF;
  RETURN QUERY
  SELECT ai.code, ai.role, ai.alliance_id, ai.created_at
  FROM public.admin_invites ai
  WHERE ai.player_id = p_player_id AND ai.used = false
    AND (ai.expires_at IS NULL OR ai.expires_at > now())
  ORDER BY ai.created_at DESC
  LIMIT 1;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.get_player_invite(bigint) FROM anon;

-- get_player_invite_status: la pagina de solicitud de liderazgo muestra el
-- codigo al solicitante aprobado. El codigo solo se devuelve si quien llama
-- prueba ser ese jugador (token de sesion ah_ via player_tokens) o es staff /
-- el lider que genero el codigo. Sin prueba, se devuelve el estado
-- (role/used/expires) con code NULL: la pagina sigue distinguiendo los casos,
-- pero nadie cosecha codigos ajenos con solo conocer un player_id.
DROP FUNCTION IF EXISTS public.get_player_invite_status(bigint);
CREATE OR REPLACE FUNCTION public.get_player_invite_status(p_player_id bigint, p_token text DEFAULT NULL)
RETURNS TABLE(code text, role text, used boolean, expires_at timestamp with time zone, expired boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_can_see_code boolean;
BEGIN
  v_can_see_code := public.is_staff()
    OR EXISTS (
      SELECT 1 FROM public.player_tokens pt
      WHERE pt.token = p_token AND pt.player_id = p_player_id
    )
    OR EXISTS (
      SELECT 1 FROM public.admin_invites ai
      WHERE ai.player_id = p_player_id AND ai.created_by = auth.uid()
    )
    OR EXISTS (
      SELECT 1 FROM public.admin_invites ai
      JOIN public.admin_users au ON au.alliance_id = ai.alliance_id
      WHERE ai.player_id = p_player_id AND au.id = auth.uid()
        AND au.status = 'active' AND au.role = 'alliance_leader'
    );
  RETURN QUERY
  SELECT
    CASE WHEN v_can_see_code THEN ai.code ELSE NULL END,
    ai.role, ai.used, ai.expires_at,
    (ai.expires_at IS NOT NULL AND ai.expires_at <= now()) AS expired
  FROM public.admin_invites ai
  WHERE ai.player_id = p_player_id
  ORDER BY ai.created_at DESC
  LIMIT 1;
END;
$function$;
