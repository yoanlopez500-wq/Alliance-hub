import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { colors } from '../theme';
import { useAnyPlayerId } from '../lib/playerSession';
import {
  isPushSupported,
  subscribePush,
  healPushSubscription,
  type PushState,
} from '../lib/push';

/**
 * Chip visible en la pagina principal con el estado de las notificaciones:
 * "Notificaciones: apagadas, tocar para activar" / "activadas".
 * Al tocarlo suscribe (si esta apagado). Si el permiso esta denegado, lleva
 * a /cuenta, donde vive el asistente de ajustes de PushToggle.
 * Si la suscripcion local esta muerta en el servidor, se borra y el chip
 * vuelve a "apagadas" (y el cartel de entrada vuelve a preguntar).
 */
export default function PushStatusChip() {
  const playerId = useAnyPlayerId();
  const navigate = useNavigate();
  const [state, setState] = useState<PushState | 'loading'>('loading');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!playerId || !isPushSupported()) { setState('unsupported'); return; }
    let cancelled = false;
    (async () => {
      try {
        // «Activadas» solo con suscripción válida en el servidor; de
        // paso se repara en silencio si el permiso sigue concedido.
        const heal = await healPushSubscription(playerId);
        if (cancelled) return;
        setState(heal.state === 'on' ? 'on' : heal.state === 'denied' ? 'denied' : heal.state === 'unsupported' ? 'unsupported' : 'off');
      } catch {
        if (!cancelled) setState('off');
      }
    })();
    return () => { cancelled = true; };
  }, [playerId]);

  if (state === 'unsupported' || state === 'loading') return null;

  // Sin sesion de jugador no hay a quien suscribir: el chip lleva al login.
  if (!playerId) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', marginTop: 18 }}>
        <Link
          to="/login"
          style={{
            display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 700,
            color: colors.muted, background: colors.card, border: `1px solid ${colors.border}`,
            borderRadius: 20, padding: '8px 16px', textDecoration: 'none',
          }}
        >
          🔔 Avisos de partidas: entra para activarlos
        </Link>
      </div>
    );
  }

  async function onTap() {
    if (busy || !playerId) return;
    if (state === 'on') { navigate('/cuenta'); return; }
    if (state === 'denied') { navigate('/cuenta'); return; }
    setBusy(true);
    setMsg(null);
    try {
      const res = await subscribePush(playerId);
      if (res.ok) {
        setState('on');
        setMsg('✅ Activadas: ya te llegarán los avisos incluso con la app cerrada.');
      } else if (res.reason === 'denied' || res.reason === 'blocked') {
        setState('denied');
      } else {
        setMsg(`⚠️ ${res.message}`);
      }
    } finally {
      setBusy(false);
    }
  }

  const label =
    state === 'on'
      ? '🔔 Notificaciones: activadas ✓'
      : state === 'denied'
        ? '🔔 Notificaciones: bloqueadas, tocar para arreglarlo'
        : '🔔 Notificaciones: apagadas, tocar para activar';
  const fg = state === 'on' ? colors.success : state === 'denied' ? colors.warning : colors.muted;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, marginTop: 18 }}>
      <button
        type="button"
        onClick={onTap}
        disabled={busy}
        style={{
          display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 700,
          color: fg, background: colors.card, border: `1px solid ${colors.border}`,
          borderRadius: 20, padding: '8px 16px', cursor: busy ? 'wait' : 'pointer',
        }}
      >
        {busy ? '⏳ Activando…' : label}
      </button>
      {msg && <span style={{ fontSize: 12, color: colors.info, textAlign: 'center', maxWidth: 520 }}>{msg}</span>}
    </div>
  );
}
