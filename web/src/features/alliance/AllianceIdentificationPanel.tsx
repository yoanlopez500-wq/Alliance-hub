// AllianceIdentificationPanel.tsx — panel del lider para las identificaciones
// de su alianza.
//
// Solo lo ven quienes gestionan la alianza (lider, co-lideres y staff): el
// padre decide si lo muestra. Aqui dentro:
// - Tarjeta con el enlace corto del formulario (/j/...) para compartir en
//   WhatsApp, con copiar y revocar (mismo sistema que las partidas; el
//   enlace muere con la alianza, sin caducidad). El formulario siempre
//   esta activo: no hay interruptor (decision de Yoan, 9 dic 2026).
// - La lista completa con ultimos 4, rendimiento pasado y añadir, editar
//   y borrar a mano.
// No se liga a ninguna partida: un registro por jugador y alianza.

import { useEffect, useState } from 'react';
import { getOrCreateShortLink, revokeShortLink, shortLinkUrl } from '../../lib/shortLinks';
import { allianceIdentificationFormUrl } from '../../lib/allianceIdentification';
import { colors, styles } from '../../theme';
import Button from '../../components/Button';
import { Input } from '../../components/Field';
import AllianceIdentificationRoster from './AllianceIdentificationRoster';

interface Props {
  allianceId: string;
  allianceName: string;
}

export default function AllianceIdentificationPanel({ allianceId, allianceName }: Props) {
  const [msg, setMsg] = useState('');
  const [shortUrl, setShortUrl] = useState('');
  const [shortCode, setShortCode] = useState('');
  const [shortBusy, setShortBusy] = useState(false);

  // Enlace corto del formulario (alliancehub.app/j/XXXXXX): es el enlace que
  // se comparte en WhatsApp. Reutiliza el mismo sistema de enlaces cortos
  // que las partidas. El formulario siempre esta activo, asi que el enlace
  // se genera al abrir el panel.
  useEffect(() => {
    let cancelled = false;
    setShortUrl('');
    setShortCode('');
    (async () => {
      try {
        const code = await getOrCreateShortLink(allianceIdentificationFormUrl(allianceId), undefined, allianceId);
        if (!cancelled) {
          setShortCode(code);
          setShortUrl(shortLinkUrl(code));
        }
      } catch {
        // Sin enlace corto no se rompe nada: queda el enlace largo del formulario.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [allianceId]);

  return (
    <div style={{ ...styles.card, marginTop: 14 }}>
      <h3 style={{ margin: '0 0 10px', color: colors.text }}>🪪 Identificaciones (formulario)</h3>
      <p style={{ fontSize: 12, color: colors.muted, margin: '0 0 10px' }}>
        Cada miembro se identifica una vez para {allianceName || 'la alianza'}: username, ID,
        últimos 4 de WhatsApp, para qué se apunta y disponibilidad. Los últimos 4 solo los
        ves tú (y el staff): los demás no los ven. El rendimiento sale de partidas ya
        guardadas en AllianceHub; «Sin historial» es que ese jugador aún no tiene partidas
        registradas aquí. Llenar el formulario no es obligatorio para ser miembro.
        No se liga a ninguna partida.
      </p>

      {msg && <p style={{ fontSize: 12, color: colors.muted, margin: '0 0 10px' }}>{msg}</p>}

      <div style={{ marginBottom: 12 }}>
        <div style={{ display: 'flex', gap: 8 }}>
          <Input readOnly value={shortUrl || allianceIdentificationFormUrl(allianceId)} style={{ ...styles.input, flex: 1, marginBottom: 0 }} onFocus={(e) => e.target.select()} />
          <Button
            disabled={!shortUrl}
            onClick={() => { navigator.clipboard?.writeText(shortUrl); setMsg('Copiado'); }}
          >Copiar</Button>
        </div>
        <p style={{ margin: '8px 0 0', fontSize: 12, color: colors.muted }}>
          {shortUrl
            ? 'Comparte este enlace en WhatsApp: cada miembro se identifica solo (username, ID, últimos 4, para qué se apunta y disponibilidad). Sin login, sin aprobación.'
            : 'Generando el enlace corto… si no aparece, copia el enlace largo de abajo.'}
        </p>
        {shortUrl && shortCode && (
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
            <Button
              variant="ghost"
              disabled={shortBusy}
              onClick={async () => {
                setShortBusy(true);
                try {
                  await revokeShortLink(shortCode);
                  setShortUrl('');
                  setShortCode('');
                  setMsg('Enlace corto del formulario revocado');
                } catch {
                  setMsg('No se pudo revocar el enlace corto');
                } finally {
                  setShortBusy(false);
                }
              }}
            >Revocar enlace corto</Button>
            <span style={{ fontSize: 12, color: colors.muted, wordBreak: 'break-all' }}>Enlace largo: {allianceIdentificationFormUrl(allianceId)}</span>
          </div>
        )}
      </div>

      <AllianceIdentificationRoster allianceId={allianceId} showLast4 canDelete canManage />
    </div>
  );
}
