import { useEffect, useState, useCallback, useRef } from 'react';

/**
 * useApi — fetch + loading + error en un hook.
 * Reemplaza el patron repetido del v1: spinner manual + try/catch + toast por pagina.
 */
export function useApi<T>(fn: () => Promise<T>, deps: unknown[] = [], opts?: { skip?: boolean }) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(!opts?.skip);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(0);

  const reload = useCallback(() => {
    const id = ++requestId.current;
    if (opts?.skip) {
      setLoading(false);
      setError(null);
      return;
    }
    setLoading(true);
    setError(null);
    fn()
      .then((d) => { if (id === requestId.current) setData(d); })
      .catch((e) => { if (id === requestId.current) setError(e?.message ?? 'Error'); })
      .finally(() => { if (id === requestId.current) setLoading(false); });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, opts?.skip]);

  useEffect(() => {
    reload();
    return () => { requestId.current++; };
  }, [reload]);
  return { data, loading, error, reload, setData };
}
