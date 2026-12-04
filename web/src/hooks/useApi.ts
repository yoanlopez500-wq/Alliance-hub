import { useEffect, useState, useCallback, useRef } from 'react';

/**
 * useApi — fetch + loading + error en un hook.
 * Reemplaza el patron repetido del v1: spinner manual + try/catch + toast por pagina.
 *
 * Cache corta en memoria (opts.cacheKey): para datos casi estaticos
 * (alianzas, podios, metricas de jugador) la segunda visita dentro del TTL
 * (~60 s) reutiliza el ultimo resultado sin pedirlo otra vez. La recarga
 * manual (reload()) SIEMPRE salta la cache y pide datos frescos, y tambien
 * actualiza la entrada cacheada. Sin cacheKey el comportamiento es el de
 * siempre: cada montaje / cambio de deps vuelve a pedir.
 */
const DEFAULT_TTL_MS = 60_000;
const cache = new Map<string, { at: number; data: unknown }>();

export function useApi<T>(fn: () => Promise<T>, deps: unknown[] = [], opts?: { skip?: boolean; cacheKey?: string; cacheTtlMs?: number }) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(!opts?.skip);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(0);

  const load = useCallback((force: boolean) => {
    const id = ++requestId.current;
    if (opts?.skip) {
      setLoading(false);
      setError(null);
      return;
    }
    // Cache: solo en cargas automaticas (montaje / cambio de deps), nunca
    // en una recarga manual (force=true).
    if (!force && opts?.cacheKey) {
      const hit = cache.get(opts.cacheKey);
      if (hit && Date.now() - hit.at < (opts.cacheTtlMs ?? DEFAULT_TTL_MS)) {
        setData(hit.data as T);
        setError(null);
        setLoading(false);
        return;
      }
    }
    setLoading(true);
    setError(null);
    fn()
      .then((d) => {
        if (id !== requestId.current) return;
        setData(d);
        if (opts?.cacheKey) cache.set(opts.cacheKey, { at: Date.now(), data: d });
      })
      .catch((e) => { if (id === requestId.current) setError(e?.message ?? 'Error'); })
      .finally(() => { if (id === requestId.current) setLoading(false); });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, opts?.skip, opts?.cacheKey, opts?.cacheTtlMs]);

  // Recarga manual: siempre salta la cache y pide datos frescos.
  const reload = useCallback(() => load(true), [load]);

  useEffect(() => {
    load(false);
    return () => { requestId.current++; };
  }, [load]);
  return { data, loading, error, reload, setData };
}
