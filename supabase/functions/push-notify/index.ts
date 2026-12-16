import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'jsr:@supabase/supabase-js@2'
import webpush from 'npm:web-push@3'

// El secreto NO va en el codigo: vive en public.push_config (tabla sellada por RLS,
// solo legible con service role). Rotarlo = UPDATE en la BD, sin redesplegar.
const corsHeaders = {
  'Access-Control-Allow-Origin': 'https://alliancehub.app',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-hook-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
// L2 (3 dic 2026): CORS ya no es '*'. Solo estos origenes; el resto recibe
// el origen por defecto (alliancehub.app) y el wrapper de Deno.serve lo ajusta
// al origen de la peticion cuando esta en la lista.
const ALLOWED_ORIGINS = [
  'https://alliancehub.app',
  'https://panel.alliancehub.app',
  'https://tactics.alliancehub.app',
  'http://localhost:5173',
  'http://localhost:3000',
];

// L5 (3 dic 2026): comparar el secreto en tiempo constante, para que no se
// pueda adivinar letra por letra midiendo cuanto tarda la respuesta.
function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

interface PushSubscriptionRow {
  endpoint: string
  p256dh: string
  auth: string
  player_id: number | null
  alliance_id: string | null
}

// deno-lint-ignore no-explicit-any
type Supabase = any

// VAPID se carga desde push_config (fuente de verdad unica). Las env vars del
// despliegue quedaron con una clave publica invalida y rompian TODOS los envios
// ("Vapid public key should be 65 bytes long"); la BD ya tiene el par correcto
// con el que los navegadores suscriben. Fallback a env por compatibilidad.
let vapidCfg: { privateKey?: string; publicKey?: string; subject: string } = {
  subject: 'mailto:admin@alliancehub.com',
}

async function loadVapidConfig(supabase: Supabase): Promise<void> {
  const { data: rows } = await supabase
    .from('push_config')
    .select('key, value')
    .in('key', ['vapid_private_key', 'vapid_public_key', 'vapid_subject'])
  const map: Record<string, string> = {}
  for (const r of (rows ?? []) as { key: string; value: string }[]) map[r.key] = r.value
  vapidCfg = {
    privateKey: map['vapid_private_key'] ?? Deno.env.get('VAPID_PRIVATE_KEY') ?? undefined,
    publicKey: map['vapid_public_key'] ?? Deno.env.get('VAPID_PUBLIC_KEY') ?? undefined,
    subject: map['vapid_subject'] ?? Deno.env.get('VAPID_SUBJECT') ?? 'mailto:admin@alliancehub.com',
  }
}

// Loop de envio + limpieza de endpoints 404/410. Reutilizado por todos los eventos.
// urgency 'high' = prioridad alta en FCM: se entrega incluso con el telefono en
// reposo (Doze), como las notificaciones de WhatsApp.
//
// Optimizacion (2026-12-04): los envios van en lotes de SEND_CONCURRENCY con
// Promise.all en vez de uno por uno con await secuencial. El resultado es el
// mismo: mismos contadores sent/failed y misma limpieza de endpoints 404/410
// (en el mismo orden de suscripcion), solo que hasta 10 envios vuelan a la vez.
const SEND_CONCURRENCY = 10

async function sendToSubs(
  supabase: Supabase,
  subs: PushSubscriptionRow[],
  payload: string,
  urgency: 'normal' | 'high' = 'high',
): Promise<{ sent: number; failed: number }> {
  const vapidPrivateKey = vapidCfg.privateKey
  const vapidPublicKey = vapidCfg.publicKey
  const vapidSubject = vapidCfg.subject
  if (!vapidPrivateKey) throw new Error('missing VAPID_PRIVATE_KEY')
  if (!vapidPublicKey) throw new Error('missing VAPID_PUBLIC_KEY')
  webpush.setVapidDetails(vapidSubject, vapidPublicKey, vapidPrivateKey)

  let sent = 0
  let failed = 0
  const staleEndpoints: string[] = []

  for (let i = 0; i < subs.length; i += SEND_CONCURRENCY) {
    const batch = subs.slice(i, i + SEND_CONCURRENCY)
    const results = await Promise.all(batch.map(async (sub) => {
      try {
        await webpush.sendNotification(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          payload,
          { urgency, TTL: urgency === 'high' ? 24 * 60 * 60 : 12 * 60 * 60 },
        )
        return { ok: true as const, endpoint: sub.endpoint }
      } catch (err: unknown) {
        const statusCode = (err as { statusCode?: number })?.statusCode
        return {
          ok: false as const,
          endpoint: sub.endpoint,
          stale: statusCode === 404 || statusCode === 410,
        }
      }
    }))
    // Se agregan en orden de lote para que sent/failed y la lista de
    // endpoints obsoletos queden exactamente igual que con el loop secuencial.
    for (const r of results) {
      if (r.ok) {
        sent++
      } else {
        failed++
        if (r.stale) staleEndpoints.push(r.endpoint)
      }
    }
  }

  if (staleEndpoints.length > 0) {
    await supabase.from('push_subscriptions').delete().in('endpoint', staleEndpoints)
  }

  return { sent, failed }
}

// Arreglo H2/H3 (16 dic 2026): el log guarda sent/failed y el dedupe de
// texto. Antes, un dedupe_key de texto (alliance_invitation) se metía en
// subject_id (uuid) y el insert reventaba; y si sent=0 no quedaba registro
// del fallo. Ahora el subject se deriva del dedupe (UUID estable) y el
// log se escribe siempre, haya envíos o no. Un evento solo se considera
// "ya enviado" si el log dice sent>0 (o es una fila vieja sin contadores,
// que solo se escribía tras enviar); con sent=0 se puede reintentar.
async function deriveSubjectUuid(dedupeKey: string): Promise<string> {
  const hash = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(dedupeKey),
  )
  const hex = [...new Uint8Array(hash)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

async function alreadySentPush(
  supabase: Supabase,
  subjectId: string,
  event: string,
  dedupeKey?: string,
): Promise<boolean> {
  let query = supabase
    .from('push_notification_log')
    .select('subject_id, sent')
    .eq('event', event)
  query = dedupeKey
    ? query.or(`subject_id.eq.${subjectId},dedupe_key.eq.${dedupeKey}`)
    : query.eq('subject_id', subjectId)
  const { data } = await query.limit(1).maybeSingle()
  if (!data) return false
  return data.sent == null || data.sent > 0
}

async function logPush(
  supabase: Supabase,
  subjectId: string,
  event: string,
  sent: number,
  failed: number,
  dedupeKey?: string,
): Promise<{ message: string; code?: string } | null> {
  const { error } = await supabase
    .from('push_notification_log')
    .upsert(
      {
        subject_id: subjectId,
        event,
        sent,
        failed,
        dedupe_key: dedupeKey ?? null,
        sent_at: new Date().toISOString(),
      },
      { onConflict: 'subject_id,event' },
    )
  return error ?? null
}

async function handler(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }
  if (req.method !== 'POST') {
    return json({ error: 'method not allowed' }, 405)
  }
  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!supabaseUrl) return json({ error: 'missing env SUPABASE_URL' }, 500)
  if (!serviceRoleKey) return json({ error: 'missing env SUPABASE_SERVICE_ROLE_KEY' }, 500)

  const authClient = createClient(supabaseUrl, serviceRoleKey)
  const { data: secretRow, error: secretErr } = await authClient
    .from('push_config')
    .select('value')
    .eq('key', 'hook_secret')
    .maybeSingle()
  if (secretErr) return json({ error: `hook_secret lookup failed: ${secretErr.message}` }, 500)
  if (!secretRow || !timingSafeEqual(req.headers.get('x-hook-secret') ?? '', secretRow.value)) {
    return json({ error: 'unauthorized' }, 401)
  }

  interface Body {
    match_id?: string
    event?: string
    slot?: string
    announcement_id?: string
    dry_run?: boolean
    player_id?: number
    player_ids?: number[]
    push_title?: string
    push_body?: string
    url?: string
    dedupe_key?: string
    // push_test: endpoint del navegador que pide la prueba (lo pasa la RPC
    // request_push_test; el cliente nunca llama aqui directo porque exige
    // x-hook-secret). La posesion del endpoint ES la prueba de identidad:
    // es una URL aleatoria que solo conoce el navegador suscrito.
    endpoint?: string
  }
  let body: Body
  try {
    body = await req.json()
  } catch {
    return json({ error: 'invalid JSON body' }, 400)
  }
  const { match_id, event, slot, announcement_id, dry_run, player_id, player_ids, push_title, push_body, url, dedupe_key, endpoint } = body

  const KNOWN_EVENTS = [
    'new_match',
    'status_change',
    'results_published',
    'strike_received',
    'sanction_applied',
    'batallon_reminder',
    'alliance_announcement',
    'alliance_invitation',
    'push_test',
  ]
  if (!event) {
    return json({ error: 'event is required' }, 400)
  }
  if (!KNOWN_EVENTS.includes(event)) {
    return json({ error: 'unknown event' }, 400)
  }

  const PLAYER_EVENTS = ['strike_received', 'sanction_applied']
  const MATCH_EVENTS = ['new_match', 'status_change', 'results_published']
  if (MATCH_EVENTS.includes(event) && !match_id) {
    return json({ error: 'match_id and event are required' }, 400)
  }
  if (PLAYER_EVENTS.includes(event) && (player_id == null)) {
    return json({ error: 'player_id and event are required' }, 400)
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey)
  await loadVapidConfig(supabase)

  if (PLAYER_EVENTS.includes(event)) {
    let subjectId: string | null = null
    let title = ''
    let notifBody = ''
    let targetUrl = '/rankings'
    let tag = event

    if (event === 'strike_received') {
      const { data: strike, error: sErr } = await supabase
        .from('player_strikes')
        .select('id, reason, match_id, strike_type_id')
        .eq('player_id', player_id)
        .order('applied_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      if (sErr) return json({ error: `strike query failed: ${sErr.message}` }, 500)
      if (!strike) return json({ skipped: true, reason: 'strike not found' })
      subjectId = strike.id
      let strikeName = 'Strike'
      if (strike.strike_type_id) {
        const { data: stRow } = await supabase
          .from('strike_types')
          .select('name')
          .eq('id', strike.strike_type_id)
          .maybeSingle()
        if (stRow?.name) strikeName = stRow.name
      }
      // Texto genérico: el motivo nunca sale en el push.
      void strikeName
      title = '⚠️ Strike recibido'
      notifBody = 'Se te aplicó un strike en AllianceHub. Los detalles se ven solo dentro de la app.'
      if (strike.match_id) {
        const { data: sm } = await supabase.from('matches').select('slug').eq('id', strike.match_id).maybeSingle()
        targetUrl = `/partidas/${sm?.slug ?? strike.match_id}`
      } else {
        const { data: sp } = await supabase.from('players').select('slug').eq('id', player_id).maybeSingle()
        targetUrl = `/jugador/${sp?.slug ?? player_id}`
      }
      tag = `strike-${strike.id}`
    } else {
      const { data: sanction, error: saErr } = await supabase
        .from('player_sanctions')
        .select('id, penalty_pct, kills_before, kills_after, strike_id')
        .eq('player_id', player_id)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      if (saErr) return json({ error: `sanction query failed: ${saErr.message}` }, 500)
      if (!sanction) return json({ skipped: true, reason: 'sanction not found' })
      subjectId = sanction.id
      void sanction.penalty_pct
      title = '⚖️ Sanción aplicada a tus resultados'
      notifBody = 'Se aplicó una sanción a tus resultados. Los detalles se ven solo dentro de la app.'
      tag = `sanction-${sanction.id}`
    }

    if (!dry_run && subjectId &&
        await alreadySentPush(supabase, subjectId, event)) {
      return json({ skipped: true, reason: 'already sent' })
    }

    const { data: subs, error: subErr } = await supabase
      .from('push_subscriptions')
      .select('endpoint, p256dh, auth, player_id, alliance_id')
      .eq('player_id', player_id)
    if (subErr) return json({ error: `subs query failed: ${subErr.message}` }, 500)
    if (!subs || subs.length === 0) {
      if (!dry_run && subjectId) await logPush(supabase, subjectId, event, 0, 0)
      return json({ skipped: true, reason: 'no subscriptions', sent: 0, failed: 0 })
    }
    if (dry_run) return json({ dry_run: true, recipients: subs.length, event })

    const payload = JSON.stringify({ title, body: notifBody, data: { url: targetUrl }, tag })
    let sent = 0
    let failed = 0
    try {
      const result = await sendToSubs(supabase, subs, payload, 'high')
      sent = result.sent
      failed = result.failed
    } catch (e) {
      if (subjectId) await logPush(supabase, subjectId, event, 0, subs.length)
      return json({ error: (e as Error).message, sent: 0, failed: subs.length }, 500)
    }

    if (subjectId) {
      const insErr = await logPush(supabase, subjectId, event, sent, failed)
      if (insErr) {
        return json({ error: `log insert failed: ${insErr.message}`, sent, failed }, 500)
      }
    }
    return json({ sent, failed, recipients: subs.length })
  }

  if (event === 'alliance_announcement') {
    if (!announcement_id) return json({ error: 'announcement_id is required' }, 400)
    const { data: ann, error: annErr } = await supabase
      .from('alliance_announcements')
      .select('id, alliance_id, title, body, expires_at')
      .eq('id', announcement_id)
      .maybeSingle()
    if (annErr) return json({ error: `announcement query failed: ${annErr.message}` }, 500)
    if (!ann) return json({ skipped: true, reason: 'announcement not found' })
    if (new Date(ann.expires_at) <= new Date()) return json({ skipped: true, reason: 'expired' })

    if (!dry_run &&
        await alreadySentPush(supabase, announcement_id, 'alliance_announcement')) {
      return json({ skipped: true, reason: 'already sent' })
    }

    let allianceName = 'Alliance Hub'
    let allianceSlug: string | null = null
    if (ann.alliance_id) {
      const { data: al } = await supabase.from('alliances').select('name, slug').eq('id', ann.alliance_id).maybeSingle()
      if (al) { allianceName = al.name; allianceSlug = al.slug ?? null }
    }

    let subsQuery = supabase.from('push_subscriptions').select('endpoint, p256dh, auth, player_id, alliance_id')
    if (ann.alliance_id) subsQuery = subsQuery.eq('alliance_id', ann.alliance_id)
    const { data: subs, error: subErr } = await subsQuery
    if (subErr) return json({ error: `subs query failed: ${subErr.message}` }, 500)
    if (!subs || subs.length === 0) {
      if (!dry_run) await logPush(supabase, announcement_id, 'alliance_announcement', 0, 0)
      return json({ skipped: true, reason: 'no subscriptions', sent: 0, failed: 0 })
    }
    if (dry_run) return json({ dry_run: true, recipients: subs.length, event, announcement: ann.title })

    const targetUrl = ann.alliance_id ? `/alianzas/${allianceSlug ?? ann.alliance_id}` : '/partidas'
    const payload = JSON.stringify({
      title: `📢 ${allianceName}: ${ann.title}`,
      body: (ann.body || '').slice(0, 120),
      data: { url: targetUrl },
      tag: `announcement-${announcement_id}`,
    })

    let sent = 0
    let failed = 0
    try {
      const result = await sendToSubs(supabase, subs, payload, 'high')
      sent = result.sent
      failed = result.failed
    } catch (e) {
      await logPush(supabase, announcement_id, 'alliance_announcement', 0, subs.length)
      return json({ error: (e as Error).message, sent: 0, failed: subs.length }, 500)
    }

    const insErr = await logPush(supabase, announcement_id, 'alliance_announcement', sent, failed)
    if (insErr) return json({ error: `log insert failed: ${insErr.message}`, sent, failed }, 500)

    return json({ sent, failed, recipients: subs.length })
  }

  if (event === 'alliance_invitation') {
    if (!player_ids || player_ids.length === 0) return json({ error: 'player_ids is required' }, 400)
    if (!dedupe_key) return json({ error: 'dedupe_key is required' }, 400)

    // H3: dedupe_key es texto y subject_id es uuid. El subject se deriva
    // del dedupe (UUID estable) y el dedupe original queda en su columna.
    const invSubject = await deriveSubjectUuid(dedupe_key)
    if (!dry_run &&
        await alreadySentPush(supabase, invSubject, 'alliance_invitation', dedupe_key)) {
      return json({ skipped: true, reason: 'already sent' })
    }

    const { data: subsInv, error: subInvErr } = await supabase
      .from('push_subscriptions')
      .select('endpoint, p256dh, auth, player_id, alliance_id')
      .in('player_id', player_ids)
    if (subInvErr) return json({ error: `subs query failed: ${subInvErr.message}` }, 500)
    if (!subsInv || subsInv.length === 0) {
      if (!dry_run) await logPush(supabase, invSubject, 'alliance_invitation', 0, 0, dedupe_key)
      return json({ skipped: true, reason: 'no subscriptions', sent: 0, failed: 0 })
    }
    if (dry_run) return json({ dry_run: true, recipients: subsInv.length, event })

    const payloadInv = JSON.stringify({
      title: push_title ?? 'Invitacion de alianza',
      body: (push_body || '').slice(0, 120),
      data: { url: url ?? '/partidas' },
      tag: dedupe_key,
    })

    let sentInv = 0
    let failedInv = 0
    try {
      const result = await sendToSubs(supabase, subsInv, payloadInv, 'high')
      sentInv = result.sent
      failedInv = result.failed
    } catch (e) {
      await logPush(supabase, invSubject, 'alliance_invitation', 0, subsInv.length, dedupe_key)
      return json({ error: (e as Error).message, sent: 0, failed: subsInv.length }, 500)
    }

    const insInvErr = await logPush(supabase, invSubject, 'alliance_invitation', sentInv, failedInv, dedupe_key)
    if (insInvErr) return json({ error: `log insert failed: ${insInvErr.message}`, sent: sentInv, failed: failedInv }, 500)

    return json({ sent: sentInv, failed: failedInv, recipients: subsInv.length })
  }

  // Prueba dirigida al propio jugador (boton "Enviarme una prueba" en Cuenta).
  // La via de entrada es la RPC request_push_test: el cliente no puede llamar
  // aqui directo (x-hook-secret solo vive en push_config, service role).
  // El dedupe_key es un UUID derivado del endpoint + minuto (lo calcula la
  // RPC): 1 prueba por minuto y endpoint, y el log lo registra como
  // push_test. alliance_invitation ya deriva su subject UUID del dedupe
  // de texto (arreglo H3, 16 dic 2026).
  if (event === 'push_test') {
    if (!endpoint) return json({ error: 'endpoint is required' }, 400)

    const { data: sub, error: subErr } = await supabase
      .from('push_subscriptions')
      .select('endpoint, p256dh, auth, player_id, alliance_id')
      .eq('endpoint', endpoint)
      .maybeSingle()
    if (subErr) return json({ error: `subs query failed: ${subErr.message}` }, 500)
    if (!sub) return json({ skipped: true, reason: 'no subscription' })

    if (!dry_run && dedupe_key) {
      const { data: already, error: logErr } = await supabase
        .from('push_notification_log')
        .select('subject_id')
        .eq('subject_id', dedupe_key)
        .eq('event', 'push_test')
        .maybeSingle()
      if (logErr) return json({ error: `log check failed: ${logErr.message}` }, 500)
      if (already) return json({ skipped: true, reason: 'rate_limited' })
    }
    if (dry_run) return json({ dry_run: true, recipients: 1, event })

    const payload = JSON.stringify({
      title: '🔔 Prueba de notificaciones',
      body: 'Si ves este aviso, las notificaciones de AllianceHub funcionan en este dispositivo.',
      data: { url: '/cuenta' },
      tag: `push-test-${Date.now()}`,
    })

    let sent = 0
    let failed = 0
    try {
      const result = await sendToSubs(supabase, [sub as PushSubscriptionRow], payload, 'high')
      sent = result.sent
      failed = result.failed
    } catch (e) {
      const failSubject = dedupe_key ?? crypto.randomUUID()
      await logPush(supabase, failSubject, 'push_test', 0, 1, dedupe_key)
      return json({ error: (e as Error).message, sent: 0, failed: 1 }, 500)
    }

    const logSubject = dedupe_key ?? crypto.randomUUID()
    const insErr = await logPush(supabase, logSubject, 'push_test', sent, failed, dedupe_key)
    if (insErr) {
      return json({ error: `log insert failed: ${insErr.message}`, sent, failed }, 500)
    }
    return json({ sent, failed, recipients: 1 })
  }

  if (event === 'batallon_reminder') {
    if (slot !== 'morning' && slot !== 'afternoon') {
      return json({ error: "slot must be 'morning' or 'afternoon'" }, 400)
    }
    let matchesQuery = supabase
      .from('matches')
      .select('id, slug, name, category, status')
      .eq('category', 'batallon')
      .eq('status', 'open')
    if (match_id) matchesQuery = matchesQuery.eq('id', match_id)
    const { data: bMatches, error: bErr } = await matchesQuery
    if (bErr) return json({ error: `matches query failed: ${bErr.message}` }, 500)
    if (!bMatches || bMatches.length === 0) {
      return json({ skipped: true, reason: 'no open batallon matches' })
    }

    const today = new Date().toISOString().slice(0, 10)
    const logEvent = `batallon_reminder:${today}:${slot}`
    const results = []

    for (const m of bMatches) {
      if (!dry_run && await alreadySentPush(supabase, m.id, logEvent)) {
        results.push({ match_id: m.id, name: m.name, skipped: true })
        continue
      }

      const { data: regs, error: regErr } = await supabase
        .from('match_registrations')
        .select('player_id')
        .eq('match_id', m.id)
      if (regErr) return json({ error: `registrations query failed: ${regErr.message}` }, 500)
      const registeredIds = new Set((regs ?? []).map((r) => r.player_id).filter((id) => id != null))

      const { data: allSubs, error: subErr } = await supabase
        .from('push_subscriptions')
        .select('endpoint, p256dh, auth, player_id, alliance_id')
        .not('player_id', 'is', null)
      if (subErr) return json({ error: `subscriptions query failed: ${subErr.message}` }, 500)
      // Opt-in (16 dic 2026): el recordatorio 2/día ya no va a todo el
      // mundo; solo a quien lo encendió en sus preferencias
      // (ah.recordatorio_batallon / cat:eventos / * en canal push,
      // sin un apagado exacto que lo anule).
      const { data: prefRows } = await supabase
        .from('notif_preferences')
        .select('subject_id, event_key, enabled')
        .eq('subject_type', 'player')
        .eq('channel', 'push')
        .in('event_key', ['ah.recordatorio_batallon', 'cat:eventos', '*'])
      const optIn = new Set<number>()
      const optOutExact = new Set<number>()
      for (const r of (prefRows ?? []) as { subject_id: string; event_key: string; enabled: boolean }[]) {
        const pid = Number(r.subject_id)
        if (!Number.isFinite(pid)) continue
        if (r.enabled) optIn.add(pid)
        else if (r.event_key === 'ah.recordatorio_batallon') optOutExact.add(pid)
      }
      const subs = ((allSubs ?? []) as PushSubscriptionRow[]).filter(
        (s) => s.player_id != null && !registeredIds.has(s.player_id) &&
          optIn.has(s.player_id) && !optOutExact.has(s.player_id),
      )

      if (dry_run) {
        results.push({ match_id: m.id, name: m.name, dry_run: true, recipients: subs.length })
        continue
      }

      const payload = JSON.stringify({
        title: `⚔ ${m.name}: inscripcion abierta`,
        body: 'Aun no te inscribes. La inscripcion es por el grupo de WhatsApp del Batallon.',
        data: { url: `/partidas/${m.slug ?? m.id}` },
        tag: `match-${m.id}-batallon-reminder-${today}-${slot}`,
      })

      try {
        const { sent, failed } = await sendToSubs(supabase, subs, payload, 'normal')
        const logErr = await logPush(supabase, m.id, logEvent, sent, failed)
        if (logErr) console.error('log insert failed', logErr)
        results.push({ match_id: m.id, name: m.name, sent, failed, total: subs.length })
      } catch (e) {
        await logPush(supabase, m.id, logEvent, 0, subs.length)
        return json({ error: (e as Error).message, sent: 0, failed: subs.length }, 500)
      }
    }

    return json({ success: true, event: logEvent, results })
  }

  const { data: match, error: matchErr } = await supabase
    .from('matches')
    .select('id, slug, name, match_type, status, alliance_id, category')
    .eq('id', match_id)
    .maybeSingle()
  if (matchErr) return json({ error: `match query failed: ${matchErr.message}` }, 500)
  if (!match) return json({ error: 'match not found' }, 404)

  if (!dry_run && await alreadySentPush(supabase, match_id, event)) {
    return json({ skipped: true, reason: 'already sent' })
  }

  let subs: PushSubscriptionRow[] = []
  if (event === 'new_match') {
    let query = supabase
      .from('push_subscriptions')
      .select('endpoint, p256dh, auth, player_id, alliance_id')
    if (match.alliance_id) {
      query = query.eq('alliance_id', match.alliance_id)
    }
    const { data, error } = await query
    if (error) return json({ error: `subscriptions query failed: ${error.message}` }, 500)
    subs = (data ?? []) as PushSubscriptionRow[]
  } else {
    const { data: regs, error: regErr } = await supabase
      .from('match_registrations')
      .select('player_id')
      .eq('match_id', match_id)
      .in('status', ['confirmed', 'approved'])
    if (regErr) return json({ error: `registrations query failed: ${regErr.message}` }, 500)
    const playerIds = [...new Set((regs ?? []).map((r) => r.player_id).filter((id) => id != null))]
    if (playerIds.length > 0) {
      const { data, error } = await supabase
        .from('push_subscriptions')
        .select('endpoint, p256dh, auth, player_id, alliance_id')
        .in('player_id', playerIds)
      if (error) return json({ error: `subscriptions query failed: ${error.message}` }, 500)
      subs = (data ?? []) as PushSubscriptionRow[]
    }
  }

  if (dry_run) {
    return json({ dry_run: true, recipients: subs.length, event, match: match.name })
  }

  const isBatallon = match.category === 'batallon'
  const isAllianceMatch = !!match.alliance_id
  const title =
    event === 'new_match'
      ? isBatallon
        ? `⚔ Nueva partida del Batallon: ${match.name}`
        : isAllianceMatch
          ? `Nueva partida de tu alianza: ${match.name}`
          : `Nueva partida: ${match.name}`
      : event === 'results_published'
        ? `🏁 Resultados publicados: ${match.name}`
        : isBatallon && match.status === 'in_progress'
          ? `⚔ ${match.name} ha comenzado`
          : `${match.name}: cambio de estado`
  const notificationBody =
    event === 'new_match'
      ? isBatallon
        ? 'Inscripcion abierta por el grupo de WhatsApp del Batallon.'
        : 'Estado: abierta para registro'
      : event === 'results_published'
        ? 'Ya puedes consultar los resultados y el K/D de la partida.'
        : isBatallon && match.status === 'in_progress'
          ? 'La partida del Batallon ya inicio y esta en progreso.'
          : `La partida ahora esta en estado ${match.status}`

  const payload = JSON.stringify({
    title,
    body: notificationBody,
    data: { url: `/partidas/${match.slug ?? match_id}` },
    tag: `match-${match_id}-${event}`,
  })

  let sent = 0
  let failed = 0
  try {
    const result = await sendToSubs(supabase, subs, payload, 'high')
    sent = result.sent
    failed = result.failed
  } catch (e) {
    if (!dry_run) await logPush(supabase, match_id, event, 0, subs.length)
    return json({ error: (e as Error).message, sent: 0, failed: subs.length }, 500)
  }

  if (!dry_run) {
    const logErr = await logPush(supabase, match_id, event, sent, failed)
    if (logErr) console.error('log insert failed', logErr)
  }

  return json({ success: true, sent, failed, total: subs.length })
}

// L2 (3 dic 2026): el wrapper ajusta Access-Control-Allow-Origin al origen
// de la peticion cuando esta en la lista; si no, queda el de por defecto.
Deno.serve(async (req: Request) => {
  const res = await handler(req);
  const origin = req.headers.get('origin');
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    const headers = new Headers(res.headers);
    headers.set('Access-Control-Allow-Origin', origin);
    return new Response(res.body, { status: res.status, headers });
  }
  return res;
})
