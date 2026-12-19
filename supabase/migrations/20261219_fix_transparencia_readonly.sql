-- Fix: match_cases_public es STABLE (transacción read-only en PostgREST),
-- pero llamaba verify_player_token(), que hace UPDATE last_used.
-- Resultado: "cannot execute UPDATE in a read-only transaction" al abrir
-- Transparencia con sesión de jugador. El SELECT por token ya verifica.
do $do$
declare v_def text;
begin
  select pg_get_functiondef(p.oid) into v_def
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'match_cases_public';
  v_def := replace(v_def,
    E'    if v_me is not null and not public.verify_player_token(v_me, p_token) then\n      v_me := null;\n    end if;\n',
    '');
  execute v_def;
end $do$;
notify pgrst, 'reload schema';
