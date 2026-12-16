// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

const rpcMock = vi.fn();
vi.mock('./api', () => ({
  publicDb: {
    rpc: (...args: unknown[]) => rpcMock(...args),
    auth: { getSession: async () => ({ data: { session: null } }) },
  },
  getSessionToken: () => null,
  getStoredPlayerId: () => null,
}));

import {
  categoryState,
  effectiveEnabled,
  fetchPreferences,
  formatRelativeTime,
  isAllianceHubEvent,
  isMissingRpcError,
  normalizeCatalog,
  normalizeInbox,
  normalizePreferences,
  safeDeepLink,
  setPreference,
} from './notifications';

const catalogRaw = [
  {
    key: 'ah.invitacion_alianza', app: 'ah', category: 'alianza',
    name_es: 'Invitación a una alianza', description_es: 'Cuando una alianza te invita',
    priority: 1, channels: ['inbox', 'push'], sensitive: false, enabled: true, sort: 2,
  },
  {
    key: 'ah.evento_externo', app: 'ah', category: 'eventos',
    name_es: 'Evento externo nuevo', channels: ['inbox', 'push', 'discord'],
    default_channels: ['inbox', 'discord'], sensitive: false, enabled: true, sort: 1,
  },
  {
    key: 'ah.strike', app: 'ah', category: 'conducta',
    name_es: 'Strike', channels: ['inbox', 'push'], sensitive: true, enabled: true, sort: 3,
  },
  {
    key: 'panel.reto_recibido', app: 'panel', category: 'duelos',
    name_es: 'Reto recibido', channels: ['inbox', 'push', 'discord'], enabled: true, sort: 4,
  },
  { key: 'ah.apagado', app: 'ah', category: 'general', name_es: 'Apagado', channels: ['inbox'], enabled: false },
];

describe('catálogo de notificaciones', () => {
  it('normaliza, ordena por sort y descarta tipos apagados', () => {
    const catalog = normalizeCatalog(catalogRaw);
    expect(catalog.map((e) => e.key)).toEqual([
      'ah.evento_externo', 'ah.invitacion_alianza', 'ah.strike', 'panel.reto_recibido',
    ]);
    expect(catalog[1].name).toBe('Invitación a una alianza');
  });

  it('respeta default_channels como defecto (push opt-in apagado)', () => {
    const catalog = normalizeCatalog(catalogRaw);
    const evento = catalog.find((e) => e.key === 'ah.evento_externo')!;
    expect(effectiveEnabled(evento, 'push', {})).toBe(false);
    expect(effectiveEnabled(evento, 'inbox', {})).toBe(true);
    const invitacion = catalog.find((e) => e.key === 'ah.invitacion_alianza')!;
    expect(effectiveEnabled(invitacion, 'push', {})).toBe(true);
  });

  it('distingue tipos de AllianceHub de los del Panel', () => {
    const catalog = normalizeCatalog(catalogRaw);
    expect(isAllianceHubEvent(catalog.find((e) => e.key === 'ah.strike')!)).toBe(true);
    expect(isAllianceHubEvent(catalog.find((e) => e.key === 'panel.reto_recibido')!)).toBe(false);
  });
});

describe('resolución de preferencias', () => {
  const catalog = normalizeCatalog(catalogRaw);
  const invitacion = catalog.find((e) => e.key === 'ah.invitacion_alianza')!;

  it('exacta manda sobre categoría, categoría sobre todo, todo sobre defecto', () => {
    expect(effectiveEnabled(invitacion, 'push', { '*|push': false })).toBe(false);
    expect(effectiveEnabled(invitacion, 'push', { '*|push': false, 'cat:alianza|push': true })).toBe(true);
    expect(effectiveEnabled(invitacion, 'push', {
      'cat:alianza|push': true, 'ah.invitacion_alianza|push': false,
    })).toBe(false);
  });

  it('normaliza filas de preferencias y descarta basura', () => {
    const prefs = normalizePreferences([
      { event_key: 'ah.strike', channel: 'push', enabled: false },
      { event_key: 'cat:alianza', channel: 'inbox', enabled: true },
      { event_key: 'x', channel: 'push', enabled: 'sí' },
      { channel: 'push', enabled: true },
    ]);
    expect(prefs).toEqual({ 'ah.strike|push': false, 'cat:alianza|inbox': true });
  });

  it('estado de categoría: encendida, apagada o mezclada', () => {
    const alianza = catalog.filter((e) => e.category === 'alianza');
    expect(categoryState(alianza, 'push', {})).toBe('on');
    expect(categoryState(alianza, 'push', { 'cat:alianza|push': false })).toBe('off');
    expect(categoryState(alianza, 'discord', {})).toBe('none');
    const eventos = catalog.filter((e) => e.category === 'eventos');
    expect(categoryState(eventos, 'push', {})).toBe('off');
  });
});

describe('bandeja y enlaces', () => {
  it('normaliza lista con contador incluido', () => {
    const { items, unread } = normalizeInbox({
      items: [
        { id: 'a', event_key: 'ah.strike', title: 'Aviso', url: '/perfil', read_at: null, created_at: '2026-12-16T10:00:00Z' },
        { id: 'b', title: 'Otro', read_at: '2026-12-16T11:00:00Z', created_at: '2026-12-16T09:00:00Z' },
      ],
      unread_count: 7,
    }, 'player');
    expect(items).toHaveLength(2);
    expect(items[0].source).toBe('player');
    expect(unread).toBe(7);
  });

  it('enlaces profundos seguros: interno, propio externo y rechazo de ajenos', () => {
    expect(safeDeepLink('/alianza')).toEqual({ href: '/alianza', external: false });
    expect(safeDeepLink('https://alliancehub.app/partidas?x=1')).toEqual({ href: '/partidas?x=1', external: false });
    expect(safeDeepLink('https://panel.alliancehub.app/inicio')?.external).toBe(true);
    expect(safeDeepLink('https://ejemplo.com/phishing')).toBeNull();
    expect(safeDeepLink('//ejemplo.com')).toBeNull();
    expect(safeDeepLink(null)).toBeNull();
  });

  it('tiempo relativo en español', () => {
    const now = new Date('2026-12-16T12:00:00Z');
    expect(formatRelativeTime('2026-12-16T11:59:30Z', now)).toBe('ahora');
    expect(formatRelativeTime('2026-12-16T11:30:00Z', now)).toBe('hace 30 min');
    expect(formatRelativeTime('2026-12-16T09:00:00Z', now)).toBe('hace 3 h');
    expect(formatRelativeTime('2026-12-14T12:00:00Z', now)).toBe('hace 2 d');
  });
});

describe('RPC de preferencias', () => {
  it('usa los nombres y argumentos exactos del contrato', async () => {
    rpcMock.mockResolvedValue({ data: [], error: null });
    await fetchPreferences({ kind: 'player', playerId: 123 });
    expect(rpcMock).toHaveBeenCalledWith('notif_player_preferences', { p_player_id: 123 });

    await setPreference({ kind: 'alliance', allianceId: 'abc' }, 'ah.anuncio', 'discord', false);
    expect(rpcMock).toHaveBeenCalledWith('notif_set_alliance_preference', {
      p_alliance_id: 'abc', p_event_key: 'ah.anuncio', p_channel: 'discord', p_enabled: false,
    });

    await setPreference({ kind: 'auth' }, 'cat:alianza', 'push', true);
    expect(rpcMock).toHaveBeenCalledWith('notif_set_preference', {
      p_event_key: 'cat:alianza', p_channel: 'push', p_enabled: true,
    });
  });

  it('detecta RPC aún no desplegada', async () => {
    rpcMock.mockResolvedValue({
      data: null,
      error: { code: 'PGRST202', message: 'Could not find the function public.notif_catalog' },
    });
    const res = await fetchPreferences({ kind: 'auth' });
    expect(res.missing).toBe(true);
    expect(isMissingRpcError({ code: '42883', message: 'function does not exist' })).toBe(true);
    expect(isMissingRpcError({ code: '42501', message: 'permission denied' })).toBe(false);
  });
});
