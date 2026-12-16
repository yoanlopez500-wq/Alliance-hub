import { publicDb, getSessionToken, getStoredPlayerId } from './api';

/**
 * Notificaciones — cliente del contrato RPC (16 dic 2026).
 *
 * Catálogo único en BD (`notif_catalog`), preferencias por tipo/canal,
 * bandeja in-app y registro push. La UI no conoce tipos concretos: todo
 * sale del catálogo, así que añadir un aviso nuevo no toca este archivo.
 *
 * Las respuestas se normalizan de forma defensiva (filas sueltas o
 * `{ items, unread_count }`) y, si una RPC aún no está desplegada en el
 * servidor, se devuelve `missing: true` para que la UI se oculte o avise
 * con un texto claro en vez de romperse.
 */

export type NotifChannel = 'inbox' | 'push' | 'discord' | 'staff_dm' | 'email';

export interface NotifEventType {
  key: string;
  app: string | null;
  category: string;
  name: string;
  description: string | null;
  priority: number;
  /** Canales que este tipo puede usar. */
  channels: NotifChannel[];
  /**
   * Canales encendidos por defecto. Si el catálogo no trae un campo de
   * defectos aparte, se asume que `channels` ya son los de por defecto.
   */
  defaultChannels: NotifChannel[];
  sensitive: boolean;
  sort: number;
}

/** Mapa de preferencias guardadas: `${event_key}|${channel}` -> enabled. */
export type PrefMap = Record<string, boolean>;

export type InboxSource = 'auth' | 'player';

export interface InboxItem {
  id: string;
  source: InboxSource;
  eventKey: string | null;
  title: string;
  body: string | null;
  url: string | null;
  readAt: string | null;
  createdAt: string | null;
}

export interface AdminDelivery {
  id: string;
  eventKey: string | null;
  channel: string | null;
  status: string;
  attempts: number;
  lastError: string | null;
  createdAt: string | null;
  sentAt: string | null;
}

export interface RpcResult<T> {
  data: T | null;
  /** La RPC todavía no existe en el servidor (migración sin aplicar). */
  missing: boolean;
  error: string | null;
}

const CHANNELS: NotifChannel[] = ['inbox', 'push', 'discord', 'staff_dm', 'email'];

export const CHANNEL_LABEL: Record<NotifChannel, string> = {
  inbox: 'En la app',
  push: 'Push',
  discord: 'Discord',
  staff_dm: 'Discord (mensaje directo)',
  email: 'Correo',
};

const CATEGORY_LABEL: Record<string, string> = {
  alianza: 'Mi alianza',
  alianzas: 'Alianzas',
  alliance: 'Mi alianza',
  duelos: 'Duelos y retos',
  duelo: 'Duelos y retos',
  partidas: 'Partidas y torneos',
  partida: 'Partidas y torneos',
  eventos: 'Eventos',
  evento: 'Eventos',
  conducta: 'Conducta',
  moderacion: 'Moderación',
  staff: 'Equipo AllianceHub',
  admin: 'Administración',
  cuenta: 'Mi cuenta',
  anuncios: 'Anuncios',
  anuncio: 'Anuncios',
  reclutamiento: 'Reclutamiento',
  solicitudes: 'Solicitudes',
  general: 'General',
};

export function categoryLabel(category: string): string {
  const known = CATEGORY_LABEL[category.toLowerCase()];
  if (known) return known;
  const clean = category.replace(/[_-]+/g, ' ').trim();
  return clean ? clean.charAt(0).toUpperCase() + clean.slice(1) : 'General';
}

/* --------------------------- normalización --------------------------- */

function asArray(raw: unknown): Record<string, unknown>[] {
  if (Array.isArray(raw)) return raw.filter((r) => r && typeof r === 'object') as Record<string, unknown>[];
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    for (const k of ['items', 'rows', 'data', 'notifications', 'deliveries', 'types', 'preferences']) {
      if (Array.isArray(obj[k])) return asArray(obj[k]);
    }
    return [obj];
  }
  return [];
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' ? v : null;
}

function num(v: unknown, fallback = 0): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

function parseChannels(v: unknown): NotifChannel[] {
  const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : [];
  return list
    .map((c) => String(c).trim().toLowerCase())
    .filter((c): c is NotifChannel => (CHANNELS as string[]).includes(c));
}

export function normalizeCatalog(raw: unknown): NotifEventType[] {
  return asArray(raw)
    .map((r): NotifEventType | null => {
      const key = str(r.key) ?? str(r.event_key);
      if (!key) return null;
      if (r.enabled === false) return null;
      const channels = parseChannels(r.channels);
      const defaultsRaw = r.default_channels ?? r.defaults ?? r.defaultChannels;
      const optIn = parseChannels(r.opt_in_channels);
      const defaultChannels = defaultsRaw !== undefined
        ? parseChannels(defaultsRaw)
        : r.default_enabled === false || r.default_on === false
          ? []
          : channels.filter((c) => !optIn.includes(c));
      return {
        key,
        app: str(r.app),
        category: str(r.category) ?? 'general',
        name: str(r.name_es) ?? str(r.name) ?? str(r.title) ?? key,
        description: str(r.description_es) ?? str(r.description),
        priority: num(r.priority),
        channels,
        defaultChannels,
        sensitive: r.sensitive === true,
        sort: num(r.sort, 999),
      };
    })
    .filter((e): e is NotifEventType => e !== null)
    .sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name, 'es'));
}

export function normalizePreferences(raw: unknown): PrefMap {
  const map: PrefMap = {};
  for (const r of asArray(raw)) {
    const eventKey = str(r.event_key) ?? str(r.key);
    const channel = str(r.channel)?.toLowerCase();
    if (!eventKey || !channel || typeof r.enabled !== 'boolean') continue;
    map[`${eventKey}|${channel}`] = r.enabled;
  }
  return map;
}

export function normalizeInbox(raw: unknown, source: InboxSource): { items: InboxItem[]; unread: number | null } {
  const items = asArray(raw)
    .map((r): InboxItem | null => {
      const id = r.id !== undefined && r.id !== null ? String(r.id) : null;
      if (!id) return null;
      return {
        id,
        source,
        eventKey: str(r.event_key),
        title: str(r.title) ?? 'Aviso',
        body: str(r.body),
        url: str(r.url),
        readAt: str(r.read_at),
        createdAt: str(r.created_at),
      };
    })
    .filter((i): i is InboxItem => i !== null);
  let unread: number | null = null;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const v = (raw as Record<string, unknown>).unread_count ?? (raw as Record<string, unknown>).unread;
    if (v !== undefined && v !== null) unread = num(v);
  }
  return { items, unread };
}

export function normalizeDeliveries(raw: unknown): AdminDelivery[] {
  return asArray(raw).map((r, i) => ({
    id: r.id !== undefined && r.id !== null ? String(r.id) : `row-${i}`,
    eventKey: str(r.event_key),
    channel: str(r.channel),
    status: str(r.status) ?? '—',
    attempts: num(r.attempts),
    lastError: str(r.last_error),
    createdAt: str(r.created_at),
    sentAt: str(r.sent_at),
  }));
}

/* ------------------------ resolución de preferencias ------------------------ */

/**
 * Resolución del contrato: exacta > categoría (`cat:`) > todo (`*`) >
 * defecto del catálogo.
 */
export function effectiveEnabled(event: NotifEventType, channel: NotifChannel, prefs: PrefMap): boolean {
  const exact = prefs[`${event.key}|${channel}`];
  if (exact !== undefined) return exact;
  const byCategory = prefs[`cat:${event.category}|${channel}`];
  if (byCategory !== undefined) return byCategory;
  const all = prefs[`*|${channel}`];
  if (all !== undefined) return all;
  return event.defaultChannels.includes(channel);
}

/** Estado del interruptor de una categoría entera para un canal. */
export function categoryState(
  events: NotifEventType[],
  channel: NotifChannel,
  prefs: PrefMap,
): 'on' | 'off' | 'mixed' | 'none' {
  const applicable = events.filter((e) => e.channels.includes(channel));
  if (applicable.length === 0) return 'none';
  const states = applicable.map((e) => effectiveEnabled(e, channel, prefs));
  if (states.every(Boolean)) return 'on';
  if (states.every((s) => !s)) return 'off';
  return 'mixed';
}

export interface CatalogGroup {
  category: string;
  label: string;
  events: NotifEventType[];
}

export function groupCatalog(events: NotifEventType[]): CatalogGroup[] {
  const groups = new Map<string, NotifEventType[]>();
  for (const e of events) {
    const list = groups.get(e.category) ?? [];
    list.push(e);
    groups.set(e.category, list);
  }
  return [...groups.entries()].map(([category, list]) => ({
    category,
    label: categoryLabel(category),
    events: list,
  }));
}

/** ¿Es un tipo de AllianceHub (no del Panel)? Sin app declarada se asume que sí. */
export function isAllianceHubEvent(event: NotifEventType): boolean {
  if (event.key.startsWith('panel.')) return false;
  if (!event.app) return true;
  return ['ah', 'alliancehub', 'alliance_hub'].includes(event.app.toLowerCase());
}

/* ------------------------------ enlaces ------------------------------ */

export interface DeepLink {
  href: string;
  external: boolean;
}

/**
 * Enlace profundo seguro: rutas internas tal cual; URLs de alliancehub.app
 * se convierten en ruta interna; subdominios propios (Panel/Tactics) se
 * abren fuera. Cualquier otro destino se descarta (el aviso no navega).
 */
export function safeDeepLink(url: string | null | undefined): DeepLink | null {
  if (!url) return null;
  const clean = url.trim();
  if (clean.startsWith('/') && !clean.startsWith('//')) return { href: clean, external: false };
  try {
    const u = new URL(clean);
    if (u.protocol !== 'https:') return null;
    if (u.hostname === 'alliancehub.app' || u.hostname === 'www.alliancehub.app') {
      return { href: u.pathname + u.search + u.hash, external: false };
    }
    if (u.hostname.endsWith('.alliancehub.app')) return { href: u.toString(), external: true };
    return null;
  } catch {
    return null;
  }
}

/* ------------------------------ tiempos ------------------------------ */

export function formatRelativeTime(iso: string | null, now: Date = new Date()): string {
  if (!iso) return '';
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return '';
  const diffMin = Math.floor((now.getTime() - t) / 60000);
  if (diffMin < 1) return 'ahora';
  if (diffMin < 60) return `hace ${diffMin} min`;
  const diffH = Math.floor(diffMin / 60);
  if (diffH < 24) return `hace ${diffH} h`;
  const diffD = Math.floor(diffH / 24);
  if (diffD < 7) return `hace ${diffD} d`;
  return new Date(iso).toLocaleDateString('es-ES', { day: 'numeric', month: 'short' });
}

/* -------------------------------- RPC -------------------------------- */

export function isMissingRpcError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  if (error.code === 'PGRST202' || error.code === '42883') return true;
  const msg = (error.message ?? '').toLowerCase();
  return msg.includes('could not find the function') || msg.includes('does not exist');
}

async function rpc<T>(fn: string, args: Record<string, unknown> | undefined, parse: (raw: unknown) => T): Promise<RpcResult<T>> {
  try {
    const { data, error } = await publicDb.rpc(fn, args);
    if (error) {
      return { data: null, missing: isMissingRpcError(error), error: error.message ?? 'Error del servidor' };
    }
    return { data: parse(data), missing: false, error: null };
  } catch (e) {
    return { data: null, missing: false, error: e instanceof Error ? e.message : 'Error de red' };
  }
}

export function fetchCatalog(): Promise<RpcResult<NotifEventType[]>> {
  return rpc('notif_catalog', undefined, normalizeCatalog);
}

export type PrefSubject =
  | { kind: 'auth' }
  | { kind: 'player'; playerId: number }
  | { kind: 'alliance'; allianceId: string };

export function fetchPreferences(subject: PrefSubject): Promise<RpcResult<PrefMap>> {
  if (subject.kind === 'auth') return rpc('notif_my_preferences', undefined, normalizePreferences);
  if (subject.kind === 'player') {
    return rpc('notif_player_preferences', { p_player_id: subject.playerId }, normalizePreferences);
  }
  // OJO: el contrato define el setter de alianza pero no su getter; se usa
  // el nombre simétrico. Si el servidor aún no lo tiene, la UI lo avisa y
  // deja los interruptores apagados en vez de inventar el estado.
  return rpc('notif_alliance_preferences', { p_alliance_id: subject.allianceId }, normalizePreferences);
}

export function setPreference(
  subject: PrefSubject,
  eventKey: string,
  channel: NotifChannel,
  enabled: boolean,
): Promise<RpcResult<boolean>> {
  const parse = () => true;
  if (subject.kind === 'auth') {
    return rpc('notif_set_preference', { p_event_key: eventKey, p_channel: channel, p_enabled: enabled }, parse);
  }
  if (subject.kind === 'player') {
    return rpc('notif_set_player_preference', {
      p_player_id: subject.playerId, p_event_key: eventKey, p_channel: channel, p_enabled: enabled,
    }, parse);
  }
  return rpc('notif_set_alliance_preference', {
    p_alliance_id: subject.allianceId, p_event_key: eventKey, p_channel: channel, p_enabled: enabled,
  }, parse);
}

export function fetchInbox(source: InboxSource, playerId: number | null, limit = 50) {
  if (source === 'auth') {
    return rpc('notif_inbox_list', { p_limit: limit }, (raw) => normalizeInbox(raw, 'auth'));
  }
  return rpc('notif_player_inbox_list', { p_player_id: playerId, p_limit: limit },
    (raw) => normalizeInbox(raw, 'player'));
}

export function fetchUnreadCount(source: InboxSource, playerId: number | null): Promise<RpcResult<number>> {
  const parse = (raw: unknown): number => {
    if (typeof raw === 'number') return raw;
    if (raw && typeof raw === 'object') {
      const obj = raw as Record<string, unknown>;
      const v = obj.unread_count ?? obj.unread ?? obj.count;
      if (v !== undefined) return num(v);
      const rows = asArray(raw);
      if (rows.length > 0) {
        const first = rows[0];
        return num(first.unread_count ?? first.unread ?? first.count);
      }
    }
    return num(raw);
  };
  if (source === 'auth') return rpc('notif_unread_count', undefined, parse);
  return rpc('notif_player_unread_count', { p_player_id: playerId }, parse);
}

export function markInboxRead(source: InboxSource, playerId: number | null, ids: string[]): Promise<RpcResult<boolean>> {
  const parse = () => true;
  if (source === 'auth') return rpc('notif_inbox_mark_read', { p_ids: ids }, parse);
  return rpc('notif_player_inbox_mark_read', { p_player_id: playerId, p_ids: ids }, parse);
}

export function fetchAdminDeliveries(limit = 50): Promise<RpcResult<AdminDelivery[]>> {
  return rpc('notif_admin_deliveries', { p_limit: limit }, normalizeDeliveries);
}

/* ------------------------------ identidad ------------------------------ */

export interface NotifIdentity {
  /** Jugador con sesión de jugador (ID + nombre), si la hay. */
  playerId: number | null;
  /** Cuenta con correo y contraseña (admin/líder/oficial), si la hay. */
  hasAuth: boolean;
}

export async function getNotifIdentity(): Promise<NotifIdentity> {
  const playerId = getSessionToken() ? getStoredPlayerId() : null;
  let hasAuth = false;
  try {
    const { data } = await publicDb.auth.getSession();
    hasAuth = !!data.session;
  } catch { /* sin sesión auth */ }
  return { playerId, hasAuth };
}
