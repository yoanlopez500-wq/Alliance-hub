-- ============================================================
-- AllianceHub — enlaces con nombre (sin hashes visibles)
-- Fecha: 2026-12-11. Pedido de Yoan: "los enlaces para compartir
-- siguen con los hashes esos, corrígelos, no quiero ver hashes
-- feos en ninguna cosa que se comparta por enlace" + enlaces
-- SIEMPRE personalizados con el nombre de la alianza/evento/cosa.
--
-- Antes:  /partidas/<uuid>  /alianzas/<uuid>  /jugador/<id>
--         /j/<código aleatorio de 6>
-- Ahora:  /partidas/<slug-del-nombre>  /alianzas/<slug>
--         /jugador/<slug-del-username> /j/<slug-del-nombre>
-- Los enlaces viejos (uuid, id numérico, código /j/ de 6) siguen
-- resolviendo: la app resuelve slug O id y redirige al slug.
--
-- Qué hace esta migración (solo tablas NO census_*):
-- 1. slug en matches, players, external_games y match_events
--    (alliances ya tenía slug), relleno desde el nombre con
--    sufijo numérico si hay colisión (-2, -3, ...), índice único.
--    El slug es ESTABLE: renombrar no lo cambia (los enlaces ya
--    compartidos no se rompen). Trigger solo rellena si falta.
--    En matches, un slug con "-vs-" lleva sufijo "-partida":
--    ese patrón queda reservado a los duelos públicos
--    (/partidas/<retador>-vs-<oponente> de census_public_duels).
--    "nueva" está reservado (/partidas/nueva es otra ruta).
-- 2. Vistas públicas con slug al final (public_matches_view,
--    public_players_view, public_match_events_view).
-- 3. short_links.code admite slugs con nombre (3-80, minúsculas,
--    números y guiones) además de los códigos viejos de 6.
--    resolve_short_link acepta el slug sin importar mayúsculas;
--    los códigos viejos siguen exactos (son sensibles a mayúsculas).
-- No toca census_* ni teléfonos: AllianceHub no recopila números.
-- ============================================================

-- Slug desde un nombre: reusa alliance_slug (acentos fuera,
-- todo lo no [a-z0-9] a guión), recortado a 60 sin guión final.
CREATE OR REPLACE FUNCTION public.ah_slugify(p_name text, p_fallback text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT coalesce(
    nullif(rtrim(left(public.alliance_slug(p_name), 60), '-'), ''),
    p_fallback
  )
$$;

ALTER TABLE public.matches       ADD COLUMN IF NOT EXISTS slug text;
ALTER TABLE public.players       ADD COLUMN IF NOT EXISTS slug text;
ALTER TABLE public.external_games ADD COLUMN IF NOT EXISTS slug text;
ALTER TABLE public.match_events  ADD COLUMN IF NOT EXISTS slug text;

-- Trigger genérico: rellena slug si falta, con sufijo numérico
-- ante colisión. TG_ARGV: [0]=columna nombre, [1]=fallback.
CREATE OR REPLACE FUNCTION public.ah_fill_slug()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_name text;
  v_base text;
  v_slug text;
  v_n integer := 1;
  v_taken boolean;
BEGIN
  IF NEW.slug IS NOT NULL AND NEW.slug <> '' THEN
    RETURN NEW;
  END IF;
  v_name := to_jsonb(NEW) ->> TG_ARGV[0];
  v_base := public.ah_slugify(v_name, TG_ARGV[1]);
  IF TG_TABLE_NAME = 'players' AND v_base ~ '^[0-9]+$' THEN
    -- /jugador/<número> ya significa el ID numérico viejo.
    v_base := v_base || '-jugador';
  END IF;
  IF TG_TABLE_NAME = 'matches' THEN
    IF v_base ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      v_base := v_base || '-partida';
    END IF;
    IF v_base = 'nueva' THEN
      v_base := 'nueva-partida';
    ELSIF v_base LIKE '%-vs-%' THEN
      v_base := left(v_base, 52) || '-partida';
      v_base := rtrim(v_base, '-');
      IF v_base NOT LIKE '%-partida' THEN
        v_base := v_base || '-partida';
      END IF;
    END IF;
  END IF;
  v_slug := v_base;
  LOOP
    EXECUTE format(
      'SELECT EXISTS (SELECT 1 FROM public.%I WHERE slug = $1 AND id::text <> $2)',
      TG_TABLE_NAME
    ) INTO v_taken USING v_slug, coalesce(NEW.id::text, '');
    EXIT WHEN NOT v_taken;
    v_n := v_n + 1;
    v_slug := left(v_base, 56) || '-' || v_n::text;
  END LOOP;
  NEW.slug := v_slug;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS matches_fill_slug ON public.matches;
CREATE TRIGGER matches_fill_slug
  BEFORE INSERT OR UPDATE ON public.matches
  FOR EACH ROW EXECUTE FUNCTION public.ah_fill_slug('name', 'partida');

DROP TRIGGER IF EXISTS players_fill_slug ON public.players;
CREATE TRIGGER players_fill_slug
  BEFORE INSERT OR UPDATE ON public.players
  FOR EACH ROW EXECUTE FUNCTION public.ah_fill_slug('current_username', 'jugador');

DROP TRIGGER IF EXISTS external_games_fill_slug ON public.external_games;
CREATE TRIGGER external_games_fill_slug
  BEFORE INSERT OR UPDATE ON public.external_games
  FOR EACH ROW EXECUTE FUNCTION public.ah_fill_slug('title', 'evento');

DROP TRIGGER IF EXISTS match_events_fill_slug ON public.match_events;
CREATE TRIGGER match_events_fill_slug
  BEFORE INSERT OR UPDATE ON public.match_events
  FOR EACH ROW EXECUTE FUNCTION public.ah_fill_slug('name', 'evento');

-- Relleno de los existentes (el trigger hace el trabajo fila a fila).
UPDATE public.matches SET slug = NULL WHERE slug IS NULL OR slug = '';
UPDATE public.players SET slug = NULL WHERE slug IS NULL OR slug = '';
UPDATE public.external_games SET slug = NULL WHERE slug IS NULL OR slug = '';
UPDATE public.match_events SET slug = NULL WHERE slug IS NULL OR slug = '';

CREATE UNIQUE INDEX IF NOT EXISTS matches_slug_key
  ON public.matches (slug) WHERE slug IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS players_slug_key
  ON public.players (slug) WHERE slug IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS external_games_slug_key
  ON public.external_games (slug) WHERE slug IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS match_events_slug_key
  ON public.match_events (slug) WHERE slug IS NOT NULL;

COMMENT ON COLUMN public.matches.slug IS 'Slug con el nombre para enlaces /partidas/<slug> y /j/<slug>. Estable al renombrar.';
COMMENT ON COLUMN public.players.slug IS 'Slug con el username para enlaces /jugador/<slug>. Estable al cambiar de username.';
COMMENT ON COLUMN public.external_games.slug IS 'Slug con el título del evento aliado para anclas/enlaces con nombre.';
COMMENT ON COLUMN public.match_events.slug IS 'Slug con el nombre del evento para anclas/enlaces con nombre.';

-- Vistas públicas: mismas columnas de siempre + slug al final.
CREATE OR REPLACE VIEW public.public_matches_view AS
 SELECT id, name, match_type, status, alliance_id, alliance_a_id,
    alliance_b_id, league_id, max_players, winners_declared,
    requires_approval, is_private, created_at, category, image_url,
    event_id, slug
   FROM public.matches
  WHERE ((status <> ALL (ARRAY['draft'::text, 'finished'::text, 'archived'::text]))
    AND (match_type <> 'internal'::text) AND (is_private = false));

CREATE OR REPLACE VIEW public.public_players_view AS
 SELECT id, current_username, current_alliance_id, status, total_kills,
    total_deaths, games_played, last_seen, reputation_score, slug
   FROM public.players;

CREATE OR REPLACE VIEW public.public_match_events_view AS
 SELECT e.id, e.name, e.description, e.image_url, e.start_date, e.end_date,
    e.status, e.match_type, e.is_official, e.organizer_alliance_id,
    e.created_at, count(m.id) AS room_count,
    COALESCE(sum(m.max_players), (0)::bigint) AS max_players,
    COALESCE(sum(rc.confirmed), (0)::numeric) AS registered_players,
    e.slug
   FROM ((public.match_events e
     LEFT JOIN public.matches m ON ((m.event_id = e.id)))
     LEFT JOIN LATERAL ( SELECT count(*) AS confirmed
           FROM public.match_registrations r
          WHERE ((r.match_id = m.id) AND (r.status = 'confirmed'::text))) rc ON (true))
  GROUP BY e.id;

-- short_links: el código pasa a poder ser un slug con nombre.
-- Los códigos viejos de 6 caracteres siguen siendo válidos.
ALTER TABLE public.short_links DROP CONSTRAINT IF EXISTS short_links_code_check;
ALTER TABLE public.short_links ADD CONSTRAINT short_links_code_check
  CHECK (
    char_length(code) BETWEEN 3 AND 80
    AND code ~ '^[A-Za-z0-9]+(-[A-Za-z0-9]+)*$'
  );

COMMENT ON TABLE public.short_links IS 'Enlaces propios alliancehub.app/j/<slug-con-nombre> (antes código de 6; los viejos siguen resolviendo) que redirigen al enlace de la partida/formulario. Sin caducidad: desaparecen con su dueño.';

-- Resolución: slug sin importar mayúsculas; código viejo exacto.
-- Solo devuelve el destino si existe, no está revocado y su dueño
-- (partida o alianza) sigue existiendo. Suma 1 clic.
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
  WHERE s.revoked = false
    AND (
      s.code = p_code
      OR (s.code ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND s.code = lower(p_code))
    )
    AND (s.match_id IS NULL OR EXISTS (SELECT 1 FROM public.matches m WHERE m.id = s.match_id))
    AND (s.alliance_id IS NULL OR EXISTS (SELECT 1 FROM public.alliances a WHERE a.id = s.alliance_id))
  RETURNING s.target_url;
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_short_link(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_short_link(text) TO anon, authenticated;

-- Alias con nombre para las partidas públicas que ya existen, para
-- que /j/<slug> funcione ya sin esperar a que un admin abra la ficha.
-- Las privadas NO: su enlace lleva código (lo crea el admin al abrir
-- la ficha) porque solo el nombre sería adivinable.
INSERT INTO public.short_links (code, target_url, match_id, created_by)
SELECT m.slug,
       'https://alliancehub.app/partidas/' || m.slug,
       m.id,
       m.created_by
  FROM public.matches m
 WHERE m.is_private = false AND m.slug IS NOT NULL
ON CONFLICT (code) DO NOTHING;

-- Y el del formulario de identificación si está activo.
INSERT INTO public.short_links (code, target_url, match_id, created_by)
SELECT m.slug || '-identificacion',
       'https://alliancehub.app/partidas/' || m.slug || '/identificacion',
       m.id,
       m.created_by
  FROM public.matches m
 WHERE m.identification_form_enabled = true AND m.slug IS NOT NULL
ON CONFLICT (code) DO NOTHING;

NOTIFY pgrst, 'reload schema';
