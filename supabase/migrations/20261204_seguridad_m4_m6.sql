-- Seguridad M4 + M6 (3 dic 2026, plan de mitigacion)
-- M4: quedaban codigos legacy AH+6 (8 caracteres) sin usar, incluidos de
--     superadmin, y verify_leader_invite servia de oraculo sin limite de
--     intentos. Se regeneran los sin usar como AH+10 (mismo alfabeto sin
--     caracteres ambiguos que web/src/lib/invites.ts) y se limita el oraculo.
--     NADIE pierde su invitacion: solo cambia el codigo; hay que avisar a los
--     duenos de los codigos regenerados (eran 3: 1 alliance_leader y
--     2 superadmin, medido en vivo el 3 dic 2026).
-- M6: el codigo de transferencia TR- + 6 caracteres (24 bits) se alarga a
--     10 caracteres (40 bits) y se limitan los intentos de canje.
-- El limite de intentos usa una tablita generica public_rate_limits.

CREATE TABLE IF NOT EXISTS public.public_rate_limits (
  key text PRIMARY KEY,
  attempts int NOT NULL DEFAULT 0,
  window_start timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.public_rate_limits ENABLE ROW LEVEL SECURITY;
-- Sin politicas: solo service_role / SECURITY DEFINER la tocan por API.

-- Devuelve true si el intento cabe en el limite (y lo cuenta), false si no.
CREATE OR REPLACE FUNCTION public.rate_limit_check(p_key text, p_max int, p_window_seconds int)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_attempts int;
  v_window timestamptz;
BEGIN
  SELECT attempts, window_start INTO v_attempts, v_window
  FROM public.public_rate_limits WHERE key = p_key;
  IF NOT FOUND THEN
    INSERT INTO public.public_rate_limits (key, attempts, window_start)
    VALUES (p_key, 1, now());
    RETURN true;
  END IF;
  IF v_window < now() - make_interval(secs => p_window_seconds) THEN
    UPDATE public.public_rate_limits
    SET attempts = 1, window_start = now() WHERE key = p_key;
    RETURN true;
  END IF;
  IF v_attempts >= p_max THEN
    RETURN false;
  END IF;
  UPDATE public.public_rate_limits
  SET attempts = attempts + 1 WHERE key = p_key;
  RETURN true;
END;
$function$;

-- ============ M4: regenerar codigos legacy sin usar como AH+10 ============
DO $do$
DECLARE
  r record;
  v_chars text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_code text;
  v_i int;
  v_tries int;
BEGIN
  FOR r IN SELECT id FROM public.admin_invites
           WHERE used = false AND code ~ '^AH[A-Z0-9]{6}$'
  LOOP
    v_tries := 0;
    LOOP
      v_code := 'AH';
      FOR v_i IN 1..10 LOOP
        v_code := v_code || substr(v_chars, 1 + floor(random() * length(v_chars))::int, 1);
      END LOOP;
      EXIT WHEN NOT EXISTS (SELECT 1 FROM public.admin_invites WHERE code = v_code);
      v_tries := v_tries + 1;
      IF v_tries > 50 THEN RAISE EXCEPTION 'no se pudo generar un codigo unico'; END IF;
    END LOOP;
    UPDATE public.admin_invites SET code = v_code WHERE id = r.id;
  END LOOP;
END;
$do$;

-- ============ M4: limite de intentos en el oraculo verify_leader_invite ============
CREATE OR REPLACE FUNCTION public.verify_leader_invite(p_code text)
RETURNS TABLE(player_id bigint, alliance_id uuid, alliance_name text, role text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT public.rate_limit_check('verify_invite:' || upper(trim(p_code)), 10, 300) THEN
    RAISE EXCEPTION 'Demasiados intentos con este codigo, espera unos minutos';
  END IF;
  RETURN QUERY
  SELECT ai.player_id::bigint, ai.alliance_id, a.name AS alliance_name, ai.role
  FROM public.admin_invites ai
  LEFT JOIN public.alliances a ON a.id = ai.alliance_id
  WHERE ai.code = upper(trim(p_code)) AND ai.used = false
    AND (ai.expires_at IS NULL OR ai.expires_at > now())
  LIMIT 1;
END;
$function$;

-- ============ M6: codigo de transferencia mas largo + limite de intentos ============
CREATE OR REPLACE FUNCTION public.generate_transfer_code(p_player_id bigint, p_token text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  new_code text;
BEGIN
  IF NOT public.verify_player_token(p_player_id, p_token) THEN
    RAISE EXCEPTION 'sesion de jugador invalida';
  END IF;
  new_code := 'TR-' || upper(substring(md5(random()::text || gen_random_uuid()::text) from 1 for 10));
  UPDATE public.player_tokens
  SET transfer_code = new_code, transfer_expires_at = now() + interval '10 minutes'
  WHERE player_id = p_player_id;
  RETURN new_code;
END;
$function$;

CREATE OR REPLACE FUNCTION public.claim_transfer_code(p_transfer_code text)
RETURNS TABLE(player_id bigint, token text)
LANGUAGE plpgsql
SECURITY DEFINER
AS $function$
BEGIN
  IF NOT public.rate_limit_check('transfer:' || p_transfer_code, 10, 600) THEN
    RAISE EXCEPTION 'Demasiados intentos con este codigo, espera unos minutos';
  END IF;
  RETURN QUERY
  UPDATE public.player_tokens pt
  SET token = gen_random_uuid()::text,
      transfer_code = null,
      transfer_expires_at = null,
      last_used = now()
  WHERE pt.transfer_code = p_transfer_code
    AND pt.transfer_expires_at > now()
  RETURNING pt.player_id, pt.token;
END;
$function$;
