import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { resolveShortLink } from '../../lib/shortLinks';
import { colors } from '../../theme';
import Loader from '../../components/Loader';

/**
 * ShortLinkPage — ruta /j/:code.
 * Resuelve un enlace corto propio (alliancehub.app/j/XXXXXX) y redirige
 * al enlace largo de la partida, dentro de la app. Si el código no vale
 * (no existe, fue revocado o su partida ya no existe — los enlaces no
 * caducan), muestra el mensaje en español en vez de redirigir a ningún lado.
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
        // El destino es un enlace de AllianceHub: navegar dentro de la app
        // para no perder la sesión. Si apuntara fuera, salir por URL completa.
        try {
          const url = new URL(target, window.location.origin);
          if (url.origin === window.location.origin) {
            navigate(`${url.pathname}${url.search}`, { replace: true });
            return;
          }
        } catch {
          // URL no válida: tratar como enlace inválido.
        }
        window.location.replace(target);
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
          ? 'El enlace corto no existe, fue revocado o su partida ya no existe. Pídele a quien te lo pasó que te comparta uno nuevo.'
          : 'No se pudo comprobar el enlace ahora mismo. Inténtalo de nuevo en un momento.'}
      </p>
      <Link to="/partidas" style={{ color: colors.accent, fontWeight: 700 }}>Ver partidas</Link>
    </div>
  );
}
