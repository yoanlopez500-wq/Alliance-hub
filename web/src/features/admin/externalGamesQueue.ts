// externalGamesQueue.ts — cola de importación de registros deportivos por GID.
//
// El importador de registros (el que pide los datos a Manolo por el proxy)
// NO dispara todas las peticiones a la vez: arma una cola y procesa DE UNO
// EN UNO, en orden, con estado por GID (pendiente / en curso / hecho /
// fallido con reintento manual), para no saturar el proxy.
//
// LÍMITE DE MANOLO: pendiente de confirmar por Yoan (6 dic 2026). No hay
// ningún número registrado (peticiones/minuto, espera entre peticiones).
// Por eso el intervalo entre peticiones es un PARÁMETRO configurable:
//   - por defecto 20 s entre peticiones (conservador),
//   - mínimo 15 s: es el suelo del proxy que ya existe en el repo
//     (kd-excel-proxy: rate limit global 1 permiso cada 15 s, responde 429
//     con header Retry-After; apiImport.ts lo respeta con su cuenta atrás).
//   - el límite que Manolo le diga a Yoan, cuando lo confirme, se pone aquí
//     y en la guía (docs/GUIA-EVENTOS-EXTERNOS-JSON.md) sin tocar la lógica.
//
// La cola es agnóstica al endpoint: recibe un `fetcher(gameId)` y lo llama
// de uno en uno. Hoy el fetcher del panel es `fetchKdRows` (el importador
// K/D que ya existe en lib/apiImport.ts, por kd-excel-proxy). El endpoint
// de Manolo `/excel countries` (userID, username, victorypoints, kills,
// deaths, provinces won/lost, morale) aún no está conectado en el repo:
// cuando Yoan confirme cómo se llama, se cambia SOLO el fetcher que se le
// pasa a la cola; la cola, los estados y los reintentos no cambian.

export type QueueStatus = 'pendiente' | 'en curso' | 'hecho' | 'fallido';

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
}

export interface QueueState {
  items: QueueItem[];
  running: boolean;
  /** Segundos de espera entre una petición y la siguiente. */
  intervalSeconds: number;
  /** Índice del ítem en curso, o -1. */
  currentIndex: number;
}

export const DEFAULT_QUEUE_INTERVAL_SECONDS = 20;
export const MIN_QUEUE_INTERVAL_SECONDS = 15;

export function buildQueue(events: { gameId: string; label: string }[]): QueueItem[] {
  return events.map((e) => ({
    gameId: e.gameId,
    label: e.label,
    status: 'pendiente',
    rows: 0,
    error: null,
    attempts: 0,
  }));
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(() => resolve(), ms));

export interface QueueCallbacks {
  onUpdate: (items: QueueItem[]) => void;
  /** true mientras la cola debe seguir (para el botón Detener). */
  shouldContinue: () => boolean;
}

/**
 * Procesa la cola de uno en uno, en orden. Un fallo NO para la cola: el
 * ítem queda en 'fallido' con su error y se sigue con el siguiente; los
 * fallidos se reintentan a mano con `retryFailed`. Devuelve los ítems al
 * terminar (o al detenerse).
 */
export async function runQueue(
  items: QueueItem[],
  fetcher: (gameId: string) => Promise<number>,
  intervalSeconds: number,
  callbacks: QueueCallbacks,
  sleepFn: (ms: number) => Promise<void> = sleep,
): Promise<QueueItem[]> {
  const waitMs = Math.max(MIN_QUEUE_INTERVAL_SECONDS, intervalSeconds) * 1000;
  const work: QueueItem[] = items.map((i) => ({ ...i }));
  let first = true;
  for (let idx = 0; idx < work.length; idx++) {
    if (!callbacks.shouldContinue()) break;
    const item = work[idx];
    if (item.status === 'hecho') continue;
    if (!first) await sleepFn(waitMs);
    first = false;
    if (!callbacks.shouldContinue()) break;
    item.status = 'en curso';
    item.attempts += 1;
    callbacks.onUpdate(work.map((i) => ({ ...i })));
    try {
      const rows = await fetcher(item.gameId);
      item.rows = rows;
      item.status = 'hecho';
      item.error = null;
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
    .map((i) => ({ ...i, status: 'pendiente' as QueueStatus, error: null }));
}
