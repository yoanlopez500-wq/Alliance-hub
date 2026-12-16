import { publicDb } from './api';
import { isMissingRpcError } from './notifications';

/**
 * Push — helpers compartidos por el toggle, el cartel de entrada, el chip
 * de la landing, el boton de prueba y la tarjeta de ultimo push.
 *
 * La suscripcion en si es Web Push estandar con VAPID (sin SDK de FCM en
 * el cliente): el navegador suscribe con la clave publica y la fila se
 * registra con la RPC notif_register_push, que liga la sesion de cuenta
 * (si la hay) y el jugador, y resuelve la alianza en el servidor: el
 * cliente nunca manda alliance_id como verdad.
 * El secreto del servidor (x-hook-secret) NUNCA sale del servidor: la
 * prueba se pide por la RPC request_push_test, que demuestra posesion del
 * endpoint y dispara push_notify() por pg_net (ver migracion
 * 20261130_push_subscribe_easy.sql).
 */

export const VAPID_PUBLIC_KEY = 'BA1T-hD8Im5qjcBoQG9hlMhQd_YelUyzfSDrvt2wn88DD9fZRmCgM7RhtlfaKaSMXY7gdlC23qaRGpyfcUdq7Y0';
export const PUSH_FLAG_KEY = 'ah_push_enabled';

/** Cartel de entrada: si dice "Ahora no", no molestar en 7 dias. */
export const PUSH_PROMPT_DISMISSED_KEY = 'ah_push_prompt_dismissed_at';
export const PUSH_PROMPT_SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;
/** Prueba: maximo 1 por minuto y endpoint (tambien lo impone el servidor). */
export const PUSH_TEST_SENT_KEY = 'ah_push_test_sent_at';
export const PUSH_TEST_COOLDOWN_MS = 60 * 1000;

export function isPushSupported(): boolean {
  return typeof navigator !== 'undefined' && 'serviceWorker' in navigator &&
    typeof window !== 'undefined' && 'PushManager' in window && 'Notification' in window;
}

export function urlB64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const arr = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
  return arr;
}

/**
 * El SW se registra al cargar la pagina; en la primera visita (o con cache
 * frio) puede tardar varios segundos, asi que se espera con reintentos en
 * lugar de un timeout fijo que fallaba en cargas lentas.
 */
export async function waitForSw(maxMs = 15000): Promise<ServiceWorkerRegistration> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('sw-ready-timeout')), maxMs);
    navigator.serviceWorker.ready.then(
      (registration) => { clearTimeout(timer); resolve(registration); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

// En Android los pasos de push pueden colgarse sin responder (Play Services
// ausente, red inestable, pestana en segundo plano). Un timeout por paso
// con mensaje claro evita el "no hace nada" percibido.
export function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout:${label}`)), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

export function friendlyPushError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (msg.startsWith('timeout:')) {
    const what = msg.split(':')[1];
    if (what === 'permiso') return 'El sistema no respondió a la petición de permiso. Recarga la página e inténtalo de nuevo.';
    if (what === 'sw') return 'El service worker no terminó de activarse. Recarga la página (tira hacia abajo) e inténtalo de nuevo.';
    if (what === 'suscripcion') return 'La suscripción push no respondió. En Android esto pasa sin Google Play Services o con datos móviles inestables; prueba con Wi‑Fi.';
    return 'La operación tardó demasiado. Inténtalo de nuevo.';
  }
  if (e instanceof DOMException) {
    if (e.name === 'NotAllowedError') return 'El navegador bloqueó la suscripción. Revisa que el permiso de notificaciones esté activado para la app.';
    if (e.name === 'NotSupportedError') return 'Este navegador no soporta push web (prueba con Chrome actualizado).';
    if (e.name === 'AbortError') return 'La suscripción fue cancelada. Inténtalo de nuevo.';
    if (e.name === 'NetworkError') return 'Fallo de red al contactar el servicio de push. Inténtalo con mejor conexión.';
  }
  if (msg.includes('sw-ready-timeout')) return 'El service worker no se activó. Recarga la app e inténtalo de nuevo.';
  return `Error inesperado: ${msg.slice(0, 120)}`;
}

/* ------------------------------- suscribir ------------------------------- */

export type PushStep = 'permiso' | 'sw' | 'suscripcion' | 'guardar';

export type SubscribeResult =
  | { ok: true; permission: NotificationPermission }
  | {
      ok: false;
      reason: 'denied' | 'dismissed' | 'blocked' | 'incomplete' | 'save_failed' | 'error';
      message: string;
      permission: NotificationPermission;
    };

export type RegisterPushResult = { ok: true } | { ok: false; message: string };

/**
 * Registra (o actualiza) la suscripcion de este navegador en el servidor
 * con notif_register_push: upsert por endpoint, liga auth.uid() si hay
 * sesion de cuenta y el jugador si se conoce. La alianza la resuelve el
 * servidor; p_section_id va a null porque AllianceHub no tiene secciones
 * (eso es del Panel).
 *
 * Si la RPC aun no esta desplegada y hay jugador, se cae al registro
 * anterior (sin alliance_id) para no dejar a nadie sin avisos durante el
 * despliegue. Sin jugador y sin RPC no hay forma segura de registrar.
 */
export async function registerPushEndpoint(
  endpoint: string,
  p256dh: string,
  auth: string,
  playerId: number | null,
): Promise<RegisterPushResult> {
  const { error } = await withTimeout<{ error: { code?: string; message: string } | null }>(
    Promise.resolve(publicDb.rpc('notif_register_push', {
      p_endpoint: endpoint,
      p_p256dh: p256dh,
      p_auth: auth,
      p_player_id: playerId,
      p_section_id: null,
    })),
    15000,
    'guardar',
  );
  if (!error) return { ok: true };
  if (!isMissingRpcError(error)) {
    return { ok: false, message: `No se pudo guardar la suscripción en el servidor (${error.message.slice(0, 80)}). Revisa tu conexión e inténtalo de nuevo.` };
  }
  if (!playerId) {
    return { ok: false, message: 'El registro de avisos para cuentas aún no está activo en el servidor. Entra también como jugador o inténtalo más tarde.' };
  }
  // Registro anterior, solo mientras llega la RPC. Nunca alliance_id.
  try { await publicDb.rpc('delete_push_subscription', { p_endpoint: endpoint }); } catch { /* no critico */ }
  const legacy = await withTimeout<{ error: { message: string } | null }>(
    Promise.resolve(publicDb.from('push_subscriptions').insert({
      endpoint,
      p256dh,
      auth,
      player_id: playerId,
    })),
    15000,
    'guardar',
  );
  if (legacy.error) {
    return { ok: false, message: `No se pudo guardar la suscripción en el servidor (${legacy.error.message.slice(0, 80)}). Revisa tu conexión e inténtalo de nuevo.` };
  }
  return { ok: true };
}

/** Re-registra la suscripcion local ya existente (liga cuenta/jugador). */
export async function registerExistingPush(playerId: number | null): Promise<boolean> {
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    const json = sub?.toJSON();
    if (!json?.endpoint || !json.keys?.p256dh || !json.keys?.auth) return false;
    const res = await registerPushEndpoint(json.endpoint, json.keys.p256dh, json.keys.auth, playerId);
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Pide el permiso (si hace falta) y suscribe este navegador. playerId
 * puede ser null si solo hay sesion de cuenta (admin/lider/oficial): la
 * RPC liga la cuenta igualmente.
 * Es el mismo flujo que hacia PushToggle.doSubscribe: se extrajo aqui para
 * que el cartel de entrada y el chip de la landing suscriban igual, con los
 * mismos timeouts y mensajes, sin duplicar la logica.
 */
export async function subscribePush(
  playerId: number | null,
  onStep?: (s: PushStep) => void,
): Promise<SubscribeResult> {
  const permission = (): NotificationPermission => {
    try { return Notification.permission; } catch { return 'default'; }
  };
  try {
    if (permission() === 'default') {
      onStep?.('permiso');
      const perm = await withTimeout(Notification.requestPermission(), 20000, 'permiso');
      if (perm !== 'granted') {
        return {
          ok: false,
          reason: perm === 'denied' ? 'denied' : 'dismissed',
          message: perm === 'denied'
            ? 'El sistema denegó el permiso. Sigue el asistente de abajo para desbloquearlo.'
            : 'Permiso no concedido. Inténtalo de nuevo cuando quieras.',
          permission: permission(),
        };
      }
    } else if (permission() !== 'granted') {
      return {
        ok: false,
        reason: 'blocked',
        message: 'El permiso está bloqueado. Sigue el asistente de abajo para desbloquearlo.',
        permission: permission(),
      };
    }

    onStep?.('sw');
    const reg = await withTimeout(waitForSw(), 20000, 'sw');

    onStep?.('suscripcion');
    const sub = await withTimeout(
      reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlB64ToUint8Array(VAPID_PUBLIC_KEY) as BufferSource,
      }),
      25000,
      'suscripcion',
    );
    const json = sub.toJSON();
    if (!json?.endpoint || !json.keys) {
      return {
        ok: false,
        reason: 'incomplete',
        message: 'El navegador devolvió una suscripción incompleta. Inténtalo de nuevo.',
        permission: permission(),
      };
    }

    onStep?.('guardar');
    const registered = await registerPushEndpoint(
      json.endpoint,
      json.keys.p256dh ?? '',
      json.keys.auth ?? '',
      playerId,
    );
    if (!registered.ok) {
      return {
        ok: false,
        reason: 'save_failed',
        message: registered.message,
        permission: permission(),
      };
    }
    localStorage.setItem(PUSH_FLAG_KEY, '1');
    return { ok: true, permission: permission() };
  } catch (e) {
    return { ok: false, reason: 'error', message: friendlyPushError(e), permission: permission() };
  }
}

/* ------------------------------- estado ---------------------------------- */

export type PushState = 'on' | 'off' | 'denied' | 'unsupported';

/** Endpoint de la suscripcion local de este navegador, si la hay. */
export async function getCurrentEndpoint(): Promise<string | null> {
  if (!isPushSupported()) return null;
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    return sub?.toJSON()?.endpoint ?? null;
  } catch {
    return null;
  }
}

/** Estado efectivo: permiso + suscripcion local. No toca el servidor. */
export async function getSubscriptionState(): Promise<PushState> {
  if (!isPushSupported()) return 'unsupported';
  let perm: NotificationPermission = 'default';
  try { perm = Notification.permission; } catch { return 'unsupported'; }
  if (perm === 'denied') return 'denied';
  if (perm !== 'granted') return 'off';
  const endpoint = await getCurrentEndpoint();
  return endpoint ? 'on' : 'off';
}

/* ------------------------- suscripcion muerta ---------------------------- */

/**
 * ¿Sigue viva en el servidor la suscripcion local? La Edge Function borra
 * los endpoints 404/410 al enviar (y el log lo confirma); si la fila ya no
 * existe, la suscripcion local esta muerta y hay que borrarla y preguntar
 * de nuevo. Si la RPC aun no esta desplegada devuelve 'unknown' y no se
 * hace nada: nunca romper la pagina por push.
 */
export async function checkSubscriptionAlive(): Promise<'alive' | 'dead' | 'unknown'> {
  const endpoint = await getCurrentEndpoint();
  if (!endpoint) return 'unknown';
  try {
    const { data, error } = await publicDb.rpc('check_push_subscription', { p_endpoint: endpoint });
    if (error) return 'unknown';
    return data === true ? 'alive' : 'dead';
  } catch {
    return 'unknown';
  }
}

/** Borra la suscripcion local del navegador y el flag local. */
export async function clearLocalSubscription(): Promise<void> {
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) await sub.unsubscribe();
  } catch { /* noop */ }
  try { localStorage.removeItem(PUSH_FLAG_KEY); } catch { /* noop */ }
}

/* --------------------------- ultimo push (SW) ---------------------------- */

export interface LastPush {
  at: string;
  title: string;
  tag?: string | null;
}

/**
 * Lee el ultimo push que guardo el SW en IndexedDB (ah-push-debug,
 * mensaje GET_LAST_PUSH). Antes ninguna UI lo leia (H6). Devuelve null si
 * el SW aun no controla la pagina o no ha llegado ningun push.
 */
export async function getLastPush(timeoutMs = 5000): Promise<LastPush | null> {
  if (!('serviceWorker' in navigator)) return null;
  try {
    const reg = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error('timeout')), timeoutMs)),
    ]);
    const sw = reg.active ?? navigator.serviceWorker.controller;
    if (!sw) return null;
    return await new Promise((resolve) => {
      const ch = new MessageChannel();
      const t = setTimeout(() => resolve(null), timeoutMs);
      ch.port1.onmessage = (e) => {
        clearTimeout(t);
        const v = e.data as LastPush | null;
        resolve(v && typeof v === 'object' && v.at ? v : null);
      };
      try {
        sw.postMessage('GET_LAST_PUSH', [ch.port2]);
      } catch {
        clearTimeout(t);
        resolve(null);
      }
    });
  } catch {
    return null;
  }
}

/* ------------------------------ prueba push ------------------------------ */

export type TestPushResult =
  | { ok: true }
  | {
      ok: false;
      reason: 'no_subscription' | 'rate_limited' | 'not_deployed' | 'error';
      message: string;
    };

/**
 * Pide una push de prueba solo a este navegador, por la RPC
 * request_push_test (el cliente no puede llamar a push-notify directo:
 * exige x-hook-secret, que solo vive en push_config con service role).
 * La prueba se demuestra por posesion del endpoint: la RPC solo envia al
 * endpoint que el propio navegador le pasa, y como maximo 1 por minuto.
 */
export async function requestPushTest(): Promise<TestPushResult> {
  const endpoint = await getCurrentEndpoint();
  if (!endpoint) {
    return {
      ok: false,
      reason: 'no_subscription',
      message: 'No hay suscripción activa en este navegador. Activa primero el toggle de arriba.',
    };
  }
  try {
    const { error } = await publicDb.rpc('request_push_test', { p_endpoint: endpoint });
    if (error) {
      const msg = (error.message ?? '') as string;
      const code = (error as { code?: string }).code ?? '';
      if (/rate_limited/i.test(msg)) {
        return {
          ok: false,
          reason: 'rate_limited',
          message: 'Ya pediste una prueba hace menos de 1 minuto. Espera un poco e inténtalo de nuevo.',
        };
      }
      if (/no_subscription/i.test(msg)) {
        return {
          ok: false,
          reason: 'no_subscription',
          message: 'El servidor no tiene tu suscripción (puede que se haya limpiado por obsoleta). Desactiva y vuelve a activar el toggle de arriba.',
        };
      }
      if (code === 'PGRST202' || /could not find the function/i.test(msg)) {
        return {
          ok: false,
          reason: 'not_deployed',
          message: 'La vía de prueba aún no está activada en el servidor: falta aplicar la migración 20261130_push_subscribe_easy.sql y redesplegar la Edge Function push-notify.',
        };
      }
      return { ok: false, reason: 'error', message: msg.slice(0, 160) || 'Error desconocido al pedir la prueba.' };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: 'error', message: friendlyPushError(e) };
  }
}

/* --------------------- reparación automática --------------------------- */

export type HealResult =
  | { state: 'on'; healed: boolean }
  | { state: 'off' | 'denied' | 'unsupported' | 'broken'; healed: false; message?: string };

/**
 * Repara la suscripción al abrir la app. Caso real (16 dic 2026): el
 * permiso de Chrome seguía concedido y la UI decía «activadas», pero en
 * el servidor no había fila para el jugador (la suscripción vieja se
 * limpió como obsoleta o nunca se re-registró ligada a la identidad), así
 * que el despachador omitía el push con «sin suscripción».
 *
 * Reglas:
 * - Solo actúa si el permiso ya está concedido (nunca pide diálogo).
 * - Si hay suscripción local, la re-registra en el servidor (upsert por
 *   endpoint: resucita la fila y la liga a jugador/cuenta actuales).
 * - Si no hay suscripción local pero el usuario las tenía activadas
 *   (flag local), la regenera en silencio.
 * - Si el usuario las apagó a propósito (sin suscripción y sin flag),
 *   no toca nada: su decisión manda.
 * Devuelve 'on' solo si el servidor aceptó el registro.
 */
export async function healPushSubscription(playerId: number | null): Promise<HealResult> {
  if (!isPushSupported()) return { state: 'unsupported', healed: false };
  let perm: NotificationPermission;
  try { perm = Notification.permission; } catch { return { state: 'unsupported', healed: false }; }
  if (perm === 'denied') return { state: 'denied', healed: false };
  if (perm !== 'granted') return { state: 'off', healed: false };
  try {
    const reg = await withTimeout(waitForSw(), 15000, 'sw');
    const existing = await reg.pushManager.getSubscription();
    if (existing) {
      const ok = await registerExistingPush(playerId);
      if (ok) {
        try { localStorage.setItem(PUSH_FLAG_KEY, '1'); } catch { /* noop */ }
        return { state: 'on', healed: false };
      }
      return { state: 'broken', healed: false, message: 'No se pudo confirmar tu suscripción en el servidor.' };
    }
    let wanted = false;
    try { wanted = localStorage.getItem(PUSH_FLAG_KEY) === '1'; } catch { /* noop */ }
    if (!wanted) return { state: 'off', healed: false };
    const res = await subscribePush(playerId);
    if (res.ok) return { state: 'on', healed: true };
    return { state: 'broken', healed: false, message: res.message };
  } catch (e) {
    return { state: 'broken', healed: false, message: friendlyPushError(e) };
  }
}
