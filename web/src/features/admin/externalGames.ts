// externalGames.ts — validación y normalización COMPARTIDA del panel de
// eventos externos (/admin/eventos-externos).
//
// La MISMA validación la usan las dos vías de entrada del panel (JSON y
// formulario manual) y la edge function `admin-external-games` la vuelve a
// aplicar en el servidor: el navegador nunca es de fiar.
//
// Mapa a la base de datos (proyecto Supabase `Supremacy_proyect`):
//   external_games     → todo lo público (title, rules, payload...). Lectura
//                         anon solo si published = true. NUNCA lleva game_id.
//   external_game_data → UN SOLO game_id (GID) por evento, privado, sin
//                         lectura pública. PK = external_game_id.
// El GID nunca se mete en `payload` ni en ningún campo público.

export interface ExternalGamePayload {
  mode?: string;
  speed?: string;
  max_players?: number;
  registered_players?: number;
  badge?: string;
  prize?: string;
  featured?: boolean;
  map?: string;
  duration_days?: number;
  alliances?: number;
  starting_units?: string;
  discord_registration_url?: string;
  discord_announcements_url?: string;
  whatsapp_url?: string;
  [key: string]: unknown;
}

export interface ExternalGameForm {
  source: string;
  external_id: string;
  title: string;
  subtitle: string;
  description: string;
  rules: string[];
  image_url: string;
  contact_url: string;
  start_date: string | null;
  end_date: string | null;
  published: boolean;
  payload: ExternalGamePayload;
  /** GID de Supremacy (1-20 dígitos). null = sin GID. */
  game_id: string | null;
}

/** Lo que devuelve la validación: el evento normalizado o la lista de errores. */
export interface ValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  /** Evento normalizado, solo cuando ok = true. */
  event: ExternalGameForm | null;
  /** true cuando el JSON traía `game_id` (aunque sea null/vacío): en ese caso
   *  guardar BORRA el GID que hubiera guardado antes. Si no venía, se deja. */
  gameIdTouched: boolean;
}

export const EMPTY_FORM: ExternalGameForm = {
  source: 'batallon',
  external_id: '',
  title: '',
  subtitle: '',
  description: '',
  rules: [],
  image_url: '',
  contact_url: '',
  start_date: null,
  end_date: null,
  published: false,
  payload: {},
  game_id: null,
};

/** Ejemplo real y validado: Rey de los Pro, anuncio del 6 dic 2026 10:34. */
export const REY_DE_LOS_PRO_JSON = `{
  "source": "batallon",
  "external_id": "rey-de-los-pro-2026-12-11",
  "title": "REY DE LOS PRO",
  "subtitle": "Inscripciones · 100 jugadores · Velocidad x4 · Individual",
  "description": "Torneo individual del Batallón Supremacy. Premio al ganador: 15,000 Goldmark + 15 días Premium.",
  "rules": [
    "Expansión por continentes, hay que eliminar a todos los del continente para pasar a otro, islas libres",
    "Pactos de no agresión permitidos",
    "Prohibido compartir mapa y Derecho de Paso",
    "Prohibido Goldmark y cartas",
    "Prohibido exploits, pushing y multicuentas",
    "Máximo 2 héroes activos por jugador",
    "Todas las unidades especiales permitidas"
  ],
  "contact_url": "https://chat.whatsapp.com/IN82uAsyYJM0QOnExcijBG",
  "start_date": null,
  "end_date": null,
  "published": true,
  "payload": {
    "mode": "Individual",
    "badge": "INSCRIPCIONES",
    "speed": "x4",
    "max_players": 100,
    "registered_players": 64,
    "starting_units": "5 caballería, 5 blindados, 3 asalto",
    "prize": "15,000 Goldmark + 15 días Premium",
    "discord_registration_url": "https://discord.gg/yFGj2xDv35",
    "discord_announcements_url": "https://discord.gg/GYugKXca4V"
  },
  "game_id": null
}`;

/**
 * GIDs VERIFICADOS del chat de inscripción del Batallón (export 12.zip, 6 dic
 * 2026). No inventar ninguno más: lo que no está aquí es null / pendiente.
 * - Élite: 7 mapas, GIDs 10894382, 10894383, 10895045, 10896095, 10897586,
 *   10899199, 10900948 (mapas 1-7, en orden).
 * - Halloween: solo el Mapa 2 (10939181) está en ese chat; mapas 1, 3 y 4
 *   pendientes (null).
 * - Rey de los Pro: sin GID todavía (null).
 * - Masters of the Air: sin GID en ese chat (null).
 * - TAH / Torneo Alianzas Hispanas IV: el juego Guerreros vs Mort es
 *   10966686, pero NO se asigna solo: ese torneo tiene 32 alianzas y ese
 *   GID es una sola partida. Por confirmar con Yoan.
 */
export const VERIFIED_GIDS: Record<string, { map: number; gid: string }[]> = {
  'campeonato-de-elite': [
    { map: 1, gid: '10894382' },
    { map: 2, gid: '10894383' },
    { map: 3, gid: '10895045' },
    { map: 4, gid: '10896095' },
    { map: 5, gid: '10897586' },
    { map: 6, gid: '10899199' },
    { map: 7, gid: '10900948' },
  ],
  'juegos-del-batallon-halloween': [
    { map: 2, gid: '10939181' },
  ],
};

/** GID de la partida Guerreros Águila vs Mort Imperium (10966686). POR
 *  CONFIRMAR con Yoan antes de asignarlo a torneo-alianzas-hispanas-iv. */
export const TAH_GAME_ID_PENDING_CONFIRMATION = '10966686';

const SOURCE_RE = /^[a-z0-9_-]{2,40}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,119}$/;
const GAME_ID_RE = /^[0-9]{1,20}$/;
// Claves que huelen a lista de jugadores: jamás se guardan.
const PLAYER_LIST_KEY_RE = /(player|jugador|inscrit|registr|participante|miembro)/i;
const FORBIDDEN_PAYLOAD_KEYS = ['game_id', 'gameid', 'gid', 'password', 'clave'];

const s = (v: unknown, max: number): string =>
  typeof v === 'string' ? v.trim().slice(0, max) : '';

function isoOrNull(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v !== 'string' || Number.isNaN(Date.parse(v))) return 'INVALID';
  return new Date(v).toISOString();
}

/** Convierte rules: array de strings tal cual, o un texto largo partido por líneas. */
export function normalizeRules(
  input: unknown,
): { rules: string[]; converted: boolean; error: string | null } {
  if (Array.isArray(input)) {
    const rules = input.filter((r): r is string => typeof r === 'string')
      .map((r) => r.trim()).filter(Boolean).slice(0, 20);
    return { rules, converted: false, error: null };
  }
  if (typeof input === 'string') {
    const rules = input.split(/\r?\n/).map((r) => r.trim()).filter(Boolean).slice(0, 20);
    return { rules, converted: true, error: null };
  }
  if (input === undefined || input === null) return { rules: [], converted: false, error: null };
  return { rules: [], converted: false, error: 'rules debe ser un array de frases o un texto con una regla por línea' };
}

/** Rechaza cualquier lista de jugadores, venga donde venga. */
function findPlayerList(obj: Record<string, unknown>): string | null {
  for (const [k, v] of Object.entries(obj)) {
    if (Array.isArray(v) && v.length > 0 && PLAYER_LIST_KEY_RE.test(k)) return k;
  }
  return null;
}

/**
 * Valida y normaliza un objeto (del JSON pegado/subido o del formulario
 * manual). Devuelve el evento listo para guardar o los errores en español.
 */
export function validateExternalGame(input: unknown): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, errors: ['El JSON debe ser un objeto con los campos del evento'], warnings, event: null, gameIdTouched: false };
  }
  const raw = input as Record<string, unknown>;

  const playerKey = findPlayerList(raw);
  if (playerKey) {
    errors.push(
      `No se guarda la lista de jugadores: el campo "${playerKey}" trae inscritos con nombre/ID. ` +
      'Quítalo y deja solo el conteo en payload.registered_players.',
    );
  }

  const source = s(raw.source ?? 'batallon', 40).toLowerCase();
  if (!SOURCE_RE.test(source)) errors.push('source debe ser minúsculas, 2-40 caracteres (letras, números, - y _), p. ej. "batallon"');
  const externalId = s(raw.external_id ?? raw.externalId ?? '', 120);
  if (!SLUG_RE.test(externalId)) errors.push('external_id (slug) es obligatorio, sin espacios ni mayúsculas, p. ej. "rey-de-los-pro-2026-12-11"');

  const published = raw.published === true;
  let title = s(raw.title, 160);
  if (published && !title) errors.push('title es obligatorio cuando published es true');
  if (!published && !title && externalId) {
    title = `(sin publicar) ${externalId}`.slice(0, 160);
    warnings.push('Sin title y sin publicar: se guardará con el título provisional "(sin publicar) ..."');
  }
  const subtitle = s(raw.subtitle, 220);
  if (raw.subtitle && typeof raw.subtitle === 'string' && raw.subtitle.trim().length > 220) errors.push('subtitle pasa de 220 caracteres');
  const description = s(raw.description, 800);
  if (raw.description && typeof raw.description === 'string' && raw.description.trim().length > 800) errors.push('description pasa de 800 caracteres');
  const imageUrl = s(raw.image_url ?? raw.imageUrl ?? '', 600);
  const contactUrl = s(raw.contact_url ?? raw.contactUrl ?? '', 400);
  if (raw.contact_url && typeof raw.contact_url === 'string' && raw.contact_url.trim().length > 400) errors.push('contact_url pasa de 400 caracteres');

  const rulesRes = normalizeRules(raw.rules);
  if (rulesRes.error) errors.push(rulesRes.error);
  if (rulesRes.converted && rulesRes.rules.length > 0) {
    warnings.push(`rules venía como texto largo y se partió en ${rulesRes.rules.length} frases (una por línea)`);
  }

  const startDate = isoOrNull(raw.start_date ?? raw.startDate ?? null);
  const endDate = isoOrNull(raw.end_date ?? raw.endDate ?? null);
  if (startDate === 'INVALID') errors.push('start_date no es una fecha ISO válida (o déjala en null si el anuncio no da la hora)');
  if (endDate === 'INVALID') errors.push('end_date no es una fecha ISO válida');

  // Payload: objeto; solo conteo de inscritos, nunca lista.
  let payload: ExternalGamePayload = {};
  if (raw.payload !== undefined && raw.payload !== null) {
    if (typeof raw.payload !== 'object' || Array.isArray(raw.payload)) {
      errors.push('payload debe ser un objeto');
    } else {
      payload = { ...(raw.payload as ExternalGamePayload) };
      const payloadPlayerKey = findPlayerList(payload as Record<string, unknown>);
      if (payloadPlayerKey) errors.push(`payload no puede llevar lista de jugadores ("${payloadPlayerKey}"): solo el conteo en registered_players`);
      for (const k of FORBIDDEN_PAYLOAD_KEYS) {
        if (k in payload) {
          delete payload[k];
          warnings.push(`"${k}" no va en payload (es dato privado): se quitó, usa el campo game_id`);
        }
      }
      if (payload.registered_players !== undefined) {
        const n = payload.registered_players;
        if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) errors.push('payload.registered_players debe ser un número entero >= 0 (solo el conteo)');
      }
      if (payload.max_players !== undefined) {
        const n = payload.max_players;
        if (typeof n !== 'number' || !Number.isInteger(n) || n <= 0) errors.push('payload.max_players debe ser un número entero > 0');
      }
    }
  }

  // GID: un solo game_id por evento. `maps` con varios GIDs no cabe: una fila por mapa.
  let gameId: string | null = null;
  let gameIdTouched = false;
  if (Object.prototype.hasOwnProperty.call(raw, 'game_id') || Object.prototype.hasOwnProperty.call(raw, 'gameId')) {
    gameIdTouched = true;
    const g = raw.game_id ?? raw.gameId;
    if (g === null || g === '' || g === undefined) {
      gameId = null;
      warnings.push('game_id vacío: al guardar se BORRARÁ el GID que tuviera el evento');
    } else if (typeof g === 'string' && GAME_ID_RE.test(g.trim())) {
      gameId = g.trim();
    } else {
      errors.push('game_id (GID) debe ser solo dígitos, de 1 a 20 caracteres');
    }
  }
  if (Array.isArray(raw.maps)) {
    const gids = (raw.maps as unknown[])
      .map((m) => (m && typeof m === 'object' ? (m as Record<string, unknown>).gid ?? (m as Record<string, unknown>).game_id : null))
      .filter((g): g is string => typeof g === 'string' && g.trim() !== '');
    if (gids.length > 1) {
      errors.push(
        `El evento trae ${gids.length} GIDs (uno por mapa) y en la base solo cabe UNO por fila. ` +
        'Crea una fila por mapa con external_id distinto, p. ej. "campeonato-de-elite-mapa-1", "campeonato-de-elite-mapa-2".',
      );
    } else if (gids.length === 1 && !gameIdTouched) {
      if (GAME_ID_RE.test(gids[0].trim())) { gameId = gids[0].trim(); gameIdTouched = true; }
      else errors.push('El GID del mapa debe ser solo dígitos, de 1 a 20 caracteres');
    }
    if ((raw.maps as unknown[]).some((m) => m && typeof m === 'object' && ((m as Record<string, unknown>).password ?? (m as Record<string, unknown>).clave))) {
      warnings.push('La clave del mapa (BATALLON) no se guarda: es pública en los anuncios del Batallón y no hace falta en AllianceHub');
    }
  }
  if (Array.isArray(raw.game_ids) && raw.game_ids.length > 0) {
    errors.push('game_ids (varios GIDs) no cabe en una fila: crea una fila por mapa con external_id distinto');
  }

  if (errors.length > 0) return { ok: false, errors, warnings, event: null, gameIdTouched };
  return {
    ok: true,
    errors,
    warnings,
    gameIdTouched,
    event: {
      source, external_id: externalId, title, subtitle, description,
      rules: rulesRes.rules, image_url: imageUrl, contact_url: contactUrl,
      start_date: startDate === 'INVALID' ? null : startDate,
      end_date: endDate === 'INVALID' ? null : endDate,
      published, payload, game_id: gameId,
    },
  };
}

/** Parsea el texto JSON pegado y lo valida. Errores de sintaxis en español. */
export function parseExternalGameJson(text: string): ValidationResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'JSON inválido';
    return { ok: false, errors: [`JSON inválido: ${msg}`], warnings: [], event: null, gameIdTouched: false };
  }
  return validateExternalGame(parsed);
}

/** Del formulario manual al mismo objeto que valida el JSON. */
export function formToInput(form: ExternalGameForm): Record<string, unknown> {
  return { ...form };
}

/** De un evento guardado (listado/detalle) al formulario manual. */
export function eventToForm(
  row: { source: string; external_id: string; title: string; subtitle: string; description: string; rules: string[]; image_url: string; contact_url: string; start_date: string | null; end_date: string | null; published: boolean; payload: ExternalGamePayload },
  gameId: string | null,
): ExternalGameForm {
  return {
    source: row.source, external_id: row.external_id, title: row.title,
    subtitle: row.subtitle ?? '', description: row.description ?? '',
    rules: Array.isArray(row.rules) ? row.rules : [],
    image_url: row.image_url ?? '', contact_url: row.contact_url ?? '',
    start_date: row.start_date, end_date: row.end_date,
    published: row.published, payload: row.payload ?? {}, game_id: gameId,
  };
}
