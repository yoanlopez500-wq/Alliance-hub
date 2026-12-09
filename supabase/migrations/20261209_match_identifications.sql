-- ============================================================
-- AllianceHub — formulario de identificacion por partida
-- Fecha: 2026-12-09. Decision de Yoan (9 dic 2026).
--
-- Problema: en WhatsApp nadie sabe quien es quien en el juego.
-- aguila-ops cruza nicks con cuentas por fuerza bruta y no hay
-- ninguna lista guardada de WhatsApp <-> jugador. Para armar un
-- duelo hay que adivinar quien esta activo y con que ID juega.
--
-- Solucion: un formulario por partida, ligado a AllianceHub (no
-- otra app). Al crear la partida, el admin activa el formulario y
-- comparte su enlace corto en WhatsApp. Cada jugador se identifica
-- solo: username, ID de juego, ultimos 4 de su WhatsApp, para que
-- se apunta (casillas), cuanto tiempo planea estar activo y notas.
-- Sin aprobacion: es puramente informativo para elegir el equipo.
-- Llenarlo NO es obligatorio para ser titular.
--
-- Que hace esta migracion:
-- - Columna matches.identification_form_enabled (el interruptor que
--   se marca al crear/editar la partida en el panel de admin).
-- - Tabla match_identifications: un registro por jugador y partida
--   (UNIQUE match_id + player_id: reenviar actualiza sus datos).
-- - RLS activado desde el dia uno. Los ultimos 4 de WhatsApp SOLO
--   los leen staff y managers de la partida (admin/lider/co-lider
--   de sus alianzas): nadie mas puede leer la tabla directamente.
--   La lectura publica pasa por la RPC get_match_roster, que
--   devuelve los ultimos 4 solo a quien puede verlos.
-- - RPC submit_match_identification (SECURITY DEFINER, anon): el
--   unico camino de escritura anonimo. Valida todo en servidor,
--   limita intentos por jugador y partida, y solo acepta si el
--   formulario esta activo en esa partida. Sin token de jugador:
--   el formulario es anonimo a proposito (como las preguntas de
--   partida, match_question_ask); un ID falso se detecta a mano
--   con los ultimos 4, y el lider puede borrar la fila.
-- - RPC get_match_roster (SECURITY DEFINER, anon): la lista de la
--   partida con rendimiento pasado SACADO DE DATOS YA GUARDADOS
--   (tabla players: partidas, bajas, muertes). Sin historial =
--   NULLs y el frontend muestra "Sin historial". NO llama a
--   ninguna API externa (endpoints Manolo en pausa, 8 dic 2026).
-- - Borrado de filas basura: DELETE directo con politica RLS
--   (staff o manager de la partida).
-- - No toca verificacion de lideres, datos certificados, is_admin()
--   ni el modelo de sesiones sin contrasena.
-- ============================================================

-- ---- Interruptor en la partida ----
ALTER TABLE public.matches
  ADD COLUMN IF NOT EXISTS identification_form_enabled boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.matches.identification_form_enabled IS
  'Formulario de identificacion por partida (username, ID, ultimos 4 de WhatsApp, para que se apunta, disponibilidad, notas). Se activa al crear/editar la partida.';

-- ---- Tabla de identificaciones ----
CREATE TABLE IF NOT EXISTS public.match_identifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id uuid NOT NULL REFERENCES public.matches(id) ON DELETE CASCADE,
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
  UNIQUE (match_id, player_id)
);

COMMENT ON TABLE public.match_identifications IS
  'Identificaciones por partida: cada jugador declara username, ID de juego, ultimos 4 de WhatsApp, para que se apunta, disponibilidad y notas. Un registro por jugador y partida; reenviar actualiza. Los ultimos 4 solo los ven staff y managers de la partida.';

CREATE INDEX IF NOT EXISTS match_identifications_match_id_idx
  ON public.match_identifications (match_id);

-- ---- Quien gestiona ESTA partida (staff o lider/co-lider de sus alianzas) ----
-- Reutiliza is_admin() (solo staff, PR #68) e is_alliance_coleader()
-- (lider de la alianza o oficial co-lider activo). Una partida vs tiene
-- alliance_a_id / alliance_b_id; una interna, alliance_id.
CREATE OR REPLACE FUNCTION public.is_match_manager(p_match_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT public.is_admin()
    OR EXISTS (
      SELECT 1 FROM public.matches m
      WHERE m.id = p_match_id
        AND (
          public.is_alliance_coleader(m.alliance_id)
          OR public.is_alliance_coleader(m.alliance_a_id)
          OR public.is_alliance_coleader(m.alliance_b_id)
        )
    );
$$;

-- ---- RLS: activado desde el dia uno ----
ALTER TABLE public.match_identifications ENABLE ROW LEVEL SECURITY;

-- Lectura directa de la tabla (incluidos los ultimos 4): solo staff y
-- managers de la partida. Anon y jugadores NO leen la tabla: su vista
-- pasa por get_match_roster, que oculta los ultimos 4.
DROP POLICY IF EXISTS match_identifications_select_manager ON public.match_identifications;
CREATE POLICY match_identifications_select_manager ON public.match_identifications
  FOR SELECT TO authenticated
  USING (public.is_admin() OR public.is_match_manager(match_id));

-- Borrado de filas basura: staff o manager de la partida.
DROP POLICY IF EXISTS match_identifications_delete_manager ON public.match_identifications;
CREATE POLICY match_identifications_delete_manager ON public.match_identifications
  FOR DELETE TO authenticated
  USING (public.is_admin() OR public.is_match_manager(match_id));

-- Staff: acceso total directo (como en el resto de tablas).
DROP POLICY IF EXISTS match_identifications_admin_all ON public.match_identifications;
CREATE POLICY match_identifications_admin_all ON public.match_identifications
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- Sin politica de INSERT ni UPDATE: la escritura anonima pasa SOLO por la
-- RPC submit_match_identification (SECURITY DEFINER, validada y limitada).

-- ---- RPC: enviar (o actualizar) la identificacion ----
CREATE OR REPLACE FUNCTION public.submit_match_identification(
  p_match_id uuid,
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
  -- Anti-spam: 10 envios por hora por jugador y partida.
  IF NOT public.rate_limit_check(
    'ident:' || p_match_id::text || ':' || p_player_id::text, 10, 3600
  ) THEN
    RAISE EXCEPTION 'demasiados intentos, inténtalo más tarde';
  END IF;

  SELECT m.identification_form_enabled INTO v_enabled
  FROM public.matches m WHERE m.id = p_match_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'partida no encontrada';
  END IF;
  IF NOT COALESCE(v_enabled, false) THEN
    RAISE EXCEPTION 'el formulario no está activo para esta partida';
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

  INSERT INTO public.match_identifications
    (match_id, player_id, username, whatsapp_last4, signups, available_until, notes)
  VALUES (p_match_id, p_player_id, v_username, p_whatsapp_last4, p_signups, p_available_until, v_notes)
  ON CONFLICT (match_id, player_id) DO UPDATE SET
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

REVOKE ALL ON FUNCTION public.submit_match_identification(uuid, bigint, text, text, text[], text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_match_identification(uuid, bigint, text, text, text[], text, text) TO anon, authenticated;

-- ---- RPC: lista de la partida (rendimiento pasado desde datos guardados) ----
-- Los ultimos 4 solo se devuelven a staff y managers de la partida; para
-- cualquier otro lector vienen NULL. El rendimiento (partidas, bajas,
-- muertes) sale de la tabla players, ya guardada en AllianceHub: si el
-- jugador no tiene historial, vienen NULL y el frontend muestra
-- "Sin historial". No se llama a ninguna API externa.
CREATE OR REPLACE FUNCTION public.get_match_roster(p_match_id uuid)
RETURNS TABLE (
  id uuid,
  match_id uuid,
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
    mi.id,
    mi.match_id,
    mi.player_id,
    mi.username,
    CASE WHEN public.is_match_manager(p_match_id) THEN mi.whatsapp_last4 ELSE NULL END,
    mi.signups,
    mi.available_until,
    mi.notes,
    mi.created_at,
    p.games_played,
    p.total_kills,
    p.total_deaths
  FROM public.match_identifications mi
  LEFT JOIN public.players p ON p.id = mi.player_id
  WHERE mi.match_id = p_match_id
  ORDER BY mi.created_at ASC;
$$;

REVOKE ALL ON FUNCTION public.get_match_roster(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_match_roster(uuid) TO anon, authenticated;
