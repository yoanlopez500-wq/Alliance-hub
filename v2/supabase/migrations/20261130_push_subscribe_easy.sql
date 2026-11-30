-- ============================================================
-- Push: via facil de suscripcion (30 nov 2026)
-- Auditoría push 2026-11-30 (H4-H7): Yoan no tenia suscripcion, nadie
-- se suscribia desde el 20 oct, GET_LAST_PUSH no lo leia ninguna UI y no
-- habia forma de probar desde la app. El frontend de esta rama (banner al
-- entrar, chip en la landing, boton de prueba y ultimo push en Cuenta,
-- re-suscribir si la suscripcion esta muerta) necesita estas dos RPCs.
--
-- Seguridad: el cliente NUNCA puede llamar a push-notify directo (exige
-- x-hook-secret, que solo vive en push_config con service role). La prueba
-- pasa por request_push_test, que demuestra posesion del endpoint (una URL
-- aleatoria que solo conoce el navegador suscrito) y dispara push_notify()
-- por pg_net, como los triggers. Limite: 1 prueba por minuto y endpoint.
--
-- NO TOCA el fallo de alliance_invitation (H3: subject_id UUID con
-- dedupe_key de texto): eso es trabajo aparte.
-- PENDIENTE DE APLICAR en produccion (SQL editor de Supabase o CLI):
-- este archivo solo viaja en el repo; sin aplicarlo, el frontend degrada
-- con mensajes claros (check -> 'unknown', prueba -> 'not_deployed').
-- Tras aplicarlo: NOTIFY pgrst, 'reload schema'; y redesplegar la Edge
-- Function push-notify para el evento push_test.
-- ============================================================

-- 1) ¿Sigue viva en el servidor la suscripcion de este navegador?
-- Solo lectura de la fila por endpoint. Sin SELECT anon sobre
-- push_subscriptions (RLS lo prohibe), esta RPC es la unica forma de que
-- el cliente compruebe si su suscripcion local esta muerta.
CREATE OR REPLACE FUNCTION public.check_push_subscription(p_endpoint text)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT EXISTS (SELECT 1 FROM public.push_subscriptions WHERE endpoint = p_endpoint);
$$;

GRANT EXECUTE ON FUNCTION public.check_push_subscription(text) TO anon, authenticated;

-- 2) Pedir una push de prueba solo a este navegador.
-- El dedupe_key es un UUID derivado del endpoint + minuto actual: cambia
-- cada minuto, asi el log (subject_id, event) limita a 1 prueba/minuto
-- por endpoint sin depender de ninguna columna de fecha. La Edge Function
-- vuelve a comprobarlo antes de enviar (defensa en profundidad).
CREATE OR REPLACE FUNCTION public.request_push_test(p_endpoint text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  v_minute text := to_char(date_trunc('minute', now()), 'YYYY-MM-DD HH24:MI');
  v_hash text := md5(p_endpoint || '|' || v_minute);
  v_subject uuid := (
    substr(v_hash, 1, 8) || '-' || substr(v_hash, 9, 4) || '-' ||
    substr(v_hash, 13, 4) || '-' || substr(v_hash, 17, 4) || '-' ||
    substr(v_hash, 21, 12)
  )::uuid;
  v_player_id bigint;
BEGIN
  IF p_endpoint IS NULL OR p_endpoint !~ '^https://' OR length(p_endpoint) > 1000 THEN
    RAISE EXCEPTION 'endpoint invalido';
  END IF;

  SELECT player_id INTO v_player_id
  FROM public.push_subscriptions
  WHERE endpoint = p_endpoint;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no_subscription';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.push_notification_log
    WHERE subject_id = v_subject AND event = 'push_test'
  ) THEN
    RAISE EXCEPTION 'rate_limited';
  END IF;

  PERFORM public.push_notify(jsonb_build_object(
    'event', 'push_test',
    'endpoint', p_endpoint,
    'dedupe_key', v_subject::text
  ));
  RETURN jsonb_build_object('ok', true, 'player_id', v_player_id);
END;
$fn$;

GRANT EXECUTE ON FUNCTION public.request_push_test(text) TO anon, authenticated;
