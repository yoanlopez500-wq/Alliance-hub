import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { publicDb, getSessionToken, getStoredPlayerId } from '../../lib/api';
import { usePlayerSession } from '../../lib/playerSession';
import { colors, styles } from '../../theme';
import Button from '../../components/Button';
import { Input, Select, TextArea } from '../../components/Field';
import Loader from '../../components/Loader';
import { VerificationBadge } from '../../components/Badge';
import Captcha, { captchaMissing } from '../auth/captcha';
import { sendConfirmationEmail, CHECK_EMAIL_NOTICE } from '../auth/ConfirmEmailPage';
import { findSimilarAlliances, similarWarningText, BLOCKED_ACTIONS_TEXT, type SimilarHit } from '../../lib/verification';

interface AllianceOpt { id: string; name: string; tag: string | null; slug: string | null; verification_status: string | null }

/**
 * RegisterLeaderDirectPage — registro de lider SIN solicitud ni invitacion
 * (auto-registro, 30 nov 2026). Adaptada de RegisterLeaderPage: mismo
 * formulario de cuenta (email + contrasena + nombre visible), pero sin
 * codigo: elige crear una alianza nueva o reclamar una existente sin lider
 * de panel activo. La Edge Function complete-leader-self-signup crea la
 * cuenta como alliance_leader SIN verificar: desde el primer momento tiene
 * casi todo, y lo sensible se desbloquea solo cuando el admin certifique.
 */
export default function RegisterLeaderDirectPage() {
  const navigate = useNavigate();
  const { session } = usePlayerSession();
  const playerId = session?.playerId ?? getStoredPlayerId();

  const [mode, setMode] = useState<'create' | 'claim'>('create');
  const [alliances, setAlliances] = useState<AllianceOpt[] | null>(null);
  const [claimId, setClaimId] = useState('');

  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [supremacyId, setSupremacyId] = useState(playerId ? String(playerId) : '');
  const [discordUserId, setDiscordUserId] = useState('');
  const [allianceName, setAllianceName] = useState('');
  const [allianceTag, setAllianceTag] = useState('');
  const [allianceDescription, setAllianceDescription] = useState('');
  const [discordHandle, setDiscordHandle] = useState('');
  const [formError, setFormError] = useState('');
  const [notice, setNotice] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);

  useEffect(() => {
    if (playerId) setSupremacyId(String(playerId));
  }, [playerId]);

  useEffect(() => {
    (async () => {
      try {
        const { data } = await publicDb.from('alliances')
          .select('id, name, tag, slug, verification_status')
          .order('name');
        setAlliances((data as AllianceOpt[]) ?? []);
      } catch {
        setAlliances([]);
      }
    })();
  }, []);

  // Aviso en vivo mientras escribe nombre/tag (deteccion, no bloqueo: solo
  // el duplicado exacto de una verificada impide crear, y lo decide el servidor).
  const similarHits: SimilarHit[] = useMemo(() => {
    if (mode !== 'create' || !alliances) return [];
    if (!allianceName.trim() && !allianceTag.trim()) return [];
    return findSimilarAlliances(allianceName, allianceTag, alliances);
  }, [mode, allianceName, allianceTag, alliances]);

  const hardBlocked = similarHits.some(
    (h) => h.level === 'exact' && h.verificationStatus === 'verified',
  );

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError('');
    setNotice('');
    const name = displayName.trim();
    if (!name) { setFormError('El nombre visible es obligatorio.'); return; }
    if (!email || !password || password.length < 10) {
      setFormError('Email válido y contraseña de mínimo 10 caracteres son requeridos.');
      return;
    }
    if (password !== password2) { setFormError('Las contraseñas no coinciden.'); return; }
    const discord = discordUserId.trim();
    if (discord && !/^[0-9]{5,25}$/.test(discord)) {
      setFormError('ID de Discord inválido: solo números (5-25 dígitos).');
      return;
    }
    let sid: number | null = null;
    if (supremacyId.trim()) {
      const parsed = Number(supremacyId.trim());
      if (!Number.isInteger(parsed) || parsed <= 0) {
        setFormError('ID de jugador inválido. Debe ser un número positivo.');
        return;
      }
      sid = parsed;
    }
    if (mode === 'create') {
      if (!allianceName.trim()) { setFormError('El nombre de la alianza es obligatorio.'); return; }
      if (!/^[A-Z0-9]{2,10}$/.test(allianceTag.trim().toUpperCase())) {
        setFormError('El tag debe tener entre 2 y 10 caracteres (letras y números).');
        return;
      }
      if (hardBlocked) {
        setFormError('Ya existe una alianza verificada con ese nombre/tag. Cambia el nombre o el tag, o reclama la alianza si eres su líder.');
        return;
      }
    } else if (!claimId) {
      setFormError('Elige la alianza que quieres reclamar.');
      return;
    }

    const cm = captchaMissing(captchaToken);
    if (cm) { setFormError(cm); return; }
    setSubmitting(true);
    try {
      const token = getSessionToken();
      const pid = getStoredPlayerId();
      const resp = await fetch((import.meta.env.VITE_SUPABASE_URL ?? '') + '/functions/v1/complete-leader-self-signup', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: import.meta.env.VITE_SUPABASE_ANON_KEY ?? '',
          ...(pid && token ? { Authorization: `Player ${pid}:${token}` } : {}),
        },
        body: JSON.stringify({
          email: email.trim(),
          password,
          displayName: name,
          supremacyId: sid,
          discordUserId: discord || undefined,
          mode,
          allianceName: allianceName.trim(),
          allianceTag: allianceTag.trim().toUpperCase(),
          allianceDescription: allianceDescription.trim() || undefined,
          discordHandle: discordHandle.trim() || undefined,
          allianceId: mode === 'claim' ? claimId : undefined,
        }),
      });
      const data: any = await resp.json().catch(() => ({}));
      if (resp.ok && data?.success) {
        const err = await sendConfirmationEmail(email.trim());
        setNotice(err ? 'Cuenta creada, pero no se pudo enviar el correo de confirmación (' + err + '). Pídelo de nuevo en /confirmar-correo.' : CHECK_EMAIL_NOTICE);
        return;
      }
      setFormError(data?.error || 'Error al crear la cuenta (HTTP ' + resp.status + ').');
    } catch (err: any) {
      setFormError('Error de red al crear la cuenta: ' + err.message);
    } finally {
      setSubmitting(false);
    }
  }

  const claimed = mode === 'claim' ? alliances?.find((a) => a.id === claimId) : null;

  return (
    <div style={{ maxWidth: 560, margin: '40px auto', padding: '0 16px' }}>
      <div style={{ ...styles.card, padding: 32 }}>
        <h1 style={{ fontSize: 24, margin: '0 0 8px', textAlign: 'center' }}>Registro de líder de alianza</h1>
        <p style={{ textAlign: 'center', color: colors.muted, fontSize: 14, marginTop: 0 }}>
          Crea tu cuenta de líder sin solicitud ni invitación. Desde el primer momento puedes
          ver tu panel y tus miembros, crear partidas, invitar jugadores, aprobar miembros y
          nombrar colíderes.
        </p>

        {/* Que esta blindado hasta certificacion: en claro, antes de crear. */}
        <div style={{
          background: 'rgba(255,193,7,0.08)', border: `1px solid ${colors.warning}55`,
          borderRadius: 10, padding: '12px 14px', fontSize: 13, color: colors.text, marginBottom: 16,
        }}>
          <strong style={{ color: colors.warning }}>⚠ Sin verificar hasta que el admin te certifique.</strong>
          <p style={{ margin: '6px 0 0' }}>{BLOCKED_ACTIONS_TEXT}</p>
          <p style={{ margin: '6px 0 0', color: colors.muted }}>
            Para certificarte, sube evidencia desde tu panel de líder (captura del juego con la
            alianza, el líder y el tag). Subir evidencia no desbloquea nada por sí sola: solo le
            da al admin algo que mirar.
          </p>
        </div>

        {alliances === null && <Loader label="Cargando alianzas…" />}

        <form onSubmit={onSubmit} style={{ marginTop: 8 }}>
          <label style={{ display: 'block', fontSize: 13, color: colors.muted, marginBottom: 4 }}>¿Qué quieres hacer?</label>
          <Select value={mode} onChange={(e) => setMode(e.target.value as 'create' | 'claim')} style={{ width: '100%', marginBottom: 12 }}>
            <option value="create">Crear una alianza nueva</option>
            <option value="claim">Reclamar una alianza existente (sin líder de panel)</option>
          </Select>

          {mode === 'create' ? (
            <>
              <label style={{ display: 'block', fontSize: 13, color: colors.muted, marginBottom: 4 }}>Nombre de la alianza *</label>
              <Input value={allianceName} onChange={(e) => setAllianceName(e.target.value)} maxLength={80} style={{ width: '100%', marginBottom: 12 }} placeholder="Ej: Los Guerreros Águila" />
              <label style={{ display: 'block', fontSize: 13, color: colors.muted, marginBottom: 4 }}>Tag * (2–10 letras/números)</label>
              <Input value={allianceTag} onChange={(e) => setAllianceTag(e.target.value.toUpperCase())} maxLength={10} style={{ width: '100%', marginBottom: 12 }} placeholder="Ej: LGA" />
              {similarHits.length > 0 && (
                <div style={{ marginBottom: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {similarHits.slice(0, 3).map((h) => (
                    <div key={h.allianceId} style={{
                      background: h.level === 'exact' && h.verificationStatus === 'verified'
                        ? 'rgba(239,83,80,0.12)' : 'rgba(255,193,7,0.08)',
                      border: `1px solid ${h.level === 'exact' && h.verificationStatus === 'verified' ? colors.danger + '55' : colors.warning + '55'}`,
                      borderRadius: 8, padding: '8px 10px', fontSize: 13,
                    }}>
                      {similarWarningText(h)}{' '}
                      <Link to={`/alianzas/${h.allianceId}`} style={{ color: colors.accent }}>Ver alianza</Link>
                    </div>
                  ))}
                </div>
              )}
              <label style={{ display: 'block', fontSize: 13, color: colors.muted, marginBottom: 4 }}>Descripción (opcional)</label>
              <TextArea value={allianceDescription} onChange={(e) => setAllianceDescription(e.target.value)} rows={2} style={{ width: '100%', marginBottom: 12 }} placeholder="De qué va tu alianza…" />
              <label style={{ display: 'block', fontSize: 13, color: colors.muted, marginBottom: 4 }}>Discord de la alianza (opcional)</label>
              <Input value={discordHandle} onChange={(e) => setDiscordHandle(e.target.value)} style={{ width: '100%', marginBottom: 12 }} placeholder="Ej: discord.gg/tu-alianza o @tu-usuario" />
            </>
          ) : (
            <>
              <label style={{ display: 'block', fontSize: 13, color: colors.muted, marginBottom: 4 }}>Alianza a reclamar *</label>
              <Select value={claimId} onChange={(e) => setClaimId(e.target.value)} style={{ width: '100%', marginBottom: 12 }}>
                <option value="">— Elige una alianza —</option>
                {(alliances ?? []).map((a) => (
                  <option key={a.id} value={a.id}>{a.name} [{a.tag ?? '-'}]</option>
                ))}
              </Select>
              {claimed && (
                <div style={{ marginBottom: 12, display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, color: colors.muted }}>
                  <VerificationBadge status={claimed.verification_status} />
                  <span>Si esta alianza ya tiene un líder de panel activo, el registro se rechazará y tendrás que pedir certificación o contactar a un admin.</span>
                </div>
              )}
            </>
          )}

          <label style={{ display: 'block', fontSize: 13, color: colors.muted, marginBottom: 4 }}>Nombre visible * (cómo te verán en el panel)</label>
          <Input value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={50} style={{ width: '100%', marginBottom: 12 }} placeholder="Ej: Matadoremio" />
          <label style={{ display: 'block', fontSize: 13, color: colors.muted, marginBottom: 4 }}>Email *</label>
          <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} style={{ width: '100%', marginBottom: 12 }} />
          <label style={{ display: 'block', fontSize: 13, color: colors.muted, marginBottom: 4 }}>Contraseña * (mín. 10 caracteres)</label>
          <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} style={{ width: '100%', marginBottom: 12 }} />
          <label style={{ display: 'block', fontSize: 13, color: colors.muted, marginBottom: 4 }}>Repetir contraseña *</label>
          <Input type="password" value={password2} onChange={(e) => setPassword2(e.target.value)} style={{ width: '100%', marginBottom: 12 }} />
          <label style={{ display: 'block', fontSize: 13, color: colors.muted, marginBottom: 4 }}>
            Tu ID de Supremacy {playerId ? '(de tu sesión de jugador)' : '(opcional)'}
          </label>
          <Input
            type="number"
            min={1}
            value={supremacyId}
            readOnly={!!playerId}
            onChange={(e) => setSupremacyId(e.target.value)}
            style={{ width: '100%', marginBottom: 12, opacity: playerId ? 0.7 : 1 }}
            placeholder="Solo si quieres vincular tu jugador"
          />
          {!playerId && (
            <p style={{ fontSize: 12, color: colors.muted, marginTop: -6, marginBottom: 12 }}>
              Si ya tienes sesión de jugador en AllianceHub, tu ID se vincula solo. Si no, puedes ponerlo a mano.
            </p>
          )}
          <label style={{ display: 'block', fontSize: 13, color: colors.muted, marginBottom: 4 }}>Discord (opcional — ID numérico para DMs del bot)</label>
          <Input value={discordUserId} onChange={(e) => setDiscordUserId(e.target.value)} style={{ width: '100%', marginBottom: 16 }} placeholder="Ej: 123456789012345678" />

          {formError && <div style={{ color: colors.danger, fontSize: 13, marginBottom: 12 }}>{formError}</div>}
          {notice && <div style={{ color: colors.success, fontSize: 13, marginBottom: 12 }}>{notice}</div>}
          <Captcha onToken={setCaptchaToken} />
          <Button type="submit" disabled={submitting || alliances === null} style={{ width: '100%' }}>
            {submitting ? 'Creando cuenta…' : 'Crear mi cuenta de líder'}
          </Button>
        </form>

        <p style={{ color: colors.muted, fontSize: 13, textAlign: 'center', marginBottom: 0 }}>
          ¿Prefieres el proceso con aprobación del staff?{' '}
          <Link to="/lider/solicitud" style={{ color: colors.accent }}>Solicitar liderazgo</Link>
        </p>
      </div>
    </div>
  );
}
