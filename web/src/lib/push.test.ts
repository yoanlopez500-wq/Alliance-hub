// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

const rpcMock = vi.fn();
const insertMock = vi.fn();
vi.mock('./api', () => ({
  publicDb: {
    rpc: (...args: unknown[]) => rpcMock(...args),
    from: () => ({ insert: (...args: unknown[]) => insertMock(...args) }),
  },
  getSessionToken: () => null,
  getStoredPlayerId: () => null,
}));
import { friendlyPushError, registerPushEndpoint, waitForSw } from './push';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('notificaciones push', () => {
  it('deja de esperar si el service worker nunca se activa', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('navigator', { serviceWorker: { ready: new Promise(() => {}) } });
    const result = waitForSw(100);
    const assertion = expect(result).rejects.toThrow('sw-ready-timeout');
    await vi.advanceTimersByTimeAsync(100);
    await assertion;
  });

  it('traduce los tiempos de espera al mensaje correspondiente', () => {
    expect(friendlyPushError(new Error('timeout:permiso'))).toContain('permiso');
    expect(friendlyPushError(new Error('timeout:sw'))).toContain('service worker');
  });
});

describe('registro push por RPC', () => {
  it('registra con notif_register_push sin mandar alliance_id', async () => {
    rpcMock.mockReset();
    insertMock.mockReset();
    rpcMock.mockResolvedValue({ data: null, error: null });
    const res = await registerPushEndpoint('https://push.example/1', 'clave-p256dh', 'clave-auth', 456);
    expect(res.ok).toBe(true);
    expect(rpcMock).toHaveBeenCalledWith('notif_register_push', {
      p_endpoint: 'https://push.example/1',
      p_p256dh: 'clave-p256dh',
      p_auth: 'clave-auth',
      p_player_id: 456,
      p_section_id: null,
    });
    expect(insertMock).not.toHaveBeenCalled();
  });

  it('con solo cuenta (sin jugador) manda p_player_id null', async () => {
    rpcMock.mockReset();
    rpcMock.mockResolvedValue({ data: null, error: null });
    const res = await registerPushEndpoint('https://push.example/2', 'k', 'a', null);
    expect(res.ok).toBe(true);
    expect(rpcMock.mock.calls[0][1].p_player_id).toBeNull();
  });

  it('si la RPC aun no existe y hay jugador, cae al registro anterior sin alliance_id', async () => {
    rpcMock.mockReset();
    insertMock.mockReset();
    rpcMock
      .mockResolvedValueOnce({
        data: null,
        error: { code: 'PGRST202', message: 'Could not find the function public.notif_register_push' },
      })
      .mockResolvedValue({ data: null, error: null });
    insertMock.mockResolvedValue({ error: null });
    const res = await registerPushEndpoint('https://push.example/3', 'k', 'a', 789);
    expect(res.ok).toBe(true);
    expect(insertMock).toHaveBeenCalledWith({
      endpoint: 'https://push.example/3', p256dh: 'k', auth: 'a', player_id: 789,
    });
  });
});

import { healPushSubscription } from './push';

describe('reparación automática de suscripción', () => {
  function stubBrowser(sub: unknown) {
    vi.stubGlobal('Notification', { permission: 'granted' });
    vi.stubGlobal('PushManager', class {});
    vi.stubGlobal('navigator', {
      serviceWorker: { ready: Promise.resolve({ pushManager: { getSubscription: async () => sub } }) },
    });
  }

  it('con suscripción local la re-registra ligada al jugador y dice on', async () => {
    rpcMock.mockReset();
    rpcMock.mockResolvedValue({ data: { ok: true }, error: null });
    stubBrowser({ toJSON: () => ({ endpoint: 'https://push.example/yoan', keys: { p256dh: 'clave-p256dh', auth: 'clave-auth' } }) });
    const res = await healPushSubscription(56020966);
    expect(res.state).toBe('on');
    expect(rpcMock).toHaveBeenCalledWith('notif_register_push', expect.objectContaining({ p_player_id: 56020966 }));
  });

  it('sin suscripción y sin flag no reactiva contra la voluntad del usuario', async () => {
    rpcMock.mockReset();
    localStorage.removeItem('ah_push_enabled');
    stubBrowser(null);
    const res = await healPushSubscription(56020966);
    expect(res.state).toBe('off');
    expect(rpcMock).not.toHaveBeenCalled();
  });
});
