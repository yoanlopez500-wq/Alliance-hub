-- ============================================================
-- AllianceHub — enlaces cortos de invitación a partidas
-- Fecha: 2026-12-03. Decisión de Yoan (3 dic 2026, 22:54 EST).
-- Cambio de Yoan (3 dic 2026, 23:21 EST): SIN CADUCIDAD.
-- El enlace corto NO caduca: solo desaparece cuando la partida
-- también desaparece (match_id con ON DELETE CASCADE, y la RPC
-- tampoco resuelve si la partida ya no existe).
--
-- Problema: el enlace para invitar a una partida es largo
-- (alliancehub.app/partidas/<uuid>?token=<share_token>) y la gente
-- desconfía de los enlaces largos.
--
-- Solución (sin acortador externo, sin dominio nuevo): enlaces cortos
-- propios en el mismo dominio, alliancehub.app/j/<código de 6>.
-- El enlace largo sigue funcionando por dentro; el corto es solo
-- un atajo que la app resuelve y redirige.
--
-- Que hace esta migración:
-- - Tabla short_links: code (6 caracteres, aleatorio base62, no
--   secuencial), target_url (el enlace largo completo de la partida),
--   match_id (la partida; ON DELETE CASCADE: si se elimina la
--   partida, su enlace corto desaparece con ella), created_by,
--   created_at, expires_at (queda la columna por compatibilidad,
--   siempre NULL: los enlaces no caducan), clicks, revoked.
-- - RLS: nadie puede listar la tabla desde fuera. El creador solo
--   puede ver/insertar/revocar SUS propios enlaces. La redirección
--   pública NO lee la tabla directamente: pasa por la RPC
--   resolve_short_link, que solo devuelve el destino si el código
--   existe, no está revocado y su partida sigue existiendo, y suma 1 clic.
-- - No toca verificación de líderes, push, tactics ni nada más.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.short_links (
  code text PRIMARY KEY CHECK (char_length(code) = 6),
  target_url text NOT NULL CHECK (char_length(target_url) > 0),
  match_id uuid REFERENCES public.matches(id) ON DELETE CASCADE,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  clicks integer NOT NULL DEFAULT 0 CHECK (clicks >= 0),
  revoked boolean NOT NULL DEFAULT false
);

COMMENT ON TABLE public.short_links IS 'Enlaces cortos propios (alliancehub.app/j/<code>) que redirigen al enlace largo de invitación a una partida. Sin acortador externo. Sin caducidad: desaparecen con su partida.';

-- Índice para reutilizar el enlace corto de un mismo destino.
CREATE INDEX IF NOT EXISTS short_links_target_url_idx
  ON public.short_links (target_url);

ALTER TABLE public.short_links ENABLE ROW LEVEL SECURITY;

-- El creador ve solo sus propios enlaces (nunca la lista completa).
DROP POLICY IF EXISTS short_links_select_own ON public.short_links;
CREATE POLICY short_links_select_own ON public.short_links
  FOR SELECT TO authenticated
  USING (created_by = auth.uid());

-- Solo un usuario con sesión puede crear un enlace corto, y solo a su nombre.
DROP POLICY IF EXISTS short_links_insert_own ON public.short_links;
CREATE POLICY short_links_insert_own ON public.short_links
  FOR INSERT TO authenticated
  WITH CHECK (created_by = auth.uid());

-- Solo el creador puede revocar su enlace corto.
DROP POLICY IF EXISTS short_links_update_own ON public.short_links;
CREATE POLICY short_links_update_own ON public.short_links
  FOR UPDATE TO authenticated
  USING (created_by = auth.uid())
  WITH CHECK (created_by = auth.uid());

-- Sin política de DELETE: un enlace corto no se borra, se revoca.

-- Resolución pública por código: security definer, solo devuelve el
-- destino si el código existe, no está revocado y su partida sigue existiendo.
-- No expone la tabla ni permite listarla.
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
  RETURNING s.target_url;
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_short_link(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_short_link(text) TO anon, authenticated;
