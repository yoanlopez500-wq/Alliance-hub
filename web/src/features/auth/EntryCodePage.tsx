import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { colors } from '../../theme';
import { publicDb, setSessionToken } from '../../lib/api';

/**
 * Entrada directa desde el formulario de reclutamiento del Panel:
 * el líder aceptó la solicitud y el enlace trae un código de un solo uso.
 * Se canjea por la sesión de jugador no-auth (ID + nombre) y entra directo.
 */
export default function EntryCodePage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [error, setError] = useState('');
  const [welcome, setWelcome] = useState('');
  const done = useRef(false);

  useEffect(() => {
    if (done.current) return;
    done.current = true;
    const code = params.get('codigo') ?? '';
    if (!code) {
      setError('Este enlace de entrada no trae código. Pide uno nuevo a tu líder.');
      return;
    }
    (async () => {
      const { data, error: rpcError } = await publicDb.rpc('census_redeem_entry_code', {
        p_code: code,
      });
      if (rpcError || !data?.token) {
        setError(rpcError?.message
          || 'Este enlace de entrada no es válido o ya venció. Pide uno nuevo a tu líder.');
        return;
      }
      setSessionToken(data.token, Number(data.player_id));
      try { localStorage.setItem('ah2_player_name', data.username ?? ''); } catch { /* noop */ }
      setWelcome(data.section_name
        ? `¡Bienvenido a ${data.section_name}, ${data.username}!`
        : `¡Bienvenido, ${data.username}!`);
      window.setTimeout(() => {
        if (data.section_slug) navigate(`/a/${data.section_slug}`, { replace: true });
        else window.location.replace('https://panel.alliancehub.app/?area=alianza');
      }, 1400);
    })();
  }, [params, navigate]);

  return (
    <div style={{ maxWidth: 520, margin: '0 auto', padding: '48px 16px', textAlign: 'center' }}>
      <div style={{
        background: colors.card, border: `1px solid ${colors.border}`,
        borderRadius: 16, padding: 28,
      }}>
        <div style={{ fontSize: 48 }} aria-hidden>{error ? '📭' : '🎉'}</div>
        <h1 style={{ fontSize: 24, margin: '8px 0' }}>
          {error ? 'Enlace no válido' : welcome || 'Creando tu sesión…'}
        </h1>
        <p style={{ color: colors.muted }}>
          {error || 'Tu sesión de jugador quedó lista, sin contraseña. Entrando a tu alianza…'}
        </p>
        {error && (
          <p style={{ marginTop: 16 }}>
            <Link to="/login?mode=player" style={{ color: colors.accent }}>
              Entrar con mi ID y nombre
            </Link>
          </p>
        )}
      </div>
    </div>
  );
}
