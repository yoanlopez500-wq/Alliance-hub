// externalGamesQueue.ts — cola de importación de registros deportivos por GID.
//
// El importador de registros (el que pide los datos a Manolo por el proxy)
// NO dispara todas las peticiones a la vez: arma una cola y procesa DE UNO
// EN UNO, en orden, con estado por GID (pendiente / en curso / hecho /
// fallido / ya obtenido hoy, con reintento manual de los fallidos), para
// cuidar la infraestructura de Manolo.
//
// LÍMITES CONFIRMADOS POR YOAN (6 dic 2026) — el freno se hace cumplir A
// NIVEL DE BASE DE DATOS (tabla `external_game_fetches` + función SQL
// `check_external_game_fetch` + acciones `check_fetch` / `record_fetch` de
// la edge function `admin-external-games`). El frontend NO decide si se
// puede pedir o no: solo muestra la cola, la última obtención y la cuenta
// atrás que dice el servidor. Saltarse el JS no sirve de nada, porque la
// DB es la que manda (UNIQUE (game_id, fetch_date) + chequeo en servidor).
//   - Manolo dijo: 10 s entre peticiones (mínimo que puso él).
//   - Yoan, más estricto para cuidar la infraestructura: 90 s entre
//     partidas distintas (1 petición cada minuto y medio) y UNA sola
//     obtención de registros por partida (por GID) al día.
//   - La cola usa los 90 s y el 1/día por GID, NO los 10 s. Los 10 s quedan
//     documentados aquí como el mínimo de Manolo, no como valor usable.
//   - El día se cuenta en hora de Nueva York (America/New_York), la zona
//     de Yoan: un GID pedido hoy no se puede volver a pedir hasta mañana
//     00:00 de Nueva York.
//
// La cola es agnóstica al endpoint: recibe un `fetcher(gameId)` y lo llama
// de uno en uno. Hoy el fetcher del panel es `fetchKdRows` (el importador
// K/D que ya existe en lib/apiImport.ts, por kd-excel-proxy). El endpoint
// de Manolo `/excel countries` (userID, username, victorypoints, kills,
// deaths, provinces won/lost, morale) aún no está conectado en el repo:
// cuando Yoan confirme cómo se llama, se cambia SOLO el fetcher que se le
// pasa a la cola; la cola, los estados y los reintentos no cambian.

export type QueueStatus = 'pendiente' | 'en curso' | 'hecho' | 'fallido' | 'ya obtenido hoy';

export interface QueueItem {
  /** GID de la partida. */
  gameId: string;
  /** Para mostrar en la tabla: "Campeonato de Élite · Mapa 1". */
  label: string;
  status: QueueStatus;
  /** Filas de registros que devolvió el fetcher (0 si aún no se pidió). */
  rows: number;
  /** Mensaje del último error, si falló. */
  error: string | null;
  attempts: number;
  /** Última obtención con éxito de este GID (ISO), o null si nunca. */
  lastFetchedAt: string | null;
  /** Próxima hora a la que se podrá volver a pedir este GID (ISO), o null. */
  nextAllowedAt: string | null;
  /** Motivo visible cuando el servidor/DB bloquea el GID. */
  note: string | null;
}

export interface QueueState {
  items: QueueItem[];
  running: boolean;
  /** Segundos de espera entre una petición y la siguiente. */
  intervalSeconds: number;
  /** Índice del ítem en curso, o -1. */
  currentIndex: number;
}

/** Lo que dijo Manolo: 10 s entre peticiones. Documentado, NO es el mínimo usable. */
export const MANOLO_MIN_INTERVAL_SECONDS = 10;
/** Política de Yoan (6 dic 2026): 90 s entre partidas distintas. */
export const DEFAULT_QUEUE_INTERVAL_SECONDS = 90;
/** El mínimo configurable es el de Yoan (90 s), no el de Manolo (10 s). */
export const MIN_QUEUE_INTERVAL_SECONDS = 90;
/** El "día" del límite 1/día por GID se cuenta en la zona horaria de Yoan. */
export const FETCH_DAY_TIMEZONE = 'America/New_York';

/** 'YYYY-MM-DD' de una fecha en hora de Nueva York. */
export function nyDateString(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: FETCH_DAY_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

/** Offset en ms de una zona horaria respecto a UTC en un instante dado. */
function tzOffsetMs(d: Date, timeZone: string): number {
  const inTz = new Date(d.toLocaleString('en-US', { timeZone }));
  const inUtc = new Date(d.toLocaleString('en-US', { timeZone: 'UTC' }));
  return inTz.getTime() - inUtc.getTime();
}

/** Convierte una hora de pared de Nueva York a instante UTC. */
function nyWallToUtc(year: number, month: number, day: number, hour = 0, minute = 0, second = 0): Date {
  const guess = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return new Date(guess.getTime() - tzOffsetMs(guess, FETCH_DAY_TIMEZONE));
}

/** ¿Ese GID ya se obtuvo hoy (día de Nueva York)? */
export function isFetchedToday(lastFetchedAt: string | null, now: Date = new Date()): boolean {
  if (!lastFetchedAt) return false;
  const last = new Date(lastFetchedAt);
  if (Number.isNaN(last.getTime())) return false;
  return nyDateString(last) === nyDateString(now);
}

/**
 * Próxima hora permitida para volver a pedir un GID: si se obtuvo hoy,
 * mañana 00:00 de Nueva York; si la última obtención fue hace menos de
 * 90 s, esa última + 90 s; si no, null (se puede pedir ya).
 */
export function nextAllowedAtFor(lastFetchedAt: string | null, now: Date = new Date()): string | null {
  if (!lastFetchedAt) return null;
  const last = new Date(lastFetchedAt);
  if (Number.isNaN(last.getTime())) return null;
  if (nyDateString(last) === nyDateString(now)) {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: FETCH_DAY_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const get = (t: string): number => Number(parts.find((p) => p.type === t)?.value ?? 0);
    const tomorrow = nyWallToUtc(get('year'), get('month'), get('day') + 1);
    return tomorrow.toISOString();
  }
  const plus90 = new Date(last.getTime() + MIN_QUEUE_INTERVAL_SECONDS * 1000);
  return plus90.getTime() > now.getTime() ? plus90.toISOString() : null;
}

export function buildQueue(events: { gameId: string; label: string; lastFetchedAt?: string | null }[]): QueueItem[] {
  return events.map((e) => ({
    gameId: e.gameId,
    label: e.label,
    status: 'pendiente',
    rows: 0,
    error: null,
    attempts: 0,
    lastFetchedAt: e.lastFetchedAt ?? null,
    nextAllowedAt: null,
    note: null,
  }));
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(() => resolve(), ms));

export interface QueueCallbacks {
  onUpdate: (items: QueueItem[]) => void;
  /** true mientras la cola debe seguir (para el botón Detener). */
  shouldContinue: () => boolean;
}

/** Lo que devuelve el chequeo del servidor (`check_fetch` en la edge function). */
export interface PrecheckResult {
  allowed: boolean;
  reason: 'ok' | 'ya_obtenido_hoy' | 'espera';
  /** Segundos que faltan cuando reason es 'espera'. */
  retryAfterSeconds: number;
  nextAllowedAt: string | null;
  lastFetchedAt: string | null;
}

export interface QueueOptions {
  /** Instante de referencia (para tests); por defecto, ahora. */
  now?: Date;
  /**
   * Chequeo en el servidor antes de cada petición. Si dice que el GID ya
   * se obtuvo hoy, el ítem se marca 'ya obtenido hoy' y NO se dispara la
   * petición. Si dice que faltan segundos (freno de 90 s), la cola espera
   * esos segundos y sigue: el servidor vuelve a comprobar al registrar.
   */
  precheck?: (gameId: string) => Promise<PrecheckResult>;
}

/**
 * Procesa la cola de uno en uno, en orden. Un fallo NO para la cola: el
 * ítem queda en 'fallido' con su error y se sigue con el siguiente; los
 * fallidos se reintentan a mano con `retryFailed`. Un GID ya obtenido hoy
 * NO se vuelve a pedir: queda en 'ya obtenido hoy' con su motivo, sin
 * gastar petición. Devuelve los ítems al terminar (o al detenerse).
 */
export async function runQueue(
  items: QueueItem[],
  fetcher: (gameId: string) => Promise<number>,
  intervalSeconds: number,
  callbacks: QueueCallbacks,
  sleepFn: (ms: number) => Promise<void> = sleep,
  options: QueueOptions = {},
): Promise<QueueItem[]> {
  const waitMs = Math.max(MIN_QUEUE_INTERVAL_SECONDS, intervalSeconds) * 1000;
  const now = options.now ?? new Date();
  const work: QueueItem[] = items.map((i) => ({ ...i }));
  let requested = false;
  for (let idx = 0; idx < work.length; idx++) {
    if (!callbacks.shouldContinue()) break;
    const item = work[idx];
    if (item.status === 'hecho') continue;
    // Freno 1/día por GID (el estado local ya lo sabe por `list`): no se
    // dispara la petición, el ítem queda marcado con su motivo.
    if (isFetchedToday(item.lastFetchedAt, now)) {
      item.status = 'ya obtenido hoy';
      item.nextAllowedAt = nextAllowedAtFor(item.lastFetchedAt, now);
      item.note = 'Ya se obtuvieron los registros de esta partida hoy. Se puede volver a pedir mañana.';
      callbacks.onUpdate(work.map((i) => ({ ...i })));
      continue;
    }
    // Chequeo en el servidor: la DB manda, el frontend solo lo refleja.
    // Si el chequeo falla (p. ej. función aún sin desplegar), NO se pide:
    // el freno vive en el servidor, sin su visto bueno no hay petición.
    let skipIntervalWait = false;
    if (options.precheck) {
      let pc: PrecheckResult;
      try {
        pc = await options.precheck(item.gameId);
      } catch (e) {
        item.status = 'fallido';
        item.error = e instanceof Error ? e.message : 'No se pudo comprobar el límite en el servidor';
        item.note = 'Sin chequeo del servidor no se pide a Manolo: revisa que la edge function esté desplegada.';
        callbacks.onUpdate(work.map((i) => ({ ...i })));
        continue;
      }
      if (!pc.allowed && pc.reason === 'ya_obtenido_hoy') {
        item.status = 'ya obtenido hoy';
        item.lastFetchedAt = pc.lastFetchedAt ?? item.lastFetchedAt;
        item.nextAllowedAt = pc.nextAllowedAt;
        item.note = 'El servidor dice que esta partida ya se obtuvo hoy. Se puede volver a pedir mañana.';
        callbacks.onUpdate(work.map((i) => ({ ...i })));
        continue;
      }
      if (!pc.allowed && pc.reason === 'espera') {
        const wait = Math.max(0, pc.retryAfterSeconds || 0) * 1000;
        if (wait > 0) await sleepFn(wait);
        // Ya se esperó lo que pedía el servidor: no se suma el intervalo.
        skipIntervalWait = true;
      }
    }
    if (requested && !skipIntervalWait) await sleepFn(waitMs);
    requested = true;
    if (!callbacks.shouldContinue()) break;
    item.status = 'en curso';
    item.attempts += 1;
    callbacks.onUpdate(work.map((i) => ({ ...i })));
    try {
      const rows = await fetcher(item.gameId);
      item.rows = rows;
      item.status = 'hecho';
      item.error = null;
      item.note = null;
      item.lastFetchedAt = now.toISOString();
      item.nextAllowedAt = nextAllowedAtFor(item.lastFetchedAt, now);
    } catch (e) {
      item.status = 'fallido';
      item.error = e instanceof Error ? e.message : 'Error desconocido';
    }
    callbacks.onUpdate(work.map((i) => ({ ...i })));
  }
  return work;
}

/** Devuelve solo los fallidos, listos para volver a encolarlos. */
export function retryFailed(items: QueueItem[]): QueueItem[] {
  return items
    .filter((i) => i.status === 'fallido')
    .map((i) => ({ ...i, status: 'pendiente' as QueueStatus, error: null, note: null }));
}
