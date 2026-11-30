import { useEffect, useState } from 'react';
import { colors } from '../theme';
import { getLastPush, type LastPush } from '../lib/push';

/**
 * Ultimo push recibido, leido del SW (GET_LAST_PUSH -> IndexedDB
 * ah-push-debug). Antes el SW lo guardaba pero ninguna UI lo leia (H6).
 * Si nunca llego nada a este navegador, lo dice: es la forma rapida de
 * saber si el problema es "no llega" o "no estoy suscrito".
 */
export default function LastPushCard() {
  const [last, setLast] = useState<LastPush | null>(null);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);

  async function load() {
    setBusy(true);
    try {
      setLast(await getLastPush());
    } finally {
      setBusy(false);
      setChecked(true);
    }
  }

  useEffect(() => { load().catch(() => { /* noop */ }); }, []);

  return (
    <div style={{
      marginTop: 14, fontSize: 12, color: colors.muted, background: colors.cardAlt,
      border: `1px solid ${colors.border}`, borderRadius: 8, padding: '10px 12px',
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <strong style={{ color: colors.text, fontSize: 13 }}>📬 Último push recibido en este navegador</strong>
        <button
          type="button" onClick={load} disabled={busy}
          style={{
            background: 'transparent', color: colors.accent, border: `1px solid ${colors.border}`,
            borderRadius: 8, padding: '4px 10px', fontSize: 12, cursor: busy ? 'wait' : 'pointer',
          }}
        >
          {busy ? 'Comprobando…' : 'Actualizar'}
        </button>
      </div>
      {!checked ? (
        <p style={{ margin: '8px 0 0' }}>Comprobando…</p>
      ) : !last ? (
        <p style={{ margin: '8px 0 0' }}>
          Aún no se ha recibido ningún push en este navegador. Si te envías una prueba y
          sigue vacío, el push no está llegando al dispositivo (revisa el permiso y la suscripción).
        </p>
      ) : (
        <p style={{ margin: '8px 0 0' }}>
          «{last.title}» — {new Date(last.at).toLocaleString()}
          {last.tag ? <> · etiqueta <code>{last.tag}</code></> : null}
        </p>
      )}
    </div>
  );
}
