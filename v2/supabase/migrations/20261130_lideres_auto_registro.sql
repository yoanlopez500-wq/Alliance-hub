-- ============================================================================
-- AllianceHub — auto-registro de líderes: Fase 0 + Fase 2/3 (Supabase)
-- Fecha: 2026-11-30
-- Proyecto: Supremacy_proyect (qkccyjegkgjzwoxytnqp)
-- Plan: ~/workspace/alliancehub-lideres-auto-registro-analisis-2026-11-30.md
-- Solo Supabase. No toca GitHub ni el frontend.
--
-- Contenido:
--  A. Columnas de verificación (admin_users, alliances) + slug + display_title
--  B. Funciones: normalización/slug, is_verified_leader, is_unverified_leader,
--     alliance_has_verified_leader, is_verified_alliance_coleader,
--     is_verified_alliance_actor, is_verified_match_coleader
--  C. Revisión de is_alliance_manager (moderador con alianza solo gestiona la
--     suya; moderador global sin alianza sigue global; superadmin/event_admin
--     siguen globales; hoy NO existe ningún moderator, así que nada se rompe)
--  D. Triggers en alliances: rellenar slug al crear; blindar cambio de
--     nombre/tag (solo staff o líder verificado) + sincronizar slug autogenerado
--  E. RLS blindado: expulsar, editar resultados, anuncios, invites, alianzas;
--     aprobar/rechazar miembros permitido también a líder/colíder NO verificado
--     de esa alianza. Arreglo de tautologías y de announcements_write_public.
--  F. RPC alliance_remove_member blindada (expulsar solo verificado/staff) y
--     auditoría en alliance_approve_member / alliance_remove_member.
--  G. Tablas nuevas: alliance_similarity_flags, alliance_claims (+ RLS).
--  H. admin_audit_log: índices para la auditoría de Fase 4 (el esquema ya
--     existía; la Edge Function escribirá auto-registro, nombramiento,
--     reclamo y certificación).
--  I. Backfill de verificación (Yoan, 30 nov 2026).
--  J. Eliminación de las 2 alianzas de prueba (dependencias verificadas antes).
--
-- NOTA LGA / Shadow imperium (representación autorizada):
--  Yoan actúa de líder en Los Guerreros Águila y Shadow imperium, pero sus
--  filas en admin_users son superadmin (no alliance_leader). NO se inventan
--  filas alliance_leader falsas. La certificación queda en alliances
--  (verification_status='verified') y en admin_audit_log
--  (action='certify_alliance_representation'). is_verified_leader() devuelve
--  false para esas alianzas POR DISEÑO (no hay fila alliance_leader); no hace
--  falta que devuelva true porque Yoan y los otros superadmin de esas
--  alianzas ya tienen todos los permisos por la vía staff (is_staff()).
-- ============================================================================

-- ============================================================================
-- A. Columnas de verificación
-- ============================================================================

ALTER TABLE public.admin_users
  ADD COLUMN IF NOT EXISTS verification_status text NOT NULL DEFAULT 'unverified'
    CHECK (verification_status IN ('unverified', 'verified', 'rejected')),
  ADD COLUMN IF NOT EXISTS verified_by uuid,
  ADD COLUMN IF NOT EXISTS verified_at timestamptz;

ALTER TABLE public.alliances
  ADD COLUMN IF NOT EXISTS verification_status text NOT NULL DEFAULT 'unverified'
    CHECK (verification_status IN ('unverified', 'verified', 'rejected')),
  ADD COLUMN IF NOT EXISTS slug text;

CREATE INDEX IF NOT EXISTS alliances_slug_idx ON public.alliances (slug);
CREATE INDEX IF NOT EXISTS alliances_verification_status_idx
  ON public.alliances (verification_status);

-- Título libre del colíder/oficial (visible, NO cambia permisos).
-- Ojo: alliance_officers ya tenía una columna `title`; display_title es la
-- nueva columna pedida por el plan. El agente de GitHub decidirá si unifica.
ALTER TABLE public.alliance_officers
  ADD COLUMN IF NOT EXISTS display_title text;

-- ============================================================================
-- B. Funciones: normalización, slug y helpers de verificación
-- ============================================================================

-- Normaliza un nombre: minúsculas, sin tildes, sin espacios de más, sin
-- emojis ni signos (se convierten en separadores). Sin extensiones
-- (unaccent/pg_trgm NO están instaladas en este proyecto).
CREATE OR REPLACE FUNCTION public.normalize_alliance_name(p_name text)
RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path TO 'public'
AS $$
  SELECT coalesce(trim(regexp_replace(
    translate(lower(coalesce(p_name, '')),
      'áéíóúàèìòùâêîôûäëïöüãõñç',
      'aeiouaeiouaeiouaeiouaonc'),
    '[^a-z0-9]+', ' ', 'g')), '')
$$;

-- Slug reutilizable por la Edge Function de auto-registro.
CREATE OR REPLACE FUNCTION public.alliance_slug(p_name text)
RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path TO 'public'
AS $$
  SELECT nullif(replace(public.normalize_alliance_name(p_name), ' ', '-'), '')
$$;

-- ¿Tiene esta alianza un líder de panel certificado?
CREATE OR REPLACE FUNCTION public.alliance_has_verified_leader(p_alliance_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.admin_users au
    WHERE au.alliance_id = p_alliance_id
      AND au.role = 'alliance_leader'
      AND au.status = 'active'
      AND au.verification_status = 'verified'
  );
$$;

-- Líder certificado de esa alianza (el que llama, vía auth.uid()).
CREATE OR REPLACE FUNCTION public.is_verified_leader(p_alliance_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.admin_users au
    WHERE au.id = auth.uid()
      AND au.alliance_id = p_alliance_id
      AND au.role = 'alliance_leader'
      AND au.status = 'active'
      AND au.verification_status = 'verified'
  );
$$;

-- Líder activo de esa alianza que NO está certificado (unverified o rejected).
CREATE OR REPLACE FUNCTION public.is_unverified_leader(p_alliance_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.admin_users au
    WHERE au.id = auth.uid()
      AND au.alliance_id = p_alliance_id
      AND au.role = 'alliance_leader'
      AND au.status = 'active'
      AND au.verification_status IS DISTINCT FROM 'verified'
  );
$$;

-- Líder o colíder (officer role='co_leader') de una alianza CERTIFICADA.
-- El líder no verificado y sus oficiales quedan fuera: sin permisos sensibles.
CREATE OR REPLACE FUNCTION public.is_verified_alliance_coleader(p_alliance_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT public.is_alliance_coleader(p_alliance_id)
     AND public.alliance_has_verified_leader(p_alliance_id);
$$;

-- Actor con permisos sensibles sobre una alianza: staff, líder verificado, o
-- cualquier oficial activo de una alianza certificada (actúa bajo el paraguas
-- del líder verificado). Se usa para anuncios oficiales.
CREATE OR REPLACE FUNCTION public.is_verified_alliance_actor(p_alliance_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT public.is_staff()
      OR public.is_verified_leader(p_alliance_id)
      OR (
        public.alliance_has_verified_leader(p_alliance_id)
        AND EXISTS (
          SELECT 1 FROM public.alliance_officers o
          WHERE o.alliance_id = p_alliance_id
            AND o.auth_user_id = auth.uid()
            AND o.is_active = true
        )
      );
$$;

-- Variante a nivel de partida (para match_results / match_result_units).
CREATE OR REPLACE FUNCTION public.is_verified_match_coleader(p_match_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT public.is_verified_alliance_coleader((
    SELECT alliance_id FROM public.matches WHERE id = p_match_id
  ));
$$;

-- ============================================================================
-- C. Revisión de is_alliance_manager (sin romper nada)
-- Antes: cualquier admin que NO fuera alliance_leader era manager de TODAS
-- las alianzas (incluido un moderator con alliance_id de otra alianza).
-- Ahora: superadmin/event_admin siguen globales; moderator solo su alianza
-- (o global si no tiene alliance_id); líder solo su alianza; oficiales igual.
-- Hoy no existe ningún moderator en admin_users, así que nada cambia en vivo.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.is_alliance_manager(p_alliance_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT EXISTS (
      SELECT 1 FROM public.admin_users au
      WHERE au.id = auth.uid() AND au.status = 'active'
        AND (
          au.role IN ('superadmin', 'event_admin')
          OR (au.role = 'moderator'
              AND (au.alliance_id IS NULL OR au.alliance_id = p_alliance_id))
          OR (au.role = 'alliance_leader' AND au.alliance_id = p_alliance_id)
        )
    )
    OR EXISTS (
      SELECT 1 FROM public.alliance_officers o
      WHERE o.auth_user_id = auth.uid() AND o.alliance_id = p_alliance_id
        AND o.is_active = true
    );
$$;

-- ============================================================================
-- D. Triggers en alliances: slug al crear + blindaje de nombre/tag
-- El guard no se aplica a service_role / SQL directo (auth.uid() IS NULL):
-- eso es backend (Edge Functions, migraciones), no un JWT de usuario.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.alliances_maintain_slug()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.slug IS NULL OR NEW.slug = '' THEN
    NEW.slug := public.alliance_slug(NEW.name);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_alliances_slug_fill ON public.alliances;
CREATE TRIGGER trg_alliances_slug_fill
  BEFORE INSERT ON public.alliances
  FOR EACH ROW EXECUTE FUNCTION public.alliances_maintain_slug();

CREATE OR REPLACE FUNCTION public.alliances_guard_identity_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.name IS DISTINCT FROM OLD.name OR NEW.tag IS DISTINCT FROM OLD.tag THEN
    IF NOT (public.is_staff() OR public.is_verified_leader(OLD.id)) THEN
      RAISE EXCEPTION 'Solo un lider verificado o staff puede cambiar el nombre o tag de la alianza';
    END IF;
    -- Si el slug no se tocó en este UPDATE y era el autogenerado del nombre
    -- anterior, sigue al nombre nuevo. Un slug puesto a mano se respeta.
    IF NEW.slug IS NOT DISTINCT FROM OLD.slug
       AND (OLD.slug IS NULL OR OLD.slug = public.alliance_slug(OLD.name)) THEN
      NEW.slug := public.alliance_slug(NEW.name);
    END IF;
  END IF;
  IF NEW.slug IS NULL OR NEW.slug = '' THEN
    NEW.slug := public.alliance_slug(NEW.name);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_alliances_identity_guard ON public.alliances;
CREATE TRIGGER trg_alliances_identity_guard
  BEFORE UPDATE ON public.alliances
  FOR EACH ROW EXECUTE FUNCTION public.alliances_guard_identity_change();

-- ============================================================================
-- E. RLS blindado
-- ============================================================================

-- --- alliance_announcements: quitar la política pública de escritura -------
-- Hoy `announcements_write_public` (ALL, true) deja escribir/borrar anuncios
-- a CUALQUIERA, incluso anon. Se elimina y la escritura queda solo para
-- staff o actores verificados de esa alianza. Lectura pública se mantiene.
DROP POLICY IF EXISTS announcements_write_public ON public.alliance_announcements;
DROP POLICY IF EXISTS alliance_announcements_write_mgr ON public.alliance_announcements;
CREATE POLICY alliance_announcements_write_verified
  ON public.alliance_announcements FOR ALL
  USING (public.is_staff() OR public.is_verified_alliance_actor(alliance_id))
  WITH CHECK (public.is_staff() OR public.is_verified_alliance_actor(alliance_id));

-- --- admin_invites: generar códigos solo verificado/staff -------------------
-- Se eliminan las 4 políticas viejas, entre ellas `admin_invites_admin_only`
-- (ALL para CUALQUIER admin activo, incluido un líder no verificado de otra
-- alianza, que podía insertar invites hasta de rol superadmin) y
-- `admin_invites_officer_leader` (tautología au.alliance_id = au.alliance_id).
DROP POLICY IF EXISTS admin_invites_admin_only ON public.admin_invites;
DROP POLICY IF EXISTS admin_invites_insert_admin ON public.admin_invites;
DROP POLICY IF EXISTS admin_invites_insert_coleader ON public.admin_invites;
DROP POLICY IF EXISTS admin_invites_officer_leader ON public.admin_invites;

CREATE POLICY admin_invites_staff_all
  ON public.admin_invites FOR ALL
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

-- Un líder/colíder verificado ve los códigos de SU alianza (para reenviar el
-- invite de oficial que generó). Un no verificado no puede generar ni ver.
CREATE POLICY admin_invites_select_own_verified
  ON public.admin_invites FOR SELECT
  USING (public.is_staff() OR public.is_verified_alliance_coleader(alliance_id));

-- Generar códigos: solo líder/colíder verificado de esa alianza, solo para
-- roles officer/co_leader, y solo códigos creados por uno mismo. Los códigos
-- de rol alliance_leader (o superiores) solo los genera staff (vía la
-- política admin_invites_staff_all). La Edge Function usa service_role y no
-- pasa por RLS.
CREATE POLICY admin_invites_insert_verified
  ON public.admin_invites FOR INSERT
  WITH CHECK (
    public.is_verified_alliance_coleader(alliance_id)
    AND role IN ('officer', 'co_leader')
    AND created_by = auth.uid()
  );

-- --- alliance_memberships: expulsar solo verificado/staff ------------------
-- DELETE viejo `alliance_memberships_delete_admin` (is_admin(): CUALQUIER
-- admin activo, incluido un líder no verificado de OTRA alianza) y
-- `alliance_memberships_delete_coleader` (cualquier colíder, verificado o no).
-- Se mantienen: delete_own_request (el jugador retira su propia solicitud
-- pendiente/rechazada) y las políticas de INSERT/SELECT.
DROP POLICY IF EXISTS alliance_memberships_delete_admin ON public.alliance_memberships;
DROP POLICY IF EXISTS alliance_memberships_delete_coleader ON public.alliance_memberships;

CREATE POLICY alliance_memberships_delete_staff
  ON public.alliance_memberships FOR DELETE
  USING (public.is_staff());

CREATE POLICY alliance_memberships_delete_verified
  ON public.alliance_memberships FOR DELETE
  USING (public.is_verified_alliance_coleader(alliance_id) AND role <> 'leader');

-- --- alliance_memberships: aprobar/rechazar también sin verificar ----------
-- Decisión de Yoan (30 nov 2026): aprobar miembros SÍ desde el primer
-- momento; rechazar va con aprobar. Expulsar sigue blindado (arriba).
-- Se reemplazan update_admin (cualquier admin, cualquier cambio, incluso de
-- otra alianza) y update_coleader por: staff todo, y líder/colíder DE ESA
-- alianza solo decidir status approved/rejected (nunca tocar la fila leader).
DROP POLICY IF EXISTS alliance_memberships_update_admin ON public.alliance_memberships;
DROP POLICY IF EXISTS alliance_memberships_update_coleader ON public.alliance_memberships;

CREATE POLICY alliance_memberships_update_staff
  ON public.alliance_memberships FOR UPDATE
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

CREATE POLICY alliance_memberships_update_leader_decide
  ON public.alliance_memberships FOR UPDATE
  USING (
    (public.is_alliance_leader(alliance_id) OR public.is_alliance_coleader(alliance_id))
    AND role <> 'leader'
  )
  WITH CHECK (
    (public.is_alliance_leader(alliance_id) OR public.is_alliance_coleader(alliance_id))
    AND role <> 'leader'
    AND status IN ('approved', 'rejected')
  );

-- --- alliance_officers: arreglar la tautología ----------------------------
-- `alliance_officers_leader_manage` tenía au.alliance_id = au.alliance_id
-- (siempre verdadero: CUALQUIER líder activo gestionaba oficiales de
-- CUALQUIER alianza). Ahora es au.alliance_id = <la alianza de la fila>.
DROP POLICY IF EXISTS alliance_officers_leader_manage ON public.alliance_officers;
CREATE POLICY alliance_officers_leader_manage
  ON public.alliance_officers FOR ALL
  USING (
    (EXISTS (
      SELECT 1 FROM public.admin_users au
      WHERE au.id = auth.uid()
        AND au.status = 'active'
        AND au.role = 'alliance_leader'
        AND au.alliance_id = alliance_officers.alliance_id
    ))
    OR public.is_alliance_manager(alliance_id)
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.admin_users au
      WHERE au.id = auth.uid()
        AND au.status = 'active'
        AND au.role = 'alliance_leader'
        AND au.alliance_id = alliance_officers.alliance_id
    )
  );

-- --- alliances: UPDATE/DELETE ----------------------------------------------
-- UPDATE: antes `alliances_update_admin` dejaba a CUALQUIER admin activo
-- (incluido un líder no verificado de otra alianza) actualizar cualquier
-- alianza. Ahora esa vía es solo staff; el líder/oficial de SU alianza sigue
-- pudiendo editar descripción/perfil vía `alliances_update_mgr`, y el cambio
-- de nombre/tag lo blinda además el trigger trg_alliances_identity_guard.
DROP POLICY IF EXISTS alliances_update_admin ON public.alliances;
CREATE POLICY alliances_update_admin
  ON public.alliances FOR UPDATE
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

-- DELETE: antes cualquier admin activo podía borrar cualquier alianza.
-- Ahora solo staff o líder verificado de esa alianza.
DROP POLICY IF EXISTS alliances_delete_admin ON public.alliances;
CREATE POLICY alliances_delete_verified
  ON public.alliances FOR DELETE
  USING (public.is_staff() OR public.is_verified_leader(id));

-- --- match_results / match_result_units: editar solo verificado/staff -------
-- INSERT se mantiene como estaba (staff o colíder en partida interna): un
-- líder no verificado SÍ puede registrar resultados de sus partidas propias
-- no certificadas. Lo blindado es EDITAR (UPDATE/DELETE) resultados ya
-- registrados, que tocan datos certificados, rankings y prestigios.
DROP POLICY IF EXISTS match_results_update ON public.match_results;
DROP POLICY IF EXISTS match_results_delete ON public.match_results;
CREATE POLICY match_results_update_verified
  ON public.match_results FOR UPDATE
  USING (public.is_staff() OR (public.is_internal_match(match_id) AND public.is_verified_match_coleader(match_id)))
  WITH CHECK (public.is_staff() OR (public.is_internal_match(match_id) AND public.is_verified_match_coleader(match_id)));
CREATE POLICY match_results_delete_verified
  ON public.match_results FOR DELETE
  USING (public.is_staff() OR (public.is_internal_match(match_id) AND public.is_verified_match_coleader(match_id)));

DROP POLICY IF EXISTS match_result_units_write ON public.match_result_units;
CREATE POLICY match_result_units_insert
  ON public.match_result_units FOR INSERT
  WITH CHECK (public.is_staff() OR (public.is_internal_match(match_id) AND public.is_match_coleader(match_id)));
CREATE POLICY match_result_units_update_verified
  ON public.match_result_units FOR UPDATE
  USING (public.is_staff() OR (public.is_internal_match(match_id) AND public.is_verified_match_coleader(match_id)))
  WITH CHECK (public.is_staff() OR (public.is_internal_match(match_id) AND public.is_verified_match_coleader(match_id)));
CREATE POLICY match_result_units_delete_verified
  ON public.match_result_units FOR DELETE
  USING (public.is_staff() OR (public.is_internal_match(match_id) AND public.is_verified_match_coleader(match_id)));

-- ============================================================================
-- F. RPCs: blindar la expulsión y auditar aprobar/expulsar
-- alliance_remove_member es SECURITY DEFINER y usaba is_alliance_coleader:
-- un líder NO verificado podía expulsar por la RPC aunque el RLS lo impida.
-- Ahora exige staff o líder/colíder verificado. alliance_approve_member se
-- mantiene para no verificados (decisión de Yoan) y ambas escriben auditoría.
-- La escritura de auditoría nunca rompe la operación principal.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.alliance_approve_member(p_membership_id uuid)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_player bigint;
  v_alliance uuid;
BEGIN
  SELECT player_id, alliance_id INTO v_player, v_alliance
    FROM public.alliance_memberships
   WHERE id = p_membership_id AND status = 'pending';
  IF v_player IS NULL OR NOT public.is_alliance_coleader(v_alliance) THEN
    RETURN false;
  END IF;
  UPDATE public.alliance_memberships
     SET status = 'approved', approved_at = now()
   WHERE id = p_membership_id;
  UPDATE public.players SET current_alliance_id = v_alliance WHERE id = v_player;
  BEGIN
    INSERT INTO public.admin_audit_log (actor_id, action, table_name, row_id, old_data, new_data)
    VALUES (auth.uid(), 'approve_member', 'alliance_memberships', p_membership_id::text,
      jsonb_build_object('player_id', v_player, 'alliance_id', v_alliance, 'status', 'pending'),
      jsonb_build_object('player_id', v_player, 'alliance_id', v_alliance, 'status', 'approved'));
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.alliance_remove_member(p_player_id bigint)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_alliance uuid;
  v_mid uuid;
BEGIN
  SELECT current_alliance_id INTO v_alliance FROM public.players WHERE id = p_player_id;
  IF v_alliance IS NULL
     OR NOT (public.is_staff() OR public.is_verified_alliance_coleader(v_alliance)) THEN
    RETURN false;
  END IF;
  SELECT id INTO v_mid
    FROM public.alliance_memberships
   WHERE player_id = p_player_id AND alliance_id = v_alliance AND role <> 'leader';
  IF v_mid IS NULL THEN
    RETURN false;
  END IF;
  DELETE FROM public.alliance_memberships WHERE id = v_mid;
  UPDATE public.players SET current_alliance_id = NULL WHERE id = p_player_id;
  BEGIN
    INSERT INTO public.admin_audit_log (actor_id, action, table_name, row_id, old_data, new_data)
    VALUES (auth.uid(), 'remove_member', 'alliance_memberships', v_mid::text,
      jsonb_build_object('player_id', p_player_id, 'alliance_id', v_alliance),
      jsonb_build_object('player_id', p_player_id, 'alliance_id', v_alliance, 'status', 'removed'));
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RETURN true;
END;
$$;

-- ============================================================================
-- G. Tablas nuevas: detección de parecidos y reclamos
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.alliance_similarity_flags (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  alliance_id uuid NOT NULL REFERENCES public.alliances(id) ON DELETE CASCADE,
  similar_to_alliance_id uuid NOT NULL REFERENCES public.alliances(id) ON DELETE CASCADE,
  level text NOT NULL CHECK (level IN ('exact', 'similar', 'weak')),
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_by uuid,
  reviewed_at timestamptz,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'reviewed', 'dismissed')),
  CHECK (alliance_id <> similar_to_alliance_id)
);
CREATE INDEX IF NOT EXISTS alliance_similarity_flags_alliance_idx
  ON public.alliance_similarity_flags (alliance_id, status);
CREATE INDEX IF NOT EXISTS alliance_similarity_flags_similar_to_idx
  ON public.alliance_similarity_flags (similar_to_alliance_id, status);
-- Sin duplicar avisos pendientes del mismo par (la Edge Function ordena el
-- par de forma determinista: la alianza nueva primero).
CREATE UNIQUE INDEX IF NOT EXISTS alliance_similarity_flags_pending_unique_idx
  ON public.alliance_similarity_flags (alliance_id, similar_to_alliance_id)
  WHERE status = 'pending';

ALTER TABLE public.alliance_similarity_flags ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS alliance_similarity_flags_select ON public.alliance_similarity_flags;
CREATE POLICY alliance_similarity_flags_select
  ON public.alliance_similarity_flags FOR SELECT
  USING (
    public.is_staff()
    OR public.is_alliance_leader(alliance_id)
    OR public.is_alliance_leader(similar_to_alliance_id)
  );
DROP POLICY IF EXISTS alliance_similarity_flags_write_staff ON public.alliance_similarity_flags;
CREATE POLICY alliance_similarity_flags_write_staff
  ON public.alliance_similarity_flags FOR ALL
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

CREATE TABLE IF NOT EXISTS public.alliance_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  claimant_alliance_id uuid NOT NULL REFERENCES public.alliances(id) ON DELETE CASCADE,
  target_alliance_id uuid NOT NULL REFERENCES public.alliances(id) ON DELETE CASCADE,
  claimant_user_id uuid NOT NULL,
  type text NOT NULL CHECK (type IN ('usurpation', 'certification', 'duplicate')),
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'under_review', 'approved', 'rejected', 'dismissed')),
  evidence_urls text[] NOT NULL DEFAULT '{}',
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_by uuid,
  reviewed_at timestamptz,
  resolution text
);
CREATE INDEX IF NOT EXISTS alliance_claims_claimant_idx
  ON public.alliance_claims (claimant_alliance_id, status);
CREATE INDEX IF NOT EXISTS alliance_claims_target_idx
  ON public.alliance_claims (target_alliance_id, status);
CREATE INDEX IF NOT EXISTS alliance_claims_user_idx
  ON public.alliance_claims (claimant_user_id, status);

ALTER TABLE public.alliance_claims ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS alliance_claims_select ON public.alliance_claims;
CREATE POLICY alliance_claims_select
  ON public.alliance_claims FOR SELECT
  USING (
    public.is_staff()
    OR claimant_user_id = auth.uid()
    OR public.is_alliance_leader(claimant_alliance_id)
    OR public.is_alliance_leader(target_alliance_id)
  );
DROP POLICY IF EXISTS alliance_claims_insert ON public.alliance_claims;
CREATE POLICY alliance_claims_insert
  ON public.alliance_claims FOR INSERT
  WITH CHECK (
    public.is_staff()
    OR (
      claimant_user_id = auth.uid()
      AND (
        public.is_alliance_leader(claimant_alliance_id)
        OR public.is_alliance_coleader(claimant_alliance_id)
      )
    )
  );
DROP POLICY IF EXISTS alliance_claims_update_staff ON public.alliance_claims;
CREATE POLICY alliance_claims_update_staff
  ON public.alliance_claims FOR UPDATE
  USING (public.is_staff())
  WITH CHECK (public.is_staff());
DROP POLICY IF EXISTS alliance_claims_delete_staff ON public.alliance_claims;
CREATE POLICY alliance_claims_delete_staff
  ON public.alliance_claims FOR DELETE
  USING (public.is_staff());

-- ============================================================================
-- H. admin_audit_log: índices para la auditoría de Fase 4
-- El esquema ya existía (actor_id, action, table_name, row_id, old/new_data).
-- La Edge Function de auto-registro escribirá ahí auto-registro,
-- nombramiento de colíder, reclamo y certificación (service_role no pasa
-- por RLS). Solo faltaban índices para consultar por tabla/actor.
-- ============================================================================
CREATE INDEX IF NOT EXISTS admin_audit_log_table_created_idx
  ON public.admin_audit_log (table_name, created_at DESC);
CREATE INDEX IF NOT EXISTS admin_audit_log_actor_created_idx
  ON public.admin_audit_log (actor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS admin_audit_log_action_created_idx
  ON public.admin_audit_log (action, created_at DESC);

-- ============================================================================
-- I. Backfill de verificación (decisión de Yoan, 30 nov 2026)
-- Certificador: Yoan (superadmin 30384fd5-63d9-46fc-99fe-63ee522ecf15).
-- ============================================================================

-- Slugs de todas las alianzas existentes (el trigger solo rellena al crear).
UPDATE public.alliances SET slug = public.alliance_slug(name) WHERE slug IS NULL;

-- 5 alianzas con líder de panel activo -> verificadas, y sus 5 líderes.
UPDATE public.admin_users
   SET verification_status = 'verified',
       verified_by = '30384fd5-63d9-46fc-99fe-63ee522ecf15',
       verified_at = now()
 WHERE id IN (
   '65da0bb7-ee21-4727-a0c2-b0eb97c4de71',  -- jaramillovaldez56, EL MICTLAN MORADA DE DIOSES
   '6562711a-0390-4cc5-a779-1fa8e00078a5',  -- EMPERADOR THOMASS, QUIENCOMODIOS
   '25d18d51-56ad-4925-bcca-038966ea745e',  -- Ikari I, Orden Ashura
   '141f86ba-cd53-4cbc-8f0f-70c8c745a260',  -- the chacalito, La Maldad
   '10a414f0-fa05-48e6-916e-66a843dd7fa4'   -- 12lucifer29, Gremio de guardianes
 );

UPDATE public.alliances SET verification_status = 'verified'
 WHERE id IN (
   'ba354368-cd54-4738-95a9-424028fa7492',  -- EL MICTLAN MORADA DE DIOSES (EMMDS)
   'c4101bb0-536b-4c87-8b08-60689b4a25f8',  -- QUIENCOMODIOS (QCD)
   '529c3662-da47-49f6-8939-86e6868c2009',  -- Orden Ashura (OMAA)
   '232cac9e-08fa-4312-bced-48fca6db3532',  -- La Maldad (LMDAD)
   '9493b45b-7c36-4e73-9111-261687dd2c98',  -- Gremio de guardianes (LΛH)
   '4e3dfd74-6bf3-44e3-b24c-475e2990223d',  -- Los Guerreros Aguilas (LGA, representación autorizada)
   '048bea90-dbe1-4f5a-9efc-09221b7c12ab'   -- Shadow imperium (Elitistas, representación autorizada)
 );

-- Las reales sin líder de panel (BAGNER, HispanoRomano, Primera guardia)
-- quedan en 'unverified' (default) para reclamar/certificar. No se toca nada.

-- Auditoría del backfill.
INSERT INTO public.admin_audit_log (actor_id, action, table_name, row_id, new_data)
SELECT '30384fd5-63d9-46fc-99fe-63ee522ecf15', 'certify_leader', 'admin_users', id::text,
       jsonb_build_object('verification_status', 'verified', 'alliance_id', alliance_id)
  FROM public.admin_users
 WHERE id IN (
   '65da0bb7-ee21-4727-a0c2-b0eb97c4de71',
   '6562711a-0390-4cc5-a779-1fa8e00078a5',
   '25d18d51-56ad-4925-bcca-038966ea745e',
   '141f86ba-cd53-4cbc-8f0f-70c8c745a260',
   '10a414f0-fa05-48e6-916e-66a843dd7fa4'
 );

INSERT INTO public.admin_audit_log (actor_id, action, table_name, row_id, new_data)
SELECT '30384fd5-63d9-46fc-99fe-63ee522ecf15', 'certify_alliance', 'alliances', id::text,
       jsonb_build_object('verification_status', 'verified')
  FROM public.alliances
 WHERE id IN (
   'ba354368-cd54-4738-95a9-424028fa7492',
   'c4101bb0-536b-4c87-8b08-60689b4a25f8',
   '529c3662-da47-49f6-8939-86e6868c2009',
   '232cac9e-08fa-4312-bced-48fca6db3532',
   '9493b45b-7c36-4e73-9111-261687dd2c98'
 );

-- Constancia de certificación por representación autorizada (LGA y Shadow).
-- Sin filas alliance_leader inventadas: Yoan actúa de líder y sus cuentas son
-- superadmin; los permisos sensibles ya los tienen por la vía staff.
INSERT INTO public.admin_audit_log (actor_id, action, table_name, row_id, new_data) VALUES
  ('30384fd5-63d9-46fc-99fe-63ee522ecf15', 'certify_alliance_representation', 'alliances',
   '4e3dfd74-6bf3-44e3-b24c-475e2990223d',
   '{"verification_status": "verified", "basis": "representacion_autorizada", "note": "Yoan actua de lider (4to patriarca); sin fila alliance_leader en admin_users, no se inventa ninguna. Representantes superadmin con esta alliance_id: 30384fd5-63d9-46fc-99fe-63ee522ecf15 (yoanlopez500) y 903aa4ce-4525-48d7-a176-a55921fdcc23 (josueff2080). is_verified_leader() es false por diseno; los permisos sensibles los tienen por is_staff()."}'::jsonb),
  ('30384fd5-63d9-46fc-99fe-63ee522ecf15', 'certify_alliance_representation', 'alliances',
   '048bea90-dbe1-4f5a-9efc-09221b7c12ab',
   '{"verification_status": "verified", "basis": "representacion_autorizada", "note": "Yoan actua de lider; sin fila alliance_leader en admin_users, no se inventa ninguna. Representante superadmin con esta alliance_id: c76bd2bd-ec5f-4689-bcaa-f24e6bff6a20 (saiko420mr). is_verified_leader() es false por diseno; los permisos sensibles los tiene por is_staff()."}'::jsonb);

-- ============================================================================
-- J. Eliminación de las 2 alianzas de prueba
-- Verificado antes con lecturas (30 nov 2026):
--  Legion Ejemplo (DEMO, f6a78059-035a-4070-ad9f-163adf9aa540, leader_id
--    99000001 falso): 6 membresías (players 99000001-99000006, todos falsos
--    Demo_*), 2 officers (f9ea8b7b co_leader, 3b197a43 officer), 1 admin_users
--    suspendido (947135f6 Comandante_Demo), 0 partidas, 0 invites,
--    0 anuncios, 0 discord, 0 strikes/reportes/resultados.
--  Alianza Prueba QA (QA-TEST, 194927e9-c03e-4c7d-8473-db853c4a579b,
--    leader_id NULL): 1 membresía pendiente del jugador REAL 48799648
--    (Termofilo 53, líder de BAGNER; sigue en BAGNER, solo se borra la
--    membresía pendiente en QA), 1 admin_users suspendido (48f8f682
--    TEST LEADER), 1 alliance_discord, 1 discord_link_codes (código
--    D846C064, expirado), 0 partidas, 0 invites, 0 anuncios, 0 officers.
--  NO se borra el jugador 48799648 (real) ni las cuentas Auth de los
--  líderes de prueba (sin fila admin_users ya no tienen acceso al panel;
--  borrarlas en Auth queda pendiente de decisión de Yoan).
-- ============================================================================

DELETE FROM public.discord_link_codes
 WHERE alliance_id = '194927e9-c03e-4c7d-8473-db853c4a579b';
DELETE FROM public.alliance_discord
 WHERE alliance_id = '194927e9-c03e-4c7d-8473-db853c4a579b';
DELETE FROM public.alliance_memberships
 WHERE alliance_id IN ('f6a78059-035a-4070-ad9f-163adf9aa540',
                       '194927e9-c03e-4c7d-8473-db853c4a579b');
DELETE FROM public.alliance_officers
 WHERE alliance_id = 'f6a78059-035a-4070-ad9f-163adf9aa540';
DELETE FROM public.admin_users
 WHERE id IN ('947135f6-b198-40b0-ada1-2bbd7f978685',
              '48f8f682-b5cb-4513-a107-89b1affa0ff6');
DELETE FROM public.players
 WHERE id IN (99000001, 99000002, 99000003, 99000004, 99000005, 99000006);
DELETE FROM public.alliances
 WHERE id IN ('f6a78059-035a-4070-ad9f-163adf9aa540',
              '194927e9-c03e-4c7d-8473-db853c4a579b');

INSERT INTO public.admin_audit_log (actor_id, action, table_name, row_id, old_data, new_data) VALUES
  ('30384fd5-63d9-46fc-99fe-63ee522ecf15', 'delete_test_alliance', 'alliances',
   'f6a78059-035a-4070-ad9f-163adf9aa540',
   '{"name": "Legion Ejemplo", "tag": "DEMO"}'::jsonb,
   '{"deleted": true, "memberships": 6, "officers": 2, "admin_users": 1, "players": 6, "matches": 0, "invites": 0}'::jsonb),
  ('30384fd5-63d9-46fc-99fe-63ee522ecf15', 'delete_test_alliance', 'alliances',
   '194927e9-c03e-4c7d-8473-db853c4a579b',
   '{"name": "Alianza Prueba QA", "tag": "QA-TEST"}'::jsonb,
   '{"deleted": true, "memberships": 1, "officers": 0, "admin_users": 1, "discord": 1, "discord_link_codes": 1, "matches": 0, "invites": 0}'::jsonb);

-- 2026-11-30 (coordinador): RPC para que un jugador vea su nombramiento
-- pendiente sin Auth; la RLS de alliance_officers no lo deja leer directo.
create or replace function public.my_officer_nominations(p_player_id bigint)
returns table(id uuid, alliance_id uuid, role text, title text, display_title text, appointed_at timestamptz, alliance_name text, alliance_tag text)
language sql security definer stable as $$
  select o.id, o.alliance_id, o.role, o.title, o.display_title, o.appointed_at, a.name, a.tag
  from public.alliance_officers o
  join public.alliances a on a.id = o.alliance_id
  where o.player_id = p_player_id
    and o.is_active = false
    and o.auth_user_id is null
  order by o.appointed_at desc;
$$;
revoke all on function public.my_officer_nominations(bigint) from public;
grant execute on function public.my_officer_nominations(bigint) to anon, authenticated;
