-- Tactics: cruce censo vs partida.
--
-- Dado un plan de Tactics (map_plans) y los game_id de los jugadores de una
-- partida, devuelve qué jugadores están en el censo (census_players) y en qué
-- sección/alianza (census_sections), para marcar en el mapa quién es de los
-- nuestros y quién no.
--
-- Seguridad:
-- - SECURITY DEFINER: census_players tiene RLS y contiene teléfonos
--   (phone_cipher / phone_last4). Esta función es la única puerta y selecciona
--   SOLO game_id, name, nombre de la sección y confirmed. Nunca devuelve
--   teléfono, últimos 4, whatsapp_username, notas ni user_id.
-- - Exige el editor_token exacto de ESE plan (map_plans.editor_token).
--   El viewer_token no sirve. Plan inexistente y token equivocado dan el
--   mismo error genérico, sin revelar cuál de los dos falló.
-- - Solo responde por los game_id que el llamador ya trae de la partida;
--   no permite listar el censo completo. Tope de 1000 ids por llamada
--   (una partida grande ronda los 500 jugadores).
-- - Sin edge function: RPC directa de PostgREST, como get_cloud_plan.

-- Índice para buscar por game_id sin sección (el existente es
-- (section_id, game_id), que no sirve para este cruce).
create index if not exists census_players_game_id_trim_idx
  on public.census_players ((btrim(game_id)))
  where game_id is not null;

create or replace function public.tactics_census_cross(
  p_plan_id uuid,
  p_editor_token text,
  p_game_ids text[]
)
returns table (
  game_id text,
  name text,
  section_name text,
  confirmed boolean
)
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_ids text[];
begin
  if p_plan_id is null
     or p_editor_token is null
     or btrim(p_editor_token) = ''
     or not exists (
       select 1
       from public.map_plans mp
       where mp.id = p_plan_id
         and mp.editor_token = p_editor_token
     ) then
    raise exception using
      errcode = '42501',
      message = 'Plan o token no válido.';
  end if;

  if p_game_ids is null then
    return;
  end if;

  if coalesce(array_length(p_game_ids, 1), 0) > 1000 then
    raise exception using
      errcode = '22023',
      message = 'Demasiados game_id en una sola llamada (máximo 1000).';
  end if;

  select array_agg(distinct btrim(x))
    into v_ids
    from unnest(p_game_ids) as x
   where x is not null
     and btrim(x) <> '';

  if v_ids is null then
    return;
  end if;

  -- Un mismo game_id puede estar en varias secciones: una fila por registro
  -- del censo, para que el cliente vea todas sus alianzas.
  return query
  select btrim(cp.game_id), cp.name, cs.name, cp.confirmed
    from public.census_players cp
    join public.census_sections cs on cs.id = cp.section_id
   where cp.game_id is not null
     and btrim(cp.game_id) = any (v_ids)
   order by cs.name, cp.name, btrim(cp.game_id);
end;
$function$;

comment on function public.tactics_census_cross(uuid, text, text[]) is
  'Cruce censo vs partida para Tactics: valida editor_token del plan y devuelve solo game_id, name, section_name y confirmed de los game_id pedidos. Nunca teléfono ni últimos 4.';

revoke all on function public.tactics_census_cross(uuid, text, text[]) from public;
grant execute on function public.tactics_census_cross(uuid, text, text[])
  to anon, authenticated, service_role;

notify pgrst, 'reload schema';
