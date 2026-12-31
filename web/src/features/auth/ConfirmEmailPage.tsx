import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { publicDb } from '../../lib/api';
import Button from '../../components/Button';
import { Input } from '../../components/Field';
import { styles, colors } from '../../theme';

export const CONFIRM_REDIRECT_URL = 'https://alliancehub.app/confirmar-correo';

/** Envía (o reenvía) el correo de confirmación de una cuenta Auth sin verificar. */
export async function sendConfirmationEmail(email: string): Promise<string | null> {
  const { error } = await publicDb.auth.resend({
    type: 'signup',
    email: email.trim(),
    options: { emailRedirectTo: CONFIRM_REDIRECT_URL },
  });
  return error ? error.message : null;
}

export const CHECK_EMAIL_NOTICE =
  'Cuenta creada. Te enviamos un correo de confirmación: ábrelo y pulsa el enlace para activar tu cuenta antes de iniciar sesión. Revisa también spam.';

/**
 * Aterrizaje del enlace de confirmación de Supabase.
 * Soporta token_hash (?token_hash=...&type=signup) y el flujo clásico con
 * sesión en el hash (#access_token=...&type=signup). Si el enlace expiró,
 * ofrece reenviar el correo.
 */
export default function ConfirmEmailPage() {
  const [params] = useSearchParams();
  const [state, setState] = useState<'working' | 'ok' | 'expired' | 'idle'>('working');
  const [email, setEmail] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    (async () => {
      const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
      const errDesc = params.get('error_description') || hash.get('error_description');
      const tokenHash = params.get('token_hash');
      const type = params.get('type') || hash.get('type');
      if (errDesc) { setState('expired'); return; }
      if (tokenHash) {
        const { error } = await publicDb.auth.verifyOtp({
          token_hash: tokenHash,
          type: type === 'email' ? 'email' : 'signup',
        });
        setState(error ? 'expired' : 'ok');
        return;
      }
      if (hash.get('access_token')) {
        // supabase-js procesa el hash y abre sesión; basta comprobarla.
        const { data } = await publicDb.auth.getSession();
        setState(data.session ? 'ok' : 'expired');
        return;
      }
      setState('idle');
    })();
  }, [params]);

  async function resend(e: React.FormEvent) {
    e.preventDefault();
    if (!email.trim()) { setNotice('Escribe el correo con el que te registraste.'); return; }
    setBusy(true); setNotice(null);
    const err = await sendConfirmationEmail(email);
    setBusy(false);
    setNotice(err
      ? 'No se pudo reenviar: ' + err
      : 'Si esa cuenta existe y aún no está confirmada, te acabamos de reenviar el enlace. Revisa también spam.');
  }

  return (
    <div style={{ display: 'flex', justifyContent: 'center', padding: '0 16px' }}>
      <div style={{ ...styles.card, maxWidth: 420, width: '100%', textAlign: 'center' }}>
        <h1 style={{ fontSize: 22, marginTop: 0 }}>Confirmar correo</h1>
        {state === 'working' && <p style={{ color: colors.muted }}>Confirmando tu correo…</p>}
        {state === 'ok' && (
          <>
            <p>✅ Correo confirmado. Tu cuenta ya está activa.</p>
            <p><Link to="/login?mode=admin" style={{ color: colors.accent }}>Iniciar sesión</Link></p>
          </>
        )}
        {(state === 'expired' || state === 'idle') && (
          <>
            <p style={{ color: colors.muted, fontSize: 14 }}>
              {state === 'expired'
                ? 'Ese enlace ya expiró o no es válido. Pide uno nuevo aquí:'
                : 'Si te registraste y no te llegó el correo de confirmación, pídelo de nuevo aquí:'}
            </p>
            <form onSubmit={resend}>
              <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)}
                placeholder="tu@correo.com" style={{ width: '100%', marginBottom: 12 }} />
              <Button type="submit" disabled={busy} style={{ width: '100%' }}>
                {busy ? 'Enviando…' : 'Reenviar correo de confirmación'}
              </Button>
            </form>
            {notice && <p style={{ fontSize: 13, color: colors.muted }}>{notice}</p>}
            <p style={{ fontSize: 13 }}><Link to="/login?mode=admin" style={{ color: colors.accent }}>Volver a iniciar sesión</Link></p>
          </>
        )}
      </div>
    </div>
  );
}
