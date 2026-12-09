// MatchIdentificationForm.tsx — formulario publico de identificacion por partida.
//
// El jugador abre el enlace corto (/j/...) desde WhatsApp, en el movil, y se
// identifica solo: username, ID de juego, ultimos 4 de su WhatsApp, para que
// se apunta, cuanto tiempo planea estar activo y notas. Sin login: el envio
// va por la RPC submit_match_identification (como las preguntas de partida,
// match_question_ask). Si el jugador ya tiene sesion de AllianceHub, el ID
// y el nombre se prellenan por comodidad, pero se pueden editar.
//
// Sin aprobacion: lo que se envia entra directo en la lista de la partida.
// Llenarlo NO es obligatorio para ser titular: es solo para que el lider
// sepa quien esta activo y con que ID juega.
//
// Abajo del formulario, la lista publica de la partida: username, para que
// se apunta y disponibilidad. Los ultimos 4 NUNCA se muestran aqui (la RPC
// los devuelve NULL a quien no es staff ni manager de la partida).

import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { publicDb } from '../../lib/api';
import { getStoredPlayerName, usePlayerSession } from '../../lib/playerSession';
import { colors, styles } from '../../theme';
import Button from '../../components/Button';
import { Input, Select, TextArea } from '../../components/Field';
import {
  EMPTY_IDENTIFICATION_FORM,
  IDENTIFICATION_AVAILABILITY,
  IDENTIFICATION_SIGNUPS,
  submitMatchIdentification,
  validateIdentificationForm,
  type IdentificationFormInput,
} from '../../lib/matchIdentification';
import MatchIdentificationRoster from './MatchIdentificationRoster';

interface MatchInfo {
  id: string;
  name: string;
  identification_form_enabled: boolean;
}

export default function MatchIdentificationForm() {
  const { id } = useParams();
  const { session } = usePlayerSession();
  const [match, setMatch] = useState<MatchInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState<IdentificationFormInput>(EMPTY_IDENTIFICATION_FORM);
  const [prefilled, setPrefilled] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [sent, setSent] = useState(false);
  const [rosterKey, setRosterKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!id) return;
      const { data } = await publicDb
        .from('matches')
        .select('id, name, identification_form_enabled')
        .eq('id', id)
        .maybeSingle();
      if (!cancelled) {
        setMatch((data as MatchInfo | null) ?? null);
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id]);

  // Si el jugador ya tiene sesion, prellenar ID y nombre (editable).
  useEffect(() => {
    if (prefilled || !session) return;
    const storedName = getStoredPlayerName();
    setForm((f) => ({
      ...f,
      playerId: session.playerId,
      username: storedName || f.username,
    }));
    setPrefilled(true);
  }, [session, prefilled]);

  function toggleSignup(value: string) {
    setForm((f) => ({
      ...f,
      signups: f.signups.includes(value)
        ? f.signups.filter((s) => s !== value)
        : [...f.signups, value],
    }));
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    const checked = validateIdentificationForm(form);
    if (!checked.ok || !checked.value || !id) {
      setErrors(checked.errors);
      return;
    }
    setErrors([]);
    setSaving(true);
    try {
      await submitMatchIdentification(id, checked.value);
      setSent(true);
      setRosterKey((k) => k + 1);
    } catch (err) {
      setErrors([err instanceof Error ? err.message : 'No se pudo enviar. Inténtalo de nuevo.']);
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return <p style={{ color: colors.muted, padding: 16 }}>Cargando…</p>;
  }
  if (!match) {
    return (
      <div style={{ padding: 16 }}>
        <h1 style={{ color: colors.text }}>Identificación</h1>
        <p style={{ color: colors.muted }}>Esta partida no existe o ya no está disponible.</p>
      </div>
    );
  }

  return (
    <div style={{ maxWidth: 560, margin: '0 auto', padding: 16 }}>
      <h1 style={{ color: colors.text, margin: '0 0 4px' }}>Identifícate para esta partida</h1>
      <p style={{ color: colors.muted, margin: '0 0 16px' }}>{match.name}</p>

      {match.identification_form_enabled ? (
        <form onSubmit={onSubmit} style={{ display: 'grid', gap: 10 }}>
          <p style={{ color: colors.muted, fontSize: 13, margin: 0 }}>
            Con esto el líder sabe quién eres, con qué ID juegas y para qué te apuntas.
            No es obligatorio para jugar: es solo para armar el equipo.
          </p>

          <label style={{ fontSize: 12, color: colors.muted }}>Tu nombre en el juego</label>
          <Input
            value={form.username}
            maxLength={60}
            placeholder="Ej: Nanix500"
            onChange={(e) => setForm({ ...form, username: e.target.value })}
            style={styles.input}
          />

          <label style={{ fontSize: 12, color: colors.muted }}>Tu ID de usuario en el juego</label>
          <Input
            type="number"
            inputMode="numeric"
            value={form.playerId || ''}
            placeholder="Ej: 56020966"
            onChange={(e) => setForm({ ...form, playerId: parseInt(e.target.value) || 0 })}
            style={styles.input}
          />

          <label style={{ fontSize: 12, color: colors.muted }}>
            Últimos 4 dígitos de tu WhatsApp
          </label>
          <Input
            type="text"
            inputMode="numeric"
            maxLength={4}
            value={form.whatsappLast4}
            placeholder="Ej: 1234"
            onChange={(e) =>
              setForm({ ...form, whatsappLast4: e.target.value.replace(/[^0-9]/g, '').slice(0, 4) })
            }
            style={styles.input}
          />
          <p style={{ color: colors.muted, fontSize: 12, margin: 0 }}>
            Solo los ven el admin y el líder de la alianza, para comprobar que eres tú.
            Los demás jugadores no los ven.
          </p>

          <span style={{ fontSize: 12, color: colors.muted }}>¿Para qué te apuntas?</span>
          {IDENTIFICATION_SIGNUPS.map((o) => (
            <label
              key={o.value}
              style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, color: colors.text, cursor: 'pointer' }}
            >
              <input
                type="checkbox"
                checked={form.signups.includes(o.value)}
                onChange={() => toggleSignup(o.value)}
              />
              {o.label}
            </label>
          ))}

          <label style={{ fontSize: 12, color: colors.muted }}>¿Cuánto tiempo planeas estar activo?</label>
          <Select
            value={form.availableUntil}
            onChange={(e) => setForm({ ...form, availableUntil: e.target.value })}
            style={styles.input}
          >
            {IDENTIFICATION_AVAILABILITY.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>

          <label style={{ fontSize: 12, color: colors.muted }}>Notas (opcional)</label>
          <TextArea
            rows={3}
            maxLength={500}
            value={form.notes}
            placeholder="Ej: solo puedo jugar de noche"
            onChange={(e) => setForm({ ...form, notes: e.target.value })}
            style={styles.input}
          />

          {errors.length > 0 && (
            <div style={{ color: colors.danger, fontSize: 13 }}>
              {errors.map((err) => (
                <p key={err} style={{ margin: '2px 0' }}>
                  {err}
                </p>
              ))}
            </div>
          )}
          {sent && (
            <p style={{ color: colors.success, fontSize: 13, margin: 0 }}>
              ✅ Listo, ya estás en la lista de esta partida. Si cambia algo, vuelve a enviarlo
              y se actualiza.
            </p>
          )}

          <Button type="submit" disabled={saving}>
            {saving ? 'Enviando…' : 'Enviar identificación'}
          </Button>
        </form>
      ) : (
        <p style={{ color: colors.muted }}>
          El formulario de identificación no está activo para esta partida.
        </p>
      )}

      <h2 style={{ color: colors.text, margin: '28px 0 8px', fontSize: 18 }}>Quiénes se han identificado</h2>
      <MatchIdentificationRoster key={rosterKey} matchId={match.id} />
    </div>
  );
}
