-- ============================================================================
-- Sistema de notificaciones AllianceHub + Panel (16 dic 2026)
-- Migración canónica. Copia idéntica en Panel:
--   panel/supabase/migrations/0023_notificaciones.sql
-- (misma BD Supabase qkccyjegkgjzwoxytnqp; aplicar UNA sola vez)
--
-- Idea: catálogo único de tipos de aviso. Añadir un aviso nuevo =
--   1) insertar una fila en notif_event_types
--   2) emitir con notif_emit(...) desde un trigger/RPC
-- Canales: inbox (dentro de la app), push (teléfono/navegador),
-- discord (canal de la alianza/sección o global), staff_dm (DM al staff),
-- email (solo invitación de colíder del Panel, vía Supabase Auth).
--
-- Privacidad (reglas duras):
--   * Nunca números de teléfono completos ni últimos 4, ni evidencia,
--     ni el motivo de un strike/caso en push/Discord/correo.
--   * Conducta global: solo superadmin/admin (event_admin).
--     Conducta interna: solo quien puede verla en esa alianza.
--   * notif_section_discord guarda el webhook: tabla sellada, solo RPC
--     SECURITY DEFINER y service_role. El webhook nunca sale en una RPC.
--   * push_subscriptions: se quita la política admin_all (un admin ya no
--     puede leer endpoints/claves de suscripción por PostgREST).
--
-- Idempotencia: dedupe_key único por destinatario+canal en inbox y en
-- deliveries. Reintentos con espera creciente en notif_deliveries
-- (despacha la Edge Function notif-dispatch; cron cada 5 min).
-- Ningún trigger de aviso puede abortar la operación principal: todo va
-- envuelto en exception -> warning.
-- ============================================================================

begin;

-- ----------------------------------------------------------------------------
-- 1. Tablas
-- ----------------------------------------------------------------------------

create table if not exists public.notif_event_types (
  key            text primary key
                 check (key ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  app            text not null check (app in ('panel', 'alliancehub', 'sistema')),
  category       text not null,
  name_es        text not null,
  description_es text not null,
  -- 0 = urgente (P0), 1 = normal, 2 = baja
  priority       int  not null default 1 check (priority between 0 and 2),
  channels       text[] not null
                 check (cardinality(channels) > 0
                        and channels <@ array['inbox','push','discord','staff_dm','email']::text[]),
  -- Canales que solo se envían si alguien los encendió a propósito
  -- (preferencia explícita). Ej.: Discord de solicitudes nuevas.
  opt_in_channels text[] not null default '{}'::text[]
                 check (opt_in_channels <@ array['inbox','push','discord','staff_dm','email']::text[]),
  sensitive      boolean not null default false,
  enabled        boolean not null default true,
  -- false = apagado salvo preferencia explícita (ej. recordatorio Batallón)
  default_on     boolean not null default true,
  sort           int not null default 0,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create table if not exists public.notif_preferences (
  id           uuid primary key default gen_random_uuid(),
  subject_type text not null check (subject_type in ('auth','player','section','alliance')),
  subject_id   text not null,
  -- '*' = todo, 'cat:<categoria>' = una categoría, o la clave exacta del tipo
  event_key    text not null default '*',
  channel      text not null check (channel in ('inbox','push','discord','staff_dm','email')),
  enabled      boolean not null,
  updated_at   timestamptz not null default now(),
  unique (subject_type, subject_id, event_key, channel)
);
create index if not exists notif_preferences_subject_idx
  on public.notif_preferences (subject_type, subject_id);

create table if not exists public.notif_inbox (
  id           uuid primary key default gen_random_uuid(),
  auth_user_id uuid references auth.users(id) on delete cascade,
  player_id    bigint references public.players(id) on delete cascade,
  event_key    text not null references public.notif_event_types(key) on delete cascade,
  title        text not null,
  body         text not null default '',
  url          text,
  section_id   uuid references public.census_sections(id) on delete set null,
  alliance_id  uuid references public.alliances(id) on delete set null,
  dedupe_key   text not null unique,
  read_at      timestamptz,
  created_at   timestamptz not null default now(),
  check (auth_user_id is not null or player_id is not null)
);
create index if not exists notif_inbox_auth_idx
  on public.notif_inbox (auth_user_id, created_at desc) where auth_user_id is not null;
create index if not exists notif_inbox_player_idx
  on public.notif_inbox (player_id, created_at desc) where player_id is not null;
create index if not exists notif_inbox_unread_auth_idx
  on public.notif_inbox (auth_user_id) where read_at is null and auth_user_id is not null;
create index if not exists notif_inbox_unread_player_idx
  on public.notif_inbox (player_id) where read_at is null and player_id is not null;

create table if not exists public.notif_deliveries (
  id           uuid primary key default gen_random_uuid(),
  event_key    text not null references public.notif_event_types(key) on delete cascade,
  channel      text not null check (channel in ('push','discord','staff_dm','email')),
  auth_user_id uuid,
  player_id    bigint,
  section_id   uuid references public.census_sections(id) on delete set null,
  alliance_id  uuid references public.alliances(id) on delete set null,
  email        text,
  title        text not null,
  body         text not null default '',
  url          text,
  dedupe_key   text not null unique,
  status       text not null default 'pending'
               check (status in ('pending','processing','sent','failed','skipped')),
  attempts     int not null default 0,
  last_error   text,
  scheduled_at timestamptz not null default now(),
  claimed_at   timestamptz,
  sent_at      timestamptz,
  payload      jsonb not null default '{}'::jsonb,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists notif_deliveries_pending_idx
  on public.notif_deliveries (scheduled_at, created_at)
  where status in ('pending','processing');
create index if not exists notif_deliveries_created_idx
  on public.notif_deliveries (created_at desc);

-- Webhook de Discord por sección del Panel. SELLADA: sin políticas,
-- sin grants a anon/authenticated; solo RPC y service_role.
create table if not exists public.notif_section_discord (
  section_id  uuid primary key references public.census_sections(id) on delete cascade,
  webhook_url text not null,
  enabled     boolean not null default true,
  updated_by  uuid,
  updated_at  timestamptz not null default now()
);

-- Estado interno del despachador (freno para no llamar a la Edge Function
-- cien veces en el mismo segundo cuando un anuncio sale a muchos).
create table if not exists public.notif_dispatch_state (
  id           int primary key check (id = 1),
  last_kick_at timestamptz not null default 'epoch'::timestamptz
);
insert into public.notif_dispatch_state (id) values (1)
on conflict (id) do nothing;

-- RLS sellada en todo lo nuevo. El catálogo sí se puede leer (es público:
-- nombres y descripciones de los tipos de aviso, sin datos de nadie).
alter table public.notif_event_types    enable row level security;
alter table public.notif_preferences    enable row level security;
alter table public.notif_inbox          enable row level security;
alter table public.notif_deliveries     enable row level security;
alter table public.notif_section_discord enable row level security;
alter table public.notif_dispatch_state enable row level security;

revoke all on public.notif_event_types, public.notif_preferences,
  public.notif_inbox, public.notif_deliveries, public.notif_section_discord,
  public.notif_dispatch_state
  from public, anon, authenticated;
grant select on public.notif_event_types to anon, authenticated;
grant all on public.notif_event_types, public.notif_preferences,
  public.notif_inbox, public.notif_deliveries, public.notif_section_discord,
  public.notif_dispatch_state
  to service_role;

drop policy if exists notif_event_types_public_read on public.notif_event_types;
create policy notif_event_types_public_read on public.notif_event_types
  for select to anon, authenticated using (enabled);

-- ----------------------------------------------------------------------------
-- 2. push_subscriptions y push_notification_log: ampliación y arreglo
-- ----------------------------------------------------------------------------

alter table public.push_subscriptions
  add column if not exists auth_user_id uuid references auth.users(id) on delete set null,
  add column if not exists section_id uuid references public.census_sections(id) on delete set null,
  add column if not exists user_agent text,
  add column if not exists last_seen_at timestamptz not null default now();

-- Un endpoint = una suscripción. Antes podía haber duplicados (el cliente
-- borraba y reinsertaba); se conserva la fila más reciente de cada endpoint.
delete from public.push_subscriptions ps
using public.push_subscriptions newer
where ps.endpoint = newer.endpoint
  and (coalesce(ps.created_at, 'epoch'::timestamptz), ps.id)
    < (coalesce(newer.created_at, 'epoch'::timestamptz), newer.id);

create unique index if not exists push_subscriptions_endpoint_uidx
  on public.push_subscriptions (endpoint);
create index if not exists push_subscriptions_auth_idx
  on public.push_subscriptions (auth_user_id) where auth_user_id is not null;
create index if not exists push_subscriptions_section_idx
  on public.push_subscriptions (section_id) where section_id is not null;

-- Verificado en vivo (16 dic 2026): existía push_subscriptions_admin_all
-- (ALL para authenticated si is_admin()). Eso dejaba leer endpoints y
-- claves p256dh/auth de todo el mundo a cualquier admin por PostgREST.
-- Ninguna pantalla lo usa. Fuera: solo insert público (suscribirse),
-- lectura/borrado por RPC SECURITY DEFINER o service_role.
drop policy if exists push_subscriptions_admin_all on public.push_subscriptions;
-- El insert directo (cliente viejo) no puede ligar la suscripción a una
-- cuenta ni a una sección: eso solo lo hace notif_register_push.
drop policy if exists push_subscriptions_insert_public on public.push_subscriptions;
create policy push_subscriptions_insert_public on public.push_subscriptions
  for insert to anon, authenticated
  with check (endpoint ~ '^https://'
              and auth_user_id is null and section_id is null);
revoke all on public.push_subscriptions from public, anon, authenticated;
grant insert on public.push_subscriptions to anon, authenticated;
grant all on public.push_subscriptions to service_role;

-- Log push con contadores y dedupe de texto (arreglo H2/H3: antes un
-- dedupe_key de texto se metía en subject_id uuid y el insert reventaba,
-- y si sent=0 no quedaba registro del fallo).
alter table public.push_notification_log
  add column if not exists sent int,
  add column if not exists failed int,
  add column if not exists dedupe_key text;
create unique index if not exists push_notification_log_dedupe_uidx
  on public.push_notification_log (dedupe_key) where dedupe_key is not null;
revoke all on public.push_notification_log from public, anon, authenticated;
grant select on public.push_notification_log to authenticated; -- política admin_read existente
grant all on public.push_notification_log to service_role;

-- push_notify / staff_discord_notify eran ejecutables por PUBLIC (anon
-- podía disparar push y DM de staff llamando la RPC). Solo las llaman
-- triggers y RPC SECURITY DEFINER (corren como dueño), así que se revoca.
revoke execute on function public.push_notify(jsonb)
  from public, anon, authenticated;
revoke execute on function public.staff_discord_notify(jsonb)
  from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 3. Catálogo de tipos de aviso (nombre y descripción en español simple)
--    priority: 0 urgente, 1 normal, 2 baja.
--    channels: canales que este aviso puede usar.
--    opt_in_channels: de esos, los que solo salen si se encienden a propósito.
-- ----------------------------------------------------------------------------

insert into public.notif_event_types
  (key, app, category, name_es, description_es, priority, channels,
   opt_in_channels, sensitive, default_on, sort)
values
  -- ===== Panel de Alianzas =====
  ('panel.solicitud_nueva', 'panel', 'reclutamiento',
   'Solicitud nueva de ingreso',
   'Alguien llenó el formulario para entrar a tu alianza. Te avisamos si puedes ver o aceptar solicitudes.',
   0, array['inbox','push','discord'], array['discord'], false, true, 10),
  ('panel.solicitud_resuelta', 'panel', 'reclutamiento',
   'Solicitud aceptada o descartada',
   'Un compañero aceptó o descartó una solicitud de ingreso de tu alianza.',
   1, array['inbox','push'], '{}', false, true, 11),
  ('panel.alianza_sin_confirmar', 'panel', 'admin',
   'Alianza nueva sin confirmar',
   'Alguien creó una alianza en el Panel y espera que un admin confirme que es real. Solo para admins.',
   0, array['inbox','push','staff_dm'], '{}', false, true, 12),
  ('panel.alianza_confirmada', 'panel', 'admin',
   'Tu alianza fue confirmada',
   'Un admin confirmó tu alianza en el Panel. Ya se activan el reclutamiento y los retos.',
   1, array['inbox','push'], '{}', false, true, 13),
  ('panel.reto_recibido', 'panel', 'duelos',
   'Reto de duelo recibido',
   'Otra alianza retó a la tuya a un duelo. Te avisamos si puedes responder retos.',
   0, array['inbox','push','discord'], '{}', false, true, 20),
  ('panel.reto_respuesta', 'panel', 'duelos',
   'Respuesta a tu reto',
   'La alianza que retaste aceptó, rechazó o canceló el duelo.',
   1, array['inbox','push'], '{}', false, true, 21),
  ('panel.resultado_duelo', 'panel', 'duelos',
   'Resultado de duelo',
   'La otra alianza registró el resultado, o el resultado quedó confirmado.',
   1, array['inbox','push'], '{}', false, true, 22),
  ('panel.resultado_disputa', 'panel', 'duelos',
   'Resultado de duelo en disputa',
   'Las dos alianzas registraron resultados distintos. Un admin tiene que resolverlo.',
   0, array['inbox','push','staff_dm'], '{}', false, true, 23),
  ('panel.partida_creada', 'panel', 'partidas',
   'Partida o evento creado',
   'Se creó una partida o evento en el registro de tu alianza.',
   1, array['inbox','push','discord'], '{}', false, true, 30),
  ('panel.strike', 'panel', 'conducta',
   'Strike registrado en tu alianza',
   'Se registró o se anuló un strike interno. El aviso nunca trae el motivo ni datos de nadie: eso se ve solo dentro del Panel.',
   1, array['inbox','push'], '{}', true, true, 40),
  ('panel.conducta_caso', 'panel', 'conducta',
   'Caso de Conducta nuevo',
   'Se abrió un caso de Conducta que puedes ver. El aviso nunca trae el motivo ni evidencia.',
   1, array['inbox','push'], '{}', true, true, 41),
  ('panel.conducta_resuelto', 'panel', 'conducta',
   'Caso de Conducta actualizado',
   'Un caso de Conducta cambió de estado (sancionado, anulado o resuelto). Sin detalles en el aviso.',
   1, array['inbox','push'], '{}', true, true, 42),
  ('panel.invitacion_colider', 'panel', 'equipo',
   'Invitación para administrar una alianza',
   'Te invitaron por correo a ayudar a administrar una alianza en el Panel.',
   1, array['email'], '{}', false, true, 50),
  ('panel.invitacion_reclamada', 'panel', 'equipo',
   'Invitación de colíder aceptada',
   'La persona que invitaste entró al Panel y ya administra tu alianza contigo.',
   1, array['inbox','push'], '{}', false, true, 51),
  ('panel.permiso_cambio', 'panel', 'equipo',
   'Tus permisos cambiaron',
   'Un líder te dio o te quitó un permiso en el Panel de tu alianza.',
   1, array['inbox','push'], '{}', false, true, 52),
  ('panel.admin_cambio', 'panel', 'equipo',
   'Tu acceso de administrador cambió',
   'Empezaste o dejaste de administrar una alianza, o cambió tu rol de admin.',
   1, array['inbox','push'], '{}', false, true, 53),
  ('panel.mercado_contacto', 'panel', 'reclutamiento',
   'Contacto en el mercado de jugadores',
   'Tu alianza contactó a un jugador del mercado, o ese contacto cambió de estado.',
   1, array['inbox','push'], '{}', false, true, 14),
  ('panel.reglamento_publicado', 'panel', 'conducta',
   'Reglamento publicado',
   'Se publicó una versión nueva del reglamento de tu alianza o el general.',
   2, array['inbox','push','discord'], '{}', false, true, 43),

  -- ===== AllianceHub =====
  ('ah.invitacion_alianza', 'alliancehub', 'alianza',
   'Invitación a una alianza',
   'Una alianza te invitó a unirte en AllianceHub.',
   1, array['inbox','push'], '{}', false, true, 110),
  ('ah.invitacion_respuesta', 'alliancehub', 'alianza',
   'Respuesta a tu invitación',
   'El jugador que invitaste aceptó o rechazó entrar a tu alianza.',
   1, array['inbox','push'], '{}', false, true, 111),
  ('ah.solicitud_ingreso', 'alliancehub', 'alianza',
   'Solicitud para entrar a tu alianza',
   'Un jugador pidió entrar a tu alianza en AllianceHub. Solo para líderes y oficiales.',
   1, array['inbox','push'], '{}', false, true, 112),
  ('ah.membresia_resuelta', 'alliancehub', 'alianza',
   'Tu solicitud de ingreso fue resuelta',
   'La alianza aceptó o rechazó tu solicitud para entrar.',
   1, array['inbox','push'], '{}', false, true, 113),
  ('ah.oficial_nombrado', 'alliancehub', 'alianza',
   'Nombramiento en tu alianza',
   'Te nombraron oficial o colíder, o te quitaron ese cargo.',
   1, array['inbox','push'], '{}', false, true, 114),
  ('ah.solicitud_lider', 'alliancehub', 'staff',
   'Solicitud de líder nueva',
   'Alguien pidió registrar su alianza como líder en AllianceHub. Solo para el staff.',
   1, array['inbox','push','staff_dm'], '{}', false, true, 120),
  ('ah.reclamo_alianza', 'alliancehub', 'staff',
   'Reclamo de alianza',
   'Se presentó un reclamo sobre una alianza, o un reclamo tuyo fue resuelto.',
   1, array['inbox','push','staff_dm'], '{}', false, true, 121),
  ('ah.reporte_nuevo', 'alliancehub', 'staff',
   'Reporte nuevo',
   'Llegó un reporte nuevo para revisar. Solo para el staff y sin detalles en el aviso.',
   1, array['inbox','push','staff_dm'], '{}', true, true, 122),
  ('ah.reporte_resuelto', 'alliancehub', 'staff',
   'Tu reporte fue revisado',
   'El staff terminó de revisar un reporte que enviaste.',
   1, array['inbox','push'], '{}', true, true, 123),
  ('ah.inscripcion_resuelta', 'alliancehub', 'partidas',
   'Tu inscripción fue confirmada',
   'Un organizador confirmó tu inscripción en una partida.',
   1, array['inbox','push'], '{}', false, true, 130),
  ('ah.evento_externo', 'alliancehub', 'eventos',
   'Evento externo nuevo',
   'Se publicó un evento externo (torneo de otra comunidad) en AllianceHub. El push solo llega si lo enciendes.',
   2, array['discord','push'], array['push'], false, true, 131),
  ('ah.anuncio', 'alliancehub', 'alianza',
   'Anuncio de tu alianza',
   'Tu alianza publicó un anuncio en AllianceHub.',
   1, array['inbox','push','discord'], '{}', false, true, 115),
  ('ah.strike', 'alliancehub', 'conducta',
   'Strike en AllianceHub',
   'Se te aplicó un strike. El aviso nunca trae el motivo: eso se ve solo dentro de AllianceHub.',
   1, array['inbox','push'], '{}', true, true, 140),
  ('ah.sancion', 'alliancehub', 'conducta',
   'Sanción en AllianceHub',
   'Se aplicó una sanción a tus resultados. Sin detalles en el aviso.',
   1, array['inbox','push'], '{}', true, true, 141),
  ('ah.recordatorio_batallon', 'alliancehub', 'eventos',
   'Recordatorio de partidas del Batallón',
   'Recordatorio dos veces al día de partidas abiertas del Batallón en las que no estás inscrito. Apagado salvo que lo enciendas.',
   2, array['push'], '{}', false, false, 132),

  -- ===== Sistema =====
  ('sistema.prueba', 'sistema', 'sistema',
   'Prueba de notificaciones',
   'Mensaje de prueba para comprobar que un canal de Discord quedó bien conectado.',
   2, array['discord'], '{}', false, true, 900)
on conflict (key) do update set
  app = excluded.app,
  category = excluded.category,
  name_es = excluded.name_es,
  description_es = excluded.description_es,
  priority = excluded.priority,
  channels = excluded.channels,
  opt_in_channels = excluded.opt_in_channels,
  sensitive = excluded.sensitive,
  default_on = excluded.default_on,
  sort = excluded.sort,
  updated_at = now();

-- ----------------------------------------------------------------------------
-- 4. Núcleo interno (sin grant a anon/authenticated)
-- ----------------------------------------------------------------------------

-- Preferencia guardada para un sujeto, con la resolución del contrato:
-- exacta > cat:<categoria> > * . Devuelve null si no hay nada guardado.
create or replace function public.notif_pref_lookup(
  p_subject_type text, p_subject_id text, p_event_key text,
  p_category text, p_channel text
) returns boolean
language sql stable security definer set search_path = public as $$
  select enabled from public.notif_preferences
  where subject_type = p_subject_type
    and subject_id = p_subject_id
    and channel = p_channel
    and event_key in (p_event_key, 'cat:' || p_category, '*')
  order by case event_key
             when p_event_key then 0
             when 'cat:' || p_category then 1
             else 2 end
  limit 1
$$;

-- ¿Este canal sale para este destinatario?
-- Orden: preferencia personal (auth o player) > preferencia de la
-- sección/alianza del evento > defecto del catálogo.
-- Si el canal es opt-in (o el tipo viene apagado por defecto) y nadie
-- guardó una preferencia, no sale.
create or replace function public.notif_channel_enabled(
  p_type public.notif_event_types, p_channel text,
  p_auth_user_id uuid, p_player_id bigint,
  p_section_id uuid, p_alliance_id uuid
) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare v boolean;
begin
  if not (p_channel = any (p_type.channels)) then return false; end if;
  if p_auth_user_id is not null then
    v := public.notif_pref_lookup('auth', p_auth_user_id::text,
                                  p_type.key, p_type.category, p_channel);
    if v is not null then return v; end if;
  end if;
  if p_player_id is not null then
    v := public.notif_pref_lookup('player', p_player_id::text,
                                  p_type.key, p_type.category, p_channel);
    if v is not null then return v; end if;
  end if;
  if p_section_id is not null then
    v := public.notif_pref_lookup('section', p_section_id::text,
                                  p_type.key, p_type.category, p_channel);
    if v is not null then return v; end if;
  end if;
  if p_alliance_id is not null then
    v := public.notif_pref_lookup('alliance', p_alliance_id::text,
                                  p_type.key, p_type.category, p_channel);
    if v is not null then return v; end if;
  end if;
  if p_channel = any (p_type.opt_in_channels) then return false; end if;
  return p_type.default_on;
end $$;

-- Llama a la Edge Function notif-dispatch por pg_net. La URL se deriva de
-- push_config.function_url (misma base, otra función) y el secreto es el
-- mismo x-hook-secret de push_config. Con freno de 5 s: si un anuncio
-- crea 50 entregas en una transacción, sale una sola llamada (pg_net
-- envía al confirmar la transacción, cuando ya existen todas).
-- p_force = true salta el freno (cron de reintentos).
create or replace function public.notif_dispatch_kick(p_force boolean default false)
returns void
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_url text;
  v_secret text;
  v_kicked boolean;
begin
  if not exists (
    select 1 from public.notif_deliveries
    where status = 'pending' and scheduled_at <= now()
  ) then
    return;
  end if;
  if not coalesce(p_force, false) then
    update public.notif_dispatch_state
    set last_kick_at = now()
    where id = 1 and last_kick_at < now() - interval '5 seconds'
    returning true into v_kicked;
    if not coalesce(v_kicked, false) then return; end if;
  else
    update public.notif_dispatch_state set last_kick_at = now() where id = 1;
  end if;
  select value into v_url from public.push_config where key = 'function_url';
  select value into v_secret from public.push_config where key = 'hook_secret';
  if v_url is null or v_secret is null then
    raise warning 'notif_dispatch_kick: push_config incompleta';
    return;
  end if;
  perform net.http_post(
    url := regexp_replace(v_url, '/[^/]+$', '/notif-dispatch'),
    body := jsonb_build_object('source', 'kick'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-hook-secret', v_secret),
    timeout_milliseconds := 5000
  );
exception when others then
  raise warning 'notif_dispatch_kick fallo: %', sqlerrm;
end $$;

-- Emisor único. Crea la fila de inbox y/o las entregas (push/discord/
-- staff_dm/email) para UN destinatario (o para un canal de Discord /
-- staff / correo cuando no hay destinatario personal).
--   p_dedupe_base: base estable del hecho, ej. 'panel-solicitud:<uuid>'.
--     El dedupe final añade canal y destinatario, así que emitir dos
--     veces el mismo hecho no duplica nada.
--   p_channels: null = los del catálogo; si se pasa, se cruza con ellos.
--   p_actor_*: si el destinatario es quien hizo la acción, no se le avisa.
-- Devuelve cuántas filas nuevas creó.
create or replace function public.notif_emit(
  p_event_key text,
  p_title text,
  p_body text,
  p_url text,
  p_dedupe_base text,
  p_auth_user_id uuid default null,
  p_player_id bigint default null,
  p_section_id uuid default null,
  p_alliance_id uuid default null,
  p_email text default null,
  p_channels text[] default null,
  p_actor_auth uuid default null,
  p_actor_player bigint default null,
  p_payload jsonb default '{}'::jsonb,
  p_scheduled_at timestamptz default now()
) returns int
language plpgsql security definer set search_path = public as $$
declare
  v_type public.notif_event_types%rowtype;
  v_channels text[];
  v_tag text;
  v_created int := 0;
  v_n int;
  v_channel text;
begin
  select * into v_type from public.notif_event_types
  where key = p_event_key and enabled;
  if not found then return 0; end if;

  -- Anti-spam: no avisar a quien hizo la acción.
  if p_auth_user_id is not null and p_auth_user_id = p_actor_auth then
    return 0;
  end if;
  if p_player_id is not null and p_player_id = p_actor_player
     and p_auth_user_id is null then
    return 0;
  end if;

  -- Destinatario que ya no existe: no romper por FK.
  if p_player_id is not null and not exists (
    select 1 from public.players where id = p_player_id
  ) then
    p_player_id := null;
  end if;
  if p_auth_user_id is not null and not exists (
    select 1 from auth.users where id = p_auth_user_id
  ) then
    p_auth_user_id := null;
  end if;

  select coalesce(array_agg(c), array[]::text[]) into v_channels
  from unnest(v_type.channels) c
  where p_channels is null or c = any (p_channels);

  v_tag := coalesce('auth:' || p_auth_user_id::text,
                    'player:' || p_player_id::text,
                    'section:' || p_section_id::text,
                    'alliance:' || p_alliance_id::text,
                    'email:' || lower(coalesce(p_email, '')),
                    'global');

  foreach v_channel in array v_channels loop
    if v_channel = 'inbox' then
      if (p_auth_user_id is not null or p_player_id is not null)
         and public.notif_channel_enabled(v_type, 'inbox', p_auth_user_id,
               p_player_id, p_section_id, p_alliance_id) then
        insert into public.notif_inbox
          (auth_user_id, player_id, event_key, title, body, url,
           section_id, alliance_id, dedupe_key)
        values
          (p_auth_user_id, p_player_id, p_event_key,
           left(p_title, 200), left(coalesce(p_body, ''), 1000), p_url,
           p_section_id, p_alliance_id,
           p_dedupe_base || ':inbox:' || v_tag)
        on conflict (dedupe_key) do nothing;
        get diagnostics v_n = row_count;
        v_created := v_created + v_n;
      end if;

    elsif v_channel = 'push' then
      if (p_auth_user_id is not null or p_player_id is not null)
         and public.notif_channel_enabled(v_type, 'push', p_auth_user_id,
               p_player_id, p_section_id, p_alliance_id) then
        insert into public.notif_deliveries
          (event_key, channel, auth_user_id, player_id, section_id,
           alliance_id, title, body, url, dedupe_key, scheduled_at, payload)
        values
          (p_event_key, 'push', p_auth_user_id, p_player_id, p_section_id,
           p_alliance_id, left(p_title, 200),
           left(coalesce(p_body, ''), 1000), p_url,
           p_dedupe_base || ':push:' || v_tag,
           coalesce(p_scheduled_at, now()), coalesce(p_payload, '{}'::jsonb))
        on conflict (dedupe_key) do nothing;
        get diagnostics v_n = row_count;
        v_created := v_created + v_n;
      end if;

    elsif v_channel = 'discord' then
      -- El canal de Discord lo manda la preferencia de la sección/alianza,
      -- no la personal de cada destinatario (si no, el primero que lo
      -- apague en su cuenta apagaría el canal de todos).
      if public.notif_channel_enabled(v_type, 'discord', null, null,
           p_section_id, p_alliance_id) then
        insert into public.notif_deliveries
          (event_key, channel, section_id, alliance_id, title, body, url,
           dedupe_key, scheduled_at, payload)
        values
          (p_event_key, 'discord', p_section_id, p_alliance_id,
           left(p_title, 200), left(coalesce(p_body, ''), 1000), p_url,
           p_dedupe_base || ':discord:' ||
             coalesce('section:' || p_section_id::text,
                      'alliance:' || p_alliance_id::text, 'global'),
           coalesce(p_scheduled_at, now()), coalesce(p_payload, '{}'::jsonb))
        on conflict (dedupe_key) do nothing;
        get diagnostics v_n = row_count;
        v_created := v_created + v_n;
      end if;

    elsif v_channel = 'staff_dm' then
      -- Una sola entrega; el despachador la reparte a los staff con
      -- Discord vinculado y avisos encendidos (staff_discord_links).
      insert into public.notif_deliveries
        (event_key, channel, section_id, alliance_id, title, body, url,
         dedupe_key, scheduled_at, payload)
      values
        (p_event_key, 'staff_dm', p_section_id, p_alliance_id,
         left(p_title, 200), left(coalesce(p_body, ''), 1000), p_url,
         p_dedupe_base || ':staff_dm',
         coalesce(p_scheduled_at, now()), coalesce(p_payload, '{}'::jsonb))
      on conflict (dedupe_key) do nothing;
      get diagnostics v_n = row_count;
      v_created := v_created + v_n;

    elsif v_channel = 'email' then
      if p_email is not null and p_email like '%@%' then
        insert into public.notif_deliveries
          (event_key, channel, section_id, alliance_id, email, title, body,
           url, dedupe_key, scheduled_at, payload)
        values
          (p_event_key, 'email', p_section_id, p_alliance_id,
           lower(trim(p_email)), left(p_title, 200),
           left(coalesce(p_body, ''), 1000), p_url,
           p_dedupe_base || ':email:' || lower(trim(p_email)),
           coalesce(p_scheduled_at, now()), coalesce(p_payload, '{}'::jsonb))
        on conflict (dedupe_key) do nothing;
        get diagnostics v_n = row_count;
        v_created := v_created + v_n;
      end if;
    end if;
  end loop;

  if v_created > 0 then
    perform public.notif_dispatch_kick();
  end if;
  return v_created;
end $$;

-- Igual que notif_emit pero jamás propaga un error: es la que usan los
-- triggers para que notificar nunca aborte la operación principal.
create or replace function public.notif_emit_safe(
  p_event_key text, p_title text, p_body text, p_url text,
  p_dedupe_base text,
  p_auth_user_id uuid default null,
  p_player_id bigint default null,
  p_section_id uuid default null,
  p_alliance_id uuid default null,
  p_email text default null,
  p_channels text[] default null,
  p_actor_auth uuid default null,
  p_actor_player bigint default null,
  p_payload jsonb default '{}'::jsonb,
  p_scheduled_at timestamptz default now()
) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.notif_emit(p_event_key, p_title, p_body, p_url,
    p_dedupe_base, p_auth_user_id, p_player_id, p_section_id,
    p_alliance_id, p_email, p_channels, p_actor_auth, p_actor_player,
    p_payload, p_scheduled_at);
exception when others then
  raise warning 'notif_emit_safe % fallo: %', p_event_key, sqlerrm;
end $$;

-- Reclama entregas vencidas para el despachador (solo service_role).
-- Las 'processing' de hace más de 10 min se consideran abandonadas.
create or replace function public.notif_claim_deliveries(p_limit int default 50)
returns setof public.notif_deliveries
language plpgsql security definer set search_path = public as $$
begin
  return query
  update public.notif_deliveries d
  set status = 'processing',
      attempts = d.attempts + 1,
      claimed_at = now(),
      updated_at = now()
  where d.id in (
    select id from public.notif_deliveries
    where (status = 'pending' and scheduled_at <= now())
       or (status = 'processing'
           and claimed_at < now() - interval '10 minutes')
    order by scheduled_at, created_at
    limit greatest(1, least(coalesce(p_limit, 50), 200))
    for update skip locked
  )
  returning d.*;
end $$;

revoke execute on function
  public.notif_pref_lookup(text, text, text, text, text),
  public.notif_channel_enabled(public.notif_event_types, text, uuid, bigint, uuid, uuid),
  public.notif_dispatch_kick(boolean),
  public.notif_emit(text, text, text, text, text, uuid, bigint, uuid, uuid,
                    text, text[], uuid, bigint, jsonb, timestamptz),
  public.notif_emit_safe(text, text, text, text, text, uuid, bigint, uuid,
                         uuid, text, text[], uuid, bigint, jsonb, timestamptz),
  public.notif_claim_deliveries(int)
  from public, anon, authenticated;
grant execute on function public.notif_claim_deliveries(int) to service_role;

-- ----------------------------------------------------------------------------
-- 5. Ayudantes de destinatarios (internos)
-- ----------------------------------------------------------------------------

-- Managers de una sección del Panel. p_permissions null = todos;
-- si trae permisos, líder siempre + quien tenga alguno de ellos.
create or replace function public.notif_emit_section_managers(
  p_event_key text, p_title text, p_body text, p_url text,
  p_dedupe_base text, p_section_id uuid,
  p_permissions text[] default null,
  p_actor_auth uuid default null,
  p_channels text[] default null,
  p_payload jsonb default '{}'::jsonb
) returns void
language plpgsql security definer set search_path = public as $$
declare r record;
begin
  for r in
    select distinct m.user_id
    from public.census_managers m
    where m.section_id = p_section_id
      and (p_permissions is null
           or m.is_leader
           or exists (
             select 1 from public.census_manager_permissions p
             where p.section_id = m.section_id
               and p.user_id = m.user_id
               and p.granted
               and p.permission = any (p_permissions)))
  loop
    perform public.notif_emit_safe(p_event_key, p_title, p_body, p_url,
      p_dedupe_base, p_auth_user_id := r.user_id,
      p_section_id := p_section_id, p_channels := p_channels,
      p_actor_auth := p_actor_auth, p_payload := p_payload);
  end loop;
  -- Discord de la sección: una sola vez, aunque no haya managers con
  -- permiso (el dedupe evita duplicarlo si ya salió arriba).
  if p_channels is null or 'discord' = any (p_channels) then
    perform public.notif_emit_safe(p_event_key, p_title, p_body, p_url,
      p_dedupe_base, p_section_id := p_section_id,
      p_channels := array['discord'], p_payload := p_payload);
  end if;
exception when others then
  raise warning 'notif_emit_section_managers % fallo: %', p_event_key, sqlerrm;
end $$;

-- Admins globales activos por rol. Por defecto superadmin + event_admin
-- (el «admin» de Conducta global); pasar roles para incluir moderator.
create or replace function public.notif_emit_admins(
  p_event_key text, p_title text, p_body text, p_url text,
  p_dedupe_base text,
  p_roles text[] default array['superadmin','event_admin'],
  p_actor_auth uuid default null,
  p_channels text[] default null,
  p_payload jsonb default '{}'::jsonb,
  p_section_id uuid default null,
  p_alliance_id uuid default null
) returns void
language plpgsql security definer set search_path = public as $$
declare r record;
begin
  for r in
    select id from public.admin_users
    where status = 'active' and role = any (p_roles)
  loop
    perform public.notif_emit_safe(p_event_key, p_title, p_body, p_url,
      p_dedupe_base, p_auth_user_id := r.id,
      p_section_id := p_section_id, p_alliance_id := p_alliance_id,
      p_channels := p_channels, p_actor_auth := p_actor_auth,
      p_payload := p_payload);
  end loop;
  -- staff_dm / discord global: una sola vez aunque no haya admins.
  if p_channels is null
     or 'staff_dm' = any (p_channels)
     or 'discord' = any (p_channels) then
    perform public.notif_emit_safe(p_event_key, p_title, p_body, p_url,
      p_dedupe_base, p_section_id := p_section_id,
      p_alliance_id := p_alliance_id,
      p_channels := array['staff_dm','discord'], p_payload := p_payload);
  end if;
exception when others then
  raise warning 'notif_emit_admins % fallo: %', p_event_key, sqlerrm;
end $$;

-- Líderes de una alianza de AllianceHub: cuenta líder (auth), oficiales
-- con cuenta (auth) y membresías líder/colíder (jugador). El dedupe por
-- destinatario evita duplicados dentro de cada vía.
create or replace function public.notif_emit_alliance_leaders(
  p_event_key text, p_title text, p_body text, p_url text,
  p_dedupe_base text, p_alliance_id uuid,
  p_actor_auth uuid default null,
  p_actor_player bigint default null,
  p_channels text[] default null,
  p_payload jsonb default '{}'::jsonb
) returns void
language plpgsql security definer set search_path = public as $$
declare r record;
begin
  for r in
    select au.id as auth_user_id, null::bigint as player_id
    from public.admin_users au
    where au.status = 'active' and au.role = 'alliance_leader'
      and au.alliance_id = p_alliance_id
    union
    select o.auth_user_id, null::bigint
    from public.alliance_officers o
    where o.alliance_id = p_alliance_id and o.is_active
      and o.auth_user_id is not null
      and o.role in ('leader', 'co_leader')
    union
    select null::uuid, m.player_id
    from public.alliance_memberships m
    where m.alliance_id = p_alliance_id and m.status = 'approved'
      and m.role in ('leader', 'co_leader')
  loop
    perform public.notif_emit_safe(p_event_key, p_title, p_body, p_url,
      p_dedupe_base, p_auth_user_id := r.auth_user_id,
      p_player_id := r.player_id, p_alliance_id := p_alliance_id,
      p_channels := p_channels, p_actor_auth := p_actor_auth,
      p_actor_player := p_actor_player, p_payload := p_payload);
  end loop;
exception when others then
  raise warning 'notif_emit_alliance_leaders % fallo: %', p_event_key, sqlerrm;
end $$;

revoke execute on function
  public.notif_emit_section_managers(text, text, text, text, text, uuid,
                                     text[], uuid, text[], jsonb),
  public.notif_emit_admins(text, text, text, text, text, text[], uuid,
                           text[], jsonb, uuid, uuid),
  public.notif_emit_alliance_leaders(text, text, text, text, text, uuid,
                                     uuid, bigint, text[], jsonb)
  from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 6. RPC públicas (SECURITY DEFINER, grants mínimos)
-- ----------------------------------------------------------------------------

create or replace function public.notif_catalog()
returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'key', key, 'app', app, 'category', category,
    'name_es', name_es, 'description_es', description_es,
    'priority', priority, 'channels', to_jsonb(channels),
    'opt_in_channels', to_jsonb(opt_in_channels),
    'sensitive', sensitive, 'default_on', default_on, 'sort', sort
  ) order by sort, key), '[]'::jsonb)
  from public.notif_event_types where enabled
$$;

-- Valida clave de preferencia: '*', 'cat:<categoria existente>' o tipo.
create or replace function public.notif_validate_pref_key(p_event_key text)
returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if p_event_key = '*' then return; end if;
  if p_event_key like 'cat:%' then
    if exists (select 1 from public.notif_event_types
               where category = substr(p_event_key, 5)) then
      return;
    end if;
    raise exception 'Categoría de aviso no válida.';
  end if;
  if exists (select 1 from public.notif_event_types where key = p_event_key) then
    return;
  end if;
  raise exception 'Tipo de aviso no válido.';
end $$;

create or replace function public.notif_set_preference_core(
  p_subject_type text, p_subject_id text,
  p_event_key text, p_channel text, p_enabled boolean
) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if p_channel not in ('inbox','push','discord','staff_dm','email') then
    raise exception 'Canal no válido.';
  end if;
  perform public.notif_validate_pref_key(coalesce(p_event_key, '*'));
  insert into public.notif_preferences
    (subject_type, subject_id, event_key, channel, enabled, updated_at)
  values (p_subject_type, p_subject_id, coalesce(p_event_key, '*'),
          p_channel, coalesce(p_enabled, true), now())
  on conflict (subject_type, subject_id, event_key, channel)
  do update set enabled = excluded.enabled, updated_at = now();
  return jsonb_build_object('ok', true, 'event_key', coalesce(p_event_key, '*'),
                            'channel', p_channel,
                            'enabled', coalesce(p_enabled, true));
end $$;

create or replace function public.notif_preferences_json(
  p_subject_type text, p_subject_id text
) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'catalog', public.notif_catalog(),
    'preferences', coalesce((
      select jsonb_agg(jsonb_build_object(
        'event_key', event_key, 'channel', channel, 'enabled', enabled)
        order by event_key, channel)
      from public.notif_preferences
      where subject_type = p_subject_type and subject_id = p_subject_id
    ), '[]'::jsonb)
  )
$$;

-- Preferencias de mi cuenta (Panel y AllianceHub con sesión).
create or replace function public.notif_my_preferences()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Inicia sesión.'; end if;
  return public.notif_preferences_json('auth', auth.uid()::text);
end $$;

create or replace function public.notif_set_preference(
  p_event_key text, p_channel text, p_enabled boolean
) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Inicia sesión.'; end if;
  return public.notif_set_preference_core(
    'auth', auth.uid()::text, p_event_key, p_channel, p_enabled);
end $$;

-- Preferencias de jugador de AllianceHub (identidad ID+nombre, sin
-- contraseña: mismo nivel de confianza que el resto de RPC de jugador).
create or replace function public.notif_player_preferences(p_player_id bigint)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if p_player_id is null or not exists (
    select 1 from public.players where id = p_player_id
  ) then
    raise exception 'Jugador no encontrado.';
  end if;
  return public.notif_preferences_json('player', p_player_id::text);
end $$;

create or replace function public.notif_set_player_preference(
  p_player_id bigint, p_event_key text, p_channel text, p_enabled boolean
) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if p_player_id is null or not exists (
    select 1 from public.players where id = p_player_id
  ) then
    raise exception 'Jugador no encontrado.';
  end if;
  return public.notif_set_preference_core(
    'player', p_player_id::text, p_event_key, p_channel, p_enabled);
end $$;

-- Preferencias de la sección (las manda el líder/manager; p. ej. encender
-- el Discord de solicitudes nuevas). Leer: cualquier manager.
create or replace function public.notif_section_preferences(p_section_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.census_can_manage(p_section_id) then
    raise exception 'Sin acceso a esta alianza.';
  end if;
  return public.notif_preferences_json('section', p_section_id::text);
end $$;

create or replace function public.notif_set_section_preference(
  p_section_id uuid, p_event_key text, p_channel text, p_enabled boolean
) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not public.census_can_manage(p_section_id) then
    raise exception 'Sin acceso a esta alianza.';
  end if;
  return public.notif_set_preference_core(
    'section', p_section_id::text, p_event_key, p_channel, p_enabled);
end $$;

-- Preferencias de la alianza de AllianceHub (líder/oficial con cuenta).
create or replace function public.notif_alliance_preferences(p_alliance_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.is_alliance_manager(p_alliance_id) or public.is_admin()) then
    raise exception 'Sin acceso a esta alianza.';
  end if;
  return public.notif_preferences_json('alliance', p_alliance_id::text);
end $$;

create or replace function public.notif_set_alliance_preference(
  p_alliance_id uuid, p_event_key text, p_channel text, p_enabled boolean
) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not (public.is_alliance_manager(p_alliance_id) or public.is_admin()) then
    raise exception 'Sin acceso a esta alianza.';
  end if;
  return public.notif_set_preference_core(
    'alliance', p_alliance_id::text, p_event_key, p_channel, p_enabled);
end $$;

-- Bandeja in-app.
create or replace function public.notif_inbox_json(
  p_auth_user_id uuid, p_player_id bigint, p_limit int
) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'unread_count', (
      select count(*) from public.notif_inbox
      where read_at is null
        and ((p_auth_user_id is not null and auth_user_id = p_auth_user_id)
          or (p_player_id is not null and player_id = p_player_id))
    ),
    'items', coalesce((
      select jsonb_agg(item order by created_at desc)
      from (
        select jsonb_build_object(
          'id', i.id, 'event_key', i.event_key,
          'title', i.title, 'body', i.body, 'url', i.url,
          'section_id', i.section_id, 'alliance_id', i.alliance_id,
          'read_at', i.read_at, 'created_at', i.created_at,
          'priority', t.priority, 'app', t.app, 'category', t.category
        ) as item, i.created_at
        from public.notif_inbox i
        join public.notif_event_types t on t.key = i.event_key
        where (p_auth_user_id is not null and i.auth_user_id = p_auth_user_id)
           or (p_player_id is not null and i.player_id = p_player_id)
        order by i.created_at desc
        limit greatest(1, least(coalesce(p_limit, 30), 100))
      ) s
    ), '[]'::jsonb)
  )
$$;

create or replace function public.notif_inbox_list(p_limit int default 30)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Inicia sesión.'; end if;
  return public.notif_inbox_json(auth.uid(), null, p_limit);
end $$;

create or replace function public.notif_player_inbox_list(
  p_player_id bigint, p_limit int default 30
) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if p_player_id is null or not exists (
    select 1 from public.players where id = p_player_id
  ) then
    raise exception 'Jugador no encontrado.';
  end if;
  return public.notif_inbox_json(null, p_player_id, p_limit);
end $$;

create or replace function public.notif_unread_count()
returns int
language plpgsql stable security definer set search_path = public as $$
declare v int;
begin
  if auth.uid() is null then raise exception 'Inicia sesión.'; end if;
  select count(*) into v from public.notif_inbox
  where auth_user_id = auth.uid() and read_at is null;
  return v;
end $$;

create or replace function public.notif_player_unread_count(p_player_id bigint)
returns int
language sql stable security definer set search_path = public as $$
  select count(*)::int from public.notif_inbox
  where player_id = p_player_id and read_at is null
$$;

create or replace function public.notif_inbox_mark_read(p_ids uuid[])
returns int
language plpgsql security definer set search_path = public as $$
declare v int;
begin
  if auth.uid() is null then raise exception 'Inicia sesión.'; end if;
  update public.notif_inbox set read_at = now()
  where auth_user_id = auth.uid() and read_at is null
    and (p_ids is null or id = any (p_ids));
  get diagnostics v = row_count;
  return v;
end $$;

create or replace function public.notif_player_inbox_mark_read(
  p_player_id bigint, p_ids uuid[]
) returns int
language plpgsql security definer set search_path = public as $$
declare v int;
begin
  if p_player_id is null then raise exception 'Jugador no encontrado.'; end if;
  update public.notif_inbox set read_at = now()
  where player_id = p_player_id and read_at is null
    and (p_ids is null or id = any (p_ids));
  get diagnostics v = row_count;
  return v;
end $$;

-- Registrar/actualizar la suscripción push de este dispositivo.
-- Upsert por endpoint; liga la cuenta si hay sesión y resuelve la alianza
-- en el servidor (sección del Panel -> su alianza vinculada; jugador ->
-- su alianza actual), sin fiarse de lo que mande el cliente.
create or replace function public.notif_register_push(
  p_endpoint text, p_p256dh text, p_auth text,
  p_player_id bigint default null,
  p_section_id uuid default null,
  p_user_agent text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_alliance uuid;
  v_player bigint := p_player_id;
begin
  if p_endpoint is null or p_endpoint !~ '^https://'
     or length(p_endpoint) > 1000 then
    raise exception 'Suscripción no válida.';
  end if;
  if coalesce(length(p_p256dh), 0) < 10
     or coalesce(length(p_auth), 0) < 5 then
    raise exception 'Suscripción no válida.';
  end if;
  if v_player is not null and not exists (
    select 1 from public.players where id = v_player
  ) then
    v_player := null;
  end if;
  if p_section_id is not null then
    select alliancehub_alliance_id into v_alliance
    from public.census_sections where id = p_section_id;
  end if;
  if v_alliance is null and v_player is not null then
    select current_alliance_id into v_alliance
    from public.players where id = v_player;
  end if;
  insert into public.push_subscriptions
    (endpoint, p256dh, auth, player_id, alliance_id,
     auth_user_id, section_id, user_agent, last_seen_at)
  values
    (p_endpoint, p_p256dh, p_auth, v_player, v_alliance,
     auth.uid(), p_section_id, left(p_user_agent, 300), now())
  on conflict (endpoint) do update set
    p256dh = excluded.p256dh,
    auth = excluded.auth,
    player_id = coalesce(excluded.player_id, push_subscriptions.player_id),
    alliance_id = coalesce(excluded.alliance_id, push_subscriptions.alliance_id),
    auth_user_id = coalesce(excluded.auth_user_id, push_subscriptions.auth_user_id),
    section_id = coalesce(excluded.section_id, push_subscriptions.section_id),
    user_agent = coalesce(excluded.user_agent, push_subscriptions.user_agent),
    last_seen_at = now();
  return jsonb_build_object('ok', true);
end $$;

-- Discord de la sección del Panel: estado sin webhook, guardar, probar.
create or replace function public.notif_section_discord_status(p_section_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v public.notif_section_discord%rowtype;
begin
  if not public.census_can_manage(p_section_id) then
    raise exception 'Sin acceso a esta alianza.';
  end if;
  select * into v from public.notif_section_discord
  where section_id = p_section_id;
  return jsonb_build_object(
    'configured', found,
    'enabled', coalesce(v.enabled, false),
    'updated_at', v.updated_at);
end $$;

create or replace function public.notif_section_discord_set(
  p_section_id uuid, p_webhook_url text, p_enabled boolean default true
) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not public.census_is_leader(p_section_id) then
    raise exception 'Solo el líder puede conectar el Discord de la alianza.';
  end if;
  if coalesce(trim(p_webhook_url), '') = '' then
    delete from public.notif_section_discord where section_id = p_section_id;
    return jsonb_build_object('configured', false, 'enabled', false);
  end if;
  if trim(p_webhook_url) !~
     '^https://(discord\.com|discordapp\.com)/api/webhooks/[0-9]+/[A-Za-z0-9._-]+$' then
    raise exception 'Ese enlace no parece un webhook de Discord. En Discord: ajustes del canal, Integraciones, Webhooks, copiar URL.';
  end if;
  insert into public.notif_section_discord
    (section_id, webhook_url, enabled, updated_by, updated_at)
  values (p_section_id, trim(p_webhook_url),
          coalesce(p_enabled, true), auth.uid(), now())
  on conflict (section_id) do update set
    webhook_url = excluded.webhook_url,
    enabled = excluded.enabled,
    updated_by = excluded.updated_by,
    updated_at = now();
  return jsonb_build_object('configured', true,
                            'enabled', coalesce(p_enabled, true));
end $$;

create or replace function public.notif_section_discord_test(p_section_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_name text; v_created int;
begin
  if not public.census_is_leader(p_section_id) then
    raise exception 'Solo el líder puede probar el Discord de la alianza.';
  end if;
  if not exists (
    select 1 from public.notif_section_discord
    where section_id = p_section_id and enabled
  ) then
    raise exception 'Primero guarda el webhook y enciende el canal.';
  end if;
  select name into v_name from public.census_sections where id = p_section_id;
  -- Una prueba por minuto y sección (dedupe con el minuto).
  v_created := public.notif_emit(
    'sistema.prueba',
    'Prueba de avisos del Panel',
    'Si ves este mensaje, el canal de Discord de ' ||
      coalesce(v_name, 'tu alianza') || ' quedó bien conectado.',
    'https://panel.alliancehub.app/',
    'discord-test:section:' || p_section_id::text || ':' ||
      to_char(now(), 'YYYYMMDDHH24MI'),
    p_section_id := p_section_id,
    p_channels := array['discord']);
  return jsonb_build_object('ok', v_created > 0,
                            'rate_limited', v_created = 0);
end $$;

-- Discord de la alianza de AllianceHub (vinculado con el bot; aquí solo
-- estado y prueba, sin tocar el webhook que creó el bot).
create or replace function public.notif_alliance_discord_status(p_alliance_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_linked boolean; v_notices boolean;
begin
  if not (public.is_alliance_manager(p_alliance_id) or public.is_admin()) then
    raise exception 'Sin acceso a esta alianza.';
  end if;
  select true, alliance_notices into v_linked, v_notices
  from public.alliance_discord where alliance_id = p_alliance_id;
  return jsonb_build_object('configured', coalesce(v_linked, false),
                            'enabled', coalesce(v_notices, false));
end $$;

create or replace function public.notif_alliance_discord_test(p_alliance_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_name text; v_created int;
begin
  if not (public.is_alliance_manager(p_alliance_id) or public.is_admin()) then
    raise exception 'Sin acceso a esta alianza.';
  end if;
  select name into v_name from public.alliances where id = p_alliance_id;
  v_created := public.notif_emit(
    'sistema.prueba',
    'Prueba de avisos de AllianceHub',
    'Si ves este mensaje, el canal de Discord de ' ||
      coalesce(v_name, 'tu alianza') || ' quedó bien conectado.',
    'https://alliancehub.app/mi-espacio',
    'discord-test:alliance:' || p_alliance_id::text || ':' ||
      to_char(now(), 'YYYYMMDDHH24MI'),
    p_alliance_id := p_alliance_id,
    p_channels := array['discord']);
  return jsonb_build_object('ok', v_created > 0,
                            'rate_limited', v_created = 0);
end $$;

-- Últimos envíos y fallos, solo admin. El correo va enmascarado.
create or replace function public.notif_admin_deliveries(p_limit int default 50)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Solo admin.'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', id, 'event_key', event_key, 'channel', channel,
      'status', status, 'attempts', attempts, 'last_error', last_error,
      'title', title, 'section_id', section_id, 'alliance_id', alliance_id,
      'auth_user_id', auth_user_id, 'player_id', player_id,
      'email', case when email is null then null
                    else left(email, 1) || '***@' ||
                         split_part(email, '@', 2) end,
      'scheduled_at', scheduled_at, 'sent_at', sent_at,
      'created_at', created_at
    ) order by created_at desc)
    from (
      select * from public.notif_deliveries
      order by created_at desc
      limit greatest(1, least(coalesce(p_limit, 50), 200))
    ) d
  ), '[]'::jsonb);
end $$;

-- Grants: lo interno queda revocado; lo público, al rol que toca.
revoke execute on function
  public.notif_validate_pref_key(text),
  public.notif_set_preference_core(text, text, text, text, boolean),
  public.notif_preferences_json(text, text),
  public.notif_inbox_json(uuid, bigint, int)
  from public, anon, authenticated;

grant execute on function public.notif_catalog() to anon, authenticated;
grant execute on function
  public.notif_my_preferences(),
  public.notif_set_preference(text, text, boolean),
  public.notif_section_preferences(uuid),
  public.notif_set_section_preference(uuid, text, text, boolean),
  public.notif_alliance_preferences(uuid),
  public.notif_set_alliance_preference(uuid, text, text, boolean),
  public.notif_inbox_list(int),
  public.notif_unread_count(),
  public.notif_inbox_mark_read(uuid[]),
  public.notif_section_discord_status(uuid),
  public.notif_section_discord_set(uuid, text, boolean),
  public.notif_section_discord_test(uuid),
  public.notif_alliance_discord_status(uuid),
  public.notif_alliance_discord_test(uuid),
  public.notif_admin_deliveries(int)
  to authenticated;
grant execute on function
  public.notif_player_preferences(bigint),
  public.notif_set_player_preference(bigint, text, text, boolean),
  public.notif_player_inbox_list(bigint, int),
  public.notif_player_unread_count(bigint),
  public.notif_player_inbox_mark_read(bigint, uuid[]),
  public.notif_register_push(text, text, text, bigint, uuid, text)
  to anon, authenticated;

-- ----------------------------------------------------------------------------
-- 7. Emisores del Panel (triggers; nunca abortan la operación principal)
--    URLs del Panel: raíz con ?area= para que la app abra donde toca.
-- ----------------------------------------------------------------------------

-- Solicitud nueva (hueco cerrado: antes nadie se enteraba) y resuelta.
-- El aviso no lleva teléfono ni últimos 4; el nombre del solicitante sí
-- (es quien pide entrar y solo lo ven quienes pueden ver solicitudes;
-- en Discord solo sale si la sección lo enciende a propósito).
create or replace function public.trg_notif_form_submission()
returns trigger
language plpgsql security definer set search_path = public as $$
declare v_section text;
begin
  select name into v_section from public.census_sections where id = NEW.section_id;
  if TG_OP = 'INSERT' and NEW.status = 'pending' then
    perform public.notif_emit_section_managers(
      'panel.solicitud_nueva',
      'Solicitud nueva para ' || coalesce(v_section, 'tu alianza'),
      coalesce(NEW.username, 'Alguien') ||
        ' llenó el formulario para entrar. Revísala en el Panel.',
      'https://panel.alliancehub.app/?area=reclutamiento',
      'panel-solicitud:' || NEW.id::text,
      NEW.section_id,
      array['form.view','form.accept']);
  elsif TG_OP = 'UPDATE'
        and OLD.status = 'pending' and NEW.status in ('accepted','discarded') then
    perform public.notif_emit_section_managers(
      'panel.solicitud_resuelta',
      case when NEW.status = 'accepted'
           then 'Solicitud aceptada en ' || coalesce(v_section, 'tu alianza')
           else 'Solicitud descartada en ' || coalesce(v_section, 'tu alianza') end,
      'La solicitud de ' || coalesce(NEW.username, 'un jugador') ||
        case when NEW.status = 'accepted' then ' fue aceptada.'
             else ' fue descartada.' end,
      'https://panel.alliancehub.app/?area=reclutamiento',
      'panel-solicitud-resuelta:' || NEW.id::text || ':' || NEW.status,
      NEW.section_id,
      array['form.view','form.accept'],
      p_actor_auth := coalesce(NEW.reviewed_by, auth.uid()),
      p_channels := array['inbox','push']);
  end if;
  return NEW;
exception when others then
  raise warning 'trg_notif_form_submission fallo: %', sqlerrm;
  return NEW;
end $$;

drop trigger if exists trg_notif_form_submission on public.census_form_submissions;
create trigger trg_notif_form_submission
  after insert or update of status on public.census_form_submissions
  for each row execute function public.trg_notif_form_submission();

-- Alianza sin confirmar (a admins, P0) y confirmada (a sus managers).
create or replace function public.trg_notif_section()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if TG_OP = 'INSERT' and not NEW.verified then
    perform public.notif_emit_admins(
      'panel.alianza_sin_confirmar',
      'Alianza sin confirmar: ' || NEW.name,
      'Se creó «' || NEW.name ||
        '» en el Panel y espera confirmación de un admin.',
      'https://panel.alliancehub.app/?area=alianza',
      'panel-alianza-sin-confirmar:' || NEW.id::text,
      p_actor_auth := NEW.created_by,
      p_section_id := NEW.id);
  elsif TG_OP = 'UPDATE' and not OLD.verified and NEW.verified then
    perform public.notif_emit_section_managers(
      'panel.alianza_confirmada',
      'Tu alianza fue confirmada',
      '«' || NEW.name ||
        '» ya está confirmada en el Panel. Se activan reclutamiento y retos.',
      'https://panel.alliancehub.app/',
      'panel-alianza-confirmada:' || NEW.id::text,
      NEW.id, null,
      p_actor_auth := auth.uid(),
      p_channels := array['inbox','push']);
  end if;
  return NEW;
exception when others then
  raise warning 'trg_notif_section fallo: %', sqlerrm;
  return NEW;
end $$;

drop trigger if exists trg_notif_section on public.census_sections;
create trigger trg_notif_section
  after insert or update of verified on public.census_sections
  for each row execute function public.trg_notif_section();

-- Retos: recibido, respuesta, primer resultado, confirmado y disputa.
create or replace function public.trg_notif_duel()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_challenger text;
  v_opponent text;
  v_title text;
  v_body text;
  v_reporter uuid;
begin
  select name into v_challenger from public.census_sections
  where id = NEW.challenger_section;
  select name into v_opponent from public.census_sections
  where id = NEW.opponent_section;

  if TG_OP = 'INSERT' and NEW.status = 'pending'
     and NEW.opponent_section is not null then
    perform public.notif_emit_section_managers(
      'panel.reto_recibido',
      'Reto recibido: ' || coalesce(v_challenger, 'una alianza') ||
        ' vs ' || coalesce(v_opponent, 'tu alianza'),
      'Formato ' || NEW.format ||
        coalesce(' · fecha propuesta ' || to_char(NEW.proposed_date, 'DD/MM/YYYY'), '') ||
        '. Responde en el Panel.',
      'https://panel.alliancehub.app/?area=partidas',
      'panel-reto:' || NEW.id::text,
      NEW.opponent_section,
      array['duels.respond'],
      p_actor_auth := NEW.created_by);

  elsif TG_OP = 'UPDATE' then
    if OLD.status = 'pending' and NEW.status in ('accepted','rejected','cancelled')
       and NEW.challenger_section is not null then
      perform public.notif_emit_section_managers(
        'panel.reto_respuesta',
        case NEW.status
          when 'accepted' then 'Reto aceptado'
          when 'rejected' then 'Reto rechazado'
          else 'Reto cancelado' end ||
          ': ' || coalesce(v_challenger, '') || ' vs ' || coalesce(v_opponent, ''),
        case NEW.status
          when 'accepted' then coalesce(v_opponent, 'La otra alianza') ||
            ' aceptó el duelo ' || NEW.format || '. A preparar la alineación.'
          when 'rejected' then coalesce(v_opponent, 'La otra alianza') ||
            ' rechazó el duelo ' || NEW.format || '.'
          else 'El reto ' || NEW.format || ' quedó cancelado.' end,
        'https://panel.alliancehub.app/?area=partidas',
        'panel-reto-respuesta:' || NEW.id::text || ':' || NEW.status,
        NEW.challenger_section,
        array['duels.challenge','duels.respond'],
        p_actor_auth := coalesce(NEW.responded_by, auth.uid()),
        p_channels := array['inbox','push']);
    end if;

    -- Primer resultado registrado: la otra alianza tiene que confirmarlo.
    if OLD.status = 'accepted' and NEW.status = 'played'
       and not NEW.result_confirmed and not NEW.result_disputed then
      v_title := 'Resultado por confirmar: ' ||
        coalesce(v_challenger, '') || ' vs ' || coalesce(v_opponent, '');
      v_body := 'La otra alianza registró el resultado del duelo. ' ||
        'Registra el tuyo en el Panel para confirmarlo.';
      select section_id into v_reporter from public.census_duel_results
      where duel_id = NEW.id order by created_at desc limit 1;
      if NEW.challenger_section is not null
         and NEW.challenger_section is distinct from v_reporter then
        perform public.notif_emit_section_managers(
          'panel.resultado_duelo', v_title, v_body,
          'https://panel.alliancehub.app/?area=partidas',
          'panel-resultado-primero:' || NEW.id::text || ':' ||
            NEW.challenger_section::text,
          NEW.challenger_section, array['matches.record_result'],
          p_actor_auth := auth.uid(),
          p_channels := array['inbox','push']);
      end if;
      if NEW.opponent_section is not null
         and NEW.opponent_section is distinct from v_reporter then
        perform public.notif_emit_section_managers(
          'panel.resultado_duelo', v_title, v_body,
          'https://panel.alliancehub.app/?area=partidas',
          'panel-resultado-primero:' || NEW.id::text || ':' ||
            NEW.opponent_section::text,
          NEW.opponent_section, array['matches.record_result'],
          p_actor_auth := auth.uid(),
          p_channels := array['inbox','push']);
      end if;
    end if;

    if not OLD.result_confirmed and NEW.result_confirmed then
      v_title := 'Resultado confirmado: ' ||
        coalesce(v_challenger, '') || ' vs ' || coalesce(v_opponent, '');
      v_body := 'El duelo terminó ' ||
        coalesce(NEW.score_challenger::text, '?') || ' - ' ||
        coalesce(NEW.score_opponent::text, '?') || '.';
      if NEW.challenger_section is not null then
        perform public.notif_emit_section_managers(
          'panel.resultado_duelo', v_title, v_body,
          'https://panel.alliancehub.app/?area=partidas',
          'panel-resultado-confirmado:' || NEW.id::text || ':' ||
            NEW.challenger_section::text,
          NEW.challenger_section,
          array['matches.record_result','duels.respond','duels.challenge'],
          p_actor_auth := auth.uid(),
          p_channels := array['inbox','push']);
      end if;
      if NEW.opponent_section is not null then
        perform public.notif_emit_section_managers(
          'panel.resultado_duelo', v_title, v_body,
          'https://panel.alliancehub.app/?area=partidas',
          'panel-resultado-confirmado:' || NEW.id::text || ':' ||
            NEW.opponent_section::text,
          NEW.opponent_section,
          array['matches.record_result','duels.respond','duels.challenge'],
          p_actor_auth := auth.uid(),
          p_channels := array['inbox','push']);
      end if;
    end if;

    if not OLD.result_disputed and NEW.result_disputed then
      v_title := 'Resultado en disputa: ' ||
        coalesce(v_challenger, '') || ' vs ' || coalesce(v_opponent, '');
      v_body := 'Las dos alianzas registraron resultados distintos. ' ||
        'Un admin tiene que resolverlo.';
      perform public.notif_emit_admins(
        'panel.resultado_disputa', v_title, v_body,
        'https://panel.alliancehub.app/?area=partidas',
        'panel-resultado-disputa:' || NEW.id::text || ':' ||
          extract(epoch from now())::bigint::text,
        p_actor_auth := auth.uid());
      if NEW.challenger_section is not null then
        perform public.notif_emit_section_managers(
          'panel.resultado_disputa', v_title, v_body,
          'https://panel.alliancehub.app/?area=partidas',
          'panel-resultado-disputa:' || NEW.id::text || ':' ||
            NEW.challenger_section::text || ':' ||
            extract(epoch from now())::bigint::text,
          NEW.challenger_section, array['matches.record_result'],
          p_actor_auth := auth.uid(),
          p_channels := array['inbox','push']);
      end if;
      if NEW.opponent_section is not null then
        perform public.notif_emit_section_managers(
          'panel.resultado_disputa', v_title, v_body,
          'https://panel.alliancehub.app/?area=partidas',
          'panel-resultado-disputa:' || NEW.id::text || ':' ||
            NEW.opponent_section::text || ':' ||
            extract(epoch from now())::bigint::text,
          NEW.opponent_section, array['matches.record_result'],
          p_actor_auth := auth.uid(),
          p_channels := array['inbox','push']);
      end if;
    end if;
  end if;
  return NEW;
exception when others then
  raise warning 'trg_notif_duel fallo: %', sqlerrm;
  return NEW;
end $$;

drop trigger if exists trg_notif_duel on public.census_duels;
create trigger trg_notif_duel
  after insert or update of status, result_confirmed, result_disputed
  on public.census_duels
  for each row execute function public.trg_notif_duel();

-- Partida/evento creado en el registro de la alianza.
-- Nunca se incluye link_or_id (puede ser ID o enlace interno de partida).
create or replace function public.trg_notif_census_match()
returns trigger
language plpgsql security definer set search_path = public as $$
declare v_section text;
begin
  select name into v_section from public.census_sections where id = NEW.section_id;
  perform public.notif_emit_section_managers(
    'panel.partida_creada',
    'Nueva partida en ' || coalesce(v_section, 'tu alianza') || ': ' || NEW.name,
    coalesce('Fecha: ' || to_char(NEW.match_date, 'DD/MM/YYYY') || '. ', '') ||
      'Detalles en el Panel.',
    'https://panel.alliancehub.app/?area=partidas',
    'panel-partida:' || NEW.id::text,
    NEW.section_id,
    array['matches.manage'],
    p_actor_auth := NEW.created_by);
  return NEW;
exception when others then
  raise warning 'trg_notif_census_match fallo: %', sqlerrm;
  return NEW;
end $$;

drop trigger if exists trg_notif_census_match on public.census_matches;
create trigger trg_notif_census_match
  after insert on public.census_matches
  for each row execute function public.trg_notif_census_match();

-- Strike interno: aviso genérico a quien puede ver strikes. Sin nombre,
-- sin motivo, sin evidencia, sin Discord.
create or replace function public.trg_notif_census_strike()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if NEW.section_id is null then return NEW; end if;
  if TG_OP = 'INSERT' and NEW.voided_at is null then
    perform public.notif_emit_section_managers(
      'panel.strike',
      'Strike registrado en tu alianza',
      'Se registró un strike interno. Los detalles se ven solo en el Panel.',
      'https://panel.alliancehub.app/?area=conducta',
      'panel-strike:' || NEW.id::text,
      NEW.section_id, array['strikes.view'],
      p_actor_auth := NEW.created_by,
      p_channels := array['inbox','push']);
  elsif TG_OP = 'UPDATE' and OLD.voided_at is null
        and NEW.voided_at is not null then
    perform public.notif_emit_section_managers(
      'panel.strike',
      'Strike anulado en tu alianza',
      'Un strike interno quedó anulado. Los detalles se ven solo en el Panel.',
      'https://panel.alliancehub.app/?area=conducta',
      'panel-strike-anulado:' || NEW.id::text,
      NEW.section_id, array['strikes.view'],
      p_actor_auth := NEW.voided_by,
      p_channels := array['inbox','push']);
  end if;
  return NEW;
exception when others then
  raise warning 'trg_notif_census_strike fallo: %', sqlerrm;
  return NEW;
end $$;

drop trigger if exists trg_notif_census_strike on public.census_strikes;
create trigger trg_notif_census_strike
  after insert or update of voided_at on public.census_strikes
  for each row execute function public.trg_notif_census_strike();

-- Conducta: caso nuevo y cambio de estado (hueco cerrado).
-- Global -> solo superadmin/event_admin. Interno -> managers con
-- conduct.view o strikes.view de esa sección (líder siempre).
-- Texto genérico: sin nombre del jugador, sin motivo, sin evidencia.
create or replace function public.trg_notif_conduct_case()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_event text;
  v_title text;
  v_body text;
  v_dedupe text;
begin
  if TG_OP = 'INSERT' then
    v_event := 'panel.conducta_caso';
    v_title := case when NEW.scope = 'global'
      then 'Caso de Conducta global nuevo'
      else 'Caso de Conducta nuevo en tu alianza' end;
    v_body := 'Se abrió un caso de Conducta. Los detalles se ven solo dentro del Panel.';
    v_dedupe := 'panel-conducta-caso:' || NEW.id::text;
  elsif OLD.status is distinct from NEW.status then
    v_event := 'panel.conducta_resuelto';
    v_title := case when NEW.scope = 'global'
      then 'Caso de Conducta global actualizado'
      else 'Caso de Conducta actualizado en tu alianza' end;
    v_body := 'Un caso de Conducta cambió de estado. Los detalles se ven solo dentro del Panel.';
    v_dedupe := 'panel-conducta-estado:' || NEW.id::text || ':' ||
      OLD.status || '-' || NEW.status || ':' ||
      extract(epoch from coalesce(NEW.updated_at, now()))::bigint::text;
  else
    return NEW;
  end if;

  if NEW.scope = 'global' then
    perform public.notif_emit_admins(
      v_event, v_title, v_body,
      'https://panel.alliancehub.app/?area=conducta',
      v_dedupe,
      p_roles := array['superadmin','event_admin'],
      p_actor_auth := case when TG_OP = 'INSERT' then NEW.created_by
                           else auth.uid() end,
      p_channels := array['inbox','push']);
  elsif NEW.section_id is not null then
    perform public.notif_emit_section_managers(
      v_event, v_title, v_body,
      'https://panel.alliancehub.app/?area=conducta',
      v_dedupe, NEW.section_id,
      array['conduct.view','strikes.view'],
      p_actor_auth := case when TG_OP = 'INSERT' then NEW.created_by
                           else auth.uid() end,
      p_channels := array['inbox','push']);
  end if;
  return NEW;
exception when others then
  raise warning 'trg_notif_conduct_case fallo: %', sqlerrm;
  return NEW;
end $$;

drop trigger if exists trg_notif_conduct_case on public.conduct_cases;
create trigger trg_notif_conduct_case
  after insert or update of status on public.conduct_cases
  for each row execute function public.trg_notif_conduct_case();

-- Reglamento publicado (versión nueva).
create or replace function public.trg_notif_rulebook()
returns trigger
language plpgsql security definer set search_path = public as $$
declare v_section text;
begin
  if NEW.status <> 'published' then return NEW; end if;
  if OLD.status = 'published' and OLD.version = NEW.version then
    return NEW;
  end if;
  if NEW.scope = 'global' then
    perform public.notif_emit_admins(
      'panel.reglamento_publicado',
      'Reglamento general publicado (versión ' || NEW.version || ')',
      'Se publicó una versión nueva del reglamento general.',
      'https://panel.alliancehub.app/?area=conducta',
      'panel-reglamento:' || NEW.id::text || ':v' || NEW.version::text,
      p_actor_auth := auth.uid(),
      p_channels := array['inbox','push']);
  elsif NEW.section_id is not null then
    select name into v_section from public.census_sections
    where id = NEW.section_id;
    perform public.notif_emit_section_managers(
      'panel.reglamento_publicado',
      'Reglamento publicado en ' || coalesce(v_section, 'tu alianza') ||
        ' (versión ' || NEW.version || ')',
      'Se publicó una versión nueva del reglamento de tu alianza.',
      'https://panel.alliancehub.app/?area=conducta',
      'panel-reglamento:' || NEW.id::text || ':v' || NEW.version::text,
      NEW.section_id, null,
      p_actor_auth := auth.uid());
  end if;
  return NEW;
exception when others then
  raise warning 'trg_notif_rulebook fallo: %', sqlerrm;
  return NEW;
end $$;

drop trigger if exists trg_notif_rulebook on public.conduct_rulebooks;
create trigger trg_notif_rulebook
  after update of status, version on public.conduct_rulebooks
  for each row execute function public.trg_notif_rulebook();

-- Invitación de colíder por correo (email vía Auth en el despachador) y
-- reclamada. Reinvitar (claimed_at vuelve a null) reenvía el correo.
create or replace function public.trg_notif_census_invite()
returns trigger
language plpgsql security definer set search_path = public as $$
declare v_section text;
begin
  select name into v_section from public.census_sections where id = NEW.section_id;
  if TG_OP = 'INSERT'
     or (TG_OP = 'UPDATE' and OLD.claimed_at is not null
         and NEW.claimed_at is null) then
    perform public.notif_emit_safe(
      'panel.invitacion_colider',
      'Te invitaron a administrar ' || coalesce(v_section, 'una alianza'),
      'Te invitaron a ayudar a administrar «' ||
        coalesce(v_section, 'una alianza') ||
        '» en el Panel de Alianzas. Abre el enlace del correo para entrar.',
      'https://panel.alliancehub.app/',
      'panel-invitacion:' || NEW.id::text || ':' ||
        floor(extract(epoch from now()) / 60)::bigint::text,
      p_section_id := NEW.section_id,
      p_email := NEW.email,
      p_channels := array['email'],
      p_payload := jsonb_build_object('section_name', v_section));
  elsif TG_OP = 'UPDATE' and OLD.claimed_at is null
        and NEW.claimed_at is not null then
    perform public.notif_emit_section_managers(
      'panel.invitacion_reclamada',
      'Invitación aceptada en ' || coalesce(v_section, 'tu alianza'),
      'La persona invitada ya entró al Panel y administra tu alianza contigo.',
      'https://panel.alliancehub.app/?area=alianza',
      'panel-invitacion-reclamada:' || NEW.id::text,
      NEW.section_id, array['managers.invite'],
      p_actor_auth := auth.uid(),
      p_channels := array['inbox','push']);
  end if;
  return NEW;
exception when others then
  raise warning 'trg_notif_census_invite fallo: %', sqlerrm;
  return NEW;
end $$;

drop trigger if exists trg_notif_census_invite on public.census_invites;
create trigger trg_notif_census_invite
  after insert or update of claimed_at on public.census_invites
  for each row execute function public.trg_notif_census_invite();

-- Cambio de permiso puntual. Solo cuando updated_by viene puesto: los
-- paquetes por defecto al invitar/reclamar insertan en bloque con
-- updated_by null y no deben generar diez avisos.
create or replace function public.trg_notif_manager_permission()
returns trigger
language plpgsql security definer set search_path = public as $$
declare v_section text;
begin
  if NEW.updated_by is null then return NEW; end if;
  if TG_OP = 'UPDATE' and OLD.granted = NEW.granted then return NEW; end if;
  select name into v_section from public.census_sections
  where id = NEW.section_id;
  perform public.notif_emit_safe(
    'panel.permiso_cambio',
    'Tus permisos cambiaron en ' || coalesce(v_section, 'tu alianza'),
    case when NEW.granted
      then 'Te dieron un permiso nuevo en el Panel. Revisa tu acceso.'
      else 'Te quitaron un permiso en el Panel. Revisa tu acceso.' end,
    'https://panel.alliancehub.app/',
    'panel-permiso:' || NEW.section_id::text || ':' || NEW.user_id::text ||
      ':' || NEW.permission || ':' || NEW.granted::text || ':' ||
      extract(epoch from NEW.updated_at)::bigint::text,
    p_auth_user_id := NEW.user_id,
    p_section_id := NEW.section_id,
    p_actor_auth := NEW.updated_by);
  return NEW;
exception when others then
  raise warning 'trg_notif_manager_permission fallo: %', sqlerrm;
  return NEW;
end $$;

drop trigger if exists trg_notif_manager_permission
  on public.census_manager_permissions;
create trigger trg_notif_manager_permission
  after insert or update of granted on public.census_manager_permissions
  for each row execute function public.trg_notif_manager_permission();

-- Alta/baja/cambio de líder de una sección.
create or replace function public.trg_notif_census_manager()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_section text;
  v_row public.census_managers%rowtype;
begin
  v_row := case when TG_OP = 'DELETE' then OLD else NEW end;
  select name into v_section from public.census_sections
  where id = v_row.section_id;
  if TG_OP = 'INSERT' then
    perform public.notif_emit_safe(
      'panel.admin_cambio',
      'Ahora administras ' || coalesce(v_section, 'una alianza'),
      case when NEW.is_leader
        then 'Quedaste como líder de «' || coalesce(v_section, 'tu alianza') ||
             '» en el Panel.'
        else 'Ya puedes ayudar a administrar «' ||
             coalesce(v_section, 'tu alianza') || '» en el Panel.' end,
      'https://panel.alliancehub.app/',
      'panel-manager-alta:' || NEW.section_id::text || ':' ||
        NEW.user_id::text || ':' ||
        extract(epoch from NEW.created_at)::bigint::text,
      p_auth_user_id := NEW.user_id,
      p_section_id := NEW.section_id,
      p_actor_auth := coalesce(NEW.invited_by, auth.uid()));
  elsif TG_OP = 'UPDATE' and OLD.is_leader is distinct from NEW.is_leader then
    perform public.notif_emit_safe(
      'panel.admin_cambio',
      'Tu rol cambió en ' || coalesce(v_section, 'tu alianza'),
      case when NEW.is_leader
        then 'Ahora eres líder de «' || coalesce(v_section, 'tu alianza') || '».'
        else 'Ya no eres líder de «' || coalesce(v_section, 'tu alianza') ||
             '», sigues como administrador.' end,
      'https://panel.alliancehub.app/',
      'panel-manager-rol:' || NEW.section_id::text || ':' ||
        NEW.user_id::text || ':' || NEW.is_leader::text || ':' ||
        extract(epoch from now())::bigint::text,
      p_auth_user_id := NEW.user_id,
      p_section_id := NEW.section_id,
      p_actor_auth := auth.uid());
  elsif TG_OP = 'DELETE' and v_section is not null then
    -- Si la sección se borró en cascada no hay nombre: no avisar.
    perform public.notif_emit_safe(
      'panel.admin_cambio',
      'Ya no administras ' || v_section,
      'Tu acceso de administrador en «' || v_section || '» fue retirado.',
      'https://panel.alliancehub.app/',
      'panel-manager-baja:' || OLD.section_id::text || ':' ||
        OLD.user_id::text || ':' ||
        extract(epoch from now())::bigint::text,
      p_auth_user_id := OLD.user_id,
      p_section_id := OLD.section_id,
      p_actor_auth := auth.uid());
  end if;
  return v_row;
exception when others then
  raise warning 'trg_notif_census_manager fallo: %', sqlerrm;
  return case when TG_OP = 'DELETE' then OLD else NEW end;
end $$;

drop trigger if exists trg_notif_census_manager on public.census_managers;
create trigger trg_notif_census_manager
  after insert or update of is_leader or delete on public.census_managers
  for each row execute function public.trg_notif_census_manager();

-- Rol global (admin_users): alta o cambio de rol/estado.
create or replace function public.trg_notif_admin_user()
returns trigger
language plpgsql security definer set search_path = public as $$
declare v_role text;
begin
  if TG_OP = 'UPDATE'
     and OLD.role is not distinct from NEW.role
     and OLD.status is not distinct from NEW.status
     and OLD.alliance_id is not distinct from NEW.alliance_id then
    return NEW;
  end if;
  v_role := case NEW.role
    when 'superadmin' then 'superadmin'
    when 'event_admin' then 'admin global'
    when 'moderator' then 'moderador'
    when 'alliance_leader' then 'líder de alianza'
    else NEW.role end;
  perform public.notif_emit_safe(
    'panel.admin_cambio',
    'Tu acceso cambió en AllianceHub',
    case when NEW.status = 'active'
      then 'Tu rol ahora es: ' || v_role || '.'
      else 'Tu acceso como ' || v_role || ' quedó suspendido.' end,
    'https://alliancehub.app/cuenta',
    'panel-admin-cambio:' || NEW.id::text || ':' || NEW.role || ':' ||
      NEW.status || ':' || extract(epoch from now())::bigint::text,
    p_auth_user_id := NEW.id,
    p_alliance_id := NEW.alliance_id,
    p_actor_auth := auth.uid());
  return NEW;
exception when others then
  raise warning 'trg_notif_admin_user fallo: %', sqlerrm;
  return NEW;
end $$;

drop trigger if exists trg_notif_admin_user on public.admin_users;
create trigger trg_notif_admin_user
  after insert or update of role, status, alliance_id on public.admin_users
  for each row execute function public.trg_notif_admin_user();

-- Mercado: contacto nuevo o cambio de estado, a los demás managers
-- que pueden ver reclutamiento.
create or replace function public.trg_notif_market_contact()
returns trigger
language plpgsql security definer set search_path = public as $$
declare v_username text; v_section text;
begin
  select username into v_username from public.census_market_listings
  where id = NEW.listing_id;
  select name into v_section from public.census_sections
  where id = NEW.section_id;
  if TG_OP = 'INSERT' then
    perform public.notif_emit_section_managers(
      'panel.mercado_contacto',
      'Contacto de mercado en ' || coalesce(v_section, 'tu alianza'),
      'Tu alianza contactó a ' || coalesce(v_username, 'un jugador') ||
        ' en el mercado de jugadores.',
      'https://panel.alliancehub.app/?area=reclutamiento',
      'panel-mercado-contacto:' || NEW.id::text,
      NEW.section_id, array['form.view','form.accept'],
      p_actor_auth := NEW.created_by,
      p_channels := array['inbox','push']);
  elsif OLD.status is distinct from NEW.status then
    perform public.notif_emit_section_managers(
      'panel.mercado_contacto',
      'Contacto de mercado actualizado en ' ||
        coalesce(v_section, 'tu alianza'),
      'El contacto con ' || coalesce(v_username, 'un jugador') ||
        ' cambió de estado en el mercado.',
      'https://panel.alliancehub.app/?area=reclutamiento',
      'panel-mercado-estado:' || NEW.id::text || ':' || NEW.status,
      NEW.section_id, array['form.view','form.accept'],
      p_actor_auth := coalesce(NEW.reviewed_by, auth.uid()),
      p_channels := array['inbox','push']);
  end if;
  return NEW;
exception when others then
  raise warning 'trg_notif_market_contact fallo: %', sqlerrm;
  return NEW;
end $$;

drop trigger if exists trg_notif_market_contact on public.census_market_contacts;
create trigger trg_notif_market_contact
  after insert or update of status on public.census_market_contacts
  for each row execute function public.trg_notif_market_contact();

-- ----------------------------------------------------------------------------
-- 8. Emisores de AllianceHub
-- ----------------------------------------------------------------------------

-- Invitación a una alianza (arregla H3: antes el push se perdía porque
-- el dedupe de texto reventaba contra subject_id uuid) y su respuesta.
create or replace function public.trg_notif_alliance_invitation()
returns trigger
language plpgsql security definer set search_path = public as $$
declare v_alliance text; v_player text;
begin
  select name into v_alliance from public.alliances where id = NEW.alliance_id;
  if TG_OP = 'INSERT' and NEW.status = 'pending' then
    perform public.notif_emit_safe(
      'ah.invitacion_alianza',
      'Invitación de ' || coalesce(v_alliance, 'una alianza'),
      coalesce(v_alliance, 'Una alianza') ||
        ' te invitó a unirte en AllianceHub.',
      'https://alliancehub.app/mi-espacio',
      'ah-invitacion:' || NEW.id::text,
      p_player_id := NEW.player_id,
      p_alliance_id := NEW.alliance_id,
      p_actor_auth := NEW.invited_by);
  elsif TG_OP = 'UPDATE' and OLD.status = 'pending'
        and NEW.status in ('accepted','declined')
        and NEW.alliance_id is not null then
    select current_username into v_player from public.players
    where id = NEW.player_id;
    perform public.notif_emit_alliance_leaders(
      'ah.invitacion_respuesta',
      case when NEW.status = 'accepted'
           then 'Invitación aceptada' else 'Invitación rechazada' end,
      coalesce(v_player, 'Un jugador') ||
        case when NEW.status = 'accepted'
             then ' aceptó entrar a ' || coalesce(v_alliance, 'tu alianza') || '.'
             else ' rechazó entrar a ' || coalesce(v_alliance, 'tu alianza') || '.' end,
      'https://alliancehub.app/mi-espacio',
      'ah-invitacion-respuesta:' || NEW.id::text || ':' || NEW.status,
      NEW.alliance_id,
      p_actor_player := NEW.player_id,
      p_channels := array['inbox','push']);
  end if;
  return NEW;
exception when others then
  raise warning 'trg_notif_alliance_invitation fallo: %', sqlerrm;
  return NEW;
end $$;

drop trigger if exists trg_notif_alliance_invitation
  on public.alliance_invitations;
create trigger trg_notif_alliance_invitation
  after insert or update of status on public.alliance_invitations
  for each row execute function public.trg_notif_alliance_invitation();

-- Solicitud de ingreso, membresía resuelta y nombramiento por rol.
create or replace function public.trg_notif_membership()
returns trigger
language plpgsql security definer set search_path = public as $$
declare v_alliance text; v_player text;
begin
  select name into v_alliance from public.alliances where id = NEW.alliance_id;
  select current_username into v_player from public.players
  where id = NEW.player_id;

  if TG_OP = 'INSERT' and NEW.status = 'pending'
     and NEW.requested_by = 'player' then
    perform public.notif_emit_alliance_leaders(
      'ah.solicitud_ingreso',
      'Solicitud para entrar a ' || coalesce(v_alliance, 'tu alianza'),
      coalesce(v_player, 'Un jugador') ||
        ' pidió entrar a tu alianza en AllianceHub.',
      'https://alliancehub.app/mi-espacio',
      'ah-solicitud-ingreso:' || NEW.id::text,
      NEW.alliance_id,
      p_actor_player := NEW.player_id,
      p_channels := array['inbox','push']);
  elsif TG_OP = 'UPDATE' then
    if OLD.status = 'pending' and NEW.status in ('approved','rejected') then
      perform public.notif_emit_safe(
        'ah.membresia_resuelta',
        case when NEW.status = 'approved'
             then 'Ya eres parte de ' || coalesce(v_alliance, 'la alianza')
             else 'Solicitud no aceptada en ' ||
                  coalesce(v_alliance, 'la alianza') end,
        case when NEW.status = 'approved'
             then 'Tu solicitud para entrar a ' ||
                  coalesce(v_alliance, 'la alianza') || ' fue aceptada.'
             else 'Tu solicitud para entrar a ' ||
                  coalesce(v_alliance, 'la alianza') || ' no fue aceptada.' end,
        'https://alliancehub.app/mi-espacio',
        'ah-membresia:' || NEW.id::text || ':' || NEW.status,
        p_player_id := NEW.player_id,
        p_alliance_id := NEW.alliance_id,
        p_actor_auth := auth.uid());
    end if;
    if NEW.status = 'approved' and OLD.role is distinct from NEW.role
       and NEW.role in ('officer','co_leader','leader') then
      perform public.notif_emit_safe(
        'ah.oficial_nombrado',
        'Nuevo cargo en ' || coalesce(v_alliance, 'tu alianza'),
        'Tu cargo en ' || coalesce(v_alliance, 'tu alianza') || ' ahora es: ' ||
          case NEW.role when 'leader' then 'líder'
                        when 'co_leader' then 'colíder'
                        else 'oficial' end || '.',
        'https://alliancehub.app/mi-espacio',
        'ah-cargo:' || NEW.id::text || ':' || NEW.role || ':' ||
          extract(epoch from now())::bigint::text,
        p_player_id := NEW.player_id,
        p_alliance_id := NEW.alliance_id,
        p_actor_auth := auth.uid());
    end if;
  end if;
  return NEW;
exception when others then
  raise warning 'trg_notif_membership fallo: %', sqlerrm;
  return NEW;
end $$;

drop trigger if exists trg_notif_membership on public.alliance_memberships;
create trigger trg_notif_membership
  after insert or update of status, role on public.alliance_memberships
  for each row execute function public.trg_notif_membership();

-- Oficial nombrado/retirado (alliance_officers). Si tiene cuenta, el
-- aviso va a la cuenta; si no, al jugador.
create or replace function public.trg_notif_officer()
returns trigger
language plpgsql security definer set search_path = public as $$
declare v_alliance text;
begin
  select name into v_alliance from public.alliances where id = NEW.alliance_id;
  if (TG_OP = 'INSERT' and NEW.is_active)
     or (TG_OP = 'UPDATE' and not OLD.is_active and NEW.is_active)
     or (TG_OP = 'UPDATE' and NEW.is_active
         and OLD.role is distinct from NEW.role) then
    perform public.notif_emit_safe(
      'ah.oficial_nombrado',
      'Nuevo cargo en ' || coalesce(v_alliance, 'tu alianza'),
      'Te nombraron ' ||
        case NEW.role when 'leader' then 'líder'
                      when 'co_leader' then 'colíder'
                      else 'oficial' end ||
        ' de ' || coalesce(v_alliance, 'tu alianza') || ' en AllianceHub.',
      'https://alliancehub.app/mi-espacio',
      'ah-oficial:' || NEW.id::text || ':' || NEW.role || ':' ||
        extract(epoch from now())::bigint::text,
      p_auth_user_id := NEW.auth_user_id,
      p_player_id := case when NEW.auth_user_id is null
                          then NEW.player_id end,
      p_alliance_id := NEW.alliance_id,
      p_actor_auth := coalesce(NEW.appointed_by, auth.uid()));
  elsif TG_OP = 'UPDATE' and OLD.is_active and not NEW.is_active then
    perform public.notif_emit_safe(
      'ah.oficial_nombrado',
      'Cargo retirado en ' || coalesce(v_alliance, 'tu alianza'),
      'Ya no eres oficial de ' || coalesce(v_alliance, 'tu alianza') ||
        ' en AllianceHub.',
      'https://alliancehub.app/mi-espacio',
      'ah-oficial-baja:' || NEW.id::text || ':' ||
        extract(epoch from now())::bigint::text,
      p_auth_user_id := NEW.auth_user_id,
      p_player_id := case when NEW.auth_user_id is null
                          then NEW.player_id end,
      p_alliance_id := NEW.alliance_id,
      p_actor_auth := auth.uid());
  end if;
  return NEW;
exception when others then
  raise warning 'trg_notif_officer fallo: %', sqlerrm;
  return NEW;
end $$;

drop trigger if exists trg_notif_officer on public.alliance_officers;
create trigger trg_notif_officer
  after insert or update of is_active, role on public.alliance_officers
  for each row execute function public.trg_notif_officer();

-- Solicitud de líder: al staff (inbox/push/DM). Al resolverse, al jugador
-- si su ID ya existe en players.
create or replace function public.trg_notif_leader_request()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if TG_OP = 'INSERT' and NEW.status = 'pending' then
    perform public.notif_emit_admins(
      'ah.solicitud_lider',
      'Solicitud de líder: ' || NEW.alliance_name,
      NEW.display_name || ' pidió registrar «' || NEW.alliance_name ||
        '» como líder en AllianceHub.',
      'https://alliancehub.app/admin/solicitudes-lider',
      'ah-solicitud-lider:' || NEW.id::text,
      p_roles := array['superadmin','event_admin','moderator']);
  elsif TG_OP = 'UPDATE' and OLD.status = 'pending'
        and NEW.status in ('approved','rejected') then
    perform public.notif_emit_safe(
      'ah.solicitud_lider',
      case when NEW.status = 'approved'
           then 'Tu alianza quedó registrada'
           else 'Tu solicitud de líder fue revisada' end,
      case when NEW.status = 'approved'
           then '«' || NEW.alliance_name ||
                '» ya está registrada en AllianceHub.'
           else 'Tu solicitud para registrar «' || NEW.alliance_name ||
                '» no fue aprobada. Revisa AllianceHub para más detalle.' end,
      'https://alliancehub.app/mi-espacio',
      'ah-solicitud-lider-resuelta:' || NEW.id::text || ':' || NEW.status,
      p_player_id := NEW.supremacy_player_id,
      p_channels := array['inbox','push'],
      p_actor_auth := coalesce(NEW.reviewed_by, auth.uid()));
  end if;
  return NEW;
exception when others then
  raise warning 'trg_notif_leader_request fallo: %', sqlerrm;
  return NEW;
end $$;

drop trigger if exists trg_notif_leader_request
  on public.alliance_leader_requests;
create trigger trg_notif_leader_request
  after insert or update of status on public.alliance_leader_requests
  for each row execute function public.trg_notif_leader_request();

-- Reclamo de alianza: al staff; al resolverse, a quien reclamó.
create or replace function public.trg_notif_alliance_claim()
returns trigger
language plpgsql security definer set search_path = public as $$
declare v_target text;
begin
  select name into v_target from public.alliances
  where id = NEW.target_alliance_id;
  if TG_OP = 'INSERT' then
    perform public.notif_emit_admins(
      'ah.reclamo_alianza',
      'Reclamo sobre ' || coalesce(v_target, 'una alianza'),
      'Se presentó un reclamo sobre «' || coalesce(v_target, 'una alianza') ||
        '». Revísalo en AllianceHub.',
      'https://alliancehub.app/admin/alianzas',
      'ah-reclamo:' || NEW.id::text,
      p_roles := array['superadmin','event_admin','moderator'],
      p_actor_auth := NEW.claimant_user_id,
      p_alliance_id := NEW.target_alliance_id);
  elsif TG_OP = 'UPDATE' and OLD.status is distinct from NEW.status
        and NEW.status not in ('pending','open') then
    perform public.notif_emit_safe(
      'ah.reclamo_alianza',
      'Tu reclamo fue revisado',
      'El reclamo sobre «' || coalesce(v_target, 'una alianza') ||
        '» ya fue revisado por el staff.',
      'https://alliancehub.app/mi-espacio',
      'ah-reclamo-resuelto:' || NEW.id::text || ':' || NEW.status,
      p_auth_user_id := NEW.claimant_user_id,
      p_alliance_id := NEW.target_alliance_id,
      p_channels := array['inbox','push'],
      p_actor_auth := coalesce(NEW.reviewed_by, auth.uid()));
  end if;
  return NEW;
exception when others then
  raise warning 'trg_notif_alliance_claim fallo: %', sqlerrm;
  return NEW;
end $$;

drop trigger if exists trg_notif_alliance_claim on public.alliance_claims;
create trigger trg_notif_alliance_claim
  after insert or update of status on public.alliance_claims
  for each row execute function public.trg_notif_alliance_claim();

-- Reportes de jugador y de chat: al staff, sin descripción ni evidencia.
-- Al resolverse un reporte de jugador, aviso genérico a quien reportó.
create or replace function public.trg_notif_player_report()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if TG_OP = 'INSERT' then
    perform public.notif_emit_admins(
      'ah.reporte_nuevo',
      'Reporte nuevo en AllianceHub',
      'Llegó un reporte nuevo para revisar. Los detalles se ven solo en el panel de admin.',
      'https://alliancehub.app/admin/reportes',
      'ah-reporte:' || NEW.id::text,
      p_roles := array['superadmin','event_admin','moderator'],
      p_alliance_id := NEW.alliance_id);
  elsif TG_OP = 'UPDATE'
        and coalesce(OLD.status, '') not in ('resolved','dismissed')
        and NEW.status in ('resolved','dismissed')
        and NEW.player_id is not null then
    perform public.notif_emit_safe(
      'ah.reporte_resuelto',
      'Tu reporte fue revisado',
      'El staff terminó de revisar un reporte que enviaste. Gracias por avisar.',
      'https://alliancehub.app/reportar',
      'ah-reporte-resuelto:' || NEW.id::text || ':' || NEW.status,
      p_player_id := NEW.player_id,
      p_alliance_id := NEW.alliance_id,
      p_channels := array['inbox','push'],
      p_actor_auth := coalesce(NEW.resolved_by, auth.uid()));
  end if;
  return NEW;
exception when others then
  raise warning 'trg_notif_player_report fallo: %', sqlerrm;
  return NEW;
end $$;

drop trigger if exists trg_notif_player_report on public.player_reports;
create trigger trg_notif_player_report
  after insert or update of status on public.player_reports
  for each row execute function public.trg_notif_player_report();

create or replace function public.trg_notif_chat_report()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform public.notif_emit_admins(
    'ah.reporte_nuevo',
    'Reporte de chat nuevo',
    'Llegó un reporte de chat para revisar. Los detalles se ven solo en el panel de admin.',
    'https://alliancehub.app/admin/reportes',
    'ah-reporte-chat:' || NEW.id::text,
    p_roles := array['superadmin','event_admin','moderator']);
  return NEW;
exception when others then
  raise warning 'trg_notif_chat_report fallo: %', sqlerrm;
  return NEW;
end $$;

drop trigger if exists trg_notif_chat_report on public.chat_reports;
create trigger trg_notif_chat_report
  after insert on public.chat_reports
  for each row execute function public.trg_notif_chat_report();

-- Inscripción confirmada por un organizador (no la autoinscripción).
create or replace function public.trg_notif_registration()
returns trigger
language plpgsql security definer set search_path = public as $$
declare v_match text; v_slug text;
begin
  if NEW.player_id is null or NEW.confirmed_by is null then
    return NEW;
  end if;
  if TG_OP = 'UPDATE' and coalesce(OLD.status, '') = 'confirmed' then
    return NEW;
  end if;
  if coalesce(NEW.status, '') <> 'confirmed' then return NEW; end if;
  select name, slug into v_match, v_slug from public.matches
  where id = NEW.match_id;
  perform public.notif_emit_safe(
    'ah.inscripcion_resuelta',
    'Inscripción confirmada: ' || coalesce(v_match, 'partida'),
    'Tu inscripción en «' || coalesce(v_match, 'la partida') ||
      '» quedó confirmada.',
    'https://alliancehub.app/partidas/' ||
      coalesce(v_slug, NEW.match_id::text),
    'ah-inscripcion:' || NEW.id::text,
    p_player_id := NEW.player_id,
    p_actor_auth := NEW.confirmed_by);
  return NEW;
exception when others then
  raise warning 'trg_notif_registration fallo: %', sqlerrm;
  return NEW;
end $$;

drop trigger if exists trg_notif_registration on public.match_registrations;
create trigger trg_notif_registration
  after insert or update of status, confirmed_by
  on public.match_registrations
  for each row execute function public.trg_notif_registration();

-- Evento externo publicado: Discord global + push solo a quien lo
-- encendió en sus preferencias (opt-in).
create or replace function public.trg_notif_external_game()
returns trigger
language plpgsql security definer set search_path = public as $$
declare r record; v_url text;
begin
  if not NEW.published then return NEW; end if;
  if TG_OP = 'UPDATE' and OLD.published then return NEW; end if;
  v_url := 'https://alliancehub.app/partidas';
  perform public.notif_emit_safe(
    'ah.evento_externo',
    'Evento externo: ' || NEW.title,
    coalesce(nullif(NEW.subtitle, ''), 'Se publicó un evento externo en AllianceHub.'),
    v_url,
    'ah-evento-externo:' || NEW.id::text,
    p_channels := array['discord'],
    p_payload := jsonb_build_object('scope', 'global'));
  -- Push opt-in: solo sujetos con preferencia explícita encendida.
  for r in
    select distinct subject_type, subject_id
    from public.notif_preferences
    where channel = 'push' and enabled
      and event_key in ('ah.evento_externo', 'cat:eventos', '*')
      and subject_type in ('auth','player')
      and not exists (
        select 1 from public.notif_preferences off
        where off.subject_type = notif_preferences.subject_type
          and off.subject_id = notif_preferences.subject_id
          and off.channel = 'push' and not off.enabled
          and off.event_key = 'ah.evento_externo')
  loop
    perform public.notif_emit_safe(
      'ah.evento_externo',
      'Evento externo: ' || NEW.title,
      coalesce(nullif(NEW.subtitle, ''),
               'Se publicó un evento externo en AllianceHub.'),
      v_url,
      'ah-evento-externo:' || NEW.id::text,
      p_auth_user_id := case when r.subject_type = 'auth'
                              and r.subject_id ~
                                '^[0-9a-fA-F-]{36}$'
                             then r.subject_id::uuid end,
      p_player_id := case when r.subject_type = 'player'
                              and r.subject_id ~ '^[0-9]+$'
                          then r.subject_id::bigint end,
      p_channels := array['push']);
  end loop;
  return NEW;
exception when others then
  raise warning 'trg_notif_external_game fallo: %', sqlerrm;
  return NEW;
end $$;

drop trigger if exists trg_notif_external_game on public.external_games;
create trigger trg_notif_external_game
  after insert or update of published on public.external_games
  for each row execute function public.trg_notif_external_game();

-- Anuncio de alianza: fan-out completo (arreglo: antes el trigger solo
-- llamaba a push-notify directo y nunca llegaba a Discord; y el push
-- solo iba a suscripciones con alliance_id puesto, que son minoría).
-- Ahora: inbox+push a cada miembro aprobado, Discord de la alianza una
-- vez. Anuncio global: Discord global + push a quien tenga suscripción.
-- Se reemplaza el cuerpo de notify_alliance_announcement(); el trigger
-- existente trg_alliance_announcement_push lo sigue llamando.
create or replace function public.notify_alliance_announcement()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_name text;
  v_slug text;
  r record;
begin
  if NEW.expires_at is not null and NEW.expires_at <= now() then
    return NEW;
  end if;
  if NEW.alliance_id is not null then
    select name, slug into v_name, v_slug from public.alliances
    where id = NEW.alliance_id;
    for r in
      select distinct player_id from public.alliance_memberships
      where alliance_id = NEW.alliance_id and status = 'approved'
    loop
      perform public.notif_emit_safe(
        'ah.anuncio',
        'Anuncio de ' || coalesce(v_name, 'tu alianza') || ': ' || NEW.title,
        left(coalesce(NEW.body, ''), 300),
        'https://alliancehub.app/alianzas/' ||
          coalesce(v_slug, NEW.alliance_id::text),
        'ah-anuncio:' || NEW.id::text,
        p_player_id := r.player_id,
        p_alliance_id := NEW.alliance_id,
        p_channels := array['inbox','push'],
        p_actor_player := NEW.created_by);
    end loop;
    perform public.notif_emit_safe(
      'ah.anuncio',
      'Anuncio de ' || coalesce(v_name, 'la alianza') || ': ' || NEW.title,
      left(coalesce(NEW.body, ''), 1000),
      'https://alliancehub.app/alianzas/' ||
        coalesce(v_slug, NEW.alliance_id::text),
      'ah-anuncio:' || NEW.id::text,
      p_alliance_id := NEW.alliance_id,
      p_channels := array['discord'],
      p_payload := jsonb_build_object('image_url', NEW.image_url));
  else
    perform public.notif_emit_safe(
      'ah.anuncio',
      'Anuncio de AllianceHub: ' || NEW.title,
      left(coalesce(NEW.body, ''), 1000),
      'https://alliancehub.app/partidas',
      'ah-anuncio:' || NEW.id::text,
      p_channels := array['discord'],
      p_payload := jsonb_build_object('scope', 'global',
                                      'image_url', NEW.image_url));
    for r in
      select distinct player_id from public.push_subscriptions
      where player_id is not null
    loop
      perform public.notif_emit_safe(
        'ah.anuncio',
        'Anuncio de AllianceHub: ' || NEW.title,
        left(coalesce(NEW.body, ''), 300),
        'https://alliancehub.app/partidas',
        'ah-anuncio:' || NEW.id::text,
        p_player_id := r.player_id,
        p_channels := array['push'],
        p_actor_player := NEW.created_by);
    end loop;
  end if;
  return NEW;
exception when others then
  raise warning 'notify_alliance_announcement fallo: %', sqlerrm;
  return NEW;
end $$;

-- Strike/sanción de AllianceHub: se queda el push existente
-- (push-notify, ya con texto genérico y log de fallos) y se suma el
-- aviso en la bandeja in-app, también genérico.
create or replace function public.trg_notify_strike()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform public.push_notify(jsonb_build_object(
    'player_id', NEW.player_id, 'event', 'strike_received'));
  if NEW.player_id is not null then
    perform public.notif_emit_safe(
      'ah.strike',
      'Strike recibido',
      'Se te aplicó un strike en AllianceHub. Los detalles se ven solo dentro de la app.',
      'https://alliancehub.app/rankings',
      'ah-strike:' || NEW.id::text,
      p_player_id := NEW.player_id,
      p_alliance_id := NEW.alliance_id,
      p_channels := array['inbox']);
  end if;
  return NEW;
exception when others then
  raise warning 'trg_notify_strike fallo: %', sqlerrm;
  return NEW;
end $$;

create or replace function public.trg_notify_sanction()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform public.push_notify(jsonb_build_object(
    'player_id', NEW.player_id, 'event', 'sanction_applied'));
  if NEW.player_id is not null then
    perform public.notif_emit_safe(
      'ah.sancion',
      'Sanción aplicada',
      'Se aplicó una sanción a tus resultados en AllianceHub. Los detalles se ven solo dentro de la app.',
      'https://alliancehub.app/rankings',
      'ah-sancion:' || NEW.id::text,
      p_player_id := NEW.player_id,
      p_alliance_id := NEW.alliance_id,
      p_channels := array['inbox']);
  end if;
  return NEW;
exception when others then
  raise warning 'trg_notify_sanction fallo: %', sqlerrm;
  return NEW;
end $$;

-- ----------------------------------------------------------------------------
-- 9. Recordatorios diarios y limpieza (SQL, sin Edge Function extra)
-- ----------------------------------------------------------------------------

create or replace function public.notif_daily_reminders()
returns void
language plpgsql security definer set search_path = public as $$
declare
  r record;
  v_day text := to_char(now(), 'YYYY-MM-DD');
begin
  -- Solicitudes de ingreso esperando más de un día.
  for r in
    select s.id, s.section_id, s.username, sec.name as section_name
    from public.census_form_submissions s
    join public.census_sections sec on sec.id = s.section_id
    where s.status = 'pending'
      and s.created_at < now() - interval '1 day'
    order by s.created_at
    limit 50
  loop
    perform public.notif_emit_section_managers(
      'panel.solicitud_nueva',
      'Solicitud esperando en ' || r.section_name,
      'La solicitud de ' || coalesce(r.username, 'un jugador') ||
        ' sigue esperando revisión en el Panel.',
      'https://panel.alliancehub.app/?area=reclutamiento',
      'panel-solicitud-recordatorio:' || r.id::text || ':' || v_day,
      r.section_id, array['form.view','form.accept'],
      p_channels := array['inbox','push']);
  end loop;

  -- Alianzas sin confirmar hace más de dos días.
  for r in
    select id, name from public.census_sections
    where not verified and created_at < now() - interval '2 days'
    order by created_at
    limit 20
  loop
    perform public.notif_emit_admins(
      'panel.alianza_sin_confirmar',
      'Alianza sin confirmar: ' || r.name,
      '«' || r.name || '» sigue esperando confirmación de un admin.',
      'https://panel.alliancehub.app/?area=alianza',
      'panel-alianza-recordatorio:' || r.id::text || ':' || v_day,
      p_channels := array['inbox','push'],
      p_section_id := r.id);
  end loop;

  -- Retos sin responder hace más de un día.
  for r in
    select d.id, d.format, d.opponent_section,
           c.name as challenger_name, o.name as opponent_name
    from public.census_duels d
    left join public.census_sections c on c.id = d.challenger_section
    left join public.census_sections o on o.id = d.opponent_section
    where d.status = 'pending' and d.opponent_section is not null
      and d.created_at < now() - interval '1 day'
    order by d.created_at
    limit 50
  loop
    perform public.notif_emit_section_managers(
      'panel.reto_recibido',
      'Reto sin responder: ' || coalesce(r.challenger_name, 'una alianza') ||
        ' vs ' || coalesce(r.opponent_name, 'tu alianza'),
      'El reto ' || r.format || ' sigue esperando tu respuesta en el Panel.',
      'https://panel.alliancehub.app/?area=partidas',
      'panel-reto-recordatorio:' || r.id::text || ':' || v_day,
      r.opponent_section, array['duels.respond'],
      p_channels := array['inbox','push']);
  end loop;

  -- Invitaciones de alianza que vencen en menos de un día.
  for r in
    select i.id, i.player_id, i.alliance_id, a.name as alliance_name
    from public.alliance_invitations i
    left join public.alliances a on a.id = i.alliance_id
    where i.status = 'pending'
      and i.expires_at between now() and now() + interval '1 day'
    order by i.expires_at
    limit 50
  loop
    perform public.notif_emit_safe(
      'ah.invitacion_alianza',
      'Tu invitación vence pronto',
      'La invitación de ' || coalesce(r.alliance_name, 'una alianza') ||
        ' vence en menos de un día.',
      'https://alliancehub.app/mi-espacio',
      'ah-invitacion-recordatorio:' || r.id::text || ':' || v_day,
      p_player_id := r.player_id,
      p_alliance_id := r.alliance_id,
      p_channels := array['inbox','push']);
  end loop;
exception when others then
  raise warning 'notif_daily_reminders fallo: %', sqlerrm;
end $$;

create or replace function public.notif_cleanup()
returns void
language plpgsql security definer set search_path = public as $$
begin
  delete from public.notif_inbox
  where read_at is not null and read_at < now() - interval '90 days';
  delete from public.notif_inbox
  where created_at < now() - interval '180 days';
  delete from public.notif_deliveries
  where status in ('sent','skipped')
    and created_at < now() - interval '90 days';
  delete from public.notif_deliveries
  where status = 'failed' and created_at < now() - interval '180 days';
exception when others then
  raise warning 'notif_cleanup fallo: %', sqlerrm;
end $$;

revoke execute on function
  public.notif_daily_reminders(), public.notif_cleanup()
  from public, anon, authenticated;

-- Crons: reintentos cada 5 min, recordatorios diarios 14:00 UTC
-- (mañana en Tampa), limpieza semanal. Reprogramar es idempotente.
do $$
begin
  if exists (select 1 from cron.job where jobname = 'notif-dispatch-retry') then
    perform cron.unschedule('notif-dispatch-retry');
  end if;
  if exists (select 1 from cron.job where jobname = 'notif-daily-reminders') then
    perform cron.unschedule('notif-daily-reminders');
  end if;
  if exists (select 1 from cron.job where jobname = 'notif-cleanup') then
    perform cron.unschedule('notif-cleanup');
  end if;
exception when others then
  raise warning 'notif cron unschedule fallo: %', sqlerrm;
end $$;

select cron.schedule('notif-dispatch-retry', '*/5 * * * *',
                     'select public.notif_dispatch_kick(true)');
select cron.schedule('notif-daily-reminders', '0 14 * * *',
                     'select public.notif_daily_reminders()');
select cron.schedule('notif-cleanup', '0 4 * * 0',
                     'select public.notif_cleanup()');

revoke execute on function
  public.notify_alliance_announcement(),
  public.trg_notify_strike(),
  public.trg_notify_sanction()
  from public, anon, authenticated;

-- Ninguna función notif_*/trg_notif_* queda ejecutable por PUBLIC
-- (los grants explícitos a anon/authenticated de arriba se conservan).
do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and (p.proname like 'notif\_%' or p.proname like 'trg\_notif\_%')
  loop
    execute format('revoke execute on function %s from public', r.sig);
  end loop;
end $$;

commit;

-- Tras aplicar: NOTIFY pgrst, 'reload schema';
