-- ============================================================
-- AllianceHub — formulario de identificacion por alianza
-- Fecha: 2026-12-09. Decision de Yoan (9 dic 2026).
--
-- Problema: la identificacion por partida (PR #70) solo existe
-- dentro de cada partida. Una alianza no tenia ninguna lista
-- interna de actividad: para saber quien esta activo, con que ID
-- juega y como contactarlo por WhatsApp habia que adivinar por
-- fuerza bruta en aguila-ops o abrir una partida solo para eso.
--
-- Solucion: un formulario por ALIANZA, independiente de las
-- partidas (ni el formulario ni su panel se ligan a ninguna
-- partida). Cada miembro se identifica una vez para su alianza:
-- username, ID de juego, ultimos 4 de su WhatsApp, para que se
-- apunta (casillas), cuanto tiempo planea estar activo y notas.
-- El lider/co-lider lo administra desde el panel de la alianza
-- (pagina de la alianza y Gestion de mi alianza): ve los ultimos
-- 4, la disponibilidad y el rendimiento pasado, y puede añadir,
-- editar y borrar a mano. Enlace corto /j/ como los de partidas.
-- Sin aprobacion: es puramente informativo para elegir equipos.
-- Llenarlo NO es obligatorio para ser miembro ni titular.
--
-- Que hace esta migracion:
-- - Columna alliances.identification_form_enabled (el interruptor).
-- - Tabla alliance_identifications: un registro por jugador y
--   alianza (UNIQUE alliance_id + player_id: reenviar actualiza).
-- - RLS activado desde el dia uno. Los ultimos 4 SOLO los leen
--   staff y managers de la alianza (lider verificado o no, y
--   co-lideres; los oficiales basicos NO): nadie mas puede leer
--   la tabla directamente. La lectura publica pasa por la RPC
--   get_alliance_roster, que oculta los ultimos 4.
-- - RPC submit_alliance_identification (SECURITY DEFINER, anon):
--   el unico camino de escritura anonimo. Valida todo en servidor,
--   limita intentos por jugador y alianza, y solo acepta si el
--   formulario esta activo en esa alianza. Sin token de jugador:
--   el formulario es anonimo a proposito (como las preguntas de
--   partida, match_question_ask); un ID falso se detecta a mano
--   con los ultimos 4, y el lider puede borrar la fila.
-- - RPC get_alliance_roster (SECURITY DEFINER, anon): la lista de
--   la alianza con rendimiento pasado SACADO DE DATOS YA GUARDADOS
--   (tabla players: partidas, bajas, muertes). Sin historial =
--   NULLs y el frontend muestra "Sin historial". NO llama a
--   ninguna API externa (endpoints Manolo en pausa, 8 dic 2026).
-- - Borrado de filas basura: DELETE directo con politica RLS
--   (staff o manager de la alianza).
-- - Enlaces cortos (opcion B, regla de Yoan del 3 dic 2026: sin
--   caducidad, el enlace muere con su dueno): short_links gana la
--   columna alliance_id (ON DELETE CASCADE: si se elimina la
--   alianza, su enlace corto desaparece con ella) y
--   resolve_short_link solo resuelve si la alianza sigue existiendo.
-- - No toca verificacion de lideres, datos certificados, is_admin()
--   ni el modelo de sesiones sin contrasena.
-- ============================================================

-- ---- Interruptor en la alianza ----
ALTER TABLE public.alliances
  ADD COLUMN IF NOT EXISTS identification_form_enabled boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.alliances.identification_form_enabled IS
  'Formulario de identificacion por alianza (username, ID, ultimos 4 de WhatsApp, para que se apunta, disponibilidad, notas). Se activa en el panel de la alianza.';

-- ---- Tabla de identificaciones por alianza ----
CREATE TABLE IF NOT EXISTS public.alliance_identifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  alliance_id uuid NOT NULL REFERENCES public.alliances(id) ON DELETE CASCADE,
  player_id bigint NOT NULL CHECK (player_id > 0),
  username text NOT NULL CHECK (char_length(btrim(username)) BETWEEN 1 AND 60),
  whatsapp_last4 text NOT NULL CHECK (whatsapp_last4 ~ '^[0-9]{4}$'),
  signups text[] NOT NULL DEFAULT '{}'::text[]
    CHECK (
      COALESCE(array_length(signups, 1), 0) >= 1
      AND signups <@ ARRAY['vs', 'entrenamiento', 'oro', 'solo']::text[]
    ),
  available_until text NOT NULL DEFAULT 'indefinido'
    CHECK (available_until IN ('solo_este_duelo', 'esta_semana', 'todo_el_mes', 'indefinido')),
  notes text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (alliance_id, player_id)
);

COMMENT ON TABLE public.alliance_identifications IS
  'Identificaciones por alianza: cada miembro declara username, ID de juego, ultimos 4 de WhatsApp, para que se apunta, disponibilidad y notas. Un registro por jugador y alianza; reenviar actualiza. Los ultimos 4 solo los ven staff y managers de la alianza.';

CREATE INDEX IF NOT EXISTS alliance_identifications_alliance_id_idx
  ON public.alliance_identifications (alliance_id);

-- ---- Quien gestiona ESTA alianza (staff o lider/co-lider) ----
-- Reutiliza is_admin() (solo staff, PR #68) e is_alliance_coleader()
-- (lider de la alianza, verificado o no, o oficial co-lider activo).
-- Los oficiales basicos quedan fuera: no ven los ultimos 4.
CREATE OR REPLACE FUNCTION public.is_alliance_identification_manager(p_alliance_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT public.is_admin()
    OR public.is_alliance_coleader(p_alliance_id);
$$;

-- ---- RLS: activado desde el dia uno ----
ALTER TABLE public.alliance_identifications ENABLE ROW LEVEL SECURITY;

-- Lectura directa de la tabla (incluidos los ultimos 4): solo staff y
-- managers de la alianza. Anon y jugadores NO leen la tabla: su vista
-- pasa por get_alliance_roster, que oculta los ultimos 4.
DROP POLICY IF EXISTS alliance_identifications_select_manager ON public.alliance_identifications;
CREATE POLICY alliance_identifications_select_manager ON public.alliance_identifications
  FOR SELECT TO authenticated
  USING (public.is_admin() OR public.is_alliance_identification_manager(alliance_id));

-- Borrado de filas basura: staff o manager de la alianza.
DROP POLICY IF EXISTS alliance_identifications_delete_manager ON public.alliance_identifications;
CREATE POLICY alliance_identifications_delete_manager ON public.alliance_identifications
  FOR DELETE TO authenticated
  USING (public.is_admin() OR public.is_alliance_identification_manager(alliance_id));

-- Staff: acceso total directo (como en el resto de tablas).
DROP POLICY IF EXISTS alliance_identifications_admin_all ON public.alliance_identifications;
CREATE POLICY alliance_identifications_admin_all ON public.alliance_identifications
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- Sin politica de INSERT ni UPDATE: la escritura anonima pasa SOLO por la
-- RPC submit_alliance_identification (SECURITY DEFINER, validada y limitada).

-- ---- RPC: enviar (o actualizar) la identificacion ----
CREATE OR REPLACE FUNCTION public.submit_alliance_identification(
  p_alliance_id uuid,
  p_player_id bigint,
  p_username text,
  p_whatsapp_last4 text,
  p_signups text[],
  p_available_until text,
  p_notes text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_enabled boolean;
  v_username text;
  v_notes text;
  v_id uuid;
BEGIN
  -- Anti-spam: 10 envios por hora por jugador y alianza.
  IF NOT public.rate_limit_check(
    'ident-alliance:' || p_alliance_id::text || ':' || p_player_id::text, 10, 3600
  ) THEN
    RAISE EXCEPTION 'demasiados intentos, inténtalo más tarde';
  END IF;

  SELECT a.identification_form_enabled INTO v_enabled
  FROM public.alliances a WHERE a.id = p_alliance_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'alianza no encontrada';
  END IF;
  IF NOT COALESCE(v_enabled, false) THEN
    RAISE EXCEPTION 'el formulario no está activo para esta alianza';
  END IF;

  IF p_player_id IS NULL OR p_player_id <= 0 THEN
    RAISE EXCEPTION 'ID de jugador inválido';
  END IF;
  v_username := btrim(COALESCE(p_username, ''));
  IF char_length(v_username) < 1 OR char_length(v_username) > 60 THEN
    RAISE EXCEPTION 'el nombre de usuario debe tener entre 1 y 60 caracteres';
  END IF;
  IF p_whatsapp_last4 IS NULL OR p_whatsapp_last4 !~ '^[0-9]{4}$' THEN
    RAISE EXCEPTION 'los últimos 4 deben ser 4 dígitos';
  END IF;
  IF COALESCE(array_length(p_signups, 1), 0) < 1
    OR NOT (p_signups <@ ARRAY['vs', 'entrenamiento', 'oro', 'solo']::text[]) THEN
    RAISE EXCEPTION 'marca al menos una opción de para qué te apuntas';
  END IF;
  IF p_available_until NOT IN ('solo_este_duelo', 'esta_semana', 'todo_el_mes', 'indefinido') THEN
    RAISE EXCEPTION 'disponibilidad inválida';
  END IF;
  v_notes := COALESCE(p_notes, '');
  IF char_length(v_notes) > 500 THEN
    RAISE EXCEPTION 'las notas no pueden pasar de 500 caracteres';
  END IF;

  INSERT INTO public.alliance_identifications
    (alliance_id, player_id, username, whatsapp_last4, signups, available_until, notes)
  VALUES (p_alliance_id, p_player_id, v_username, p_whatsapp_last4, p_signups, p_available_until, v_notes)
  ON CONFLICT (alliance_id, player_id) DO UPDATE SET
    username = EXCLUDED.username,
    whatsapp_last4 = EXCLUDED.whatsapp_last4,
    signups = EXCLUDED.signups,
    available_until = EXCLUDED.available_until,
    notes = EXCLUDED.notes,
    updated_at = now()
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_alliance_identification(uuid, bigint, text, text, text[], text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_alliance_identification(uuid, bigint, text, text, text[], text, text) TO anon, authenticated;

-- ---- RPC: lista de la alianza (rendimiento pasado desde datos guardados) ----
-- Los ultimos 4 solo se devuelven a staff y managers de la alianza; para
-- cualquier otro lector vienen NULL. El rendimiento (partidas, bajas,
-- muertes) sale de la tabla players, ya guardada en AllianceHub: si el
-- jugador no tiene historial, vienen NULL y el frontend muestra
-- "Sin historial". No se llama a ninguna API externa.
CREATE OR REPLACE FUNCTION public.get_alliance_roster(p_alliance_id uuid)
RETURNS TABLE (
  id uuid,
  alliance_id uuid,
  player_id bigint,
  username text,
  whatsapp_last4 text,
  signups text[],
  available_until text,
  notes text,
  created_at timestamptz,
  games_played integer,
  total_kills integer,
  total_deaths integer
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT
    ai.id,
    ai.alliance_id,
    ai.player_id,
    ai.username,
    CASE WHEN public.is_alliance_identification_manager(p_alliance_id) THEN ai.whatsapp_last4 ELSE NULL END,
    ai.signups,
    ai.available_until,
    ai.notes,
    ai.created_at,
    p.games_played,
    p.total_kills,
    p.total_deaths
  FROM public.alliance_identifications ai
  LEFT JOIN public.players p ON p.id = ai.player_id
  WHERE ai.alliance_id = p_alliance_id
  ORDER BY ai.created_at ASC;
$$;

REVOKE ALL ON FUNCTION public.get_alliance_roster(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_alliance_roster(uuid) TO anon, authenticated;

-- ---- Enlaces cortos: que tambien mueran con su alianza ----
-- Regla de Yoan (3 dic 2026): sin caducidad, el enlace solo desaparece
-- cuando su dueno desaparece. Para partidas ya era match_id; para las
-- alianzas, alliance_id con el mismo ON DELETE CASCADE.
ALTER TABLE public.short_links
  ADD COLUMN IF NOT EXISTS alliance_id uuid REFERENCES public.alliances(id) ON DELETE CASCADE;

CREATE OR REPLACE FUNCTION public.resolve_short_link(p_code text)
RETURNS TABLE (target_url text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  UPDATE public.short_links s
  SET clicks = s.clicks + 1
  WHERE s.code = p_code
    AND s.revoked = false
    AND (s.match_id IS NULL OR EXISTS (SELECT 1 FROM public.matches m WHERE m.id = s.match_id))
    AND (s.alliance_id IS NULL OR EXISTS (SELECT 1 FROM public.alliances a WHERE a.id = s.alliance_id))
  RETURNING s.target_url;
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_short_link(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_short_link(text) TO anon, authenticated;
