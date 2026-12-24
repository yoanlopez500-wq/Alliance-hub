import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { resolveShortLink } from '../../lib/shortLinks';
import { colors } from '../../theme';
import Loader from '../../components/Loader';

/**
 * ShortLinkPage — ruta /j/:code.
 * Resuelve un enlace con nombre (alliancehub.app/j/<slug-de-la-partida>,
 * o el código viejo de 6 caracteres) y redirige a la partida, dentro
 * de la app. Si no vale (no existe, fue revocado o su partida ya no
 * existe — los enlaces no caducan), muestra el mensaje en español.
 */
export default function ShortLinkPage() {
  const { code = '' } = useParams();
  const navigate = useNavigate();
  const [state, setState] = useState<'loading' | 'invalid' | 'error'>('loading');

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const target = await resolveShortLink(code);
        if (cancelled) return;
        if (!target) {
          setState('invalid');
          return;
        }
        // Solo destinos internos: un /j/ nunca redirige fuera de
        // AllianceHub (anti-open-redirect), aunque la fila esté mal.
        try {
          const url = new URL(target, window.location.origin);
          if (url.hostname === 'alliancehub.app'
              || url.origin === window.location.origin) {
            navigate(`${url.pathname}${url.search}`, { replace: true });
            return;
          }
        } catch {
          // URL no válida: tratar como enlace inválido.
        }
        setState('invalid');
      } catch {
        if (!cancelled) setState('error');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [code, navigate]);

  if (state === 'loading') return <Loader />;

  return (
    <div style={{ maxWidth: 520, margin: '100px auto', textAlign: 'center', padding: 16 }}>
      <div style={{ fontSize: 56, marginBottom: 16 }}>🔗</div>
      <h1 style={{ color: colors.text, margin: '0 0 8px' }}>Este enlace ya no funciona</h1>
      <p style={{ color: colors.muted, margin: '0 0 24px' }}>
        {state === 'invalid'
          ? 'Este enlace no existe, fue revocado o su partida ya no existe. Pídele a quien te lo pasó que te comparta uno nuevo.'
          : 'No se pudo comprobar el enlace ahora mismo. Inténtalo de nuevo en un momento.'}
      </p>
      <Link to="/partidas" style={{ color: colors.accent, fontWeight: 700 }}>Ver partidas</Link>
    </div>
  );
}
