// AllianceIdentificationForm.tsx — formulario publico de identificacion por alianza.
//
// El miembro abre el enlace corto (/j/...) desde WhatsApp, en el movil, y se
// identifica solo para su alianza: username, ID de juego, ultimos 4 de su
// WhatsApp, para que se apunta, cuanto tiempo planea estar activo y notas.
// Sin login: el envio va por la RPC submit_alliance_identification (como las
// preguntas de partida, match_question_ask). Si el jugador ya tiene sesion
// de AllianceHub, el ID y el nombre se prellenan por comodidad, pero se
// pueden editar.
//
// Sin aprobacion: lo que se envia entra directo en la lista de la alianza.
// Llenarlo NO es obligatorio para ser miembro ni titular: es solo para que
// el lider sepa quien esta activo y con que ID juega. Y NO se liga a
// ninguna partida: un registro por jugador y alianza, que dura en el tiempo.
//
// Abajo del formulario, la lista publica de la alianza: username, para que
// se apunta y disponibilidad. Los ultimos 4 NUNCA se muestran aqui (la RPC
// los devuelve NULL a quien no es staff ni manager de la alianza).

import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { publicDb } from '../../lib/api';
import { getStoredPlayerName, usePlayerSession } from '../../lib/playerSession';
import { colors } from '../../theme';
import Button from '../../components/Button';
import {
  EMPTY_IDENTIFICATION_FORM,
  submitAllianceIdentification,
  validateIdentificationForm,
  type IdentificationFormInput,
} from '../../lib/allianceIdentification';
import IdentificationFormFields from '../match/IdentificationFormFields';
import AllianceIdentificationRoster from './AllianceIdentificationRoster';

interface AllianceInfo {
  id: string;
  name: string;
  identification_form_enabled: boolean;
}

export default function AllianceIdentificationForm() {
  const { id } = useParams();
  const { session } = usePlayerSession();
  const [alliance, setAlliance] = useState<AllianceInfo | null>(null);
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
        .from('alliances')
        .select('id, name, identification_form_enabled')
        .eq('id', id)
        .maybeSingle();
      if (!cancelled) {
        setAlliance((data as AllianceInfo | null) ?? null);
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
      await submitAllianceIdentification(id, checked.value);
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
  if (!alliance) {
    return (
      <div style={{ padding: 16 }}>
        <h1 style={{ color: colors.text }}>Identificación</h1>
        <p style={{ color: colors.muted }}>Esta alianza no existe o ya no está disponible.</p>
      </div>
    );
  }

  return (
    <div style={{ maxWidth: 560, margin: '0 auto', padding: 16 }}>
      <h1 style={{ color: colors.text, margin: '0 0 4px' }}>Identifícate para esta alianza</h1>
      <p style={{ color: colors.muted, margin: '0 0 16px' }}>{alliance.name}</p>

      {alliance.identification_form_enabled ? (
        <form onSubmit={onSubmit} style={{ display: 'grid', gap: 10 }}>
          <p style={{ color: colors.muted, fontSize: 13, margin: 0 }}>
            Con esto el líder sabe quién eres, con qué ID juegas y para qué te apuntas.
            No es obligatorio para jugar: es solo para armar los equipos.
          </p>

          <IdentificationFormFields form={form} onChange={setForm} />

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
              ✅ Listo, ya estás en la lista de esta alianza. Si cambia algo, vuelve a enviarlo
              y se actualiza.
            </p>
          )}

          <Button type="submit" disabled={saving}>
            {saving ? 'Enviando…' : 'Enviar identificación'}
          </Button>
        </form>
      ) : (
        <p style={{ color: colors.muted }}>
          El formulario de identificación no está activo para esta alianza.
        </p>
      )}

      <h2 style={{ color: colors.text, margin: '28px 0 8px', fontSize: 18 }}>Quiénes se han identificado</h2>
      <AllianceIdentificationRoster key={rosterKey} allianceId={alliance.id} />
    </div>
  );
}
