-- Fix selector de alianza anfitriona (23 dic 2026): Umbral Negro y otras
-- alianzas reales no salían al crear partida desde el Panel.
--
-- Causa: el selector leía solo public.alliances (AllianceHub), pero
-- Umbral Negro / Orden Daedra / Federación existen como secciones
-- VERIFICADAS del Panel (census_sections.verified = true) sin fila en
-- alliances y con alliancehub_alliance_id = null. No era un filtro de
-- permisos: simplemente no estaban en la fuente que leía el selector.
--
-- Corrección (mismo SQL en panel-de-alianzas 0026 y en Alliance-hub
-- 20261223_panel_partidas_alianzas.sql; idempotente):
-- * census_panel_match_alliances(p_section): fuente única del selector.
--   - staff/superadmin: todas las alianzas reales de AllianceHub no
--     rechazadas ni inactivas (las sin verificar salen marcadas) MÁS las
--     secciones verificadas del Panel aún sin vincular.
--   - líder normal: su alianza + alianzas verificadas + secciones
--     verificadas del Panel (mismo criterio que retar a un duelo).
--     Nunca rechazadas/inactivas/sin verificar ajenas (anti-spam).
-- * Al elegir una sección verificada sin vincular como anfitriona, lado
--   A/B o reglas, census_resolve_panel_alliance crea su alianza real en
--   AllianceHub (verified) y la vincula a la sección en ese momento; si
--   ya existe una alianza con el mismo nombre normalizado, la vincula
--   en vez de duplicarla. Nada se crea solo por listar.
-- * Un líder de una sección verificada sin vincular ya puede crear
--   partidas reales (antes can_manage exigía el vínculo y quedaba fuera);
--   su anfitriona se materializa/vincula al guardar la primera partida.
-- * Solo id/nombre/tag/estado de verificación: ningún teléfono ni dato
--   privado entra ni sale por estas RPC.

begin;

-- ---------- materializar/vincular la alianza de una sección ----------
create or replace function public.census_ensure_section_alliance(p_section uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_s public.census_sections%rowtype;
  v_id uuid;
  v_tag text;
  v_base text;
  v_n int := 1;
begin
  select * into v_s from public.census_sections where id = p_section;
  if not found or not v_s.verified then
    raise exception 'Esa alianza del Panel no está confirmada.';
  end if;
  if v_s.alliancehub_alliance_id is not null then
    return v_s.alliancehub_alliance_id;
  end if;
  -- ¿Ya existe en AllianceHub con el mismo nombre? Vincular, no duplicar.
  select a.id into v_id from public.alliances a
   where public.normalize_alliance_name(a.name)
         = public.normalize_alliance_name(v_s.name)
   order by a.created_at limit 1;
  if v_id is null then
    -- Tag único de 2-10 caracteres a partir de las iniciales del nombre.
    select upper(string_agg(left(w, 1), '')) into v_base
      from unnest(string_to_array(
             public.normalize_alliance_name(v_s.name), ' ')) as w
     where w <> '';
    if v_base is null or length(v_base) < 2 then
      v_base := upper(left(replace(
        public.normalize_alliance_name(v_s.name), ' ', ''), 3));
    end if;
    v_base := left(v_base, 8);
    v_tag := v_base;
    while exists (select 1 from public.alliances where tag = v_tag) loop
      v_n := v_n + 1;
      v_tag := left(v_base, 8) || v_n::text;
    end loop;
    insert into public.alliances (name, tag, status, verification_status, slug)
    values (v_s.name, v_tag, 'active', 'verified', v_s.slug)
    returning id into v_id;
  end if;
  update public.census_sections
     set alliancehub_alliance_id = v_id
   where id = p_section;
  return v_id;
end $$;

-- ---------- resolver una referencia del selector a alianza real ----------
-- p_ref puede ser alliances.id o census_sections.id (verificada, sin
-- vincular). Aplica el criterio de elegibilidad según quién llama.
create or replace function public.census_resolve_panel_alliance(
  p_section uuid, p_ref uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_a public.alliances%rowtype;
  v_own uuid := public.census_panel_match_section_alliance(p_section);
begin
  if p_ref is null then return null; end if;
  select * into v_a from public.alliances where id = p_ref;
  if found then
    if v_a.verification_status = 'rejected'
       or coalesce(v_a.status, 'active') = 'inactive' then
      raise exception 'Esa alianza no está disponible (rechazada o inactiva).';
    end if;
    if not public.is_staff()
       and v_a.verification_status <> 'verified'
       and p_ref is distinct from v_own then
      raise exception 'Solo puedes elegir alianzas confirmadas.';
    end if;
    return v_a.id;
  end if;
  if exists (select 1 from public.census_sections
              where id = p_ref and verified) then
    return public.census_ensure_section_alliance(p_ref);
  end if;
  raise exception 'Alianza no encontrada o no confirmada.';
end $$;

-- ---------- fuente única del selector de alianzas ----------
create or replace function public.census_panel_match_alliances(p_section uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_staff boolean := public.is_staff();
begin
  if not v_staff and not (
       p_section is not null
       and exists (select 1 from public.census_sections
                    where id = p_section and verified)
       and public.census_has_permission(p_section, 'matches.manage')) then
    raise exception 'No tienes permiso para elegir alianzas de partidas.';
  end if;
  return coalesce((
    select jsonb_agg(x.obj order by x.name)
    from (
      select a.name, jsonb_build_object(
        'id', a.id, 'name', a.name, 'tag', a.tag,
        'verified', a.verification_status = 'verified',
        'source', 'alliancehub',
        'section_id', (select s.id from public.census_sections s
                        where s.alliancehub_alliance_id = a.id
                        order by s.created_at limit 1)
      ) as obj
      from public.alliances a
      where a.verification_status <> 'rejected'
        and coalesce(a.status, 'active') <> 'inactive'
        and (v_staff
             or a.verification_status = 'verified'
             or a.id = public.census_panel_match_section_alliance(p_section))
      union all
      -- Alianzas reales confirmadas en el Panel que aún no tienen fila
      -- en AllianceHub (Umbral Negro, Orden Daedra, Federación...).
      select s.name, jsonb_build_object(
        'id', s.id, 'name', s.name, 'tag', null,
        'verified', true, 'source', 'panel_section', 'section_id', s.id
      )
      from public.census_sections s
      where s.verified and s.alliancehub_alliance_id is null
    ) x
  ), '[]'::jsonb);
end $$;

-- ---------- un líder confirmado sin vincular también puede crear ----------
create or replace function public.census_panel_can_manage_matches(p_section uuid)
returns boolean language plpgsql stable security definer set search_path = public as $$
begin
  if public.is_staff() then return true; end if;
  if p_section is null then return false; end if;
  return public.census_has_permission(p_section, 'matches.manage')
     and exists (select 1 from public.census_sections
                  where id = p_section and verified);
end $$;

-- ---------- crear / editar: resolver referencias del selector ----------
create or replace function public.census_panel_match_upsert(
  p_section uuid, p_match_id uuid, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_m public.matches%rowtype;
  v_existing public.matches%rowtype;
  v_staff boolean := public.is_staff();
  v_section_alliance uuid := public.census_panel_match_section_alliance(p_section);
  v_creds boolean := public.census_panel_can_see_credentials(p_section);
  v_name text := nullif(trim(coalesce(p_payload->>'name','')), '');
  v_status text := coalesce(nullif(p_payload->>'status',''), 'draft');
  v_mode text := coalesce(nullif(p_payload->>'starts_mode',''), 'tba');
  v_max int := nullif(p_payload->>'max_players','')::int;
  v_duo boolean := coalesce((p_payload->>'duo_mode')::boolean, false);
  v_teams boolean := coalesce((p_payload->>'use_teams')::boolean, false) or v_duo;
  v_host uuid; v_a uuid; v_b uuid; v_rules uuid;
  v_team jsonb; v_team_id uuid; v_keep uuid[] := array[]::uuid[];
  v_idx int := 0;
begin
  if not public.census_panel_can_manage_matches(p_section) then
    raise exception 'No tienes permiso para gestionar partidas de AllianceHub desde el Panel (falta matches.manage o vincular tu alianza).';
  end if;
  if v_name is null or char_length(v_name) > 120 then
    raise exception 'Escribe el nombre de la partida (máximo 120 caracteres).';
  end if;
  if v_status not in ('draft','open','closed','in_progress','finished','cancelled') then
    raise exception 'Estado no válido.';
  end if;
  if v_mode not in ('exact','soon','tba') then
    raise exception 'Modo de fecha no válido.';
  end if;
  if v_mode = 'exact' and nullif(p_payload->>'starts_at','') is null then
    raise exception 'Fecha exacta: elige fecha y hora, o cambia el modo a próximamente / por anunciar.';
  end if;
  if v_max is not null and (v_max <= 0 or v_max > 10000) then
    raise exception 'El cupo debe ser un número positivo.';
  end if;
  if v_duo and v_max is not null and v_max % 2 <> 0 then
    raise exception 'En modo dúos el cupo debe ser par (equipos de 2).';
  end if;
  if char_length(coalesce(p_payload->>'description','')) > 4000
     or char_length(coalesce(p_payload->>'custom_rules_text','')) > 20000
     or char_length(coalesce(p_payload->>'starts_label','')) > 80
     or char_length(coalesce(p_payload->>'map_name','')) > 80
     or char_length(coalesce(p_payload->>'game_speed','')) > 40 then
    raise exception 'Algún texto supera el límite permitido.';
  end if;
  if nullif(p_payload->>'image_url','') is not null
     and p_payload->>'image_url' !~ '^https://' then
    raise exception 'La imagen debe ser una URL https.';
  end if;

  if p_match_id is not null then
    select * into v_existing from public.matches where id = p_match_id;
    if not found then raise exception 'Partida no encontrada.'; end if;
    if not public.census_panel_match_is_mine(p_section, v_existing) then
      raise exception 'Esa partida no es de tu alianza.';
    end if;
  end if;

  -- Anfitriona: la de la sección; solo staff puede elegir otra / global.
  -- Las referencias pueden ser una alianza de AllianceHub o una sección
  -- verificada del Panel aún sin vincular (p. ej. Umbral Negro): al
  -- elegirla se crea/vincula su alianza real (census_resolve_panel_alliance).
  v_host := case when v_staff
                 then public.census_resolve_panel_alliance(p_section,
                        nullif(p_payload->>'alliance_id','')::uuid)
                 else coalesce(v_existing.alliance_id,
                        public.census_resolve_panel_alliance(p_section, p_section)) end;
  v_a := case when p_match_id is not null
               and nullif(p_payload->>'alliance_a_id','')::uuid is not distinct from v_existing.alliance_a_id
              then v_existing.alliance_a_id
              else public.census_resolve_panel_alliance(p_section,
                     nullif(p_payload->>'alliance_a_id','')::uuid) end;
  v_b := case when p_match_id is not null
               and nullif(p_payload->>'alliance_b_id','')::uuid is not distinct from v_existing.alliance_b_id
              then v_existing.alliance_b_id
              else public.census_resolve_panel_alliance(p_section,
                     nullif(p_payload->>'alliance_b_id','')::uuid) end;
  v_rules := case when p_match_id is not null
               and nullif(p_payload->>'rules_alliance_id','')::uuid is not distinct from v_existing.rules_alliance_id
              then v_existing.rules_alliance_id
              else public.census_resolve_panel_alliance(p_section,
                     nullif(p_payload->>'rules_alliance_id','')::uuid) end;

  if p_match_id is null then
    insert into public.matches (
      name, description, status, match_type, category, alliance_id,
      alliance_a_id, alliance_b_id, event_id, max_players, starts_at,
      starts_mode, starts_label, map_name, game_speed, image_url,
      is_private, is_official, requires_approval, use_global_rules,
      rules_alliance_id, custom_rules_text, use_teams, duo_mode, duo_closed,
      identification_form_enabled, game_id, password, share_token, created_by)
    values (
      v_name,
      nullif(trim(coalesce(p_payload->>'description','')), ''),
      v_status,
      coalesce(nullif(p_payload->>'match_type',''), 'internal'),
      coalesce(nullif(p_payload->>'category',''), 'alliance_hub'),
      v_host,
      v_a,
      v_b,
      nullif(p_payload->>'event_id','')::uuid,
      v_max,
      nullif(p_payload->>'starts_at','')::timestamptz,
      v_mode,
      nullif(trim(coalesce(p_payload->>'starts_label','')), ''),
      nullif(trim(coalesce(p_payload->>'map_name','')), ''),
      nullif(trim(coalesce(p_payload->>'game_speed','')), ''),
      nullif(p_payload->>'image_url',''),
      coalesce((p_payload->>'is_private')::boolean, false),
      case when v_staff then coalesce((p_payload->>'is_official')::boolean, false) else false end,
      coalesce((p_payload->>'requires_approval')::boolean, false),
      coalesce((p_payload->>'use_global_rules')::boolean, false),
      v_rules,
      nullif(trim(coalesce(p_payload->>'custom_rules_text','')), ''),
      v_teams, v_duo,
      coalesce((p_payload->>'duo_closed')::boolean, false),
      coalesce((p_payload->>'identification_form_enabled')::boolean, false),
      case when v_creds then nullif(trim(coalesce(p_payload->>'game_id','')), '') end,
      case when v_creds then nullif(p_payload->>'password','') end,
      case when coalesce((p_payload->>'is_private')::boolean, false)
           then gen_random_uuid() end,
      auth.uid())
    returning * into v_m;
  else
    update public.matches set
      name = v_name,
      description = nullif(trim(coalesce(p_payload->>'description','')), ''),
      status = v_status,
      match_type = coalesce(nullif(p_payload->>'match_type',''), match_type),
      alliance_id = v_host,
      alliance_a_id = v_a,
      alliance_b_id = v_b,
      event_id = nullif(p_payload->>'event_id','')::uuid,
      max_players = v_max,
      starts_at = nullif(p_payload->>'starts_at','')::timestamptz,
      starts_mode = v_mode,
      starts_label = nullif(trim(coalesce(p_payload->>'starts_label','')), ''),
      map_name = nullif(trim(coalesce(p_payload->>'map_name','')), ''),
      game_speed = nullif(trim(coalesce(p_payload->>'game_speed','')), ''),
      image_url = nullif(p_payload->>'image_url',''),
      is_private = coalesce((p_payload->>'is_private')::boolean, is_private),
      is_official = case when v_staff
        then coalesce((p_payload->>'is_official')::boolean, is_official)
        else is_official end,
      requires_approval = coalesce((p_payload->>'requires_approval')::boolean, requires_approval),
      use_global_rules = coalesce((p_payload->>'use_global_rules')::boolean, use_global_rules),
      rules_alliance_id = v_rules,
      custom_rules_text = nullif(trim(coalesce(p_payload->>'custom_rules_text','')), ''),
      use_teams = v_teams, duo_mode = v_duo,
      duo_closed = coalesce((p_payload->>'duo_closed')::boolean, duo_closed),
      identification_form_enabled =
        coalesce((p_payload->>'identification_form_enabled')::boolean, identification_form_enabled),
      game_id = case when v_creds
        then nullif(trim(coalesce(p_payload->>'game_id','')), '') else game_id end,
      password = case when v_creds
        then nullif(p_payload->>'password','') else password end,
      share_token = case
        when coalesce((p_payload->>'is_private')::boolean, is_private)
             and share_token is null then gen_random_uuid()
        else share_token end
    where id = p_match_id
    returning * into v_m;
  end if;

  -- Equipos / dúos: sincroniza la lista enviada (nombre + cupo por equipo).
  if v_teams and jsonb_typeof(p_payload->'teams') = 'array' then
    for v_team in select * from jsonb_array_elements(p_payload->'teams') loop
      v_idx := v_idx + 1;
      if coalesce(trim(v_team->>'name'), '') = '' then
        raise exception 'Cada equipo necesita un nombre.';
      end if;
      if v_duo and coalesce(nullif(v_team->>'max_members','')::int, 2) <> 2 then
        raise exception 'En modo dúos cada equipo es de 2.';
      end if;
      v_team_id := nullif(v_team->>'id','')::uuid;
      if v_team_id is not null and exists (
           select 1 from public.match_teams
            where id = v_team_id and match_id = v_m.id) then
        update public.match_teams
           set name = trim(v_team->>'name'),
               max_members = case when v_duo then 2
                 else nullif(v_team->>'max_members','')::int end,
               sort_order = v_idx
         where id = v_team_id;
      else
        insert into public.match_teams (match_id, name, max_members, sort_order)
        values (v_m.id, trim(v_team->>'name'),
                case when v_duo then 2
                     else nullif(v_team->>'max_members','')::int end,
                v_idx)
        returning id into v_team_id;
      end if;
      v_keep := v_keep || v_team_id;
    end loop;
    -- Equipos quitados en el formulario: se borran (sus miembros salen
    -- del equipo; la inscripción en la partida se conserva).
    delete from public.match_teams
     where match_id = v_m.id and not (id = any(v_keep));
  end if;

  if p_section is not null then
    perform public.census_audit(p_section,
      case when p_match_id is null then 'ah_match.create' else 'ah_match.update' end,
      jsonb_build_object('match_id', v_m.id, 'name', v_m.name, 'slug', v_m.slug,
                         'status', v_m.status));
  end if;

  return jsonb_build_object('id', v_m.id, 'slug', v_m.slug,
    'status', v_m.status, 'credentials_visible', v_creds);
end $$;

revoke execute on function
  public.census_ensure_section_alliance(uuid),
  public.census_resolve_panel_alliance(uuid, uuid)
from public, anon, authenticated;
revoke execute on function public.census_panel_match_alliances(uuid)
from public, anon;
grant execute on function public.census_panel_match_alliances(uuid)
to authenticated;

commit;
notify pgrst, 'reload schema';
