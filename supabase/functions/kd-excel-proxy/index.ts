import { createClient, type SupabaseClient } from 'jsr:@supabase/supabase-js@2'

// kd-excel-proxy — proxy autenticado hacia la API externa de nekokoneko.org
// (exportador de estadisticas K/D de Supremacy 1914).
//
// Resources (param `resource`, default 'kd'):
//   kd         -> GET /api/game/excels/kd/sup/:gameId (Excel legacy; MISMO
//                 comportamiento historico — no migrar a /api/v1 sin validar
//                 que el binario del .xlsx es identico).
//   players    -> GET /api/v1/games/sup/:gameId/players (roster oficial)
//   start-date -> GET /api/v1/games/sup/:gameId/start-date (JSON)
//   snapshot   -> GET /api/v1/games/sup/:gameId/snapshot (JSON). NUNCA se
//                 devuelve el snapshot crudo: se parte con splitSnapshot()
//                 y solo se responde la parte PUBLICA filtrada (§3 del plan).
//
// POST /sync — trabajo de sync en vivo (plan live-sync §4, Fase 3):
//   body { plan_id, editor_token, game_id [, synced_by_game_id, synced_by_name] }
//   1) verifica editor_token contra public.map_plans (403 si no coincide)
//   2) freno 1/dia por GID: RPC live_sync_acquire(p_game_id) — SEPARADO del
//      freno global api_import_acquire (la sync no bloquea la importacion
//      K/D ni al reves). Si ya hubo sync hoy -> 429 con Retry-After y
//      nextSyncAt (proxima medianoche UTC).
//   3) UNA llamada upstream: GET /games/sup/:gameId/snapshot (1 intento +
//      1 reintento tras 10 s solo si falla por red). Si falla (429/403/5xx
//      o red), NO se consume el dia: se intenta live_sync_release.
//   4) parte el snapshot con splitSnapshot() (vista publica/admin) y
//      sanitiza el crudo con sanitizeRawSnapshot() (TODO completo salvo
//      contrasena, state 7 espias y claves *token*/*password*). Guarda
//      TODO de forma atomica con la RPC save_live_sync (solo
//      service_role): raw privado + publico + admin (state 6) +
//      periodico acumulado deduplicado + stats diarias por nacion.
//      La contrasena NO se guarda nunca, ni se registra, ni se devuelve.
//   5) responde 200 { ok, game_id, game_day, synced_at, nextSyncAt,
//      endOfGame }. Nunca devuelve el payload ni el snapshot.
//
// Auth: Bearer token en public.push_config (key 'nekokoneko_token'), tabla
// sellada por RLS, solo legible con service role. Rotar = UPDATE en BD.
// Rate limit GLOBAL atomico: 1 permiso cada 15s en todo el sitio
// (api_import_acquire), igual para los 4 resources GET. POST /sync NO usa
// api_import_acquire (freno propio 1/dia por GID, ver arriba).

const corsHeaders = {
  'Access-Control-Allow-Origin': 'https://alliancehub.app',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Expose-Headers': 'Retry-After',
}
// L2 (3 dic 2026): CORS ya no es '*'. Solo estos origenes; el resto recibe
// el origen por defecto (alliancehub.app) y el wrapper de Deno.serve lo ajusta
// al origen de la peticion cuando esta en la lista.
// 11 dic 2026: Tactics vive en Firebase Hosting (alliancehub-tactics.web.app)
// y sus canales preview son alliancehub-tactics--<canal>.web.app; sin esos
// origenes el navegador bloqueaba POST /sync desde el preview. La regex esta
// acotada a ese sitio exacto, no es un comodin general de *.web.app.
const ALLOWED_ORIGINS = [
  'https://alliancehub.app',
  'https://panel.alliancehub.app',
  'https://tactics.alliancehub.app',
  'https://alliancehub-tactics.web.app',
  'http://localhost:5173',
  'http://localhost:3000',
];
const ALLOWED_ORIGIN_PATTERNS = [
  /^https:\/\/alliancehub-tactics--[a-z0-9-]+\.web\.app$/,
];
function isAllowedOrigin(origin: string): boolean {
  return ALLOWED_ORIGINS.includes(origin)
    || ALLOWED_ORIGIN_PATTERNS.some((re) => re.test(origin));
}

const RATE_LIMIT_SECONDS = 15

const RESOURCES: Record<string, { upstream: (gameId: string) => string; contentType: string }> = {
  kd: {
    upstream: (id) => `https://nekokoneko.org/api/game/excels/kd/sup/${encodeURIComponent(id)}`,
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  },
  players: {
    upstream: (id) => `https://nekokoneko.org/api/v1/games/sup/${encodeURIComponent(id)}/players`,
    contentType: 'application/json',
  },
  'start-date': {
    upstream: (id) => `https://nekokoneko.org/api/v1/games/sup/${encodeURIComponent(id)}/start-date`,
    contentType: 'application/json',
  },
  snapshot: {
    upstream: (id) => `https://nekokoneko.org/api/v1/games/sup/${encodeURIComponent(id)}/snapshot`,
    contentType: 'application/json',
  },
}

function jsonResponse(status: number, payload: unknown, extraHeaders: Record<string, string> = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json', ...extraHeaders },
  })
}

// <split-snapshot-testable>
// Reparto del snapshot por estado (plan live-sync §3, lista blanca).
// La contrasena (state 12 `password`) se borra SIEMPRE: nunca se guarda,
// nunca se registra en logs, nunca se devuelve. stripPasswordDeep() es el
// cinturon de seguridad final: elimina cualquier clave 'password' en
// cualquier profundidad de la salida, aunque un estado futuro la trajera.
const STATE_1_FIELDS = [
  'playerID', 'teamID', 'nationality', 'capitalID', 'nationName', 'faction',
  'computerPlayer', 'defeated', 'banned', 'baseProductionResources', 'name',
  'siteUserID',
] as const
const STATE_3_FIELDS = ['id', 'o', 'm', 'mpm', 'arp'] as const
const STATE_12_FIELDS = [
  'dayOfGame', 'scenarioID', 'mapID', 'victoryPoints', 'teamVictoryPoints',
  'doubleResourceProductionThreshold', 'numberOfTeams', 'numberOfPlayers',
  'allianceGame', 'gsVersion', 'startOfGame', 'endDate', 'nextDayTime',
  'endOfGame', 'endOfGameTimerStartTime', 'timeScale',
] as const
const STATE_31_FIELDS = [
  'researchDaysOffset', 'doubleResourceProductionThreshold', 'heroConfig',
  'resourceEntries', 'resourceProductionBonuses', 'resourceBaseProductionBonuses',
  'premiumSpyJobs',
] as const

function pickFields(obj: unknown, fields: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (obj && typeof obj === 'object') {
    for (const f of fields) {
      if (Object.hasOwn(obj as Record<string, unknown>, f)) {
        out[f] = (obj as Record<string, unknown>)[f]
      }
    }
  }
  return out
}

function stripPasswordDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripPasswordDeep)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const lk = k.toLowerCase()
      // Contrasena de partida y tokens de sesion: nunca se guardan ni
      // se devuelven, en ningun estado ni a ninguna profundidad.
      if (lk.includes('password') || lk.includes('token')) continue
      out[k] = stripPasswordDeep(v)
    }
    return out
  }
  return value
}

// Snapshot crudo listo para guardar (regla Yoan 12 dic 2026: guardar
// todo sin recortar, mostrar filtrado). Unicas excepciones duras:
// contrasena y tokens (stripPasswordDeep) y state 7 (espias: no se
// guarda ni para admin). El resto de estados y campos va COMPLETO a
// live_game_snapshots_raw (privado, solo staff admin/superadmin).
export function sanitizeRawSnapshot(data: unknown): Record<string, unknown> {
  const clean = stripPasswordDeep(data ?? {}) as Record<string, unknown>
  const dropSpies = (holder: unknown) => {
    if (holder && typeof holder === 'object') {
      const states = (holder as Record<string, unknown>)['states']
      if (states && typeof states === 'object') {
        delete (states as Record<string, unknown>)['7']
      }
    }
  }
  dropSpies(clean)
  dropSpies(clean['data'])
  return clean
}

// Parte el snapshot en { public, admin } segun la lista blanca del plan §3:
//   state 1  -> publico filtrado (jugadores; fuera lastLogin, tokens,
//               lastRecallTime, premium*, isGameCreator y resto)
//   state 2  -> publico entero (periodico: day, ranking, articles,
//               newsArticles, mapInfo)
//   state 3  -> publico filtrado (locations -> id/o/m/mpm/arp; fuera `us`
//               y resto)
//   state 4  -> descartado (mercado, descartado por Yoan)
//   state 5  -> descartado en v1 (relaciones diplomaticas)
//   state 6  -> SOLO admin (armies/bombardments)
//   state 7  -> descartado SIEMPRE, ni siquiera admin (espias)
//   state 12 -> publico filtrado (sin `password`, nunca)
//   state 19 -> descartado en v1 (colas de construccion)
//   state 25 -> descartado en v1 (alianzas dentro del juego)
//   state 27 -> publico entero (quests)
//   state 30 -> publico entero (estadisticas por dia/jugador)
//   state 31 -> publico filtrado (escenario)
//   cualquier otro estado -> descartado
export function splitSnapshot(data: unknown): { public: Record<string, unknown>; admin: Record<string, unknown> } {
  const states = (data as { data?: { states?: Record<string, unknown> }; states?: Record<string, unknown> } | null)?.data?.states
    ?? (data as { states?: Record<string, unknown> } | null)?.states
    ?? {}
  const pub: Record<string, unknown> = {}
  const adm: Record<string, unknown> = {}

  const s1 = states['1'] as { players?: Record<string, unknown>; teams?: unknown } | undefined
  if (s1 && s1.players && typeof s1.players === 'object') {
    const players: Record<string, unknown> = {}
    for (const [slot, p] of Object.entries(s1.players)) {
      players[slot] = pickFields(p, STATE_1_FIELDS)
    }
    pub['1'] = { players }
  }

  if (states['2'] !== undefined) pub['2'] = states['2']

  const s3 = states['3'] as { map?: { locations?: unknown[] } } | undefined
  if (s3 && Array.isArray(s3.map?.locations)) {
    pub['3'] = { locations: (s3.map.locations as unknown[]).map((loc) => pickFields(loc, STATE_3_FIELDS)) }
  }

  // states 4 y 5: descartados. state 6: solo admin.
  const s6 = states['6'] as { armies?: unknown; bombardments?: unknown } | undefined
  if (s6) {
    adm['6'] = { armies: s6.armies ?? {}, bombardments: s6.bombardments ?? {} }
  }

  // state 7: descartado SIEMPRE (ni admin).

  if (states['12'] !== undefined) pub['12'] = pickFields(states['12'], STATE_12_FIELDS)

  // states 19 y 25: descartados en v1.
  if (states['27'] !== undefined) pub['27'] = states['27']
  if (states['30'] !== undefined) pub['30'] = states['30']
  if (states['31'] !== undefined) pub['31'] = pickFields(states['31'], STATE_31_FIELDS)

  return {
    public: stripPasswordDeep(pub) as Record<string, unknown>,
    admin: stripPasswordDeep(adm) as Record<string, unknown>,
  }
}
// </split-snapshot-testable>

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

// Proxima medianoche UTC: cuando se desbloquea la proxima sync de un GID.
function nextSyncAtUTC(now = new Date()): { nextSyncAt: string; retryAfterSeconds: number } {
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0))
  return {
    nextSyncAt: next.toISOString(),
    retryAfterSeconds: Math.max(1, Math.floor((next.getTime() - now.getTime()) / 1000)),
  }
}

// GET /games/sup/:gameId/snapshot con 1 intento + 1 reintento tras 10 s
// SOLO si falla por red (fetch lanza). Un 429/403/5xx del upstream NO se
// reintenta: se devuelve tal cual para que el llamador no consuma el dia.
async function fetchSnapshotUpstream(
  gameId: string,
  bearerToken: string,
): Promise<{ ok: true; data: unknown } | { ok: false; status?: number; detail: string }> {
  const url = `https://nekokoneko.org/api/v1/games/sup/${encodeURIComponent(gameId)}/snapshot`
  let lastError: unknown = null
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const resp = await fetch(url, {
        headers: { 'Accept': 'application/json, */*', 'Authorization': `Bearer ${bearerToken}` },
      })
      if (!resp.ok) {
        const text = await resp.text().catch(() => '')
        return { ok: false, status: resp.status, detail: text.slice(0, 500) }
      }
      return { ok: true, data: await resp.json() }
    } catch (err) {
      lastError = err
      if (attempt === 0) await sleep(10_000)
    }
  }
  return { ok: false, detail: `network error after 1 retry: ${(lastError as Error)?.message ?? String(lastError)}` }
}

// players con alliance: snapshot no trae alianza/tag. Raw completo en
// playersEndpoint, publico filtrado playersAlliance.
async function fetchPlayersAlliance(gameId: string, bearerToken: string) {
  const fields = 'userID,playerID,username,nation,coalition,alliance'
  const url = `https://nekokoneko.org/api/v1/games/sup/${encodeURIComponent(gameId)}/players?fields=${fields}`
  try {
    const resp = await fetch(url, { headers: { 'Accept': 'application/json, */*', 'Authorization': `Bearer ${bearerToken}` } })
    if (!resp.ok) return { ok: false as const, status: resp.status, detail: (await resp.text().catch(() => '')).slice(0, 500) }
    return { ok: true as const, data: await resp.json() }
  } catch (err) { return { ok: false as const, detail: (err as Error).message } }
}
function alliancePublic(playersData: unknown): unknown[] {
  const rows = Array.isArray(playersData) ? playersData
    : Array.isArray((playersData as any)?.data) ? (playersData as any).data
    : Array.isArray((playersData as any)?.players) ? (playersData as any).players : []
  return rows.map((r: any) => {
    const a = r?.alliance
    const alliance = a && typeof a === 'object'
      ? { id: a.id ?? a.allianceID ?? a.allianceId ?? null, name: a.name ?? a.allianceName ?? null, tag: a.tag ?? a.abbreviation ?? a.shortName ?? null }
      : (typeof a === 'string' && a ? { id: null, name: a, tag: null } : null)
    return { userId: String(r?.userID ?? r?.userId ?? r?.siteUserID ?? ''), username: r?.username ?? r?.name ?? '', alliance }
  }).filter((r: any) => r.userId || r.username)
}

// Libera el freno 1/dia si el trabajo fallo (el fallo no consume el dia).
// Best-effort: si la RPC live_sync_release no existe todavia (Fase 2 en
// curso), se registra el aviso y se sigue — en ese caso el freno debe
// liberarse a mano o con la RPC cuando exista; NUNCA se deja el dia
// bloqueado en silencio.
async function releaseLiveSync(
  cfg: SupabaseClient,
  gameId: string,
): Promise<void> {
  try {
    const { error } = await cfg.rpc('live_sync_release', { p_game_id: gameId })
    if (error) {
      console.error('live_sync_release failed (revisar freno 1/dia del GID):', error.message)
    }
  } catch (err) {
    console.error('live_sync_release failed (revisar freno 1/dia del GID):', (err as Error).message)
  }
}

// POST /sync — ver cabecera del archivo para el flujo completo.
// NOTA validacion de escenario: el plan (map_plans) todavia no guarda el
// liveGameId ni el mapa esperado (eso llega en la Fase 4 del frontend), asi
// que el proxy NO puede validar scenarioID/mapID contra el plan: los guarda
// en live_game_syncs (scenario, map_slug) y el frontend los valida contra
// el mapa del plan antes de ensenar las recomendaciones.
async function handleSync(
  req: Request,
  cfg: SupabaseClient,
): Promise<Response> {
  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return jsonResponse(400, { error: 'Invalid JSON body' })
  }
  const planId = typeof body.plan_id === 'string' ? body.plan_id : ''
  const editorToken = typeof body.editor_token === 'string' ? body.editor_token : ''
  const gameId = typeof body.game_id === 'string' ? body.game_id : ''
  if (!planId || !editorToken || !gameId) {
    return jsonResponse(400, { error: 'plan_id, editor_token y game_id son obligatorios' })
  }
  if (!/^\d+$/.test(gameId)) {
    return jsonResponse(400, { error: 'Invalid gameId' })
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(planId)) {
    return jsonResponse(400, { error: 'Invalid plan_id' })
  }

  // 1) Verificar el token de editor del plan (service role, como las RPCs
  //    de planes). Sin coincidencia -> 403.
  const { data: plan, error: planErr } = await cfg
    .from('map_plans')
    .select('id, editor_token')
    .eq('id', planId)
    .maybeSingle()
  if (planErr) {
    return jsonResponse(500, { error: `plan lookup failed: ${planErr.message}` })
  }
  if (!plan) {
    return jsonResponse(404, { error: 'Plan no encontrado' })
  }
  if ((plan as { editor_token: string }).editor_token !== editorToken) {
    return jsonResponse(403, { error: 'editor_token no coincide con el plan' })
  }

  // 2) Freno 1/dia por GID (RPC live_sync_acquire). PENDIENTE DE VERIFICAR
  //    CONTRA LA RPC REAL: la Fase 2 la esta creando en paralelo; este
  //    codigo la llama con (p_game_id) y espera un boolean. Si la RPC aun
  //    no existe, esto devuelve 500 y la sync no se ejecuta.
  const { data: acquired, error: acqErr } = await cfg.rpc('live_sync_acquire', { p_game_id: gameId })
  if (acqErr) {
    return jsonResponse(500, { error: `live_sync_acquire failed: ${acqErr.message}` })
  }
  if (!acquired) {
    const { nextSyncAt, retryAfterSeconds } = nextSyncAtUTC()
    return jsonResponse(429, { error: 'Ya se sincronizo esta partida hoy', nextSyncAt }, {
      'Retry-After': String(retryAfterSeconds),
    })
  }

  // Token de la API externa (nekokoneko). Nunca se registra en logs.
  const { data: tokRow, error: tokErr } = await cfg
    .from('push_config')
    .select('value')
    .eq('key', 'nekokoneko_token')
    .maybeSingle()
  if (tokErr) {
    await releaseLiveSync(cfg, gameId)
    return jsonResponse(500, { error: `token lookup failed: ${tokErr.message}` })
  }
  const bearerToken = (tokRow as { value: string } | null)?.value ?? null
  if (!bearerToken) {
    await releaseLiveSync(cfg, gameId)
    return jsonResponse(500, { error: 'missing nekokoneko_token in push_config' })
  }

  // 3) UNA llamada upstream: snapshot (1 intento + 1 reintento por red).
  const snap = await fetchSnapshotUpstream(gameId, bearerToken)
  if (!snap.ok) {
    // Fallo upstream (429/403/5xx o red): NO se consume el dia.
    await releaseLiveSync(cfg, gameId)
    return jsonResponse(502, {
      error: 'Upstream error',
      ...(snap.status !== undefined ? { status: snap.status } : {}),
      detail: snap.detail,
    })
  }

  // 4) Partir, sanitizar el crudo y guardar TODO atomico (RPC
  //    save_live_sync, solo service_role): raw privado + publico +
  //    admin + periodico acumulado + stats diarias. Si la RPC falla,
  //    no queda nada a medias y se libera el freno (el fallo no
  //    consume el dia).
  // players(alliance) dentro del mismo trabajo diario ya adquirido.
  const playersRes = await fetchPlayersAlliance(gameId, bearerToken)
  const { public: pub, admin: adm } = splitSnapshot(snap.data)
  const raw = sanitizeRawSnapshot(snap.data) as Record<string, unknown>
  if (playersRes.ok) {
    raw['playersEndpoint'] = stripPasswordDeep(playersRes.data)
    ;(pub as Record<string, unknown>)['playersAlliance'] = alliancePublic(playersRes.data)
  } else {
    raw['playersEndpointError'] = { status: playersRes.status ?? null, detail: playersRes.detail }
    ;(pub as Record<string, unknown>)['playersAlliance'] = []
    ;(pub as Record<string, unknown>)['playersAllianceError'] = playersRes.status ?? 'network'
  }
  const s12 = (pub['12'] ?? {}) as Record<string, unknown>
  const gameDay = typeof s12.dayOfGame === 'number' ? s12.dayOfGame : 0
  const scenario = s12.scenarioID !== undefined && s12.scenarioID !== null ? String(s12.scenarioID) : ''
  const mapSlug = s12.mapID !== undefined && s12.mapID !== null ? String(s12.mapID) : ''
  const endOfGame = s12.endOfGame === true
  const syncDate = new Date().toISOString().slice(0, 10) // CURRENT_DATE UTC
  const syncedAt = new Date().toISOString()
  const syncedByGameId = typeof body.synced_by_game_id === 'string' ? body.synced_by_game_id : ''
  const syncedByName = typeof body.synced_by_name === 'string' ? body.synced_by_name : ''

  const { data: saved, error: saveErr } = await cfg.rpc('save_live_sync', {
    p_game_id: gameId,
    p_sync_date: syncDate,
    p_game_day: gameDay,
    p_scenario: scenario,
    p_map_slug: mapSlug,
    p_synced_at: syncedAt,
    p_synced_by_game_id: syncedByGameId,
    p_synced_by_name: syncedByName,
    p_public_payload: pub,
    p_admin_payload: adm,
    p_raw_payload: raw,
  })
  if (saveErr) {
    await releaseLiveSync(cfg, gameId)
    return jsonResponse(500, { error: `save_live_sync failed: ${saveErr.message}` })
  }
  const savedInfo = (saved ?? {}) as {
    statesPresent?: string[]
    newspaper?: { articles?: number; newsArticles?: number }
    dailyStats?: number
  }

  const { nextSyncAt } = nextSyncAtUTC()
  return jsonResponse(200, {
    ok: true,
    game_id: gameId,
    game_day: gameDay,
    synced_at: syncedAt,
    nextSyncAt,
    endOfGame,
    states_present: savedInfo.statesPresent ?? [],
    newspaper: savedInfo.newspaper ?? null,
    daily_stats: savedInfo.dailyStats ?? null,
    players_alliance: playersRes.ok ? alliancePublic(playersRes.data).length : 0,
  })
}

Deno.serve(async (req: Request) => {
  const res = await (async (): Promise<Response> => {
  // Handle preflight
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  // POST /sync — trabajo de sync en vivo. La ruta es
  // /functions/v1/kd-excel-proxy/sync. NO pasa por la auth de sesion de
  // jugador/JWT del GET: se autentica con el editor_token del plan dentro
  // de handleSync(). Cualquier otro POST -> 405.
  if (req.method === 'POST') {
    const { pathname } = new URL(req.url)
    if (!pathname.endsWith('/sync')) {
      return jsonResponse(405, { error: 'Metodo no permitido' })
    }
    const supabaseUrl = Deno.env.get('SUPABASE_URL')
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
    if (!supabaseUrl || !serviceRoleKey) {
      return jsonResponse(500, { error: 'Supabase env missing' })
    }
    const cfg = createClient(supabaseUrl, serviceRoleKey)
    try {
      return await handleSync(req, cfg)
    } catch (err) {
      return jsonResponse(500, { error: (err as Error).message })
    }
  }

  if (req.method !== 'GET') return jsonResponse(405, { error: 'Metodo no permitido' })

  // L6 (3 dic 2026): el proxy ya no es abierto. Exige sesion de jugador
  // (header Player pid:token, verificado en player_tokens) o sesion Auth de
  // Supabase (JWT). Sin sesion, 401. El frontend (apiImport.ts) manda el
  // header cuando hay sesion. El rate limit global de 15s sigue igual.
  {
    const playerAuth = req.headers.get('authorization') ?? ''
    const playerMatch = playerAuth.match(/^Player (\d+):(.+)$/)
    let authorized = false
    const supabaseUrlEarly = Deno.env.get('SUPABASE_URL')
    const serviceRoleKeyEarly = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
    if (playerMatch && supabaseUrlEarly && serviceRoleKeyEarly) {
      const adminEarly = createClient(supabaseUrlEarly, serviceRoleKeyEarly)
      const { data: tok } = await adminEarly
        .from('player_tokens')
        .select('player_id')
        .eq('token', playerMatch[2])
        .maybeSingle()
      authorized = !!tok && Number((tok as { player_id: number }).player_id) === Number(playerMatch[1])
    } else if (playerAuth.startsWith('Bearer ') && supabaseUrlEarly) {
      const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? ''
      const userClient = createClient(supabaseUrlEarly, anonKey, {
        global: { headers: { Authorization: playerAuth } },
      })
      const { data: userData } = await userClient.auth.getUser()
      authorized = !!userData?.user
    }
    if (!authorized) return jsonResponse(401, { error: 'Inicia sesion para importar datos de partida' })
  }

  const { searchParams } = new URL(req.url)
  const gameId = searchParams.get('gameId')
  const resource = searchParams.get('resource') ?? 'kd'

  if (!gameId || !/^\d+$/.test(gameId)) {
    return jsonResponse(400, { error: 'Invalid gameId' })
  }
  if (!Object.hasOwn(RESOURCES, resource)) {
    return jsonResponse(400, { error: `Unknown resource '${resource}' (kd|players|start-date|snapshot)` })
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResponse(500, { error: 'Supabase env missing' })
  }

  try {
    const cfg = createClient(supabaseUrl, serviceRoleKey)

    // ---- Rate limit GLOBAL: permiso atomico (1 cada 15s en todo el sitio) ----
    const { data: acquired, error: rlErr } = await cfg.rpc('api_import_acquire')
    if (rlErr) {
      return jsonResponse(500, { error: `rate limit check failed: ${rlErr.message}` })
    }
    if (!acquired) {
      return jsonResponse(429, { error: 'Rate limit: maximo 1 llamada cada 15 segundos (global)' }, {
        'Retry-After': String(RATE_LIMIT_SECONDS),
      })
    }

    // Token de la API externa (nekokoneko)
    const { data: tokRow, error: tokErr } = await cfg
      .from('push_config')
      .select('value')
      .eq('key', 'nekokoneko_token')
      .maybeSingle()
    if (tokErr) {
      return jsonResponse(500, { error: `token lookup failed: ${tokErr.message}` })
    }
    const bearerToken = tokRow?.value ?? null
    if (!bearerToken) {
      return jsonResponse(500, { error: 'missing nekokoneko_token in push_config' })
    }

    const target = RESOURCES[resource]
    let upstreamUrl = target.upstream(gameId)
    if (resource === 'players') {
      const allowed = new Set(['userID','playerID','username','mapName','nation','country','coalition','alliance','vps','accumulatedVps','provinces','status','kills','deaths','kdRatio','unitLosses','militaryScore','economicScore'])
      const fields = (searchParams.get('fields') ?? 'userID,username,alliance').split(',').map(x=>x.trim()).filter(x=>allowed.has(x))
      upstreamUrl += `?fields=${encodeURIComponent(fields.length?fields.join(','):'userID,username,alliance')}`
    }
    const accept = resource === 'kd'
      ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, */*'
      : 'application/json, */*'

    const resp = await fetch(upstreamUrl, {
      headers: { 'Accept': accept, 'Authorization': `Bearer ${bearerToken}` },
    })

    if (!resp.ok) {
      const text = await resp.text()
      return jsonResponse(502, { error: 'Upstream error', status: resp.status, detail: text })
    }

    // snapshot: NUNCA se devuelve crudo. Se parte en el servidor y solo
    // se responde la parte publica filtrada (sin password, sin `us`,
    // sin states 4/5/7/19/25). La parte admin no sale por GET.
    if (resource === 'snapshot') {
      const data = await resp.json()
      const { public: pub } = splitSnapshot(data)
      const s12 = (pub['12'] ?? {}) as Record<string, unknown>
      return jsonResponse(200, {
        ok: true,
        game_id: gameId,
        game_day: typeof s12.dayOfGame === 'number' ? s12.dayOfGame : null,
        public: pub,
      })
    }

    const body = await resp.arrayBuffer()

    return new Response(body, {
      headers: { ...corsHeaders, 'Content-Type': target.contentType },
    })
  } catch (err) {
    return jsonResponse(500, { error: (err as Error).message })
  }
  })();
  const origin = req.headers.get('origin');
  if (origin && isAllowedOrigin(origin)) res.headers.set('Access-Control-Allow-Origin', origin);
  return res;
});
