import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'jsr:@supabase/supabase-js@2'
import webpush from 'npm:web-push@3'

// notif-dispatch — despachador del sistema de notificaciones.
// Reclama filas de public.notif_deliveries (pending vencidas) y las envía
// por su canal: push (VAPID de push_config), Discord (webhook de sección
// del Panel, webhook de alianza, canales globales o DM al staff con el
// bot de discord_config) o email de invitación (Supabase Auth admin).
// Cada entrega queda registrada con estado, intentos y último error;
// los fallos reintentan con espera creciente (1, 5, 15, 60, 240 min,
// máximo 5 intentos) gracias al cron de la BD que vuelve a llamar aquí.
//
// Autenticación: header x-hook-secret contra push_config.hook_secret
// (el mismo que usa push_notify en la BD para llamar aquí por pg_net).
// Ningún secreto vive en el código ni sale en respuestas o errores.

const corsHeaders = {
  'Access-Control-Allow-Origin': 'https://alliancehub.app',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type, x-hook-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const ALLOWED_ORIGINS = [
  'https://alliancehub.app',
  'https://panel.alliancehub.app',
  'https://tactics.alliancehub.app',
  'http://localhost:5173',
  'http://localhost:3000',
]

const BRAND = 0x2b9348
const MAX_ATTEMPTS = 5
const BACKOFF_MINUTES = [1, 5, 15, 60, 240]
const SEND_CONCURRENCY = 10

function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder()
  const x = enc.encode(a)
  const y = enc.encode(b)
  if (x.length !== y.length) return false
  let diff = 0
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i]
  return diff === 0
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

// deno-lint-ignore no-explicit-any
type Supabase = any

interface Delivery {
  id: string
  event_key: string
  channel: 'push' | 'discord' | 'staff_dm' | 'email'
  auth_user_id: string | null
  player_id: number | null
  section_id: string | null
  alliance_id: string | null
  email: string | null
  title: string
  body: string
  url: string | null
  dedupe_key: string
  attempts: number
  payload: Record<string, unknown> | null
}

interface PushSubscriptionRow {
  endpoint: string
  p256dh: string
  auth: string
}

type Outcome =
  | { status: 'sent'; note?: string }
  | { status: 'skipped'; note: string }
  | { status: 'retry'; note: string }

async function loadConfig(
  supabase: Supabase,
  table: string,
  keys: string[],
): Promise<Record<string, string>> {
  const { data } = await supabase.from(table).select('key, value').in('key', keys)
  const map: Record<string, string> = {}
  for (const r of (data ?? []) as { key: string; value: string }[]) {
    map[r.key] = r.value
  }
  return map
}

function embedFor(d: Delivery): Record<string, unknown> {
  const description = [d.body, d.url ? `\n\n🔗 [Abrir](${d.url})` : '']
    .join('')
    .slice(0, 4096)
  const imageUrl = d.payload?.image_url
  return {
    title: d.title.slice(0, 256),
    description,
    color: BRAND,
    ...(typeof imageUrl === 'string' && imageUrl.startsWith('https://')
      ? { image: { url: imageUrl } }
      : {}),
    footer: {
      text: d.event_key.startsWith('panel.')
        ? 'Panel de Alianzas'
        : 'AllianceHub',
    },
    timestamp: new Date().toISOString(),
  }
}

async function postWebhook(url: string, payload: unknown): Promise<void> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!res.ok) {
    // Sin la URL en el error: el webhook es un secreto.
    throw new Error(`discord webhook -> ${res.status}`)
  }
}

async function discordApi(
  botToken: string,
  path: string,
  method: string,
  body?: unknown,
): Promise<unknown> {
  const res = await fetch(`https://discord.com/api/v10${path}`, {
    method,
    headers: {
      Authorization: `Bot ${botToken}`,
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!res.ok) throw new Error(`discord ${method} ${path} -> ${res.status}`)
  return res.status === 204 ? null : await res.json()
}

// ---------- push ----------
async function sendPush(
  supabase: Supabase,
  d: Delivery,
  vapid: Record<string, string>,
): Promise<Outcome> {
  if (!vapid.vapid_private_key || !vapid.vapid_public_key) {
    return { status: 'retry', note: 'push sin claves VAPID configuradas' }
  }
  const filters: string[] = []
  if (d.auth_user_id) filters.push(`auth_user_id.eq.${d.auth_user_id}`)
  if (d.player_id != null) filters.push(`player_id.eq.${d.player_id}`)
  if (filters.length === 0) {
    return { status: 'skipped', note: 'push sin destinatario' }
  }
  const { data: subs, error } = await supabase
    .from('push_subscriptions')
    .select('endpoint, p256dh, auth')
    .or(filters.join(','))
  if (error) return { status: 'retry', note: `subs: ${error.message}` }
  if (!subs || subs.length === 0) {
    return { status: 'skipped', note: 'sin suscripción push' }
  }

  webpush.setVapidDetails(
    vapid.vapid_subject ?? 'mailto:admin@alliancehub.com',
    vapid.vapid_public_key,
    vapid.vapid_private_key,
  )
  const payload = JSON.stringify({
    title: d.title,
    body: (d.body || '').slice(0, 300),
    data: { url: d.url ?? '/' },
    tag: d.dedupe_key.slice(0, 100),
  })

  let sent = 0
  let failed = 0
  const stale: string[] = []
  const rows = subs as PushSubscriptionRow[]
  for (let i = 0; i < rows.length; i += SEND_CONCURRENCY) {
    const batch = rows.slice(i, i + SEND_CONCURRENCY)
    const results = await Promise.all(
      batch.map(async (sub) => {
        try {
          await webpush.sendNotification(
            {
              endpoint: sub.endpoint,
              keys: { p256dh: sub.p256dh, auth: sub.auth },
            },
            payload,
            { urgency: 'high', TTL: 24 * 60 * 60 },
          )
          return { ok: true as const, endpoint: sub.endpoint, stale: false }
        } catch (err: unknown) {
          const code = (err as { statusCode?: number })?.statusCode
          return {
            ok: false as const,
            endpoint: sub.endpoint,
            stale: code === 404 || code === 410,
          }
        }
      }),
    )
    for (const r of results) {
      if (r.ok) sent++
      else {
        failed++
        if (r.stale) stale.push(r.endpoint)
      }
    }
  }
  if (stale.length > 0) {
    await supabase.from('push_subscriptions').delete().in('endpoint', stale)
  }
  if (sent > 0) {
    return {
      status: 'sent',
      note: failed > 0 ? `push ${sent} ok, ${failed} fallos` : undefined,
    }
  }
  return { status: 'retry', note: `push 0/${rows.length} entregados` }
}

// ---------- discord (sección / alianza / global) ----------
async function sendDiscord(
  supabase: Supabase,
  d: Delivery,
  botToken: string,
): Promise<Outcome> {
  const payload = {
    username: d.event_key.startsWith('panel.')
      ? 'Panel de Alianzas'
      : 'AllianceHub',
    embeds: [embedFor(d)],
  }

  if (d.section_id) {
    const { data, error } = await supabase
      .from('notif_section_discord')
      .select('webhook_url, enabled')
      .eq('section_id', d.section_id)
      .maybeSingle()
    if (error) return { status: 'retry', note: `section discord: ${error.message}` }
    if (!data) return { status: 'skipped', note: 'sección sin Discord conectado' }
    if (!data.enabled) return { status: 'skipped', note: 'Discord de la sección apagado' }
    await postWebhook(data.webhook_url, payload)
    return { status: 'sent' }
  }

  if (d.alliance_id) {
    const { data, error } = await supabase
      .from('alliance_discord')
      .select('webhook_url, alliance_notices')
      .eq('alliance_id', d.alliance_id)
      .maybeSingle()
    if (error) return { status: 'retry', note: `alliance discord: ${error.message}` }
    if (!data) return { status: 'skipped', note: 'alianza sin Discord vinculado' }
    if (!data.alliance_notices) {
      return { status: 'skipped', note: 'avisos de Discord de la alianza apagados' }
    }
    await postWebhook(data.webhook_url, payload)
    return { status: 'sent' }
  }

  // Global: canales globales de los servidores donde está el bot.
  if (!botToken) return { status: 'skipped', note: 'sin bot de Discord configurado' }
  const { data: installs, error } = await supabase
    .from('discord_installations')
    .select('guild_id, global_channel_id')
    .not('global_channel_id', 'is', null)
    .eq('global_notices', true)
  if (error) return { status: 'retry', note: `global discord: ${error.message}` }
  if (!installs || installs.length === 0) {
    return { status: 'skipped', note: 'sin canales globales de Discord' }
  }
  let posted = 0
  let lastError = ''
  for (const inst of installs as { global_channel_id: string }[]) {
    try {
      await discordApi(
        botToken,
        `/channels/${inst.global_channel_id}/messages`,
        'POST',
        { embeds: [embedFor(d)] },
      )
      posted++
    } catch (err) {
      lastError = (err as Error).message
    }
  }
  if (posted > 0) {
    return {
      status: 'sent',
      note: posted < installs.length
        ? `discord global ${posted}/${installs.length}`
        : undefined,
    }
  }
  return { status: 'retry', note: lastError || 'discord global sin envíos' }
}

// ---------- DM al staff ----------
async function sendStaffDm(
  supabase: Supabase,
  d: Delivery,
  botToken: string,
): Promise<Outcome> {
  if (!botToken) return { status: 'skipped', note: 'sin bot de Discord configurado' }
  const { data: links, error } = await supabase
    .from('staff_discord_links')
    .select('admin_user_id, discord_user_id')
    .eq('enabled', true)
  if (error) return { status: 'retry', note: `staff links: ${error.message}` }
  if (!links || links.length === 0) {
    return { status: 'skipped', note: 'ningún staff con Discord vinculado' }
  }
  let sent = 0
  let lastError = ''
  for (const link of links as { discord_user_id: string }[]) {
    try {
      const ch = (await discordApi(botToken, '/users/@me/channels', 'POST', {
        recipient_id: link.discord_user_id,
      })) as { id: string }
      await discordApi(botToken, `/channels/${ch.id}/messages`, 'POST', {
        embeds: [embedFor(d)],
      })
      sent++
    } catch (err) {
      // 403 típico: sin servidor en común o DM cerrados. No rompe al resto.
      lastError = (err as Error).message
    }
  }
  if (sent > 0) {
    return {
      status: 'sent',
      note: sent < links.length ? `staff DM ${sent}/${links.length}` : undefined,
    }
  }
  return { status: 'retry', note: lastError || 'staff DM sin envíos' }
}

// ---------- email de invitación (Supabase Auth) ----------
async function sendEmailInvite(
  supabase: Supabase,
  d: Delivery,
): Promise<Outcome> {
  if (!d.email) return { status: 'skipped', note: 'email sin dirección' }
  const { error } = await supabase.auth.admin.inviteUserByEmail(d.email, {
    redirectTo: 'https://panel.alliancehub.app/',
    data: {
      invited_to: 'panel',
      section_name:
        typeof d.payload?.section_name === 'string'
          ? d.payload.section_name
          : null,
    },
  })
  if (!error) return { status: 'sent' }
  const msg = String(error.message ?? error)
  if (/already|registered|exists/i.test(msg)) {
    // Ya tiene cuenta: la invitación se reclama al iniciar sesión
    // (census_claim_invites), no hace falta correo.
    return { status: 'skipped', note: 'ya tiene cuenta; reclama al entrar' }
  }
  return { status: 'retry', note: `auth invite: ${msg.slice(0, 200)}` }
}

async function finish(
  supabase: Supabase,
  d: Delivery,
  outcome: Outcome,
): Promise<'sent' | 'failed' | 'skipped' | 'pending'> {
  const now = new Date()
  if (outcome.status === 'sent') {
    await supabase
      .from('notif_deliveries')
      .update({
        status: 'sent',
        sent_at: now.toISOString(),
        last_error: outcome.note ?? null,
        updated_at: now.toISOString(),
      })
      .eq('id', d.id)
    return 'sent'
  }
  if (outcome.status === 'skipped') {
    await supabase
      .from('notif_deliveries')
      .update({
        status: 'skipped',
        last_error: outcome.note.slice(0, 500),
        updated_at: now.toISOString(),
      })
      .eq('id', d.id)
    return 'skipped'
  }
  // retry: attempts ya viene incrementado desde el reclamo.
  if (d.attempts >= MAX_ATTEMPTS) {
    await supabase
      .from('notif_deliveries')
      .update({
        status: 'failed',
        last_error: outcome.note.slice(0, 500),
        updated_at: now.toISOString(),
      })
      .eq('id', d.id)
    return 'failed'
  }
  const waitMin =
    BACKOFF_MINUTES[Math.min(d.attempts - 1, BACKOFF_MINUTES.length - 1)] ?? 5
  await supabase
    .from('notif_deliveries')
    .update({
      status: 'pending',
      scheduled_at: new Date(now.getTime() + waitMin * 60_000).toISOString(),
      last_error: outcome.note.slice(0, 500),
      updated_at: now.toISOString(),
    })
    .eq('id', d.id)
  return 'pending'
}

async function handler(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405)

  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!supabaseUrl || !serviceRoleKey) return json({ error: 'missing env' }, 500)
  const supabase = createClient(supabaseUrl, serviceRoleKey)

  const pushCfg = await loadConfig(supabase, 'push_config', [
    'hook_secret',
    'vapid_private_key',
    'vapid_public_key',
    'vapid_subject',
  ])
  if (
    !pushCfg.hook_secret ||
    !timingSafeEqual(req.headers.get('x-hook-secret') ?? '', pushCfg.hook_secret)
  ) {
    return json({ error: 'unauthorized' }, 401)
  }

  let body: { limit?: number; dry_run?: boolean } = {}
  try {
    body = await req.json()
  } catch {
    body = {}
  }
  const limit = Math.max(1, Math.min(Number(body.limit ?? 50) || 50, 200))

  if (body.dry_run) {
    const { data, error } = await supabase
      .from('notif_deliveries')
      .select('id, event_key, channel, status, attempts, scheduled_at')
      .eq('status', 'pending')
      .lte('scheduled_at', new Date().toISOString())
      .order('scheduled_at', { ascending: true })
      .limit(limit)
    if (error) return json({ error: error.message }, 500)
    return json({ dry_run: true, pending: data?.length ?? 0, deliveries: data ?? [] })
  }

  const { data: claimed, error: claimErr } = await supabase.rpc(
    'notif_claim_deliveries',
    { p_limit: limit },
  )
  if (claimErr) return json({ error: `claim: ${claimErr.message}` }, 500)
  const deliveries = (claimed ?? []) as Delivery[]
  if (deliveries.length === 0) return json({ ok: true, claimed: 0 })

  const discordCfg = await loadConfig(supabase, 'discord_config', ['bot_token'])
  const botToken = discordCfg.bot_token ?? ''

  const summary = { claimed: deliveries.length, sent: 0, failed: 0, skipped: 0, pending: 0 }
  for (const d of deliveries) {
    let outcome: Outcome
    try {
      if (d.channel === 'push') outcome = await sendPush(supabase, d, pushCfg)
      else if (d.channel === 'discord') outcome = await sendDiscord(supabase, d, botToken)
      else if (d.channel === 'staff_dm') outcome = await sendStaffDm(supabase, d, botToken)
      else if (d.channel === 'email') outcome = await sendEmailInvite(supabase, d)
      else outcome = { status: 'skipped', note: `canal desconocido ${d.channel}` }
    } catch (err) {
      outcome = { status: 'retry', note: (err as Error).message.slice(0, 300) }
    }
    const finalStatus = await finish(supabase, d, outcome)
    summary[finalStatus]++
  }
  return json({ ok: true, ...summary })
}

Deno.serve(async (req: Request) => {
  const res = await handler(req)
  const origin = req.headers.get('origin')
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    const headers = new Headers(res.headers)
    headers.set('Access-Control-Allow-Origin', origin)
    return new Response(res.body, { status: res.status, headers })
  }
  return res
})
