// IdentificationFormFields.tsx — los campos del formulario de identificacion.
//
// Compartidos por el formulario publico (el jugador se identifica solo) y
// por el editor manual del lider en el panel de admin. Misma validacion en
// los dos sitios (validateIdentificationForm) y mismo guardado
// (submitMatchIdentification, que actualiza por partida + jugador).

import { Input, Select, TextArea } from '../../components/Field';
import { colors, styles } from '../../theme';
import {
  IDENTIFICATION_AVAILABILITY,
  IDENTIFICATION_SIGNUPS,
  type IdentificationFormInput,
} from '../../lib/matchIdentification';

interface Props {
  form: IdentificationFormInput;
  onChange: (next: IdentificationFormInput) => void;
  /** Al editar, el ID no se cambia: es la identidad de la fila. */
  lockPlayerId?: boolean;
}

export default function IdentificationFormFields({ form, onChange, lockPlayerId = false }: Props) {
  function toggleSignup(value: string) {
    onChange({
      ...form,
      signups: form.signups.includes(value)
        ? form.signups.filter((s) => s !== value)
        : [...form.signups, value],
    });
  }

  return (
    <>
      <label style={{ fontSize: 12, color: colors.muted }}>Nombre en el juego</label>
      <Input
        value={form.username}
        maxLength={60}
        placeholder="Ej: Nanix500"
        onChange={(e) => onChange({ ...form, username: e.target.value })}
        style={styles.input}
      />

      <label style={{ fontSize: 12, color: colors.muted }}>ID de usuario en el juego</label>
      <Input
        type="number"
        inputMode="numeric"
        value={form.playerId || ''}
        placeholder="Ej: 56020966"
        disabled={lockPlayerId}
        onChange={(e) => onChange({ ...form, playerId: parseInt(e.target.value) || 0 })}
        style={styles.input}
      />
      {lockPlayerId && (
        <p style={{ color: colors.muted, fontSize: 12, margin: 0 }}>
          El ID no se cambia al editar: es lo que identifica a este jugador en la lista.
        </p>
      )}

      <label style={{ fontSize: 12, color: colors.muted }}>
        Últimos 4 dígitos de su WhatsApp
      </label>
      <Input
        type="text"
        inputMode="numeric"
        maxLength={4}
        value={form.whatsappLast4}
        placeholder="Ej: 1234"
        onChange={(e) =>
          onChange({ ...form, whatsappLast4: e.target.value.replace(/[^0-9]/g, '').slice(0, 4) })
        }
        style={styles.input}
      />
      <p style={{ color: colors.muted, fontSize: 12, margin: 0 }}>
        Solo los ven el admin y el líder de la alianza. Los demás jugadores no los ven.
      </p>

      <span style={{ fontSize: 12, color: colors.muted }}>¿Para qué se apunta?</span>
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

      <label style={{ fontSize: 12, color: colors.muted }}>¿Cuánto tiempo planea estar activo?</label>
      <Select
        value={form.availableUntil}
        onChange={(e) => onChange({ ...form, availableUntil: e.target.value })}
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
        placeholder="Ej: solo puede jugar de noche"
        onChange={(e) => onChange({ ...form, notes: e.target.value })}
        style={styles.input}
      />
    </>
  );
}
