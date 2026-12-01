import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

function worker() {
  const handlers: Record<string, (event: any) => void> = {};
  const cache = { addAll: vi.fn().mockResolvedValue(undefined), put: vi.fn().mockResolvedValue(undefined) };
  const caches = {
    open: vi.fn().mockResolvedValue(cache),
    keys: vi.fn().mockResolvedValue(['ah2-antiguo-shell', 'otra-aplicacion']),
    delete: vi.fn().mockResolvedValue(true),
    match: vi.fn().mockResolvedValue(undefined),
  };
  const fetch = vi.fn();
  const focus = vi.fn();
  const clients = { matchAll: vi.fn().mockResolvedValue([{ url: 'https://ejemplo.test/partidas', focus }]), openWindow: vi.fn() };
  const self = { addEventListener: (name: string, handler: (event: any) => void) => { handlers[name] = handler; }, skipWaiting: vi.fn(), location: { origin: 'https://ejemplo.test' } };
  runInNewContext(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'), { self, caches, fetch, clients, URL });
  return { handlers, cache, caches, fetch, clients, focus };
}

describe('service worker', () => {
  it('solo elimina versiones anteriores de la caché propia', async () => {
    const { handlers, caches } = worker();
    let task!: Promise<unknown>;
    handlers.install({ waitUntil: (promise: Promise<unknown>) => { task = promise; } });
    await task;
    expect(caches.delete).toHaveBeenCalledWith('ah2-antiguo-shell');
    expect(caches.delete).not.toHaveBeenCalledWith('otra-aplicacion');
  });

  it('no sustituye la página sin conexión por una respuesta de error', async () => {
    const { handlers, cache, fetch } = worker();
    const response = { ok: false };
    fetch.mockResolvedValue(response);
    let task!: Promise<unknown>;
    handlers.fetch({ request: { method: 'GET', mode: 'navigate', url: 'https://ejemplo.test/partidas' }, respondWith: (promise: Promise<unknown>) => { task = promise; } });
    expect(await task).toBe(response);
    expect(cache.put).not.toHaveBeenCalled();
  });

  it('enfoca la pestaña existente al abrir una notificación con ruta relativa', async () => {
    const { handlers, clients, focus } = worker();
    let task!: Promise<unknown>;
    handlers.notificationclick({ action: 'open', notification: { data: { url: '/partidas' }, close: vi.fn() }, waitUntil: (promise: Promise<unknown>) => { task = promise; } });
    await task;
    expect(focus).toHaveBeenCalledOnce();
    expect(clients.openWindow).not.toHaveBeenCalled();
  });
});
