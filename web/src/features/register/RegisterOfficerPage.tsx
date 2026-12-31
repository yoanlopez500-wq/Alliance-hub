import { useEffect, useState } from 'react';
import { useSearchParams, Link, Navigate } from 'react-router-dom';
import { styles, colors } from '../../theme';
import { Input } from '../../components/Field';
import Button from '../../components/Button';
import { publicDb, getSessionToken, getStoredPlayerId } from '../../lib/api';
import Captcha, { captchaMissing } from '../auth/captcha';
import { sendConfirmationEmail, CHECK_EMAIL_NOTICE } from '../auth/ConfirmEmailPage';

/**
 * Registro de OFICIAL por invitacion de su lider (decision del usuario):
 * los oficiales son usuarios Auth (no cuentas de jugador), creados con un
 * codigo de invitacion generado en el panel de lider. La edge function
 * officer-signup crea la cuenta auth + la fila en alliance_officers.
 * Auto-registro (30 nov 2026): tambien acepta un nombramiento directo sin
 * codigo (?nomination=uuid): el lider te nombro desde su panel y al aceptar
 * se crea tu cuenta y se vincula tu auth_user_id a esa fila.
 */
export default function RegisterOfficerPage() {
  const [params] = useSearchParams();
  const preCode = params.get('code') ?? '';
  const nominationId = params.get('nomination') ?? '';
  const [code, setCode] = useState(preCode);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [nomInfo, setNomInfo] = useState<{ role: string; display_title: string | null; allianceName: string } | null>(null);

  // Info del nombramiento para mostrar (si la RLS lo deja leer; si no,
  // el registro sigue funcionando: la edge function valida el servidor).
  useEffect(() => {
    if (!nominationId) return;
    (async () => {
      try {
        const { data } = await publicDb.from('alliance_officers')
          .select('role, display_title, alliance_id')
          .eq('id', nominationId)
          .maybeSingle();
        if (!data) return;
        const row = data as { role: string; display_title: string | null; alliance_id: string };
        const { data: al } = await publicDb.from('alliances').select('name').eq('id', row.alliance_id).maybeSingle();
        setNomInfo({
          role: row.role,
          display_title: row.display_title,
          allianceName: (al as { name: string } | null)?.name ?? 'tu alianza',
        });
      } catch { /* sin info si falla */ }
    })();
  }, [nominationId]);

  if (done) return (<div style={{ display: 'flex', justifyContent: 'center' }}><div style={{ ...styles.card, maxWidth: 420, width: '100%', textAlign: 'center' }}><p>{notice || CHECK_EMAIL_NOTICE}</p><p><Link to="/login?mode=admin" style={{ color: colors.accent }}>Ir a iniciar sesión</Link></p></div></div>);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const cm = captchaMissing(captchaToken);
    if (cm) { setError(cm); return; }
    if (password.length < 10) { setError('La contraseña debe tener mínimo 10 caracteres.'); return; }
    setBusy(true); setError(null);
    try {
      // H3 (3 dic 2026): si hay sesion de jugador, se manda para que el
      // servidor compruebe que eres el jugador de la invitacion. Sin sesion,
      // el flujo sigue igual: el codigo del lider es la prueba.
      const pid = getStoredPlayerId();
      const ptoken = getSessionToken();
      const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL ?? ''}/functions/v1/officer-signup`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: import.meta.env.VITE_SUPABASE_ANON_KEY ?? '',
          ...(pid && ptoken ? { Authorization: `Player ${pid}:${ptoken}` } : {}),
        },
        body: JSON.stringify(nominationId
          ? { email, password, displayName, nominationId }
          : { email, password, inviteCode: code, displayName }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? `Error ${res.status}`);
      const err = await sendConfirmationEmail(email.trim());
      setNotice(err ? 'Cuenta creada, pero no se pudo enviar el correo de confirmación (' + err + '). Pídelo de nuevo en /confirmar-correo.' : CHECK_EMAIL_NOTICE);
      setDone(true);
    } catch (e2: any) {
      setError(e2.message);
    } finally { setBusy(false); }
  }

  return (
    <div style={{ display: 'flex', justifyContent: 'center' }}>
      <div style={{ ...styles.card, maxWidth: 420, width: '100%' }}>
        <h2 style={{ color: colors.text, marginTop: 0 }}>⛨ Cuenta de oficial</h2>
        {nominationId ? (
          <p style={{ color: colors.muted, fontSize: 14 }}>
            {nomInfo
              ? <>Tu líder te nombró <strong style={{ color: colors.accent }}>{nomInfo.role === 'co_leader' ? 'co-líder' : 'oficial'}{nomInfo.display_title ? ` (${nomInfo.display_title})` : ''}</strong> de <strong style={{ color: colors.accent }}>{nomInfo.allianceName}</strong>. Crea tu cuenta para aceptar: hasta que aceptes, el nombramiento es solo un título sin permisos.</>
              : <>Tu líder te nombró oficial/co-líder de tu alianza. Crea tu cuenta para aceptar el nombramiento.</>}
          </p>
        ) : (
          <p style={{ color: colors.muted, fontSize: 14 }}>
            Tu líder te ha invitado como oficial de la alianza. Crea tu cuenta con el código
            que te compartió. Con ella podrás gestionar sanciones, Mi Espacio y más.
          </p>
        )}
        {error && <p style={{ color: colors.danger, fontSize: 13 }}>{error}</p>}
        <form onSubmit={submit}>
          {!nominationId && (
            <Input placeholder="Código de invitación (AH...)" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} required />
          )}
          <Input placeholder="Tu nombre visible" value={displayName} onChange={(e) => setDisplayName(e.target.value)} required />
          <Input type="email" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} required />
          <Input type="password" placeholder="Contraseña (mín. 10)" value={password} onChange={(e) => setPassword(e.target.value)} required />
          <Captcha onToken={setCaptchaToken} />
          <Button type="submit" disabled={busy} style={{ width: '100%' }}>
            {nominationId ? 'Aceptar y crear mi cuenta' : 'Crear mi cuenta de oficial'}
          </Button>
        </form>
        <p style={{ color: colors.muted, fontSize: 13, marginBottom: 0 }}>
          ¿No tienes código? Pídeselo a tu líder en el panel de oficiales.{' '}
          <Link to="/login" style={{ color: colors.accent }}>Volver a entrar</Link>
        </p>
      </div>
    </div>
  );
}
