// admin-external-games — CRUD de eventos externos para el panel admin
// (/admin/eventos-externos). NO sustituye a partner-game-sync (push del
// Batallón): es la vía MANUAL de Yoan cuando Alejandro no publica.
//
// Por qué una edge function y no escribir directo desde el navegador:
// la migración 20261129_external_games.sql NO da insert/update/delete a
// anon/authenticated en external_games, y external_game_data no tiene
// ninguna política ni grants (solo service role). El navegador con la anon
// key no puede guardar nada aquí aunque el usuario sea admin: RLS lo niega.
// Esta función entra con service role y verifica que quien llama es staff
// real (admin_users activo). Fase 5 (2 ene 2027): manda staff_role
// efectivo (dual líder+event entra; role legacy solo si no hay
// staff_role). Moderador: solo 'list' sin GID ni fetch_state; operar
// (get/save/delete/check_fetch/record_fetch) es de event/super.
//
// Acciones (body JSON, siempre con JWT de Supabase Auth en Authorization):
//   { action: 'list' }                        → eventos + has_game_id (sin el valor) + fetch_state por GID
//   { action: 'get', source, external_id }    → evento + game_id (detalle admin)
//   { action: 'save', event: {...} }          → upsert por (source, external_id)
//   { action: 'delete', source, external_id } → borra (la FK en cascada borra el GID)
//   { action: 'check_fetch', game_id }        → ¿se puede pedir este GID ahora? Decide la DB.
//   { action: 'record_fetch', game_id, ... }  → registra una obtención con éxito (reclama el día).
// El game_id NUNCA sale en 'list' ni en ninguna vista pública: solo en 'get'.
//
// FRENO DE OBTENCIONES (Yoan, 6 dic 2026) — se hace cumplir AQUÍ y en la
// BD (tabla external_game_fetches + función check_external_game_fetch,
// migración 20261206_external_game_fetches.sql), NO en el frontend:
// Manolo pide 10 s entre peticiones; Yoan es más estricto: 90 s entre
// partidas distintas y 1 sola obtención por partida (GID) al día (día de
// Nueva York). El frontend solo muestra la cola y la cuenta atrás.
// Antes de pedir a Manolo hay que llamar a `check_fetch`; después de
// pedir con éxito, a `record_fetch`. El futuro endpoint de importación
// (que aún no existe) debe usar estas dos acciones: es el que pedirá de
// verdad a Manolo, y la DB es la que manda aunque alguien se salte el panel.

import { createClient } from 'jsr:@supabase/supabase-js@2'

const corsHeaders = {
  'Access-Control-Allow-Origin': 'https://alliancehub.app',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Expose-Headers': 'Retry-After',
}
// L2 (3 dic 2026): CORS ya no es '*'. Solo estos orígenes.
const ALLOWED_ORIGINS = [
  'https://alliancehub.app',
  'https://tactics.alliancehub.app',
  'http://localhost:5173',
  'http://localhost:3000',
]

const STAFF_ROLES = ['superadmin', 'event_admin', 'moderator']
const SOURCE_RE = /^[a-z0-9_-]{2,40}$/
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,119}$/
const GAME_ID_RE = /^[0-9]{1,20}$/
const PLAYER_LIST_KEY_RE = /(player|jugador|inscrit|registr|participante|miembro)/i
const FORBIDDEN_PAYLOAD_KEYS = ['game_id', 'gameid', 'gid', 'password', 'clave']

function cors(origin: string | null): Record<string, string> {
  const allow = origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0]
  return { ...corsHeaders, 'Access-Control-Allow-Origin': allow }
}

function json(body: Record<string, unknown>, status = 200, origin: string | null = null, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors(origin), 'Content-Type': 'application/json', ...extraHeaders },
  })
}

/** 'YYYY-MM-DD' de una fecha en hora de Nueva York (el "día" del límite 1/día). */
const nyDateStr = (d: Date): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d)

type FetchCheck = {
  allowed: boolean
  reason: 'ok' | 'ya_obtenido_hoy' | 'espera'
  retry_after_seconds: number
  next_allowed_at: string | null
  last_fetched_at: string | null
}

type AdminRow = { id: string; role: string; staff_role: string | null; status: string; display_name: string | null }

async function getStaff(
  supa: ReturnType<typeof createClient>,
  req: Request,
): Promise<{ admin: AdminRow } | { error: Response }> {
  const origin = req.headers.get('origin')
  const m = (req.headers.get('authorization') ?? '').match(/^Bearer (.+)$/)
  if (!m) return { error: json({ error: 'Falta sesión de admin' }, 401, origin) }
  const { data, error } = await supa.auth.getUser(m[1])
  if (error || !data?.user) return { error: json({ error: 'Sesión inválida' }, 401, origin) }
  const { data: admin, error: adminErr } = await supa
    .from('admin_users')
    .select('id, role, staff_role, status, display_name')
    .eq('id', data.user.id)
    .eq('status', 'active')
    .maybeSingle()
  if (adminErr || !admin) return { error: json({ error: 'Sin cuenta de admin activa' }, 403, origin) }
  const row = admin as AdminRow
  const effective = row.staff_role ?? (STAFF_ROLES.includes(row.role) ? row.role : null)
  if (!effective || !STAFF_ROLES.includes(effective)) {
    return { error: json({ error: 'Se requiere rol de staff' }, 403, origin) }
  }
  return { admin: { ...row, staff_role: effective } }
}

const s = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const iso = (v: unknown): string | null =>
  v === null || v === undefined || v === '' ? null
    : typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : 'INVALID'

function normalizeRules(input: unknown): { rules: string[]; error: string | null } {
  if (Array.isArray(input)) {
    return { rules: input.filter((r): r is string => typeof r === 'string').map((r) => r.trim()).filter(Boolean).slice(0, 20), error: null }
  }
  if (typeof input === 'string') {
    return { rules: input.split(/\r?\n/).map((r) => r.trim()).filter(Boolean).slice(0, 20), error: null }
  }
  if (input === undefined || input === null) return { rules: [], error: null }
  return { rules: [], error: 'rules debe ser un array de frases o un texto con una regla por línea' }
}

// Misma validación que web/src/features/admin/externalGames.ts: si cambias
// una, cambia la otra. El servidor manda; el cliente solo es UX.
function validateEvent(raw: unknown): { ok: true; event: Record<string, unknown>; gameId: string | null; gameIdTouched: boolean } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'El evento debe ser un objeto' }
  const r = raw as Record<string, unknown>
  for (const [k, v] of Object.entries(r)) {
    if (Array.isArray(v) && v.length > 0 && PLAYER_LIST_KEY_RE.test(k)) {
      return { ok: false, error: `No se guarda la lista de jugadores ("${k}"): deja solo el conteo en payload.registered_players` }
    }
  }
  const source = s(r.source ?? 'batallon', 40).toLowerCase()
  if (!SOURCE_RE.test(source)) return { ok: false, error: 'source inválido' }
  const externalId = s(r.external_id ?? r.externalId ?? '', 120)
  if (!SLUG_RE.test(externalId)) return { ok: false, error: 'external_id (slug) obligatorio, sin espacios ni mayúsculas' }
  const published = r.published === true
  let title = s(r.title, 160)
  if (published && !title) return { ok: false, error: 'title es obligatorio cuando published es true' }
  if (!title) title = `(sin publicar) ${externalId}`.slice(0, 160)
  if (typeof r.subtitle === 'string' && r.subtitle.trim().length > 220) return { ok: false, error: 'subtitle pasa de 220 caracteres' }
  if (typeof r.description === 'string' && r.description.trim().length > 800) return { ok: false, error: 'description pasa de 800 caracteres' }
  if (typeof r.contact_url === 'string' && r.contact_url.trim().length > 400) return { ok: false, error: 'contact_url pasa de 400 caracteres' }
  const rulesRes = normalizeRules(r.rules)
  if (rulesRes.error) return { ok: false, error: rulesRes.error }
  const startDate = iso(r.start_date ?? r.startDate ?? null)
  const endDate = iso(r.end_date ?? r.endDate ?? null)
  if (startDate === 'INVALID') return { ok: false, error: 'start_date no es una fecha ISO válida' }
  if (endDate === 'INVALID') return { ok: false, error: 'end_date no es una fecha ISO válida' }
  let payload: Record<string, unknown> = {}
  if (r.payload !== undefined && r.payload !== null) {
    if (typeof r.payload !== 'object' || Array.isArray(r.payload)) return { ok: false, error: 'payload debe ser un objeto' }
    payload = { ...(r.payload as Record<string, unknown>) }
    for (const [k, v] of Object.entries(payload)) {
      if (Array.isArray(v) && v.length > 0 && PLAYER_LIST_KEY_RE.test(k)) {
        return { ok: false, error: `payload no puede llevar lista de jugadores ("${k}")` }
      }
    }
    for (const k of FORBIDDEN_PAYLOAD_KEYS) delete payload[k]
    if (payload.registered_players !== undefined) {
      const n = payload.registered_players
      if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) return { ok: false, error: 'payload.registered_players debe ser entero >= 0' }
    }
  }
  let gameId: string | null = null
  let gameIdTouched = false
  if (Object.hasOwn(r, 'game_id') || Object.hasOwn(r, 'gameId')) {
    gameIdTouched = true
    const g = r.game_id ?? r.gameId
    if (g === null || g === '' || g === undefined) gameId = null
    else if (typeof g === 'string' && GAME_ID_RE.test(g.trim())) gameId = g.trim()
    else return { ok: false, error: 'game_id (GID) debe ser solo dígitos, de 1 a 20 caracteres' }
  }
  if (Array.isArray(r.maps)) {
    const gids = (r.maps as unknown[])
      .map((m) => (m && typeof m === 'object' ? (m as Record<string, unknown>).gid ?? (m as Record<string, unknown>).game_id : null))
      .filter((g): g is string => typeof g === 'string' && g.trim() !== '')
    if (gids.length > 1) {
      return { ok: false, error: `El evento trae ${gids.length} GIDs y solo cabe UNO por fila: crea una fila por mapa (p. ej. "campeonato-de-elite-mapa-1")` }
    }
    if (gids.length === 1 && !gameIdTouched) {
      if (GAME_ID_RE.test(gids[0].trim())) { gameId = gids[0].trim(); gameIdTouched = true }
      else return { ok: false, error: 'El GID del mapa debe ser solo dígitos, de 1 a 20 caracteres' }
    }
  }
  if (Array.isArray(r.game_ids) && r.game_ids.length > 0) {
    return { ok: false, error: 'game_ids (varios GIDs) no cabe en una fila: crea una fila por mapa' }
  }
  return {
    ok: true,
    gameId,
    gameIdTouched,
    event: {
      source,
      external_id: externalId,
      title,
      subtitle: s(r.subtitle, 220),
      description: s(r.description, 800),
      rules: rulesRes.rules,
      image_url: s(r.image_url ?? r.imageUrl ?? '', 600),
      contact_url: s(r.contact_url ?? r.contactUrl ?? '', 400),
      start_date: startDate,
      end_date: endDate,
      published,
      payload,
    },
  }
}

Deno.serve(async (req) => {
  const origin = req.headers.get('origin')
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors(origin) })
  if (req.method !== 'POST') return json({ error: 'Método no permitido' }, 405, origin)

  const supa = createClient(
    Deno.env.get('SUPABASE_URL') ?? '',
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    { auth: { autoRefreshToken: false, persistSession: false } },
  )
  const staff = await getStaff(supa, req)
  if ('error' in staff) return staff.error
  const { admin } = staff

  let body: Record<string, unknown>
  try {
    body = (await req.json()) as Record<string, unknown>
  } catch {
    return json({ error: 'Body JSON inválido' }, 400, origin)
  }

  const audit = async (action: string, rowId: string, oldData: unknown, newData: unknown) => {
    try {
      await supa.from('admin_audit_log').insert({
        actor_id: admin.id,
        actor_name: admin.display_name,
        action,
        table_name: 'external_games',
        row_id: rowId,
        old_data: oldData ?? null,
        new_data: newData ?? null,
      })
    } catch (e) {
      console.error('audit warning:', e)
    }
  }

  const action = body.action
  const canOperate = admin.staff_role === 'superadmin' || admin.staff_role === 'event_admin'
  if (!canOperate && action !== 'list') {
    return json({ error: 'Solo staff de eventos opera eventos externos' }, 403, origin)
  }

  // ---- list: todos los eventos (publicados o no) + si tienen GID (sí/no, sin el valor)
  // + estado de obtenciones por GID (última obtención y si ya se obtuvo hoy,
  // para que el panel solo MUESTRE la cola: la decisión la toma check_fetch).
  if (action === 'list') {
    const { data: rows, error } = await supa
      .from('external_games')
      .select('id, source, external_id, title, subtitle, description, rules, image_url, contact_url, start_date, end_date, published, payload, created_at, updated_at')
      .order('start_date', { ascending: false, nullsFirst: false })
    if (error) return json({ error: 'No se pudo listar los eventos' }, 500, origin)
    const { data: gids } = await supa.from('external_game_data').select('external_game_id')
    const withGid = new Set(((gids ?? []) as { external_game_id: string }[]).map((g) => g.external_game_id))
    // Si la migración 20261206 aún no está aplicada, la tabla no existe:
    // el listado sigue funcionando y fetch_state queda vacío.
    const fetchState: Record<string, { last_fetched_at: string; fetched_today: boolean }> = {}
    const { data: fetches } = await supa
      .from('external_game_fetches')
      .select('game_id, fetched_at').eq('status', 'hecho').order('fetched_at', { ascending: false })
    const todayNy = nyDateStr(new Date())
    for (const f of (fetches ?? []) as { game_id: string; fetched_at: string }[]) {
      if (!fetchState[f.game_id]) {
        fetchState[f.game_id] = {
          last_fetched_at: f.fetched_at,
          fetched_today: nyDateStr(new Date(f.fetched_at)) === todayNy,
        }
      }
    }
    return json({
      events: (rows ?? []).map((r) => ({ ...(r as Record<string, unknown>), has_game_id: withGid.has((r as { id: string }).id) })),
      // Moderador: sin fetch_state (las claves son GIDs privados).
      fetch_state: canOperate ? fetchState : {},
    }, 200, origin)
  }

  // ---- get: un evento + su GID (solo detalle admin; el listado nunca lo trae)
  if (action === 'get') {
    const source = s(body.source, 40).toLowerCase()
    const externalId = s(body.external_id, 120)
    const { data: row, error } = await supa
      .from('external_games')
      .select('id, source, external_id, title, subtitle, description, rules, image_url, contact_url, start_date, end_date, published, payload')
      .eq('source', source).eq('external_id', externalId).maybeSingle()
    if (error) return json({ error: 'No se pudo cargar el evento' }, 500, origin)
    if (!row) return json({ error: 'Evento no encontrado' }, 404, origin)
    const { data: gidRow } = await supa
      .from('external_game_data').select('game_id').eq('external_game_id', (row as { id: string }).id).maybeSingle()
    return json({ event: row, game_id: (gidRow as { game_id: string } | null)?.game_id ?? null }, 200, origin)
  }

  // ---- check_fetch: ¿se puede pedir este GID ahora? Decide la BD
  // (función check_external_game_fetch). Devuelve 200 siempre con la
  // decisión; si hay que esperar, además header Retry-After con los
  // segundos que faltan. El futuro endpoint de importación debe llamar
  // aquí ANTES de pedir a Manolo y traducir allowed:false + reason
  // 'espera' en un 429; 'ya_obtenido_hoy' no se reintenta hoy.
  if (action === 'check_fetch') {
    const gameId = s(body.game_id ?? body.gameId ?? '', 20)
    if (!GAME_ID_RE.test(gameId)) return json({ error: 'game_id (GID) debe ser solo dígitos, de 1 a 20 caracteres' }, 400, origin)
    const { data, error } = await supa.rpc('check_external_game_fetch', { p_game_id: gameId })
    if (error) return json({ error: 'No se pudo comprobar el límite de obtención (¿migración 20261206 aplicada?)' }, 500, origin)
    const row = (Array.isArray(data) ? data[0] : data) as FetchCheck | undefined
    if (!row) return json({ error: 'Sin respuesta del control de obtenciones' }, 500, origin)
    const headers = row.reason === 'espera' ? { 'Retry-After': String(row.retry_after_seconds ?? 90) } : {}
    return json({
      allowed: row.allowed,
      reason: row.reason,
      retry_after_seconds: row.retry_after_seconds ?? 0,
      next_allowed_at: row.next_allowed_at,
      last_fetched_at: row.last_fetched_at,
    }, 200, origin, headers)
  }

  // ---- record_fetch: registra una obtención con éxito (reclama el día).
  // Vuelve a comprobar el freno en el servidor antes de insertar: si el
  // GID ya se obtuvo hoy, no inserta nada (el índice único parcial es el
  // último candado; si dos procesos llegan a la vez, uno falla con 23505
  // y se responde ya_obtenido_hoy). Los fallos NO se registran: no
  // consumen el día, para poder reintentarlo a mano el mismo día.
  if (action === 'record_fetch') {
    const gameId = s(body.game_id ?? body.gameId ?? '', 20)
    if (!GAME_ID_RE.test(gameId)) return json({ error: 'game_id (GID) debe ser solo dígitos, de 1 a 20 caracteres' }, 400, origin)
    const status = body.status === 'fallido' ? 'fallido' : 'hecho'
    if (status === 'fallido') {
      return json({ ok: true, recorded: false, note: 'Los fallos no se registran: no consumen el día.' }, 200, origin)
    }
    const rows = typeof body.rows === 'number' && Number.isFinite(body.rows) && body.rows >= 0 ? Math.floor(body.rows) : 0
    const externalGameId = typeof body.external_game_id === 'string' && body.external_game_id ? body.external_game_id : null
    const { data: chk, error: chkErr } = await supa.rpc('check_external_game_fetch', { p_game_id: gameId })
    if (chkErr) return json({ error: 'No se pudo comprobar el límite de obtención (¿migración 20261206 aplicada?)' }, 500, origin)
    const chkRow = (Array.isArray(chk) ? chk[0] : chk) as FetchCheck | undefined
    if (chkRow && !chkRow.allowed) {
      if (chkRow.reason === 'espera') {
        return json({ ok: false, error: 'espera', retry_after_seconds: chkRow.retry_after_seconds ?? 90, next_allowed_at: chkRow.next_allowed_at }, 200, origin, { 'Retry-After': String(chkRow.retry_after_seconds ?? 90) })
      }
      return json({ ok: false, error: 'ya_obtenido_hoy', next_allowed_at: chkRow.next_allowed_at }, 200, origin)
    }
    const { data, error } = await supa
      .from('external_game_fetches')
      .insert({ external_game_id: externalGameId, game_id: gameId, status, rows })
      .select('id, fetched_at, fetch_date')
      .single()
    if (error) {
      if ((error as { code?: string }).code === '23505') {
        return json({ ok: false, error: 'ya_obtenido_hoy', note: 'Ese GID ya se obtuvo hoy (la BD lo impide).' }, 200, origin)
      }
      return json({ error: 'No se pudo registrar la obtención' }, 500, origin)
    }
    return json({ ok: true, recorded: true, ...(data as Record<string, unknown>) }, 200, origin)
  }

  // ---- save: upsert por (source, external_id) + GID aparte solo si venía
  if (action === 'save') {
    const v = validateEvent(body.event)
    if (!v.ok) return json({ error: v.error }, 400, origin)
    const now = new Date().toISOString()
    const { data: existing, error: selErr } = await supa
      .from('external_games').select('id').eq('source', v.event.source).eq('external_id', v.event.external_id).maybeSingle()
    if (selErr) return json({ error: 'No se pudo buscar el evento' }, 500, origin)
    let id: string
    if (existing) {
      const { error } = await supa.from('external_games')
        .update({ ...v.event, updated_at: now }).eq('id', (existing as { id: string }).id)
      if (error) return json({ error: 'No se pudo actualizar el evento' }, 500, origin)
      id = (existing as { id: string }).id
      await audit('external_game_update', id, null, v.event)
    } else {
      const { data, error } = await supa.from('external_games')
        .insert({ ...v.event, updated_at: now }).select('id').single()
      if (error) return json({ error: 'No se pudo crear el evento' }, 500, origin)
      id = (data as { id: string }).id
      await audit('external_game_create', id, null, v.event)
    }
    if (v.gameIdTouched) {
      if (v.gameId) {
        await supa.from('external_game_data').delete().eq('external_game_id', id)
        const { error } = await supa.from('external_game_data')
          .insert({ external_game_id: id, game_id: v.gameId, updated_at: now })
        if (error) return json({ error: 'Evento guardado, pero no se pudo guardar el GID' }, 500, origin)
      } else {
        const { error } = await supa.from('external_game_data').delete().eq('external_game_id', id)
        if (error) return json({ error: 'Evento guardado, pero no se pudo borrar el GID' }, 500, origin)
      }
    }
    return json({ ok: true, id, published: v.event.published, has_game_id: v.gameIdTouched ? !!v.gameId : undefined }, 200, origin)
  }

  // ---- delete: borra la fila; la FK en cascada borra su GID
  if (action === 'delete') {
    const source = s(body.source, 40).toLowerCase()
    const externalId = s(body.external_id, 120)
    if (!source || !externalId) return json({ error: 'Faltan source y external_id' }, 400, origin)
    const { data: row } = await supa.from('external_games')
      .select('id').eq('source', source).eq('external_id', externalId).maybeSingle()
    if (!row) return json({ error: 'Evento no encontrado' }, 404, origin)
    const { error } = await supa.from('external_games').delete().eq('id', (row as { id: string }).id)
    if (error) return json({ error: 'No se pudo borrar el evento' }, 500, origin)
    await audit('external_game_delete', (row as { id: string }).id, row, null)
    return json({ ok: true }, 200, origin)
  }

  return json({ error: `Acción desconocida: ${String(action ?? '')}` }, 400, origin)
})
