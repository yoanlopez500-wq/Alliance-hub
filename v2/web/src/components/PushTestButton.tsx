import { useEffect, useRef, useState } from 'react';
import { colors } from '../theme';
import {
  getLastPush,
  requestPushTest,
  PUSH_TEST_SENT_KEY,
  PUSH_TEST_COOLDOWN_MS,
  type LastPush,
} from '../lib/push';

/**
 * Boton de prueba EN CUENTA: "Enviarme una prueba".
 * Dispara una push de prueba solo a este navegador (via RPC
 * request_push_test -> evento push_test de push-notify) y dice si llego
 * o por que no: permiso denegado, sin suscripcion, suscripcion muerta,
 * limite de 1/min, via de prueba aun no desplegada, o que no llego en
 * ~25 s (FCM lento / suscripcion muerta / funcion sin redesplegar).
 *
 * Como se comprueba la llegada: tras pedir la prueba se sondea
 * GET_LAST_PUSH (lo que guarda el SW en IndexedDB) hasta 25 s. Si el
 * ultimo push es posterior al envio y es la prueba, llego.
 */
const WAIT_MS = 25000;
const POLL_MS = 2000;

export default function PushTestButton() {
  const [phase, setPhase] = useState<'idle' | 'sending' | 'waiting' | 'ok' | 'fail'>('idle');
  const [msg, setMsg] = useState<string | null>(null);
  const [lastTest, setLastTest] = useState<LastPush | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => { if (timerRef.current) window.clearInterval(timerRef.current); };
  }, []);

  function stopPolling() {
    if (timerRef.current) { window.clearInterval(timerRef.current); timerRef.current = null; }
  }

  async function sendTest() {
    stopPolling();
    setPhase('sending');
    setMsg(null);
    setLastTest(null);

    // Cooldown local (el servidor tambien impone 1/min por endpoint).
    try {
      const prev = Number(localStorage.getItem(PUSH_TEST_SENT_KEY) ?? 0);
      if (prev > 0 && Date.now() - prev < PUSH_TEST_COOLDOWN_MS) {
        const wait = Math.ceil((PUSH_TEST_COOLDOWN_MS - (Date.now() - prev)) / 1000);
        setPhase('fail');
        setMsg(`Ya pediste una prueba hace poco. Espera ${wait} s e inténtalo de nuevo (límite: 1 por minuto).`);
        return;
      }
    } catch { /* noop */ }

    if (!('Notification' in window) || Notification.permission !== 'granted') {
      setPhase('fail');
      setMsg(
        Notification.permission === 'denied'
          ? 'El permiso está denegado: sigue el asistente de recuperación de arriba para desbloquearlo y luego prueba de nuevo.'
          : 'El permiso aún no está concedido. Activa primero el toggle de arriba.',
      );
      return;
    }

    const sentAt = Date.now();
    const res = await requestPushTest();
    if (!res.ok) {
      setPhase('fail');
      setMsg(`⚠️ ${res.message}`);
      return;
    }
    try { localStorage.setItem(PUSH_TEST_SENT_KEY, String(sentAt)); } catch { /* noop */ }
    setPhase('waiting');
    setMsg('Prueba enviada. Esperando a que llegue al teléfono (hasta 25 s)…');

    // Sondeo de llegada: el SW guarda cada push con su hora (GET_LAST_PUSH).
    const started = Date.now();
    timerRef.current = window.setInterval(async () => {
      const last = await getLastPush();
      if (last) {
        const at = new Date(last.at).getTime();
        const isTest = (last.tag && last.tag.startsWith('push-test')) || last.title.includes('Prueba');
        if (isTest && at >= sentAt - 2000) {
          stopPolling();
          setLastTest(last);
          setPhase('ok');
          setMsg(`✅ Llegó: «${last.title}» a las ${new Date(last.at).toLocaleTimeString()}. Las notificaciones funcionan en este dispositivo.`);
          return;
        }
      }
      if (Date.now() - started > WAIT_MS) {
        stopPolling();
        setPhase('fail');
        setMsg(
          'No llegó en 25 s. Posibles causas: FCM tarda a veces unos segundos más (mira la barra de notificaciones); ' +
          'la suscripción puede estar muerta (se limpiará sola y te preguntaremos de nuevo al entrar); ' +
          'o la Edge Function push-notify aún no tiene el evento push_test desplegado. Si el problema persiste, avisa a un admin.',
        );
      }
    }, POLL_MS);
  }

  const busy = phase === 'sending' || phase === 'waiting';

  return (
    <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'flex-start' }}>
      <button
        type="button"
        onClick={sendTest}
        disabled={busy}
        style={{
          background: colors.accent, color: '#08131f', border: 'none', borderRadius: 8,
          padding: '10px 18px', fontSize: 13, fontWeight: 700, cursor: busy ? 'wait' : 'pointer',
        }}
      >
        {phase === 'sending' ? 'Enviando…' : phase === 'waiting' ? 'Esperando la push…' : '📨 Enviarme una prueba'}
      </button>
      {msg && (
        <span style={{
          fontSize: 12, color: phase === 'ok' ? colors.success : phase === 'fail' ? colors.warning : colors.info,
          background: colors.cardAlt, border: `1px solid ${colors.border}`, borderRadius: 8, padding: '8px 10px',
        }}>
          {msg}
        </span>
      )}
      {phase === 'ok' && lastTest && (
        <span style={{ fontSize: 11, color: colors.muted }}>
          Último push registrado por el service worker: {new Date(lastTest.at).toLocaleString()}
          {lastTest.tag ? ` · etiqueta ${lastTest.tag}` : ''}
        </span>
      )}
    </div>
  );
}
