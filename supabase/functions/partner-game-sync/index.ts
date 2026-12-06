// partner-game-sync — recibe partidas/eventos de plataformas aliadas
// (empieza por el Batallón) y los republica en AllianceHub.
//
// Auth: SIN tokens de usuario. El panel admin del Batallón es una web
// estática y NUNCA debe enviar su ID token de Firebase a servicios externos
// (ese token es una credencial de ~1h con permisos de admin en Firestore).
// El flujo correcto (revisión del PR del Batallón):
//
//   Panel admin ──(ID token Firebase)──▶ Worker batallonsupremacy-push
//                                          (ya verifica token + ADMIN_UIDS;
//                                          añade el secreto como header)
//                                        ──(x-sync-secret)──▶ esta función
//
// El secreto compartido vive en push_config (tabla sellada por RLS, igual
// que nekokoneko_token): key 'alliancehub_sync_secret'. Rotarlo = UPDATE en
// BD, sin redesplegar. Comparación en tiempo constante. Nada de tokens ni
// secretos se registran en logs.
//
// Escritura: service role sobre external_games (público) y
// external_game_data (game_id interno, sin acceso anon).
// Rate limit: api_import_acquire (1 permiso global cada 15s).

import { createClient } from 'jsr:@supabase/supabase-js@2'
import { timingSafeEqual } from 'node:crypto'

const SUPA_URL = Deno.env.get('SUPABASE_URL') ?? ''
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''

// Fuentes aliadas admitidas. Ampliar para nuevas plataformas.
const ALLOWED_SOURCES = ['batallon'] as const

// Llamadas server-to-server (desde el Worker): CORS solo por si acaso, el
// navegador del admin nunca toca esta función.
const ALLOWED_ORIGINS = [
  'https://batallonsupremacy-push.elkinalejandro30.workers.dev',
  'http://localhost:8787',
]

const SYNC_SECRET_KEY = 'alliancehub_sync_secret'

function corsHeaders(origin: string | null): Record<string, string> {
  const allow = origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0]
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Headers': 'authorization, content-type, x-sync-secret',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  }
}

function json(body: unknown, status = 200, origin: string | null = null): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(origin), 'Content-Type': 'application/json' },
  })
}

function safeEqual(a: string, b: string): boolean {
  const ba = new TextEncoder().encode(a)
  const bb = new TextEncoder().encode(b)
  if (ba.length !== bb.length) return false
  return timingSafeEqual(ba, bb)
}

interface SyncBody {
  source?: string
  externalId?: string
  gameId?: string
  /** Multi-partida: lista de IDs de partida del evento (reemplaza el
   *  conjunto remoto). Máx. 50, mismo patrón por elemento. */
  gameIds?: unknown[]
  published?: boolean
  title?: string
  subtitle?: string
  description?: string
  rules?: unknown
  imageUrl?: string
  contactUrl?: string
  startDate?: string | null
  endDate?: string | null
}

const s = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const iso = (v: unknown): string | null =>
  typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null

Deno.serve(async (req) => {
  const origin = req.headers.get('origin')

  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders(origin) })
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405, origin)

  let body: SyncBody
  try {
    body = (await req.json()) as SyncBody
  } catch {
    return json({ error: 'invalid json' }, 400, origin)
  }

  const source = s(body.source, 40).toLowerCase()
  const externalId = s(body.externalId, 120)
  if (!source || !externalId) return json({ error: 'source and externalId are required' }, 400, origin)
  if (!(ALLOWED_SOURCES as readonly string[]).includes(source)) {
    return json({ error: `unknown source '${source}'` }, 403, origin)
  }

  // Auth: secreto compartido del Worker (tiempo constante). Nada de tokens
  // de usuario: el Worker del Batallón ya autenticó a su admin.
  const supa = createClient(SUPA_URL, SERVICE_KEY)
  const provided = req.headers.get('x-sync-secret') ?? ''
  const { data: secretRow, error: secretErr } = await supa
    .from('push_config')
    .select('value')
    .eq('key', SYNC_SECRET_KEY)
    .maybeSingle()
  if (secretErr) return json({ error: 'secret lookup failed' }, 500, origin)
  const expected = secretRow?.value ?? ''
  if (!expected || !provided || !safeEqual(provided, expected)) {
    return json({ error: 'invalid sync secret' }, 401, origin)
  }

  const published = body.published === true
  // gameIds/gameId son privados: jamás al payload público del evento.
  const { gameId: _privateGameId, gameIds: _privateGameIds, ...publicPayload } = body
  const title = s(body.title, 160)
  // gameIds (lista) / gameId (legacy, un solo ID) son OPCIONALES: si el
  // campo NO viene, external_game_data no se toca (p. ej. el Batallón no
  // pudo cargar su meta y no debe borrar datos remotos por un error de
  // lectura local). Si vienen, REEMPLAZAN el conjunto remoto: la lista
  // vacía explícita borra todos los game_id del evento. Un evento puede
  // tener varias partidas (mismo patrón por elemento: solo dígitos, 1-20).
  const hasGameIds = Object.hasOwn(body, 'gameIds') && body.gameIds != null
  const GAME_IDS_MAX = 50
  let gameIds: string[] = []
  if (hasGameIds) {
    if (!Array.isArray(body.gameIds) || body.gameIds.length > GAME_IDS_MAX) {
      return json({ error: `gameIds must be an array of numeric strings (max ${GAME_IDS_MAX})` }, 400, origin)
    }
    gameIds = [...new Set((body.gameIds as unknown[]).map((g) => s(g, 20)))]
    if (gameIds.some((g) => !/^[0-9]{1,20}$/.test(g))) {
      return json({ error: 'each gameId must be numeric (1-20 digits)' }, 400, origin)
    }
  }
  // gameId legacy: si viene gameIds, gameId se ignora (gameIds manda).
  const hasGameId = !hasGameIds && Object.hasOwn(body, 'gameId')
  const gameId = typeof body.gameId === 'string' ? body.gameId.trim() : ''
  if (published && !title) return json({ error: 'title is required when published' }, 400, origin)
  // Mismo patrón que el panel y las reglas del Batallón: solo dígitos, 1-20.
  if (hasGameId && body.gameId != null && typeof body.gameId !== 'string') return json({ error: 'gameId must be a string or null' }, 400, origin)
  if (gameId && !/^[0-9]{1,20}$/.test(gameId)) return json({ error: 'gameId must be numeric (1-20 digits)' }, 400, origin)

  // Rate limit global (misma política que kd-excel-proxy).
  const { data: acquired, error: rlErr } = await supa.rpc('api_import_acquire')
  if (rlErr) return json({ error: 'rate limit check failed' }, 500, origin)
  if (!acquired) return json({ error: 'rate limit: maximo 1 llamada cada 15 segundos' }, 429, origin)

  const now = new Date().toISOString()
  const row = {
    source,
    external_id: externalId,
    title,
    subtitle: s(body.subtitle, 220),
    description: s(body.description, 800),
    rules: Array.isArray(body.rules) ? body.rules.filter((r): r is string => typeof r === 'string').slice(0, 20) : [],
    image_url: s(body.imageUrl, 600),
    contact_url: s(body.contactUrl, 400),
    start_date: iso(body.startDate),
    end_date: iso(body.endDate),
    published,
    payload: publicPayload as Record<string, unknown>,
    updated_at: now,
  }

  // Upsert por (source, external_id).
  const { data: existing, error: selErr } = await supa
    .from('external_games')
    .select('id')
    .eq('source', source)
    .eq('external_id', externalId)
    .maybeSingle()
  if (selErr) return json({ error: 'lookup failed' }, 500, origin)

  let gamePk: string
  if (existing) {
    // Despublicar NO borra el contenido: solo se oculta (CHECK title>=1
    // impediría el update con title=''; además así republicar no pierde nada).
    const patch = published
      ? row
      : { published: false, payload: publicPayload as Record<string, unknown>, updated_at: now }
    const { error } = await supa.from('external_games').update(patch).eq('id', existing.id)
    if (error) return json({ error: 'update failed' }, 500, origin)
    gamePk = existing.id as string
  } else {
    // Evento nuevo que llega despublicado (raro): placeholder para el CHECK.
    const insertRow = published ? row : { ...row, title: title || `(sin publicar) ${externalId}`.slice(0, 160) }
    const { data, error } = await supa.from('external_games').insert(insertRow).select('id').single()
    if (error) return json({ error: 'insert failed' }, 500, origin)
    gamePk = data.id as string
  }

  // game_id(s) en su tabla privada (nunca en la pública). Solo cuando el
  // campo vino en el body: valor(es) = replace-set (insertar/actualizar los
  // que vienen y borrar los que sobran), vacío explícito = borrar todos,
  // ausente = dejar external_game_data como está.
  if (hasGameIds) {
    if (gameIds.length === 0) {
      const { error } = await supa.from('external_game_data').delete().eq('external_game_id', gamePk)
      if (error) return json({ error: 'game_id delete failed' }, 500, origin)
    } else {
      // Quitar los que ya no están en la lista.
      const { error: delError } = await supa.from('external_game_data')
        .delete().eq('external_game_id', gamePk).not('game_id', 'in', `(${gameIds.join(',')})`)
      if (delError) return json({ error: 'game_id replace failed' }, 500, origin)
      const { error } = await supa.from('external_game_data').upsert(
        gameIds.map((g) => ({ external_game_id: gamePk, game_id: g, updated_at: now })),
        { onConflict: 'external_game_id,game_id' },
      )
      if (error) return json({ error: 'game_id upsert failed' }, 500, origin)
    }
  } else if (hasGameId) {
    if (gameId) {
      const { error } = await supa.from('external_game_data').upsert(
        { external_game_id: gamePk, game_id: gameId, updated_at: now },
        { onConflict: 'external_game_id,game_id' },
      )
      if (error) return json({ error: 'game_id upsert failed' }, 500, origin)
    } else {
      const { error } = await supa.from('external_game_data').delete().eq('external_game_id', gamePk)
      if (error) return json({ error: 'game_id delete failed' }, 500, origin)
    }
  }

  return json({ ok: true, id: gamePk, published }, 200, origin)
})
