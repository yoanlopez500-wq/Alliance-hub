import { useEffect, useState } from 'react';

/**
 * Consentimiento de Analytics (banner aceptar/rechazar).
 * - La elección se guarda en una cookie del dominio alliancehub.app, así
 *   vale para las tres aplicaciones (AllianceHub, Tactics y Panel).
 * - Sin elección, Analytics queda denegado (consentimiento por defecto en
 *   index.html) y se muestra el banner.
 * - Cualquier pie de página puede reabrir el aviso con el evento
 *   'ah-open-privacy' para cambiar la elección.
 */
const COOKIE = 'ah_analytics_consent';

function readChoice(): 'granted' | 'denied' | null {
  try {
    const m = document.cookie.match(new RegExp(`(?:^|; )${COOKIE}=(granted|denied)`));
    if (m) return m[1] as 'granted' | 'denied';
    const local = localStorage.getItem(COOKIE);
    if (local === 'granted' || local === 'denied') return local;
  } catch { /* almacenamiento bloqueado */ }
  return null;
}

function saveChoice(choice: 'granted' | 'denied') {
  try {
    const domain = window.location.hostname.endsWith('alliancehub.app')
      ? '; domain=.alliancehub.app'
      : '';
    document.cookie = `${COOKIE}=${choice}; path=/; max-age=${60 * 60 * 24 * 365}; SameSite=Lax${domain}`;
    localStorage.setItem(COOKIE, choice);
  } catch { /* noop */ }
  try {
    const w = window as unknown as { gtag?: (...args: unknown[]) => void };
    if (typeof w.gtag === 'function') {
      w.gtag('consent', 'update', { analytics_storage: choice });
      if (choice === 'granted') {
        // Contar la pantalla actual, que cargó sin consentimiento.
        w.gtag('event', 'page_view', {
          page_path: window.location.pathname + window.location.search,
          page_title: document.title,
        });
      }
    }
  } catch { /* noop */ }
}

export default function ConsentBanner() {
  const [choice, setChoice] = useState<'granted' | 'denied' | null>(() => readChoice());
  const [showInfo, setShowInfo] = useState(false);

  useEffect(() => {
    const open = () => setShowInfo(true);
    window.addEventListener('ah-open-privacy', open);
    return () => window.removeEventListener('ah-open-privacy', open);
  }, []);

  const decide = (c: 'granted' | 'denied') => {
    saveChoice(c);
    setChoice(c);
    setShowInfo(false);
  };

  if (choice && !showInfo) return null;

  return (
    <div
      role="dialog"
      aria-label="Privacidad y Analytics"
      style={{
        position: 'fixed', left: 12, right: 12, bottom: 12, zIndex: 9999,
        maxWidth: 560, margin: '0 auto', background: '#12173d', color: '#e8eaf6',
        border: '1px solid #2a3170', borderRadius: 16, padding: '16px 18px',
        boxShadow: '0 12px 40px rgba(0,0,0,.55)', fontSize: 14, lineHeight: 1.55,
      }}
    >
      <p style={{ margin: '0 0 6px', fontWeight: 800 }}>🍪 Privacidad y Analytics</p>
      <p style={{ margin: 0, color: '#b8bde0' }}>
        Usamos Google Analytics para contar visitas y ver qué pantallas se usan,
        y así mejorar AllianceHub. No recogemos nombres ni teléfonos, y en el
        Panel solo se cuentan pantallas. Puedes aceptar o rechazar; tu elección
        vale para AllianceHub, Tactics y el Panel, y puedes cambiarla cuando
        quieras desde el pie de página.
      </p>
      {showInfo && (
        <div style={{ marginTop: 10, color: '#b8bde0' }}>
          <p style={{ margin: '0 0 6px' }}>
            <strong style={{ color: '#e8eaf6' }}>Qué se mide:</strong> visitas,
            pantallas abiertas, país aproximado, tipo de dispositivo y eventos
            agregados (por ejemplo, cuántos formularios de reclutamiento se envían).
          </p>
          <p style={{ margin: '0 0 6px' }}>
            <strong style={{ color: '#e8eaf6' }}>Qué no se recoge:</strong> nombres,
            correos, teléfonos ni el contenido de tus partidas o mensajes. Los
            números de teléfono del censo nunca salen del Panel.
          </p>
          <p style={{ margin: 0 }}>
            Los datos los procesa Google según su política de privacidad. Dudas:
            contacto@alliancehub.app
          </p>
        </div>
      )}
      <div style={{ display: 'flex', gap: 10, marginTop: 14, flexWrap: 'wrap' }}>
        <button
          type="button"
          onClick={() => decide('granted')}
          style={{
            flex: 1, minHeight: 44, borderRadius: 12, border: 'none', cursor: 'pointer',
            background: '#ffb74d', color: '#1a1200', fontWeight: 800, fontSize: 15,
          }}
        >
          Aceptar
        </button>
        <button
          type="button"
          onClick={() => decide('denied')}
          style={{
            flex: 1, minHeight: 44, borderRadius: 12, cursor: 'pointer',
            background: 'transparent', color: '#e8eaf6', fontWeight: 800, fontSize: 15,
            border: '1px solid #4a529e',
          }}
        >
          Rechazar
        </button>
        {!showInfo && (
          <button
            type="button"
            onClick={() => setShowInfo(true)}
            style={{
              minHeight: 44, borderRadius: 12, cursor: 'pointer', background: 'transparent',
              color: '#9fa8da', fontWeight: 700, fontSize: 14, border: 'none',
              textDecoration: 'underline', textUnderlineOffset: 4,
            }}
          >
            Más información
          </button>
        )}
      </div>
    </div>
  );
}
