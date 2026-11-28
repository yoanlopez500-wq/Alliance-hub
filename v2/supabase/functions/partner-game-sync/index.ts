// partner-game-sync — recibe partidas/eventos de plataformas aliadas
// (empieza por el Batallón: tournament-500-x2) y los republica en AllianceHub.
//
// Auth: el panel admin del Batallón es una web ESTÁTICA (Vite + Firebase
// Hosting): no hay secreto compartido (un secreto en Vite acaba en el JS
// público). En su lugar, el admin envía su ID token de Firebase
// (Authorization: Bearer <idToken>) y esta función lo verifica contra los
// certs de Google + la lista de UID admin (misma lista pública que
// src/firebase/adminAccess.js de su repo).
//
// Escritura: service role sobre external_games (público) y
// external_game_data (game_id interno, sin acceso anon).
// Rate limit: api_import_acquire (1 permiso global cada 15s), igual que
// kd-excel-proxy.

import { createClient } from 'jsr:@supabase/supabase-js@2'
import { createRemoteJWKSet, jwtVerify } from 'jose'

const SUPA_URL = Deno.env.get('SUPABASE_URL') ?? ''
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''

// Firebase del Batallón (config pública: va en su bundle; los UID admin
// también son públicos en su repo). Ampliar estas listas para nuevas
// plataformas aliadas.
const FIREBASE_PROJECTS: Record<string, { projectId: string; adminUids: string[] }> = {
  batallon: {
    projectId: 'tournament-500-x2',
    adminUids: [
      '4aiJzW5Eu1S3BFjw5UiVl6g4MlA2',
      'NjJbI3HewJbJnNjJ81TeLZ6AUKS2',
    ],
  },
}

const ALLOWED_ORIGINS = [
  'https://batallonsupremacy.web.app',
  'https://batallonsupremacy.firebaseapp.com',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
]

function corsHeaders(origin: string | null): Record<string, string> {
  const allow = origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0]
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Headers': 'authorization, content-type',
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

const jwks = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@firebase.google.com'),
)

async function verifyAdminToken(authorization: string | null, source: string): Promise<string | null> {
  const cfg = FIREBASE_PROJECTS[source]
  if (!cfg || !authorization?.startsWith('Bearer ')) return null
  try {
    const { payload } = await jwtVerify(authorization.slice(7), jwks, {
      issuer: `https://securetoken.google.com/${cfg.projectId}`,
      audience: cfg.projectId,
    })
    if (typeof payload.sub === 'string' && cfg.adminUids.includes(payload.sub)) return payload.sub
    return null
  } catch {
    return null
  }
}

interface SyncBody {
  source?: string
  externalId?: string
  gameId?: string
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
  if (!FIREBASE_PROJECTS[source]) return json({ error: `unknown source '${source}'` }, 403, origin)

  const uid = await verifyAdminToken(req.headers.get('authorization'), source)
  if (!uid) return json({ error: 'admin token required' }, 401, origin)

  const published = body.published === true
  const title = s(body.title, 160)
  const gameId = s(body.gameId, 20)
  if (published && !title) return json({ error: 'title is required when published' }, 400, origin)
  if (gameId && !/^\d+$/.test(gameId)) return json({ error: 'gameId must be numeric' }, 400, origin)

  const supa = createClient(SUPA_URL, SERVICE_KEY)

  // Rate limit global (misma política que kd-excel-proxy).
  const { data: acquired, error: rlErr } = await supa.rpc('api_import_acquire')
  if (rlErr) return json({ error: `rate limit check failed: ${rlErr.message}` }, 500, origin)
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
    payload: body as Record<string, unknown>,
    updated_at: now,
  }

  // Upsert por (source, external_id).
  const { data: existing, error: selErr } = await supa
    .from('external_games')
    .select('id')
    .eq('source', source)
    .eq('external_id', externalId)
    .maybeSingle()
  if (selErr) return json({ error: `lookup failed: ${selErr.message}` }, 500, origin)

  let gamePk: string
  if (existing) {
    const { error } = await supa.from('external_games').update(row).eq('id', existing.id)
    if (error) return json({ error: `update failed: ${error.message}` }, 500, origin)
    gamePk = existing.id as string
  } else {
    const { data, error } = await supa.from('external_games').insert(row).select('id').single()
    if (error) return json({ error: `insert failed: ${error.message}` }, 500, origin)
    gamePk = data.id as string
  }

  // game_id en su tabla privada (nunca en la pública). Vacío = borrar la fila.
  if (gameId) {
    const { error } = await supa.from('external_game_data').upsert(
      { external_game_id: gamePk, game_id: gameId, updated_at: now },
      { onConflict: 'external_game_id' },
    )
    if (error) return json({ error: `game_id upsert failed: ${error.message}` }, 500, origin)
  } else {
    await supa.from('external_game_data').delete().eq('external_game_id', gamePk)
  }

  return json({ ok: true, id: gamePk, published }, 200, origin)
})
