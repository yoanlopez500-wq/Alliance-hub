import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { colors } from '../theme';
import { useAnyPlayerId } from '../lib/playerSession';
import {
  isPushSupported,
  subscribePush,
  healPushSubscription,
  PUSH_PROMPT_DISMISSED_KEY,
  PUSH_PROMPT_SNOOZE_MS,
} from '../lib/push';
import { publicDb } from '../lib/api';

/**
 * Cartel al entrar: "¿Quieres que te avise cuando haya partidas,
 * resultados y anuncios?" — Si / Ahora no.
 *
 * - Solo para jugadores con sesion (sin jugador no hay a quien suscribir).
 * - No se muestra si ya esta suscrito, si el navegador no soporta push,
 *   ni en /cuenta (ahi viven el toggle y el asistente de desbloqueo).
 * - "Ahora no" no molesta en 7 dias (localStorage con fecha).
 * - Si dice Si, pide el permiso y suscribe ahi mismo.
 * - Si el permiso esta denegado, no se pide nada: se enlaza al asistente
 *   de ajustes que ya existe en PushToggle (/cuenta).
 * - Re-suscribir: si al entrar la suscripcion local esta muerta en el
 *   servidor (la Edge Function borra endpoints 404/410), se borra en local
 *   y se vuelve a preguntar (se limpia tambien el snooze de 7 dias).
 */
export default function PushPromptBanner() {
  const playerId = useAnyPlayerId();
  const { pathname } = useLocation();
  const [visible, setVisible] = useState(false);
  const [denied, setDenied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!isPushSupported()) return;
    let cancelled = false;
    (async () => {
      try {
        // Reparación automática al abrir (también en /cuenta, aunque ahí
        // no se pinte el cartel): si el permiso sigue concedido, la
        // suscripción se re-registra ligada a la identidad actual o se
        // regenera en silencio. Sin identidad (ni jugador ni cuenta) no
        // se crea ninguna suscripción huérfana.
        let hasAuth = false;
        try {
          const { data } = await publicDb.auth.getSession();
          hasAuth = !!data.session;
        } catch { /* noop */ }
        if (!playerId && !hasAuth) return;
        const heal = await healPushSubscription(playerId);
        if (cancelled || pathname === '/cuenta') return;
        if (heal.state === 'on' || heal.state === 'unsupported') return;
        if (heal.state === 'denied') {
          if (!isSnoozed()) { setDenied(true); setVisible(true); }
          return;
        }
        // 'off' (aún sin decidir o apagado a propósito) o 'broken'
        // (permiso concedido pero sin suscripción válida en servidor):
        // se ofrece activar, salvo snooze vigente.
        if (playerId && !isSnoozed()) setVisible(true);
      } catch { /* noop: nunca romper la pagina por push */ }
    })();
    return () => { cancelled = true; };
  }, [playerId, pathname]);

  if (!visible) return null;

  function isSnoozed(): boolean {
    try {
      const at = Number(localStorage.getItem(PUSH_PROMPT_DISMISSED_KEY) ?? 0);
      return at > 0 && Date.now() - at < PUSH_PROMPT_SNOOZE_MS;
    } catch {
      return false;
    }
  }

  function snooze() {
    try { localStorage.setItem(PUSH_PROMPT_DISMISSED_KEY, String(Date.now())); } catch { /* noop */ }
    setVisible(false);
  }

  async function accept() {
    if (!playerId) return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await subscribePush(playerId);
      if (res.ok) {
        setMsg('✅ Listo. Ya puedes recibir avisos incluso con la app cerrada.');
        setTimeout(() => setVisible(false), 4000);
      } else if (res.reason === 'denied' || res.reason === 'blocked') {
        setDenied(true);
        setMsg(null);
      } else {
        setMsg(`⚠️ ${res.message}`);
      }
    } finally {
      setBusy(false);
    }
  }

  const banner: React.CSSProperties = {
    display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
    background: `linear-gradient(135deg, ${colors.accent}22, ${colors.success}18)`,
    border: `1px solid ${colors.accent}55`, borderRadius: 12,
    padding: '10px 14px', marginBottom: 16, fontSize: 13,
  };
  const yesBtn: React.CSSProperties = {
    background: colors.accent, color: '#08131f', border: 'none', borderRadius: 20,
    padding: '8px 16px', fontWeight: 800, fontSize: 13, cursor: busy ? 'wait' : 'pointer', flexShrink: 0,
    minHeight: 44, display: 'inline-flex', alignItems: 'center',
  };
  const noBtn: React.CSSProperties = {
    background: 'transparent', color: colors.muted, border: `1px solid ${colors.border}`,
    borderRadius: 20, padding: '8px 16px', fontWeight: 700, fontSize: 13, cursor: 'pointer', flexShrink: 0,
    minHeight: 44, display: 'inline-flex', alignItems: 'center',
  };

  return (
    <div style={banner} role="complementary" aria-label="Avisos de partidas">
      <span style={{ fontSize: 20 }}>🔔</span>
      {denied ? (
        <>
          <span style={{ flex: '1 1 200px', minWidth: 0 }}>
            <strong>Las notificaciones están bloqueadas</strong> para Alliance Hub en este navegador.
            Sin ellas no te llegarán los avisos de partidas, resultados y anuncios.
          </span>
          <Link to="/cuenta" style={{ ...yesBtn, textDecoration: 'none' }}>Cómo desbloquearlas</Link>
        </>
      ) : (
        <>
          <span style={{ flex: '1 1 200px', minWidth: 0 }}>
            <strong>¿Quieres que te avise</strong> cuando haya partidas, resultados y anuncios?
          </span>
          <button type="button" onClick={accept} disabled={busy} style={yesBtn}>
            {busy ? 'Activando…' : 'Sí, avísame'}
          </button>
          <button type="button" onClick={snooze} disabled={busy} style={noBtn}>Ahora no</button>
        </>
      )}
      <button
        type="button" onClick={snooze} aria-label="Cerrar aviso"
        style={{ background: 'transparent', border: 'none', color: colors.muted, fontSize: 16, cursor: 'pointer', padding: '4px 8px', flexShrink: 0, minWidth: 44, minHeight: 44 }}
      >✕</button>
      {msg && <span style={{ flexBasis: '100%', fontSize: 12, color: colors.info }}>{msg}</span>}
    </div>
  );
}
