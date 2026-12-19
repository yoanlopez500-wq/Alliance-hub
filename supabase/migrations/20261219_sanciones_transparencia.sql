-- AllianceHub: motor único de sanciones + expediente de transparencia por partida.
-- Decisiones Yoan 19 dic 2026:
--  * Descuento SOLO del evento donde ocurrió la falta (nunca % sobre el historial).
--  * Suspensiones 7/30/90 días; permanente solo grave reincidente.
--  * Apelar NO pausa puntos; SÍ pausa la suspensión si apela en 48 h,
--    salvo racismo/multicuenta.
--  * Beneficiario inocente pierde la ventaja, sin castigo.
--  * Firmas: Yoan en leves; Yoan + Sergio en graves.
--  * Caso: resumen público, detalle para inscritos; denunciante confidencial
--    si hay riesgo; antecedentes firmes 24 meses (graves/permanentes siempre);
--    capturas con moderación previa.
-- Idempotente en lo posible (IF NOT EXISTS / OR REPLACE).

begin;

-- ============================================================ tablas
create sequence if not exists public.match_case_code_seq;

create table if not exists public.match_cases (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  match_id uuid not null references public.matches(id) on delete cascade,
  accused_player_id bigint not null,
  accused_name text,
  reporter_player_id bigint,
  reporter_name text,
  reporter_confidential boolean not null default false,
  conduct text not null,
  category text not null default 'otro',
  rule_ref text,
  facts text not null,
  public_summary text,
  status text not null default 'received'
    check (status in ('received','admission','archived','open_defense',
                      'deliberation','resolved','appeal','firm','revoked','expired')),
  referee_name text,
  admission_deadline timestamptz,
  defense_deadline timestamptz,
  appeal_deadline timestamptz,
  resolution text,
  sanction_id uuid,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists match_cases_match_idx on public.match_cases(match_id, created_at desc);
create index if not exists match_cases_accused_idx on public.match_cases(accused_player_id);

create table if not exists public.sanctions (
  id uuid primary key default gen_random_uuid(),
  case_id uuid references public.match_cases(id) on delete set null,
  player_id bigint not null,
  player_name text,
  scope text not null default 'event' check (scope in ('event','global','alliance')),
  match_id uuid references public.matches(id) on delete set null,
  alliance_id uuid,
  level integer not null default 1 check (level between 0 and 5),
  category text not null default 'otro',
  conduct text,
  rule_ref text,
  reason text not null,
  penalty_pct numeric not null default 0 check (penalty_pct between 0 and 100),
  kills_nullified integer not null default 0 check (kills_nullified >= 0),
  suspension_days integer check (suspension_days in (7,30,90)),
  permanent boolean not null default false,
  starts_at timestamptz not null default now(),
  ends_at timestamptz,
  appeal_deadline timestamptz,
  suspension_paused boolean not null default false,
  paused_at timestamptz,
  status text not null default 'active' check (status in ('active','revoked','expired')),
  is_beneficiary_adjustment boolean not null default false,
  beneficiary_of uuid references public.sanctions(id) on delete set null,
  signed_by text[] not null default '{}',
  applied_by uuid,
  applied_by_name text,
  revoked_by uuid,
  revoked_at timestamptz,
  revocation_reason text,
  legacy_strike_id uuid,
  evidence_urls text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (penalty_pct = 0 or match_id is not null),
  check (not permanent or suspension_days is null)
);
create index if not exists sanctions_player_idx on public.sanctions(player_id, status);
create index if not exists sanctions_match_idx on public.sanctions(match_id, status);
create unique index if not exists sanctions_legacy_strike_uidx
  on public.sanctions(legacy_strike_id) where legacy_strike_id is not null;

do $$ begin
  if not exists (select 1 from pg_constraint where conname='match_cases_sanction_fk') then
    alter table public.match_cases
      add constraint match_cases_sanction_fk
      foreign key (sanction_id) references public.sanctions(id) on delete set null;
  end if;
end $$;

create table if not exists public.case_statements (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.match_cases(id) on delete cascade,
  kind text not null check (kind in ('admission','cautionary','resolution',
                                     'appeal_resolution','correction','public_note')),
  author_name text not null,
  author_role text not null default 'árbitro',
  body text not null,
  signed_by text[] not null default '{}',
  created_at timestamptz not null default now()
);
create index if not exists case_statements_case_idx on public.case_statements(case_id, created_at);

create table if not exists public.case_contributions (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.match_cases(id) on delete cascade,
  author_player_id bigint not null,
  author_name text,
  kind text not null check (kind in ('evidence','witness','context','correction','defense')),
  body text not null check (char_length(body) between 1 and 2000),
  image_paths text[] not null default '{}' check (coalesce(array_length(image_paths,1),0) <= 3),
  status text not null default 'approved'
    check (status in ('pending_moderation','approved','rejected','hidden')),
  moderated_by uuid,
  moderated_at timestamptz,
  moderation_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists case_contributions_case_idx on public.case_contributions(case_id, created_at);

create table if not exists public.sanction_appeals (
  id uuid primary key default gen_random_uuid(),
  sanction_id uuid not null references public.sanctions(id) on delete cascade,
  case_id uuid references public.match_cases(id) on delete set null,
  player_id bigint not null,
  reason text not null check (char_length(reason) between 10 and 2000),
  status text not null default 'pending' check (status in ('pending','accepted','rejected')),
  filed_at timestamptz not null default now(),
  within_48h boolean not null default false,
  pauses_suspension boolean not null default false,
  resolved_by uuid,
  resolved_at timestamptz,
  resolution text,
  signed_by text[] not null default '{}'
);
create index if not exists sanction_appeals_sanction_idx on public.sanction_appeals(sanction_id, status);

-- RLS: las tablas nuevas solo las lee/escribe el staff directamente;
-- jugadores y público pasan por RPC SECURITY DEFINER que filtran privacidad.
alter table public.match_cases enable row level security;
alter table public.sanctions enable row level security;
alter table public.case_statements enable row level security;
alter table public.case_contributions enable row level security;
alter table public.sanction_appeals enable row level security;

drop policy if exists match_cases_staff_all on public.match_cases;
create policy match_cases_staff_all on public.match_cases
  for all to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists sanctions_staff_all on public.sanctions;
create policy sanctions_staff_all on public.sanctions
  for all to authenticated using (public.is_staff()) with check (public.is_staff());
-- Declaraciones del árbitro: firmadas y NO editables (sin update/delete).
drop policy if exists case_statements_staff_read on public.case_statements;
create policy case_statements_staff_read on public.case_statements
  for select to authenticated using (public.is_staff());
drop policy if exists case_statements_staff_insert on public.case_statements;
create policy case_statements_staff_insert on public.case_statements
  for insert to authenticated with check (public.is_staff());
drop policy if exists case_contributions_staff_all on public.case_contributions;
create policy case_contributions_staff_all on public.case_contributions
  for all to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists sanction_appeals_staff_all on public.sanction_appeals;
create policy sanction_appeals_staff_all on public.sanction_appeals
  for all to authenticated using (public.is_staff()) with check (public.is_staff());

revoke all on public.match_cases, public.sanctions, public.case_statements,
  public.case_contributions, public.sanction_appeals from anon;
grant select, insert, update, delete on public.match_cases, public.sanctions,
  public.case_contributions, public.sanction_appeals to authenticated;
grant select, insert on public.case_statements to authenticated;

-- Auditoría automática de cada cambio (quién/cuándo/antes/después).
do $$
declare t text;
begin
  foreach t in array array['match_cases','sanctions','case_statements',
                           'case_contributions','sanction_appeals'] loop
    execute format('drop trigger if exists trg_audit_%s on public.%I', t, t);
    execute format('create trigger trg_audit_%s after insert or update or delete '
                   'on public.%I for each row execute function public.ah_audit_admin_change()', t, t);
  end loop;
end $$;

-- ============================================================ estado de suspensión
-- Fuente única: sanción global/evento/alianza vigente (no pausada por apelación)
-- o veto legado en players con fecha futura/permanente. Un ban temporal vencido
-- deja de bloquear SOLO, en servidor, sin que un admin reactive a mano.
create or replace function public.player_suspension(
  p_player_id bigint, p_match_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path to 'public'
as $function$
declare
  v_player public.players%rowtype;
  v_s public.sanctions%rowtype;
  v_match public.matches%rowtype;
  v_until timestamptz;
begin
  select * into v_player from public.players where id = p_player_id;
  if not found then
    return jsonb_build_object('exists', false, 'blocked', true, 'reason', 'jugador no encontrado');
  end if;
  if p_match_id is not null then
    select * into v_match from public.matches where id = p_match_id;
  end if;

  select s.* into v_s
  from public.sanctions s
  where s.player_id = p_player_id
    and s.status = 'active'
    and not s.is_beneficiary_adjustment
    and (s.suspension_days is not null or s.permanent)
    and not s.suspension_paused
    and s.starts_at <= now()
    and (s.ends_at is null or s.ends_at > now())
    and (
      s.scope = 'global'
      or (p_match_id is not null and s.scope = 'event' and s.match_id = p_match_id)
      or (p_match_id is not null and s.scope = 'alliance' and s.alliance_id is not null
          and s.alliance_id in (v_match.alliance_id, v_match.alliance_a_id, v_match.alliance_b_id))
    )
  order by s.permanent desc, s.ends_at desc nulls first
  limit 1;

  if found then
    return jsonb_build_object(
      'exists', true, 'blocked', true, 'sanction_id', v_s.id,
      'permanent', v_s.permanent, 'until', v_s.ends_at,
      'scope', v_s.scope, 'level', v_s.level, 'category', v_s.category,
      'reason', coalesce(v_s.reason, 'Suspensión vigente'));
  end if;

  if v_player.status = 'inactive' then
    return jsonb_build_object('exists', true, 'blocked', true, 'reason', 'jugador inactivo');
  end if;

  -- Veto legado (players.status) solo si no hay sanción que lo explique pausada
  -- por apelación: en ese caso el RPC de apelación ya reactivó al jugador.
  if v_player.status in ('banned','suspended') then
    v_until := coalesce(v_player.banned_until, v_player.suspended_until);
    if v_until is null or v_until > now() then
      return jsonb_build_object(
        'exists', true, 'blocked', true, 'permanent', v_until is null,
        'until', v_until, 'scope', 'global',
        'reason', coalesce(v_player.suspension_reason, 'Cuenta restringida'));
    end if;
  end if;

  return jsonb_build_object('exists', true, 'blocked', false);
end $function$;

create or replace function public.is_valid_player(p_player_id bigint)
returns boolean language plpgsql stable security definer set search_path to 'public'
as $function$
begin
  return coalesce((public.player_suspension(p_player_id) ->> 'blocked')::boolean, true) = false;
end $function$;

create or replace function public.assert_player_can_participate(
  p_player_id bigint, p_match_id uuid default null)
returns void language plpgsql stable security definer set search_path to 'public'
as $function$
declare v jsonb := public.player_suspension(p_player_id, p_match_id);
begin
  if coalesce((v ->> 'blocked')::boolean, true) then
    raise exception 'jugador suspendido o inactivo: %', coalesce(v ->> 'reason', 'sin motivo registrado');
  end if;
end $function$;

-- Vencimiento automático: sanciones puras de suspensión pasan a 'expired' y el
-- jugador se reactiva si no le queda otra suspensión vigente. El descuento del
-- evento NO caduca: queda congelado en ese evento.
create or replace function public.ah_expire_sanctions()
returns integer language plpgsql security definer set search_path to 'public'
as $function$
declare v_n integer; r record;
begin
  update public.sanctions
     set status = 'expired', updated_at = now()
   where status = 'active' and ends_at is not null and ends_at <= now()
     and penalty_pct = 0 and kills_nullified = 0 and not permanent;
  get diagnostics v_n = row_count;
  for r in
    select id from public.players
     where status in ('banned','suspended')
       and coalesce(banned_until, suspended_until) is not null
       and coalesce(banned_until, suspended_until) <= now()
  loop
    if not coalesce((public.player_suspension(r.id) ->> 'blocked')::boolean, true) then
      update public.players
         set status = 'active', banned_until = null, suspended_until = null,
             suspension_reason = null
       where id = r.id;
    end if;
  end loop;
  return v_n;
end $function$;

create or replace function public.ah_has_active_global_suspension(p_player_id bigint)
returns boolean language sql stable security definer set search_path to 'public'
as $function$
  select exists (
    select 1 from public.sanctions s
     where s.player_id = p_player_id and s.status = 'active'
       and s.scope = 'global' and not s.is_beneficiary_adjustment
       and (s.suspension_days is not null or s.permanent)
       and not s.suspension_paused and s.starts_at <= now()
       and (s.ends_at is null or s.ends_at > now()));
$function$;

-- ============================================================ migración de strikes históricos
-- Cada strike legado entra UNA vez a la fuente única con alcance de evento
-- (su match_id). El revocado queda revocado y deja de castigar en ranking.
insert into public.sanctions (
  player_id, player_name, scope, match_id, alliance_id, level, category,
  conduct, reason, penalty_pct, suspension_days, permanent, starts_at, ends_at,
  appeal_deadline, status, signed_by, applied_by, legacy_strike_id,
  evidence_urls, created_at)
select
  ps.player_id,
  coalesce(ps.player_name, p.current_username),
  case when ps.alliance_id is not null then 'alliance'
       when ps.match_id is not null then 'event' else 'global' end,
  ps.match_id, ps.alliance_id,
  case when coalesce(st.is_ban,false) and st.ban_duration_hours is null then 5
       when coalesce(st.is_ban,false) then 4
       when coalesce(st.nullifies_kills,false) then 3
       when coalesce(st.severity,1) >= 3 then 3
       when coalesce(st.severity,1) = 2 then 2 else 1 end,
  'otro', st.name, coalesce(ps.reason, 'Strike histórico'),
  case when ps.match_id is null then 0
       else coalesce(snap.penalty_pct,
             nullif((st.legend::jsonb ->> 'penalty_pct'), '')::numeric, 0) end,
  case when coalesce(st.is_ban,false) and st.ban_duration_hours is not null
       then least(90, greatest(7, round(st.ban_duration_hours / 24.0)::integer)) end,
  coalesce(st.is_ban,false) and st.ban_duration_hours is null,
  ps.applied_at, ps.expires_at, ps.applied_at + interval '7 days',
  case when ps.status = 'removed' then 'revoked'
       when ps.expires_at is not null and ps.expires_at <= now()
            and coalesce(st.is_ban,false) then 'expired'
       else 'active' end,
  array['histórico'], ps.applied_by, ps.id,
  coalesce(ps.evidence_urls, '{}'), ps.applied_at
from public.player_strikes ps
left join public.strike_types st on st.id = ps.strike_type_id
left join public.players p on p.id = ps.player_id
left join lateral (
  select penalty_pct from public.player_sanctions
   where strike_id = ps.id order by created_at desc limit 1
) snap on true
where not exists (select 1 from public.sanctions s where s.legacy_strike_id = ps.id);

-- Revocado limpia: is_active=false y snapshot fuera (ya no castiga en ranking).
update public.player_strikes set is_active = false
 where status = 'removed' and is_active;
delete from public.player_sanctions snap
 using public.player_strikes ps
 where snap.strike_id = ps.id and ps.status = 'removed';

-- auto_nullify_kills leía match_results.total_kills (columna inexistente).
create or replace function public.auto_nullify_kills()
returns trigger language plpgsql security definer set search_path to 'public'
as $function$
declare v_kills integer; v_nullifies boolean;
begin
  select nullifies_kills into v_nullifies
    from public.strike_types where id = NEW.strike_type_id;
  if v_nullifies and NEW.match_id is not null
     and not exists (select 1 from public.sanctions s where s.legacy_strike_id = NEW.id) then
    select coalesce(kills, 0) into v_kills
      from public.match_results
     where player_id = NEW.player_id and match_id = NEW.match_id limit 1;
    if coalesce(v_kills, 0) > 0 then
      insert into public.match_nullified_kills
        (player_strike_id, player_id, match_id, kills_nullified)
      values (NEW.id, NEW.player_id, NEW.match_id, v_kills);
    end if;
  end if;
  return NEW;
end $function$;

-- ============================================================ ranking ajustado por evento
-- Descuento = % SOLO de las bajas de ese evento + bajas anuladas de ese evento.
-- Varias sanciones en el mismo evento: manda el % mayor (no se apilan %),
-- las bajas anuladas se suman con tope en las bajas del evento.
create or replace view public.public_sanction_adjustments_view as
with adj as (
  select s.player_id, s.match_id, max(s.penalty_pct) as pct,
         sum(s.kills_nullified) as nullified
    from public.sanctions s
   where s.status in ('active','expired') and s.match_id is not null
     and (s.penalty_pct > 0 or s.kills_nullified > 0)
     and (s.scope <> 'alliance'
          or exists (select 1 from public.matches m
                      where m.id = s.match_id and not m.is_official))
   group by s.player_id, s.match_id
), legacy_null as (
  select mnk.player_id, mnk.match_id, sum(mnk.kills_nullified) as n
    from public.match_nullified_kills mnk
   where not exists (select 1 from public.sanctions s
                      where s.legacy_strike_id = mnk.player_strike_id)
   group by mnk.player_id, mnk.match_id
)
select mr.player_id, mr.match_id, m.is_official, m.match_type,
       mr.kills as event_kills,
       least(mr.kills,
             round(mr.kills * coalesce(a.pct, 0) / 100.0)
             + coalesce(a.nullified, 0) + coalesce(ln.n, 0))::integer as deducted_kills,
       coalesce(a.pct, 0) as penalty_pct
  from public.match_results mr
  join public.matches m on m.id = mr.match_id
  join public.match_registrations reg
    on reg.match_id = mr.match_id and reg.player_id = mr.player_id
  left join adj a on a.player_id = mr.player_id and a.match_id = mr.match_id
  left join legacy_null ln on ln.player_id = mr.player_id and ln.match_id = mr.match_id
 where coalesce(a.pct, 0) > 0 or coalesce(a.nullified, 0) > 0 or coalesce(ln.n, 0) > 0;

create or replace view public.public_player_sanction_deductions_view as
select player_id, is_official, match_type,
       sum(deducted_kills)::integer as deducted_kills,
       max(penalty_pct) as max_penalty_pct
  from public.public_sanction_adjustments_view
 group by player_id, is_official, match_type
having sum(deducted_kills) > 0;

-- Ranking oficial: total_kills sigue bruto (compatibilidad), se añaden
-- deducted_kills / effective_kills / max_penalty_pct ya ajustados por evento.
create or replace view public.public_rankings_view as
select mr.player_id, p.current_username, p.current_alliance_id,
       a.name as alliance_name, a.tag as alliance_tag,
       sum(mr.kills) as total_kills, sum(mr.deaths) as total_deaths,
       count(*) as games_played,
       coalesce(d.deducted_kills, 0) as deducted_kills,
       greatest(0, sum(mr.kills) - coalesce(d.deducted_kills, 0)) as effective_kills,
       coalesce(d.max_penalty_pct, 0) as max_penalty_pct
  from public.match_results mr
  join public.match_registrations mreg
    on mreg.match_id = mr.match_id and mreg.player_id = mr.player_id
  join public.matches m on m.id = mr.match_id
  join public.players p on p.id = mr.player_id
  left join public.alliances a on a.id = p.current_alliance_id
  left join (select player_id, sum(deducted_kills) as deducted_kills,
                    max(max_penalty_pct) as max_penalty_pct
               from public.public_player_sanction_deductions_view
              where is_official group by player_id) d
    on d.player_id = mr.player_id
 where m.is_official
 group by mr.player_id, p.current_username, p.current_alliance_id,
          a.name, a.tag, d.deducted_kills, d.max_penalty_pct;

create or replace view public.public_community_rankings_view as
select mr.player_id, p.current_username, p.current_alliance_id,
       a.name as alliance_name, a.tag as alliance_tag, m.match_type,
       sum(mr.kills) as total_kills, sum(mr.deaths) as total_deaths,
       count(*) as games_played,
       coalesce(d.deducted_kills, 0) as deducted_kills,
       greatest(0, sum(mr.kills) - coalesce(d.deducted_kills, 0)) as effective_kills,
       coalesce(d.max_penalty_pct, 0) as max_penalty_pct
  from public.match_results mr
  join public.match_registrations mreg
    on mreg.match_id = mr.match_id and mreg.player_id = mr.player_id
  join public.matches m on m.id = mr.match_id
  join public.match_types mt on mt.id = m.match_type
  join public.players p on p.id = mr.player_id
  left join public.alliances a on a.id = p.current_alliance_id
  left join public.public_player_sanction_deductions_view d
    on d.player_id = mr.player_id and not d.is_official
   and d.match_type = m.match_type
 where not m.is_official and mt.scope = 'global'
 group by mr.player_id, p.current_username, p.current_alliance_id,
          a.name, a.tag, m.match_type, d.deducted_kills, d.max_penalty_pct;

-- Ranking de alianzas ajustado igual que el de jugadores (oficial).
create or replace view public.public_alliance_rankings_view as
select a.id as alliance_id, a.name, a.tag,
       count(distinct mr.player_id) as member_count,
       greatest(0, sum(mr.kills) - coalesce(sum(adj.deducted_kills), 0)) as total_kills,
       sum(mr.kills) as gross_kills,
       coalesce(sum(adj.deducted_kills), 0)::integer as deducted_kills
  from public.alliances a
  join public.players p on p.current_alliance_id = a.id
  join public.match_results mr on mr.player_id = p.id
  join public.match_registrations mreg
    on mreg.match_id = mr.match_id and mreg.player_id = mr.player_id
  join public.matches m on m.id = mr.match_id
  left join public.public_sanction_adjustments_view adj
    on adj.player_id = mr.player_id and adj.match_id = mr.match_id
 where m.is_official
 group by a.id, a.name, a.tag;

-- Podios: un resultado anulado al 100% en el evento no da podio;
-- el podio se recalcula entre los resultados válidos.
create or replace view public.public_player_podium_stats as
with valid_matches as (
  select m.id from public.matches m where m.is_official
), ranked as (
  select mr.player_id,
         row_number() over (partition by mr.match_id
                            order by coalesce(mr.kills,0) desc,
                                     coalesce(mr.deaths,0), mr.player_id) as place
    from public.match_results mr
    join valid_matches vm on vm.id = mr.match_id
    join public.match_registrations mreg
      on mreg.match_id = mr.match_id and mreg.player_id = mr.player_id
   where not exists (
     select 1 from public.sanctions s
      where s.player_id = mr.player_id and s.match_id = mr.match_id
        and s.status in ('active','expired') and s.penalty_pct >= 100)
)
select player_id,
       count(*) filter (where place = 1) as podium_1,
       count(*) filter (where place = 2) as podium_2,
       count(*) filter (where place = 3) as podium_3
  from ranked group by player_id;

grant select on public.public_sanction_adjustments_view,
  public.public_player_sanction_deductions_view, public.public_rankings_view,
  public.public_community_rankings_view, public.public_alliance_rankings_view,
  public.public_player_podium_stats to anon, authenticated;

-- ============================================================ credenciales en servidor
-- password / game_id / share_token dejan de ser legibles por anon/authenticated:
-- solo salen por RPC que comprueba ID, inscripción y sanción vigente.
create or replace function public.match_access_check(
  p_match_id uuid, p_share_token text default null)
returns jsonb language plpgsql stable security definer set search_path to 'public'
as $function$
declare v_m public.matches%rowtype;
begin
  select * into v_m from public.matches where id = p_match_id;
  if not found then return jsonb_build_object('exists', false); end if;
  return jsonb_build_object(
    'exists', true, 'is_private', v_m.is_private,
    'access_ok', (not v_m.is_private
                  or (p_share_token is not null
                      and v_m.share_token is not null
                      and p_share_token = v_m.share_token::text)),
    'has_password', coalesce(trim(v_m.password), '') <> '',
    'has_game_id', coalesce(trim(v_m.game_id), '') <> '');
end $function$;

create or replace function public.match_credentials(
  p_match_id uuid, p_token text, p_share_token text default null)
returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_me bigint := public.duo_player(p_token);
  v_m public.matches%rowtype;
  v_reg text;
begin
  perform public.ah_expire_sanctions();
  select * into v_m from public.matches where id = p_match_id;
  if not found then raise exception 'partida no encontrada'; end if;
  if v_m.is_private and (p_share_token is null or v_m.share_token is null
                         or p_share_token <> v_m.share_token::text) then
    raise exception 'partida privada: enlace de invitación no válido';
  end if;
  perform public.assert_player_can_participate(v_me, p_match_id);
  select status into v_reg from public.match_registrations
   where match_id = p_match_id and player_id = v_me;
  if v_reg is null then raise exception 'debes estar inscrito para ver las credenciales'; end if;
  if coalesce(v_m.requires_approval, false) and v_reg not in ('confirmed','approved') then
    raise exception 'tu inscripción aún no está aprobada';
  end if;
  if v_reg not in ('confirmed','approved','pending') then
    raise exception 'tu inscripción no está vigente';
  end if;
  return jsonb_build_object('game_id', v_m.game_id, 'password', v_m.password);
end $function$;

create or replace function public.match_admin_credentials(p_match_id uuid)
returns jsonb language plpgsql stable security definer set search_path to 'public'
as $function$
declare v_m public.matches%rowtype;
begin
  select * into v_m from public.matches where id = p_match_id;
  if not found then raise exception 'partida no encontrada'; end if;
  if not (public.is_staff()
          or public.is_alliance_coleader(v_m.alliance_id)
          or public.is_alliance_coleader(v_m.alliance_a_id)
          or public.is_alliance_coleader(v_m.alliance_b_id)) then
    raise exception 'sin permiso para ver las credenciales de esta partida';
  end if;
  return jsonb_build_object('game_id', v_m.game_id, 'password', v_m.password,
                            'share_token', v_m.share_token);
end $function$;

revoke select on public.matches from anon, authenticated;
grant select (id, name, description, alliance_id, alliance_a_id, alliance_b_id,
  round, max_players, winners_declared, rules_url, show_game_id,
  requires_approval, is_private, referee_id, auto_delete_at, created_by,
  csv_imported, notifications_sent, created_at, status, match_type, league_id,
  winner_alliance_id, category, whatsapp_url, is_official, use_global_rules,
  rules_alliance_id, custom_rules_text, use_teams, image_url, event_id,
  identification_form_enabled, winner_alliance_name, slug, duo_mode,
  duo_closed, starts_at)
  on public.matches to anon, authenticated;

-- ============================================================ puertas con control por ID
create or replace function public.player_register_match(
  p_match_id uuid, p_player_id bigint, p_token text)
returns text language plpgsql security definer set search_path to 'public'
as $function$
declare v_requires_approval boolean; v_match_status text; v_status text; v_existing text;
begin
  if not public.verify_player_token(p_player_id, p_token) then
    raise exception 'sesion de jugador invalida';
  end if;
  select status into v_existing from public.match_registrations
   where match_id = p_match_id and player_id = p_player_id;
  if v_existing in ('confirmed','approved','pending') then return v_existing; end if;
  perform public.ah_expire_sanctions();
  perform public.assert_player_can_participate(p_player_id, p_match_id);
  select requires_approval, status into v_requires_approval, v_match_status
    from public.matches where id = p_match_id;
  if not found then raise exception 'partida no encontrada'; end if;
  if v_match_status <> 'open' then raise exception 'la partida no esta abierta'; end if;
  v_status := case when coalesce(v_requires_approval,false) then 'pending' else 'confirmed' end;
  insert into public.match_registrations (match_id, player_id, status)
  values (p_match_id, p_player_id, v_status)
  on conflict (match_id, player_id) do update set status = excluded.status;
  return v_status;
end $function$;

create or replace function public.player_register_match(
  p_match_id uuid, p_player_id bigint, p_token text, p_rules_fingerprint text)
returns text language plpgsql security definer set search_path to 'public'
as $function$
declare v_match record; v_existing text; v_status text; v_count int;
begin
  if not public.verify_player_token(p_player_id, p_token) then
    raise exception 'sesion de jugador invalida';
  end if;
  if coalesce(trim(p_rules_fingerprint),'') = '' then
    raise exception 'debes aceptar las reglas generales y del evento';
  end if;
  select requires_approval, status, max_players, duo_closed into v_match
    from public.matches where id = p_match_id for update;
  if not found then raise exception 'partida no encontrada'; end if;
  select status into v_existing from public.match_registrations
   where match_id = p_match_id and player_id = p_player_id;
  -- Ya inscrito: no se le expulsa de su inscripción por una sanción posterior
  -- al reabrir la página; el bloqueo es para inscripciones nuevas.
  if v_existing in ('confirmed','approved','pending') then
    update public.match_registrations
       set rules_accepted_at = coalesce(rules_accepted_at, now()),
           rules_fingerprint = coalesce(rules_fingerprint, p_rules_fingerprint)
     where match_id = p_match_id and player_id = p_player_id;
    return v_existing;
  end if;
  perform public.ah_expire_sanctions();
  perform public.assert_player_can_participate(p_player_id, p_match_id);
  if v_match.status <> 'open' then raise exception 'la partida no esta abierta'; end if;
  if coalesce(v_match.duo_closed,false) then raise exception 'inscripciones cerradas'; end if;
  if v_existing = 'rejected' then
    raise exception 'tu solicitud fue rechazada; contacta a la organizacion';
  end if;
  if v_match.max_players is not null then
    select count(*) into v_count from public.match_registrations
     where match_id = p_match_id and status in ('confirmed','approved','pending');
    if v_count >= v_match.max_players then raise exception 'partida llena'; end if;
  end if;
  v_status := case when coalesce(v_match.requires_approval,false) then 'pending' else 'confirmed' end;
  insert into public.match_registrations
    (match_id, player_id, status, rules_accepted_at, rules_fingerprint)
  values (p_match_id, p_player_id, v_status, now(), p_rules_fingerprint)
  on conflict (match_id, player_id) do update
    set status = excluded.status,
        rules_accepted_at = excluded.rules_accepted_at,
        rules_fingerprint = excluded.rules_fingerprint;
  return v_status;
end $function$;

create or replace function public.player_duo_request(
  p_match_id uuid, p_target_player_id bigint, p_token text)
returns uuid language plpgsql security definer set search_path to 'public'
as $function$
declare v_me bigint := public.duo_player(p_token); v_m public.matches%rowtype;
  v_id uuid; v_my_team uuid; v_target_team uuid;
begin
  perform public.assert_player_can_participate(v_me, p_match_id);
  perform public.assert_player_can_participate(p_target_player_id, p_match_id);
  select * into v_m from public.matches where id = p_match_id;
  if not found or not v_m.duo_mode then raise exception 'esta partida no es de duos'; end if;
  if v_m.duo_closed or v_m.status <> 'open' then raise exception 'inscripciones de duos cerradas'; end if;
  if v_me = p_target_player_id then raise exception 'no puedes invitarte a ti mismo'; end if;
  if (select count(*) from public.match_registrations
       where match_id = p_match_id and player_id in (v_me, p_target_player_id)
         and status in ('confirmed','approved')) <> 2 then
    raise exception 'ambos deben estar inscritos y confirmados';
  end if;
  select team_id into v_my_team from public.match_team_members
   where match_id = p_match_id and player_id = v_me;
  select team_id into v_target_team from public.match_team_members
   where match_id = p_match_id and player_id = p_target_player_id;
  if v_my_team is not null and v_my_team = v_target_team then
    raise exception 'ya son un duo';
  end if;
  if v_my_team is not null and v_target_team is not null then
    raise exception 'uno de los dos ya esta en un duo incompleto; sal de el primero';
  end if;
  if exists (select 1 from public.match_team_members mm
              where mm.match_id = p_match_id
                and mm.player_id in (v_me, p_target_player_id)
                and (select count(*) from public.match_team_members x
                      where x.team_id = mm.team_id) >= 2) then
    raise exception 'uno de los dos ya tiene duo completo';
  end if;
  insert into public.match_duo_requests(match_id, from_player_id, to_player_id)
  values (p_match_id, v_me, p_target_player_id) returning id into v_id;
  return v_id;
exception when unique_violation then
  raise exception 'ya hay una solicitud pendiente entre ustedes';
end $function$;

create or replace function public.player_duo_respond(
  p_request_id uuid, p_accept boolean, p_token text)
returns void language plpgsql security definer set search_path to 'public'
as $function$
declare v_me bigint := public.duo_player(p_token);
  r public.match_duo_requests%rowtype; v_m public.matches%rowtype;
  v_team uuid; v_other_team uuid; v_n int;
begin
  select * into r from public.match_duo_requests where id = p_request_id for update;
  if not found or r.status <> 'pending' then raise exception 'solicitud no vigente'; end if;
  if r.to_player_id <> v_me then raise exception 'solo el invitado puede responder'; end if;
  if not p_accept then
    update public.match_duo_requests set status='declined', responded_at=now()
     where id = r.id;
    return;
  end if;
  perform public.assert_player_can_participate(r.from_player_id, r.match_id);
  perform public.assert_player_can_participate(r.to_player_id, r.match_id);
  select * into v_m from public.matches where id = r.match_id;
  if v_m.duo_closed or v_m.status <> 'open' then raise exception 'inscripciones de duos cerradas'; end if;
  if (select count(*) from public.match_registrations
       where match_id = r.match_id and player_id in (r.from_player_id, r.to_player_id)
         and status in ('confirmed','approved')) <> 2 then
    raise exception 'ambos deben estar inscritos y confirmados';
  end if;
  select team_id into v_team from public.match_team_members
   where match_id = r.match_id and player_id = r.from_player_id;
  select team_id into v_other_team from public.match_team_members
   where match_id = r.match_id and player_id = r.to_player_id;
  if v_team is not null and v_other_team is not null and v_team <> v_other_team then
    raise exception 'uno de los dos ya esta en otro duo incompleto';
  end if;
  v_team := coalesce(v_team, v_other_team);
  if v_team is null then
    select t.id into v_team from public.match_teams t
     where t.match_id = r.match_id and coalesce(t.max_members,2) = 2
       and not exists (select 1 from public.match_team_members mm where mm.team_id = t.id)
     order by t.sort_order limit 1 for update;
    if v_team is null then
      select count(*) + 1 into v_n from public.match_teams where match_id = r.match_id;
      insert into public.match_teams(match_id, name, sort_order, max_members)
      values (r.match_id, 'Dúo ' || v_n, v_n, 2) returning id into v_team;
    end if;
  end if;
  insert into public.match_team_members(match_id, team_id, player_id, added_by)
  values (r.match_id, v_team, r.from_player_id, 'duo')
  on conflict (match_id, player_id) do nothing;
  insert into public.match_team_members(match_id, team_id, player_id, added_by)
  values (r.match_id, v_team, r.to_player_id, 'duo')
  on conflict (match_id, player_id) do nothing;
  update public.match_duo_requests set status='accepted', responded_at=now() where id = r.id;
  update public.match_duo_requests set status='cancelled', responded_at=now()
   where match_id = r.match_id and status='pending' and id <> r.id
     and (from_player_id in (r.from_player_id, r.to_player_id)
          or to_player_id in (r.from_player_id, r.to_player_id));
end $function$;

create or replace function public.player_join_team(
  p_match_id uuid, p_team_id uuid, p_token text)
returns void language plpgsql security definer set search_path to 'public'
as $function$
declare v_player bigint := public.duo_player(p_token); v_m public.matches%rowtype;
begin
  perform public.assert_player_can_participate(v_player, p_match_id);
  select * into v_m from public.matches where id = p_match_id;
  if not found or not coalesce(v_m.use_teams,false) then
    raise exception 'esta partida no usa equipos';
  end if;
  if v_m.duo_mode then
    raise exception 'en duos se entra con solicitud confirmada por tu companero';
  end if;
  if not exists (select 1 from public.match_teams
                  where id = p_team_id and match_id = p_match_id) then
    raise exception 'equipo no valido para esta partida';
  end if;
  if not exists (select 1 from public.match_registrations
                  where match_id = p_match_id and player_id = v_player
                    and status in ('confirmed','approved')) then
    raise exception 'debes estar registrado en la partida';
  end if;
  delete from public.match_team_members
   where match_id = p_match_id and player_id = v_player and team_id <> p_team_id;
  insert into public.match_team_members(match_id, team_id, player_id, added_by)
  values (p_match_id, p_team_id, v_player, 'player')
  on conflict (team_id, player_id) do nothing;
end $function$;

create or replace function public.player_invite_to_team(
  p_match_id uuid, p_team_id uuid, p_target_player_id integer, p_token text)
returns void language plpgsql security definer set search_path to 'public'
as $function$
declare v_caller bigint := public.duo_player(p_token); v_m public.matches%rowtype;
begin
  perform public.assert_player_can_participate(v_caller, p_match_id);
  perform public.assert_player_can_participate(p_target_player_id::bigint, p_match_id);
  select * into v_m from public.matches where id = p_match_id;
  if not found or not v_m.use_teams then raise exception 'esta partida no usa equipos'; end if;
  if v_m.duo_mode then
    raise exception 'en duos tu companero debe confirmar la solicitud';
  end if;
  if not exists (select 1 from public.match_teams
                  where id = p_team_id and match_id = p_match_id) then
    raise exception 'equipo no valido para esta partida';
  end if;
  if not exists (select 1 from public.match_team_members
                  where team_id = p_team_id and player_id = v_caller) then
    raise exception 'solo los miembros del equipo pueden invitar';
  end if;
  if not exists (select 1 from public.match_registrations
                  where match_id = p_match_id and player_id = p_target_player_id
                    and status in ('confirmed','approved')) then
    raise exception 'ese jugador no esta registrado (o no confirmado) en la partida';
  end if;
  insert into public.match_team_members(match_id, team_id, player_id, added_by)
  values (p_match_id, p_team_id, p_target_player_id, 'player');
end $function$;

-- Red de seguridad en BD: ni por API directa se mete a un suspendido en un
-- equipo/dúo ni se le crea inscripción nueva (el staff sí puede corregir).
create or replace function public.guard_sanctioned_team_member()
returns trigger language plpgsql security definer set search_path to 'public'
as $function$
begin
  if not public.is_staff() then
    perform public.assert_player_can_participate(NEW.player_id, NEW.match_id);
  end if;
  return NEW;
end $function$;
drop trigger if exists trg_guard_sanctioned_team_member on public.match_team_members;
create trigger trg_guard_sanctioned_team_member
  before insert or update of player_id, match_id on public.match_team_members
  for each row execute function public.guard_sanctioned_team_member();

create or replace function public.guard_sanctioned_registration()
returns trigger language plpgsql security definer set search_path to 'public'
as $function$
begin
  if not public.is_staff()
     and NEW.status in ('confirmed','approved','pending') then
    perform public.assert_player_can_participate(NEW.player_id, NEW.match_id);
  end if;
  return NEW;
end $function$;
drop trigger if exists trg_guard_sanctioned_registration on public.match_registrations;
create trigger trg_guard_sanctioned_registration
  before insert on public.match_registrations
  for each row execute function public.guard_sanctioned_registration();

-- Ajuste de guardas: no bloquear altas de sistema (service_role) ni IDs aún
-- sin fila en players (puente formulario→sesión); solo sanción vigente real.
create or replace function public.guard_sanctioned_team_member()
returns trigger language plpgsql security definer set search_path to 'public'
as $function$
begin
  if not public.is_staff() and coalesce(auth.role(), '') <> 'service_role'
     and exists (select 1 from public.players where id = NEW.player_id) then
    perform public.assert_player_can_participate(NEW.player_id, NEW.match_id);
  end if;
  return NEW;
end $function$;

create or replace function public.guard_sanctioned_registration()
returns trigger language plpgsql security definer set search_path to 'public'
as $function$
begin
  if not public.is_staff() and coalesce(auth.role(), '') <> 'service_role'
     and NEW.status in ('confirmed','approved','pending')
     and exists (select 1 from public.players where id = NEW.player_id) then
    perform public.assert_player_can_participate(NEW.player_id, NEW.match_id);
  end if;
  return NEW;
end $function$;

-- ============================================================ aplicar / revocar (transaccional)
create or replace function public.ah_sanction_is_grave(
  p_level integer, p_penalty numeric, p_permanent boolean, p_category text)
returns boolean language sql immutable
as $function$
  select p_level >= 4 or coalesce(p_permanent,false) or coalesce(p_penalty,0) >= 50
      or lower(coalesce(p_category,'')) in ('racismo','multicuenta');
$function$;

create or replace function public.ah_check_signatures(
  p_scope text, p_level integer, p_penalty numeric, p_permanent boolean,
  p_category text, p_signed_by text[])
returns void language plpgsql immutable
as $function$
declare v_names text[] := array(
  select lower(trim(x)) from unnest(coalesce(p_signed_by,'{}')) x where trim(x) <> '');
begin
  if p_scope = 'alliance' then
    if coalesce(array_length(v_names,1),0) = 0 then
      raise exception 'la sanción de alianza debe ir firmada por quien la aplica';
    end if;
    return;
  end if;
  if not ('yoan' = any(v_names)) then
    raise exception 'toda sanción global/evento la firma Yoan';
  end if;
  if public.ah_sanction_is_grave(p_level, p_penalty, p_permanent, p_category)
     and not ('sergio' = any(v_names)) then
    raise exception 'sanción grave: requiere firmas de Yoan y Sergio';
  end if;
end $function$;

create or replace function public.admin_apply_sanction(
  p_player_id bigint,
  p_scope text default 'event',
  p_match_id uuid default null,
  p_alliance_id uuid default null,
  p_case_id uuid default null,
  p_level integer default 1,
  p_category text default 'otro',
  p_conduct text default null,
  p_rule_ref text default null,
  p_reason text default null,
  p_penalty_pct numeric default 0,
  p_kills_nullified integer default 0,
  p_suspension_days integer default null,
  p_permanent boolean default false,
  p_signed_by text[] default '{}',
  p_evidence_urls text[] default '{}',
  p_strike_type_id uuid default null,
  p_beneficiary_player_id bigint default null,
  p_beneficiary_penalty_pct numeric default 0,
  p_beneficiary_kills_nullified integer default 0)
returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_staff boolean := public.is_staff();
  v_player public.players%rowtype;
  v_case public.match_cases%rowtype;
  v_id uuid; v_strike_id uuid; v_ends timestamptz;
  v_event_kills integer := 0; v_actor_name text;
  v_penalty numeric := coalesce(p_penalty_pct, 0);
begin
  if p_scope not in ('event','global','alliance') then
    raise exception 'alcance no válido';
  end if;
  if not v_staff then
    if not (p_scope = 'alliance' and p_alliance_id is not null
            and public.is_alliance_coleader(p_alliance_id)) then
      raise exception 'sin permiso para aplicar sanciones';
    end if;
    if p_level > 2 or p_suspension_days is not null or coalesce(p_permanent,false) then
      raise exception 'una alianza no puede suspender ni aplicar niveles graves: eso es del staff';
    end if;
  end if;
  if coalesce(trim(p_reason),'') = '' then raise exception 'motivo obligatorio'; end if;
  select * into v_player from public.players where id = p_player_id;
  if not found then raise exception 'jugador no encontrado'; end if;
  if p_case_id is not null then
    select * into v_case from public.match_cases where id = p_case_id for update;
    if not found then raise exception 'caso no encontrado'; end if;
    if v_case.accused_player_id <> p_player_id then
      raise exception 'el caso es contra otro jugador';
    end if;
    if v_case.status in ('archived','firm','revoked','expired') then
      raise exception 'el caso ya está cerrado';
    end if;
    p_match_id := coalesce(p_match_id, v_case.match_id);
  end if;
  if v_penalty = 0 and coalesce(p_kills_nullified,0) = 0 then
    v_penalty := case p_level when 1 then 10 when 2 then 30 when 3 then 100 else 0 end;
  end if;
  if v_penalty > 0 and p_match_id is null then
    raise exception 'el descuento es solo del evento: indica la partida del evento';
  end if;
  if p_level >= 4 and p_suspension_days is null and not coalesce(p_permanent,false) then
    raise exception 'nivel 4/5 requiere suspensión 7/30/90 o permanente';
  end if;
  if p_level < 4 and (p_suspension_days is not null or coalesce(p_permanent,false)) then
    raise exception 'la suspensión es nivel 4 (7/30/90) o 5 (permanente)';
  end if;
  if coalesce(p_permanent,false) then
    if p_level <> 5 then raise exception 'permanente es nivel 5'; end if;
    if not exists (
      select 1 from public.sanctions s
       where s.player_id = p_player_id and s.status in ('active','expired')
         and not s.is_beneficiary_adjustment and s.level >= 3)
       and not exists (
      select 1 from public.player_strikes ps
        join public.strike_types st on st.id = ps.strike_type_id
       where ps.player_id = p_player_id and ps.status = 'active'
         and ps.is_active and coalesce(st.severity,0) >= 3) then
      raise exception 'permanente solo para grave reincidente: no hay antecedente grave firme';
    end if;
  end if;
  perform public.ah_check_signatures(p_scope, p_level, v_penalty,
                                     coalesce(p_permanent,false), p_category, p_signed_by);
  select display_name into v_actor_name from public.admin_users where id = auth.uid();
  v_ends := case when p_suspension_days is not null
                 then now() + make_interval(days => p_suspension_days) end;

  insert into public.sanctions (
    case_id, player_id, player_name, scope, match_id, alliance_id, level,
    category, conduct, rule_ref, reason, penalty_pct, kills_nullified,
    suspension_days, permanent, ends_at, appeal_deadline, signed_by,
    applied_by, applied_by_name, evidence_urls)
  values (
    p_case_id, p_player_id, v_player.current_username, p_scope, p_match_id,
    p_alliance_id, p_level, coalesce(p_category,'otro'), p_conduct, p_rule_ref,
    trim(p_reason), v_penalty, coalesce(p_kills_nullified,0),
    p_suspension_days, coalesce(p_permanent,false), v_ends,
    now() + interval '7 days', coalesce(p_signed_by,'{}'),
    auth.uid(), v_actor_name, coalesce(p_evidence_urls,'{}'))
  returning id into v_id;

  -- Compatibilidad: strike legado + snapshot en la MISMA transacción.
  insert into public.player_strikes (
    player_id, strike_type_id, match_id, reason, applied_by, status, is_active,
    evidence_urls, expires_at, alliance_id, player_name, strike_type_name,
    rule_section_id)
  values (
    p_player_id, p_strike_type_id, p_match_id, trim(p_reason), auth.uid(),
    'active', true, coalesce(p_evidence_urls,'{}'), v_ends,
    case when p_scope = 'alliance' then p_alliance_id end,
    v_player.current_username, coalesce(p_conduct, 'Nivel ' || p_level), null)
  returning id into v_strike_id;
  update public.sanctions set legacy_strike_id = v_strike_id where id = v_id;

  if p_match_id is not null then
    select coalesce(kills,0) into v_event_kills from public.match_results
     where player_id = p_player_id and match_id = p_match_id limit 1;
  end if;
  insert into public.player_sanctions (
    player_id, strike_id, strike_type_id, kills_before, kills_after,
    status_before, status_after, penalty_pct, formula_used, alliance_id,
    player_name, strike_type_name)
  values (
    p_player_id, v_strike_id, p_strike_type_id, coalesce(v_event_kills,0),
    greatest(0, round(coalesce(v_event_kills,0) * (1 - v_penalty/100.0))
             - coalesce(p_kills_nullified,0)),
    v_player.status,
    case when p_scope = 'global' and (p_suspension_days is not null or p_permanent)
         then 'banned' else v_player.status end,
    v_penalty, 'evento: nivel ' || p_level,
    case when p_scope = 'alliance' then p_alliance_id end,
    v_player.current_username, coalesce(p_conduct, 'Nivel ' || p_level));

  if p_scope = 'global' and (p_suspension_days is not null or coalesce(p_permanent,false)) then
    update public.players
       set status = 'banned', banned_until = v_ends,
           suspension_reason = trim(p_reason)
     where id = p_player_id;
  end if;

  -- Beneficiario inocente: pierde la ventaja, sin castigo ni antecedente.
  if p_beneficiary_player_id is not null
     and (coalesce(p_beneficiary_penalty_pct,0) > 0
          or coalesce(p_beneficiary_kills_nullified,0) > 0) then
    if p_match_id is null then
      raise exception 'la ventaja del beneficiario se anula en el evento: indica la partida';
    end if;
    insert into public.sanctions (
      case_id, player_id, player_name, scope, match_id, alliance_id, level,
      category, conduct, rule_ref, reason, penalty_pct, kills_nullified,
      appeal_deadline, is_beneficiary_adjustment, beneficiary_of, signed_by,
      applied_by, applied_by_name)
    select p_case_id, p_beneficiary_player_id, bp.current_username, 'event',
           p_match_id, p_alliance_id, 0, coalesce(p_category,'otro'), p_conduct,
           p_rule_ref,
           'Ventaja anulada sin castigo (beneficiario inocente): ' || trim(p_reason),
           coalesce(p_beneficiary_penalty_pct,0),
           coalesce(p_beneficiary_kills_nullified,0),
           now() + interval '7 days', true, v_id, coalesce(p_signed_by,'{}'),
           auth.uid(), v_actor_name
      from public.players bp where bp.id = p_beneficiary_player_id;
    if not found then raise exception 'beneficiario no encontrado'; end if;
  end if;

  if p_case_id is not null then
    update public.match_cases
       set status = 'resolved', sanction_id = v_id,
           appeal_deadline = now() + interval '7 days',
           resolution = trim(p_reason), updated_at = now()
     where id = p_case_id;
    insert into public.case_statements
      (case_id, kind, author_name, author_role, body, signed_by)
    values (p_case_id, 'resolution',
            coalesce(v_case.referee_name, v_actor_name, 'Árbitro'), 'árbitro',
            trim(p_reason) || ' — Consecuencia: nivel ' || p_level
              || case when v_penalty > 0
                      then ', −' || trim(to_char(v_penalty,'FM999990.##'))
                           || '% de bajas solo de este evento' else '' end
              || case when coalesce(p_kills_nullified,0) > 0
                      then ', ' || p_kills_nullified || ' bajas anuladas' else '' end
              || case when p_permanent then ', suspensión permanente de AllianceHub'
                      when p_suspension_days is not null
                      then ', suspensión de ' || p_suspension_days || ' días' else '' end
              || '. Apelación en 7 días.',
            coalesce(p_signed_by,'{}'));
  end if;
  return jsonb_build_object('sanction_id', v_id, 'legacy_strike_id', v_strike_id);
end $function$;

create or replace function public.ah_revoke_sanction_internal(
  p_sanction_id uuid, p_reason text, p_signed_by text[])
returns void language plpgsql security definer set search_path to 'public'
as $function$
declare v_s public.sanctions%rowtype; v_adj record;
begin
  select * into v_s from public.sanctions where id = p_sanction_id for update;
  if not found then raise exception 'sanción no encontrada'; end if;
  if v_s.status = 'revoked' then return; end if;
  update public.sanctions
     set status = 'revoked', revoked_by = auth.uid(), revoked_at = now(),
         revocation_reason = p_reason, suspension_paused = false, updated_at = now()
   where id = p_sanction_id;
  if v_s.legacy_strike_id is not null then
    update public.player_strikes
       set status = 'removed', is_active = false, removed_by = auth.uid(),
           removed_at = now(), removal_reason = p_reason
     where id = v_s.legacy_strike_id;
    delete from public.player_sanctions where strike_id = v_s.legacy_strike_id;
    delete from public.match_nullified_kills
     where player_strike_id = v_s.legacy_strike_id;
  end if;
  -- La ventaja del beneficiario se restaura si la sanción principal cae.
  for v_adj in select id from public.sanctions
                where beneficiary_of = p_sanction_id and status <> 'revoked' loop
    perform public.ah_revoke_sanction_internal(v_adj.id, p_reason, p_signed_by);
  end loop;
  if v_s.scope = 'global' and (v_s.suspension_days is not null or v_s.permanent) then
    if not public.ah_has_active_global_suspension(v_s.player_id) then
      update public.players
         set status = 'active', banned_until = null, suspended_until = null,
             suspension_reason = null
       where id = v_s.player_id and status in ('banned','suspended');
    end if;
  end if;
  if v_s.case_id is not null and not v_s.is_beneficiary_adjustment then
    update public.match_cases
       set status = 'revoked', updated_at = now()
     where id = v_s.case_id and sanction_id = p_sanction_id;
  end if;
end $function$;

create or replace function public.admin_revoke_sanction(
  p_sanction_id uuid, p_reason text default null, p_signed_by text[] default '{}')
returns void language plpgsql security definer set search_path to 'public'
as $function$
declare v_s public.sanctions%rowtype;
begin
  select * into v_s from public.sanctions where id = p_sanction_id;
  if not found then raise exception 'sanción no encontrada'; end if;
  if not public.is_staff()
     and not (v_s.scope = 'alliance' and v_s.alliance_id is not null
              and public.is_alliance_coleader(v_s.alliance_id)) then
    raise exception 'sin permiso para revocar sanciones';
  end if;
  perform public.ah_check_signatures(v_s.scope, v_s.level, v_s.penalty_pct,
                                     v_s.permanent, v_s.category, p_signed_by);
  perform public.ah_revoke_sanction_internal(
    p_sanction_id, coalesce(nullif(trim(p_reason),''), 'Revocada'), p_signed_by);
  if v_s.case_id is not null then
    insert into public.case_statements
      (case_id, kind, author_name, author_role, body, signed_by)
    values (v_s.case_id, 'correction', 'Árbitro', 'árbitro',
            'Sanción revocada: ' || coalesce(nullif(trim(p_reason),''), 'sin motivo registrado')
              || '. El descuento del evento y la suspensión quedan sin efecto.',
            coalesce(p_signed_by,'{}'));
  end if;
end $function$;

-- ============================================================ apelaciones
-- Apelar no pausa puntos (el descuento del evento sigue en ranking).
-- Pausa la suspensión solo si apela en 48 h y no es racismo/multicuenta.
create or replace function public.player_appeal_sanction(
  p_sanction_id uuid, p_token text, p_reason text)
returns uuid language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_me bigint := public.duo_player(p_token);
  v_s public.sanctions%rowtype; v_id uuid;
  v_48 boolean; v_pause boolean;
begin
  if char_length(coalesce(trim(p_reason),'')) < 10 then
    raise exception 'explica tu apelación (mínimo 10 caracteres)';
  end if;
  select * into v_s from public.sanctions where id = p_sanction_id for update;
  if not found then raise exception 'sanción no encontrada'; end if;
  if v_s.player_id <> v_me then raise exception 'solo el sancionado puede apelar'; end if;
  if v_s.status = 'revoked' then raise exception 'la sanción ya fue revocada'; end if;
  if v_s.appeal_deadline is not null and now() > v_s.appeal_deadline then
    raise exception 'plazo de apelación vencido (7 días)';
  end if;
  if exists (select 1 from public.sanction_appeals
              where sanction_id = p_sanction_id and status = 'pending') then
    raise exception 'ya tienes una apelación pendiente';
  end if;
  v_48 := now() <= v_s.created_at + interval '48 hours';
  v_pause := v_48
    and (v_s.suspension_days is not null or v_s.permanent)
    and v_s.scope = 'global'
    and lower(v_s.category) not in ('racismo','multicuenta')
    and (v_s.ends_at is null or v_s.ends_at > now());
  insert into public.sanction_appeals
    (sanction_id, case_id, player_id, reason, within_48h, pauses_suspension)
  values (p_sanction_id, v_s.case_id, v_me, trim(p_reason), v_48, v_pause)
  returning id into v_id;
  if v_pause then
    update public.sanctions
       set suspension_paused = true, paused_at = now(), updated_at = now()
     where id = p_sanction_id;
    if not public.ah_has_active_global_suspension(v_me) then
      update public.players
         set status = 'active', banned_until = null, suspended_until = null,
             suspension_reason = null
       where id = v_me and status in ('banned','suspended');
    end if;
  end if;
  if v_s.case_id is not null then
    update public.match_cases set status = 'appeal', updated_at = now()
     where id = v_s.case_id;
  end if;
  return v_id;
end $function$;

create or replace function public.admin_resolve_appeal(
  p_appeal_id uuid, p_accepted boolean, p_resolution text,
  p_signed_by text[] default '{}')
returns void language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_a public.sanction_appeals%rowtype; v_s public.sanctions%rowtype;
  v_actor text;
begin
  if not public.is_staff() then raise exception 'sin permiso'; end if;
  if coalesce(trim(p_resolution),'') = '' then
    raise exception 'resolución escrita obligatoria';
  end if;
  select * into v_a from public.sanction_appeals where id = p_appeal_id for update;
  if not found then raise exception 'apelación no encontrada'; end if;
  if v_a.status <> 'pending' then raise exception 'apelación ya resuelta'; end if;
  select * into v_s from public.sanctions where id = v_a.sanction_id for update;
  perform public.ah_check_signatures(v_s.scope, v_s.level, v_s.penalty_pct,
                                     v_s.permanent, v_s.category, p_signed_by);
  select display_name into v_actor from public.admin_users where id = auth.uid();
  update public.sanction_appeals
     set status = case when p_accepted then 'accepted' else 'rejected' end,
         resolved_by = auth.uid(), resolved_at = now(),
         resolution = trim(p_resolution), signed_by = coalesce(p_signed_by,'{}')
   where id = p_appeal_id;
  if p_accepted then
    perform public.ah_revoke_sanction_internal(
      v_s.id, 'Apelación aceptada: ' || trim(p_resolution), p_signed_by);
  else
    -- La suspensión se reanuda; el tiempo pausado no cuenta en su contra
    -- ni a su favor: el vencimiento se corre lo que duró la pausa.
    update public.sanctions
       set suspension_paused = false,
           ends_at = case when suspension_paused and paused_at is not null
                            and ends_at is not null
                          then ends_at + (now() - paused_at) else ends_at end,
           paused_at = null, updated_at = now()
     where id = v_s.id;
    select * into v_s from public.sanctions where id = v_s.id;
    if v_s.scope = 'global' and (v_s.suspension_days is not null or v_s.permanent)
       and (v_s.ends_at is null or v_s.ends_at > now()) then
      update public.players
         set status = 'banned', banned_until = v_s.ends_at,
             suspension_reason = v_s.reason
       where id = v_s.player_id;
    end if;
    if v_s.case_id is not null then
      update public.match_cases set status = 'firm', updated_at = now()
       where id = v_s.case_id;
    end if;
  end if;
  if v_s.case_id is not null then
    insert into public.case_statements
      (case_id, kind, author_name, author_role, body, signed_by)
    values (v_s.case_id, 'appeal_resolution', coalesce(v_actor,'Árbitro'), 'árbitro',
            (case when p_accepted then 'Apelación aceptada. ' else 'Apelación rechazada. ' end)
              || trim(p_resolution), coalesce(p_signed_by,'{}'));
  end if;
end $function$;

-- ============================================================ casos
create or replace function public.ah_new_case_code()
returns text language sql security definer set search_path to 'public'
as $function$
  select 'AH-' || to_char(now(), 'YYYY') || '-'
         || lpad(nextval('public.match_case_code_seq')::text, 3, '0');
$function$;

create or replace function public.player_report_case(
  p_match_id uuid, p_token text, p_accused_player_id bigint,
  p_conduct text, p_category text, p_rule_ref text, p_facts text,
  p_confidential boolean default false, p_image_paths text[] default '{}')
returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_me bigint := public.duo_player(p_token);
  v_id uuid; v_code text; v_accused text; v_reporter text;
begin
  perform public.assert_player_can_participate(v_me, p_match_id);
  if v_me = p_accused_player_id then raise exception 'no puedes denunciarte a ti mismo'; end if;
  if not exists (select 1 from public.match_registrations
                  where match_id = p_match_id and player_id = v_me
                    and status in ('confirmed','approved')) then
    raise exception 'solo los inscritos en la partida pueden denunciar en su expediente';
  end if;
  if char_length(coalesce(trim(p_facts),'')) < 10 then
    raise exception 'describe los hechos (mínimo 10 caracteres)';
  end if;
  if coalesce(array_length(p_image_paths,1),0) > 3 then
    raise exception 'máximo 3 capturas';
  end if;
  if exists (select 1 from public.match_cases
              where match_id = p_match_id and reporter_player_id = v_me
                and accused_player_id = p_accused_player_id
                and status not in ('archived','firm','revoked','expired')) then
    raise exception 'ya tienes un caso abierto contra ese jugador en esta partida';
  end if;
  select current_username into v_accused from public.players where id = p_accused_player_id;
  if v_accused is null then raise exception 'jugador acusado no encontrado'; end if;
  select current_username into v_reporter from public.players where id = v_me;
  v_code := public.ah_new_case_code();
  insert into public.match_cases (
    code, match_id, accused_player_id, accused_name, reporter_player_id,
    reporter_name, reporter_confidential, conduct, category, rule_ref, facts,
    status, admission_deadline)
  values (v_code, p_match_id, p_accused_player_id, v_accused, v_me, v_reporter,
          coalesce(p_confidential,false), coalesce(nullif(trim(p_conduct),''),'Conducta por revisar'),
          coalesce(nullif(trim(p_category),''),'otro'), p_rule_ref, trim(p_facts),
          'received', now() + interval '48 hours')
  returning id into v_id;
  if coalesce(array_length(p_image_paths,1),0) > 0 then
    insert into public.case_contributions
      (case_id, author_player_id, author_name, kind, body, image_paths, status)
    values (v_id, v_me, v_reporter, 'evidence',
            'Capturas de la denuncia inicial.', p_image_paths, 'pending_moderation');
  end if;
  return jsonb_build_object('id', v_id, 'code', v_code, 'status', 'received');
end $function$;

create or replace function public.admin_create_case(
  p_match_id uuid, p_accused_player_id bigint, p_conduct text,
  p_category text, p_rule_ref text, p_facts text,
  p_referee_name text default null, p_reporter_name text default null,
  p_confidential boolean default false, p_open_defense boolean default false)
returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare v_id uuid; v_code text; v_accused text;
begin
  if not public.is_staff() then raise exception 'sin permiso'; end if;
  select current_username into v_accused from public.players where id = p_accused_player_id;
  if v_accused is null then raise exception 'jugador acusado no encontrado'; end if;
  v_code := public.ah_new_case_code();
  insert into public.match_cases (
    code, match_id, accused_player_id, accused_name, reporter_name,
    reporter_confidential, conduct, category, rule_ref, facts, status,
    referee_name, admission_deadline, defense_deadline, created_by)
  values (v_code, p_match_id, p_accused_player_id, v_accused, p_reporter_name,
          coalesce(p_confidential,false),
          coalesce(nullif(trim(p_conduct),''),'Conducta por revisar'),
          coalesce(nullif(trim(p_category),''),'otro'), p_rule_ref, trim(p_facts),
          case when p_open_defense then 'open_defense' else 'admission' end,
          p_referee_name, now() + interval '48 hours',
          case when p_open_defense then now() + interval '72 hours' end, auth.uid())
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'code', v_code);
end $function$;

create or replace function public.admin_case_transition(
  p_case_id uuid, p_status text, p_statement text default null,
  p_signed_by text[] default '{}', p_referee_name text default null)
returns void language plpgsql security definer set search_path to 'public'
as $function$
declare v_c public.match_cases%rowtype; v_actor text; v_kind text;
begin
  if not public.is_staff() then raise exception 'sin permiso'; end if;
  select * into v_c from public.match_cases where id = p_case_id for update;
  if not found then raise exception 'caso no encontrado'; end if;
  if p_status not in ('admission','archived','open_defense','deliberation',
                      'resolved','firm','expired') then
    raise exception 'estado no válido desde administración';
  end if;
  if v_c.status in ('archived','revoked') and p_status <> v_c.status then
    raise exception 'el caso está cerrado';
  end if;
  if p_status in ('archived','resolved') and coalesce(trim(p_statement),'') = '' then
    raise exception 'este cambio exige declaración escrita del árbitro';
  end if;
  select display_name into v_actor from public.admin_users where id = auth.uid();
  update public.match_cases
     set status = p_status,
         referee_name = coalesce(nullif(trim(p_referee_name),''), referee_name),
         defense_deadline = case when p_status = 'open_defense'
                                 then now() + interval '72 hours'
                                 else defense_deadline end,
         appeal_deadline = case when p_status = 'resolved'
                                then now() + interval '7 days'
                                else appeal_deadline end,
         resolution = case when p_status in ('archived','resolved')
                           then trim(p_statement) else resolution end,
         updated_at = now()
   where id = p_case_id;
  if coalesce(trim(p_statement),'') <> '' then
    v_kind := case p_status
      when 'admission' then 'admission'
      when 'open_defense' then 'admission'
      when 'resolved' then 'resolution'
      when 'archived' then 'resolution'
      else 'public_note' end;
    insert into public.case_statements
      (case_id, kind, author_name, author_role, body, signed_by)
    values (p_case_id, v_kind,
            coalesce(nullif(trim(p_referee_name),''), v_c.referee_name, v_actor, 'Árbitro'),
            'árbitro', trim(p_statement), coalesce(p_signed_by,'{}'));
  end if;
end $function$;

create or replace function public.player_case_contribute(
  p_case_id uuid, p_token text, p_kind text, p_body text,
  p_image_paths text[] default '{}')
returns uuid language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_me bigint := public.duo_player(p_token);
  v_c public.match_cases%rowtype; v_id uuid; v_name text;
begin
  select * into v_c from public.match_cases where id = p_case_id;
  if not found then raise exception 'caso no encontrado'; end if;
  if p_kind not in ('evidence','witness','context','correction','defense') then
    raise exception 'tipo de aporte no válido';
  end if;
  if char_length(coalesce(trim(p_body),'')) = 0
     or char_length(trim(p_body)) > (case when p_kind='defense' then 2000 else 800 end) then
    raise exception 'texto fuera de límite (% caracteres)',
      case when p_kind='defense' then 2000 else 800 end;
  end if;
  if coalesce(array_length(p_image_paths,1),0) > 3 then
    raise exception 'máximo 3 capturas por aporte';
  end if;
  if exists (select 1 from unnest(coalesce(p_image_paths,'{}')) x
              where x !~ '^cases/[A-Za-z0-9._/-]+$') then
    raise exception 'ruta de captura no válida';
  end if;
  if p_kind = 'defense' then
    -- Defenderse siempre, incluso suspendido.
    if v_me <> v_c.accused_player_id then
      raise exception 'solo el acusado puede presentar su defensa';
    end if;
    if v_c.status not in ('open_defense','deliberation') then
      raise exception 'la defensa se presenta cuando el caso está abierto a defensa';
    end if;
    if exists (select 1 from public.case_contributions
                where case_id = p_case_id and kind = 'defense'
                  and author_player_id = v_me) then
      raise exception 'ya presentaste tu defensa; edítala en 15 min o pide corrección al árbitro';
    end if;
  else
    perform public.assert_player_can_participate(v_me, v_c.match_id);
    if v_c.status <> 'open_defense' then
      raise exception 'los aportes están cerrados en este estado del caso';
    end if;
    if not exists (select 1 from public.match_registrations
                    where match_id = v_c.match_id and player_id = v_me
                      and status in ('confirmed','approved')) then
      raise exception 'solo los inscritos pueden aportar';
    end if;
    if exists (select 1 from public.case_contributions
                where case_id = p_case_id and author_player_id = v_me
                  and kind <> 'defense') then
      raise exception 'un aporte por persona: ya aportaste en este caso';
    end if;
  end if;
  select current_username into v_name from public.players where id = v_me;
  insert into public.case_contributions
    (case_id, author_player_id, author_name, kind, body, image_paths, status)
  values (p_case_id, v_me, v_name, p_kind, trim(p_body),
          coalesce(p_image_paths,'{}'),
          case when coalesce(array_length(p_image_paths,1),0) > 0
               then 'pending_moderation' else 'approved' end)
  returning id into v_id;
  return v_id;
end $function$;

create or replace function public.player_case_edit_contribution(
  p_contribution_id uuid, p_token text, p_body text,
  p_image_paths text[] default null)
returns void language plpgsql security definer set search_path to 'public'
as $function$
declare v_me bigint := public.duo_player(p_token);
  v_c public.case_contributions%rowtype;
begin
  select * into v_c from public.case_contributions where id = p_contribution_id;
  if not found then raise exception 'aporte no encontrado'; end if;
  if v_c.author_player_id <> v_me then raise exception 'no es tu aporte'; end if;
  if v_c.created_at < now() - interval '15 minutes' then
    raise exception 'solo puedes editar tu aporte durante 15 minutos';
  end if;
  update public.case_contributions
     set body = trim(p_body),
         image_paths = coalesce(p_image_paths, image_paths),
         status = case when coalesce(array_length(coalesce(p_image_paths, image_paths),1),0) > 0
                       then 'pending_moderation' else 'approved' end,
         updated_at = now()
   where id = p_contribution_id;
end $function$;

create or replace function public.admin_moderate_contribution(
  p_contribution_id uuid, p_approve boolean, p_reason text default null)
returns void language plpgsql security definer set search_path to 'public'
as $function$
begin
  if not public.is_staff() then raise exception 'sin permiso'; end if;
  update public.case_contributions
     set status = case when p_approve then 'approved' else 'rejected' end,
         moderated_by = auth.uid(), moderated_at = now(),
         moderation_reason = p_reason, updated_at = now()
   where id = p_contribution_id;
  if not found then raise exception 'aporte no encontrado'; end if;
end $function$;

-- ============================================================ lectura expediente
-- Resumen público neutro para todos; detalle solo inscritos/acusado/
-- denunciante/staff. Denunciante confidencial oculto salvo staff y él mismo.
-- Sin datos personales: solo nombre de juego + ID de juego.
create or replace function public.ah_sanction_public_json(p_s public.sanctions)
returns jsonb language sql stable
as $function$
  select jsonb_build_object(
    'id', p_s.id, 'scope', p_s.scope, 'level', p_s.level,
    'category', p_s.category, 'conduct', p_s.conduct, 'rule_ref', p_s.rule_ref,
    'reason', p_s.reason, 'penalty_pct', p_s.penalty_pct,
    'kills_nullified', p_s.kills_nullified,
    'suspension_days', p_s.suspension_days, 'permanent', p_s.permanent,
    'starts_at', p_s.starts_at, 'ends_at', p_s.ends_at,
    'appeal_deadline', p_s.appeal_deadline,
    'suspension_paused', p_s.suspension_paused, 'status', p_s.status,
    'is_beneficiary_adjustment', p_s.is_beneficiary_adjustment,
    'player_id', p_s.player_id, 'player_name', p_s.player_name,
    'signed_by', to_jsonb(p_s.signed_by), 'created_at', p_s.created_at,
    'revoked_at', p_s.revoked_at, 'revocation_reason', p_s.revocation_reason,
    'firm', (p_s.status in ('active','expired')
             and (p_s.appeal_deadline is null or p_s.appeal_deadline < now())
             and not exists (select 1 from public.sanction_appeals a
                              where a.sanction_id = p_s.id and a.status = 'pending')));
$function$;

create or replace function public.match_cases_public(
  p_match_id uuid, p_token text default null)
returns jsonb language plpgsql stable security definer set search_path to 'public'
as $function$
declare
  v_me bigint; v_staff boolean := public.is_staff();
  v_registered boolean := false; v_result jsonb;
begin
  if p_token is not null and trim(p_token) <> '' then
    -- Solo lectura: verify_player_token actualiza last_used y esta RPC
    -- stable se ejecuta en transacción read-only. El SELECT por token ya
    -- comprueba la sesión sin escribir.
    select player_id into v_me from public.player_tokens where token = p_token;
  end if;
  if v_me is not null then
    v_registered := exists (select 1 from public.match_registrations
                             where match_id = p_match_id and player_id = v_me
                               and status in ('confirmed','approved'));
  end if;

  select coalesce(jsonb_agg(case_json order by created_at desc), '[]'::jsonb)
    into v_result
  from (
    select c.created_at,
      jsonb_build_object(
        'id', c.id, 'code', c.code, 'status', c.status,
        'conduct', c.conduct, 'category', c.category, 'rule_ref', c.rule_ref,
        'accused_player_id', c.accused_player_id, 'accused_name', c.accused_name,
        'referee_name', c.referee_name, 'created_at', c.created_at,
        'admission_deadline', c.admission_deadline,
        'defense_deadline', c.defense_deadline,
        'appeal_deadline', c.appeal_deadline,
        'public_summary', c.public_summary,
        'viewer', jsonb_build_object(
          'player_id', v_me, 'registered', v_registered, 'staff', v_staff,
          'is_accused', v_me is not null and v_me = c.accused_player_id,
          'is_reporter', v_me is not null and v_me = c.reporter_player_id),
        'sanction', case when s.id is null then null
                         else public.ah_sanction_public_json(s) end,
        'detail', case
          when not (v_staff or v_registered
                    or (v_me is not null and v_me in (c.accused_player_id,
                                                      c.reporter_player_id)))
          then null
          else jsonb_build_object(
            'facts', c.facts,
            'resolution', c.resolution,
            'reporter_name', case
              when c.reporter_confidential and not v_staff
                   and (v_me is null or v_me <> c.reporter_player_id)
              then null else c.reporter_name end,
            'reporter_confidential', c.reporter_confidential,
            'statements', coalesce((
              select jsonb_agg(jsonb_build_object(
                       'id', st.id, 'kind', st.kind,
                       'author_name', st.author_name, 'author_role', st.author_role,
                       'body', st.body, 'signed_by', to_jsonb(st.signed_by),
                       'created_at', st.created_at) order by st.created_at)
                from public.case_statements st where st.case_id = c.id), '[]'::jsonb),
            'contributions', coalesce((
              select jsonb_agg(jsonb_build_object(
                       'id', ct.id, 'kind', ct.kind,
                       'author_player_id', ct.author_player_id,
                       'author_name', ct.author_name, 'body', ct.body,
                       'image_paths', to_jsonb(ct.image_paths),
                       'status', ct.status, 'created_at', ct.created_at)
                     order by ct.created_at)
                from public.case_contributions ct
               where ct.case_id = c.id
                 and (ct.status = 'approved' or v_staff
                      or (v_me is not null and ct.author_player_id = v_me))), '[]'::jsonb),
            'appeals', coalesce((
              select jsonb_agg(jsonb_build_object(
                       'id', ap.id, 'status', ap.status, 'reason', ap.reason,
                       'filed_at', ap.filed_at, 'within_48h', ap.within_48h,
                       'pauses_suspension', ap.pauses_suspension,
                       'resolution', ap.resolution,
                       'signed_by', to_jsonb(ap.signed_by),
                       'resolved_at', ap.resolved_at) order by ap.filed_at)
                from public.sanction_appeals ap where ap.case_id = c.id), '[]'::jsonb),
            'beneficiary_adjustments', coalesce((
              select jsonb_agg(public.ah_sanction_public_json(bs))
                from public.sanctions bs
               where bs.case_id = c.id and bs.is_beneficiary_adjustment), '[]'::jsonb),
            'antecedentes', coalesce((
              select jsonb_agg(jsonb_build_object(
                       'id', ps.id, 'level', ps.level, 'category', ps.category,
                       'conduct', ps.conduct, 'status', ps.status,
                       'penalty_pct', ps.penalty_pct,
                       'suspension_days', ps.suspension_days,
                       'permanent', ps.permanent, 'created_at', ps.created_at,
                       'case_code', pc.code,
                       'match_name', pm.name) order by ps.created_at desc)
                from public.sanctions ps
                left join public.match_cases pc on pc.id = ps.case_id
                left join public.matches pm on pm.id = ps.match_id
               where ps.player_id = c.accused_player_id
                 and not ps.is_beneficiary_adjustment
                 and ps.id is distinct from c.sanction_id
                 and ps.status in ('active','expired')
                 and (ps.appeal_deadline is null or ps.appeal_deadline < now())
                 and not exists (select 1 from public.sanction_appeals a
                                  where a.sanction_id = ps.id and a.status='pending')
                 and (ps.created_at > now() - interval '24 months'
                      or ps.level >= 4 or ps.permanent
                      or lower(ps.category) in ('racismo','multicuenta'))), '[]'::jsonb)
          ) end
      ) as case_json
    from public.match_cases c
    left join public.sanctions s on s.id = c.sanction_id
    where c.match_id = p_match_id
  ) rows;
  return jsonb_build_object(
    'viewer', jsonb_build_object('player_id', v_me, 'registered', v_registered,
                                 'staff', v_staff),
    'cases', coalesce(v_result, '[]'::jsonb));
end $function$;

-- Antecedentes públicos del jugador: firmes 24 meses, graves/permanentes
-- siempre; revocadas/vencidas se muestran como tales (corrección visible).
create or replace function public.player_sanction_history(p_player_id bigint)
returns jsonb language sql stable security definer set search_path to 'public'
as $function$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', s.id, 'level', s.level, 'category', s.category,
           'conduct', s.conduct, 'rule_ref', s.rule_ref, 'reason', s.reason,
           'scope', s.scope, 'status', s.status, 'penalty_pct', s.penalty_pct,
           'kills_nullified', s.kills_nullified,
           'suspension_days', s.suspension_days, 'permanent', s.permanent,
           'ends_at', s.ends_at, 'appeal_deadline', s.appeal_deadline,
           'signed_by', to_jsonb(s.signed_by), 'created_at', s.created_at,
           'revoked_at', s.revoked_at, 'case_code', c.code,
           'match_id', s.match_id, 'match_name', m.name,
           'match_slug', m.slug,
           'firm', (s.status in ('active','expired')
                    and (s.appeal_deadline is null or s.appeal_deadline < now())
                    and not exists (select 1 from public.sanction_appeals a
                                     where a.sanction_id = s.id
                                       and a.status = 'pending')))
         order by s.created_at desc), '[]'::jsonb)
    from public.sanctions s
    left join public.match_cases c on c.id = s.case_id
    left join public.matches m on m.id = s.match_id
   where s.player_id = p_player_id
     and not s.is_beneficiary_adjustment
     and (s.created_at > now() - interval '24 months'
          or s.level >= 4 or s.permanent
          or lower(s.category) in ('racismo','multicuenta'));
$function$;

-- Capturas aprobadas por moderación: legibles (URL firmada) por cualquiera
-- con la ruta; las pendientes/rechazadas solo staff (política existente).
drop policy if exists evidence_select_approved_case on storage.objects;
create policy evidence_select_approved_case on storage.objects
  for select to anon, authenticated
  using (bucket_id = 'evidence' and exists (
    select 1 from public.case_contributions ct
     where ct.status = 'approved' and storage.objects.name = any(ct.image_paths)));

grant execute on function
  public.player_suspension(bigint, uuid),
  public.is_valid_player(bigint),
  public.assert_player_can_participate(bigint, uuid),
  public.ah_expire_sanctions(),
  public.match_access_check(uuid, text),
  public.match_credentials(uuid, text, text),
  public.match_admin_credentials(uuid),
  public.admin_apply_sanction(bigint, text, uuid, uuid, uuid, integer, text,
    text, text, text, numeric, integer, integer, boolean, text[], text[],
    uuid, bigint, numeric, integer),
  public.admin_revoke_sanction(uuid, text, text[]),
  public.player_appeal_sanction(uuid, text, text),
  public.admin_resolve_appeal(uuid, boolean, text, text[]),
  public.player_report_case(uuid, text, bigint, text, text, text, text,
    boolean, text[]),
  public.admin_create_case(uuid, bigint, text, text, text, text, text, text,
    boolean, boolean),
  public.admin_case_transition(uuid, text, text, text[], text),
  public.player_case_contribute(uuid, text, text, text, text[]),
  public.player_case_edit_contribution(uuid, text, text, text[]),
  public.admin_moderate_contribution(uuid, boolean, text),
  public.match_cases_public(uuid, text),
  public.player_sanction_history(bigint)
  to anon, authenticated;

-- ah_revoke_sanction_internal y helpers de firma: no expuestos por API.
revoke execute on function public.ah_revoke_sanction_internal(uuid, text, text[])
  from public, anon, authenticated;

select public.ah_expire_sanctions();

commit;

notify pgrst, 'reload schema';
create or replace function public.revoke_sanction_by_legacy_strike(
  p_strike_id uuid, p_reason text default null, p_signed_by text[] default '{}')
returns void language plpgsql security definer set search_path to 'public'
as $function$
declare v_s public.sanctions%rowtype;
begin
  select * into v_s from public.sanctions where legacy_strike_id = p_strike_id;
  if not found then
    -- Strike legado sin sanción única: limpiar todo igualmente.
    if not public.is_staff() then raise exception 'sin permiso'; end if;
    update public.player_strikes
       set status='removed', is_active=false, removed_by=auth.uid(),
           removed_at=now(), removal_reason=p_reason
     where id = p_strike_id;
    delete from public.player_sanctions where strike_id = p_strike_id;
    delete from public.match_nullified_kills where player_strike_id = p_strike_id;
    return;
  end if;
  perform public.admin_revoke_sanction(v_s.id, p_reason, p_signed_by);
end $function$;
grant execute on function public.revoke_sanction_by_legacy_strike(uuid, text, text[])
  to anon, authenticated;
notify pgrst, 'reload schema';
