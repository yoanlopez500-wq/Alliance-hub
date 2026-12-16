import { useEffect, useRef, useState } from 'react';
import { publicDb } from '../lib/api';
import { colors } from '../theme';
import {
  PUSH_FLAG_KEY as FLAG_KEY,
  isPushSupported as isSupported,
  waitForSw,
  withTimeout,
  friendlyPushError as friendlyError,
  subscribePush,
  healPushSubscription,
  clearLocalSubscription,
} from '../lib/push';

type Step = 'idle' | 'permiso' | 'sw' | 'suscripcion' | 'guardar' | 'ok';

const STEP_LABEL: Record<Exclude<Step, 'idle' | 'ok'>, string> = {
  permiso: 'Pidiendo permiso al sistema…',
  sw: 'Preparando el service worker…',
  suscripcion: 'Creando la suscripción push…',
  guardar: 'Guardando en el servidor…',
};

/** playerId puede ser null: con solo sesion de cuenta la RPC liga la cuenta. */
export default function PushToggle({ playerId }: { playerId: number | null }) {
  const [enabled, setEnabled] = useState(false);
  const [checking, setChecking] = useState(true);
  const [supported] = useState(isSupported());
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const [step, setStep] = useState<Step>('idle');
  // Diagnóstico siempre visible: qué dice Chrome REALMENTE (sin fiarnos del toggle)
  const [permNow, setPermNow] = useState<NotificationPermission | 'desconocido'>('desconocido');
  // Asistente de recuperación (solo cuando el permiso está denegado)
  const [wizardStep, setWizardStep] = useState(0);
  const [wizardChecking, setWizardChecking] = useState(false);
  const [healed, setHealed] = useState(false);
  const subRef = useRef<(quiet?: boolean) => Promise<boolean>>(async () => false);

  // ---------- suscripción (flujo compartido en lib/push; aqui solo la UI) ----------
  async function doSubscribe(quiet = false): Promise<boolean> {
    const res = await subscribePush(playerId, (s) => { if (!quiet) setStep(s); });
    setPermNow(res.permission);
    if (res.ok) {
      setEnabled(true);
      if (!quiet) {
        setStep('ok');
        setTimeout(() => setStep((s) => (s === 'ok' ? 'idle' : s)), 3000);
      } else {
        setHealed(true);
      }
      return true;
    }
    if (!quiet) setHint(res.message);
    return false;
  }
  subRef.current = doSubscribe;

  // Estado real del permiso visto con la Permissions API: se sincroniza solo
  // aunque el permiso cambie desde ajustes de Android/Chrome con la app abierta.
  useEffect(() => {
    if (!supported) return;
    let status: PermissionStatus | undefined;
    let onChange: (() => void) | undefined;
    (async () => {
      try {
        status = await navigator.permissions.query({ name: 'notifications' as PermissionName });
        onChange = () => {
          // El permiso concedido NO significa suscripción válida en el
          // servidor (caso 16 dic 2026: UI «activadas» y push omitido por
          // «sin suscripción»). Aquí solo se refleja el permiso; el
          // encendido lo decide la verificación de abajo.
          setPermNow(Notification.permission);
          if (status?.state !== 'granted') {
            setEnabled(false);
            setChecking(false);
            localStorage.removeItem(FLAG_KEY);
          }
        };
        onChange();
        status.addEventListener('change', onChange);
      } catch {
        try {
          setPermNow(Notification.permission);
          if (Notification.permission !== 'granted') {
            setEnabled(false);
            localStorage.removeItem(FLAG_KEY);
          }
        } catch { /* ignore */ }
      }
    })();
    return () => {
      if (status && onChange) status.removeEventListener('change', onChange);
    };
  }, [supported]);

  // Verificación + reparación: «activadas» solo si el servidor aceptó
  // el registro de la suscripción de este dispositivo ligada a la
  // identidad actual. Si el permiso sigue concedido pero la fila del
  // servidor se perdió, healPushSubscription la resucita o regenera la
  // suscripción en silencio (sin diálogo).
  useEffect(() => {
    if (!supported) { setChecking(false); return; }
    let cancelled = false;
    (async () => {
      const heal = await healPushSubscription(playerId);
      if (cancelled) return;
      setChecking(false);
      if (heal.state === 'on') {
        setEnabled(true);
        if (heal.healed) setHealed(true);
      } else {
        setEnabled(false);
        if (heal.state === 'broken') {
          setHint('El permiso está concedido pero no hay suscripción válida en el servidor. Toca el interruptor para reactivarlas.');
        }
      }
    })();
    return () => { cancelled = true; };
  }, [supported, playerId]);

  if (!supported) return null;

  async function unsubscribe(): Promise<boolean> {
    try {
      const reg = await withTimeout(waitForSw(10000), 15000, 'sw');
      const sub = await reg.pushManager.getSubscription();
      const endpoint = sub?.toJSON()?.endpoint;
      if (sub) await sub.unsubscribe();
      if (endpoint) {
        // M3 (3 dic 2026): el DELETE directo quedo solo para staff. Se borra
        // solo tu propio endpoint, por la RPC que ya existia: la posesion del
        // endpoint ES la prueba.
        try { await publicDb.rpc('delete_push_subscription', { p_endpoint: endpoint }); } catch { /* ignore */ }
      }
      localStorage.removeItem(FLAG_KEY);
      return true;
    } catch (e) {
      setHint(friendlyError(e));
      return false;
    }
  }

  async function onToggle() {
    setBusy(true);
    setHint(null);
    setStep('idle');
    try {
      const ok = enabled ? await unsubscribe() : await doSubscribe();
      if (ok) setEnabled(!enabled);
      else if (!hint) setHint(enabled ? 'No se pudo desactivar. Revisa el permiso del navegador.' : 'No se pudo activar. Revisa los mensajes de arriba.');
    } catch (e) {
      console.error('[PushToggle]', e);
      setHint(friendlyError(e));
    } finally {
      setBusy(false);
      if (step !== 'ok') setStep('idle');
    }
  }

  // ---------- asistente de recuperación (permiso denegado) ----------
  const WIZARD_STEPS = [
    {
      title: 'Paso 1 — Permiso de Android para Chrome',
      text: 'Las pushes salen por Chrome, no por la app. Ve a Ajustes de Android → Aplicaciones → Chrome → Notificaciones y actívalo (revisa también las categorías internas: "Sitios web" debe estar activada). Vuelve aquí y pulsa Comprobar.',
    },
    {
      title: 'Paso 2 — Desbloquear el sitio en Chrome',
      text: 'Abre alliancehub.app en una pestaña de Chrome (no la app instalada), toca el candado 🔒 → Configuración del sitio → Notificaciones → elige "Preguntar (por defecto)". Vuelve y pulsa Comprobar.',
    },
    {
      title: 'Paso 3 — Último recurso: resetear Chrome',
      text: 'Si sigue bloqueado, el estado interno de Chrome está corrupto: Ajustes → Aplicaciones → Chrome → Almacenamiento → Borrar caché; y si no basta, "Borrar datos" (cerrará tus sesiones de Chrome) o desinstala las actualizaciones de Chrome y actualízalo de nuevo. Vuelve y pulsa Comprobar.',
    },
  ];

  async function wizardCheck() {
    setWizardChecking(true);
    try {
      // Forzar relectura: la Permissions API emite 'change' sola, pero re-leemos
      // Notification.permission por si el cambio ya ocurrió con la app abierta.
      setPermNow(Notification.permission);
      if (Notification.permission === 'granted') {
        const ok = await doSubscribe();
        if (ok) { setWizardStep(0); setHint(null); return; }
      } else if (Notification.permission !== 'denied') {
        const ok = await doSubscribe(); // estado 'default': mostrará el diálogo
        if (ok) { setWizardStep(0); setHint(null); return; }
      }
      setWizardStep((s) => Math.min(s + 1, WIZARD_STEPS.length - 1));
    } finally {
      setWizardChecking(false);
    }
  }

  const showWizard = permNow === 'denied' && !busy;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxWidth: 'min(460px, 100%)', boxSizing: 'border-box' }}>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
        <button
          type="button"
          onClick={onToggle}
          disabled={busy}
          title={enabled ? 'Desactivar notificaciones' : 'Activar notificaciones'}
          aria-label={enabled ? 'Desactivar notificaciones push en este dispositivo' : 'Activar notificaciones push en este dispositivo'}
          aria-pressed={enabled}
          style={{
            minWidth: 56, minHeight: 44, padding: '10px 6px', border: 'none',
            background: 'transparent', cursor: busy ? 'wait' : 'pointer', flexShrink: 0,
          }}
        >
          <span style={{
            display: 'block', width: 44, height: 24, borderRadius: 12, position: 'relative',
            background: enabled ? colors.accent : colors.border, transition: 'background 0.2s',
            margin: '0 auto',
          }}>
            <span style={{
              position: 'absolute', top: 3, left: enabled ? 23 : 3, width: 18, height: 18,
              borderRadius: '50%', background: '#fff', transition: 'left 0.2s',
            }} />
          </span>
        </button>
        <span style={{ fontSize: 13, fontWeight: 600, color: enabled ? colors.success : colors.muted }}>
          {checking ? 'Comprobando notificaciones…' : enabled ? '✓ Notificaciones activadas' : 'Notificaciones push'}
        </span>
      </span>
      {healed && enabled && (
        <span style={{ fontSize: 12, color: colors.info }}>
          ℹ️ Detectamos que el permiso estaba activo sin suscripción y la hemos regenerado automáticamente.
        </span>
      )}
      {busy && step !== 'idle' && step !== 'ok' && (
        <span style={{
          fontSize: 12, color: colors.info, background: colors.cardAlt,
          border: `1px solid ${colors.border}`, borderRadius: 8, padding: '8px 10px',
        }}>
          ⏳ {STEP_LABEL[step]}
        </span>
      )}
      {step === 'ok' && (
        <span style={{
          fontSize: 12, color: colors.success, background: colors.cardAlt,
          border: `1px solid ${colors.border}`, borderRadius: 8, padding: '8px 10px',
        }}>
          ✅ Listo. Ya puedes recibir avisos incluso con la app cerrada.
        </span>
      )}
      {hint && !busy && (
        <span style={{
          fontSize: 12, color: colors.warning, background: colors.cardAlt,
          border: `1px solid ${colors.border}`, borderRadius: 8, padding: '8px 10px',
        }}>
          ⚠️ {hint}
        </span>
      )}
      {showWizard && (
        <span style={{
          display: 'block', fontSize: 12, color: colors.muted, background: colors.cardAlt,
          border: `1px solid ${colors.warning}`, borderRadius: 8, padding: '10px 12px',
        }}>
          <b style={{ color: colors.warning }}>🔓 Recuperar notificaciones</b>
          <br /><br />
          <b>{WIZARD_STEPS[wizardStep].title}</b>
          <br />
          {WIZARD_STEPS[wizardStep].text}
          <br /><br />
          <button
            type="button"
            onClick={wizardCheck}
            disabled={wizardChecking}
            style={{
              background: colors.accent, color: '#fff', border: 'none', borderRadius: 8,
              minHeight: 44, padding: '10px 16px', fontSize: 13, fontWeight: 700, cursor: wizardChecking ? 'wait' : 'pointer',
            }}
          >
            {wizardChecking ? 'Comprobando…' : 'Comprobar'}
          </button>
        </span>
      )}
      <span style={{ fontSize: 11, color: colors.muted }}>
        Diagnóstico — permiso según Chrome: <b>{permNow}</b>
        {permNow === 'denied' && ' (bloqueado: sigue el asistente de recuperación)'}
        {permNow === 'default' && ' (aún sin decidir: al activar debería salir el diálogo del sistema)'}
        {permNow === 'granted' && ' (Chrome lo permite)'}
      </span>
    </div>
  );
}
