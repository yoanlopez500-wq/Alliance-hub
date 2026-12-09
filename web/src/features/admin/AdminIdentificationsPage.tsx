// AdminIdentificationsPage.tsx — herramienta «Identificaciones» del panel de líder.
//
// El formulario de identificación por alianza vive aquí, como una herramienta
// más del panel (no en la página pública de la alianza): solo lo abren
// quienes gestionan una alianza.
// - Líder (o staff con alianza vinculada): ve su propia alianza.
// - Staff sin alianza vinculada: elige una alianza en el desplegable.
// El panel muestra el enlace corto para compartir en WhatsApp y la lista
// completa con últimos 4, rendimiento pasado y añadir, editar y borrar
// a mano. Los co-líderes (oficiales) lo ven en «Gestión de mi alianza».

import { useEffect, useState } from 'react';
import AdminGate from '../../components/AdminGate';
import { loadAlliances, useAdmin, type Alliance } from '../../lib/admin';
import { colors, styles } from '../../theme';
import { Select } from '../../components/Field';
import Loader from '../../components/Loader';
import AllianceIdentificationPanel from '../alliance/AllianceIdentificationPanel';

export default function AdminIdentificationsPage() {
  const { admin, loading } = useAdmin();
  const [alliances, setAlliances] = useState<Alliance[]>([]);
  const [pickedId, setPickedId] = useState('');

  useEffect(() => {
    loadAlliances().then(setAlliances).catch(() => setAlliances([]));
  }, []);

  if (loading) {
    return (
      <AdminGate>
        <Loader />
      </AdminGate>
    );
  }

  const ownId = admin?.alliance_id ?? null;
  const allianceId = ownId ?? pickedId;
  const alliance = alliances.find((a) => a.id === allianceId) ?? null;

  return (
    <AdminGate>
      <h1 style={{ color: colors.text, margin: '0 0 4px' }}>🪪 Identificaciones de alianza</h1>
      <p style={{ color: colors.muted, fontSize: 13, margin: '0 0 16px' }}>
        El formulario y la lista de actividad de tu alianza. Compártelo en WhatsApp y cada miembro se identifica solo.
      </p>
      {!ownId && (
        <div style={{ maxWidth: 420, marginBottom: 16 }}>
          <label style={{ display: 'block', fontSize: 13, color: colors.muted, marginBottom: 4 }}>Alianza</label>
          <Select value={pickedId} onChange={(e) => setPickedId(e.target.value)} style={{ width: '100%' }}>
            <option value="">Elige una alianza…</option>
            {alliances.map((a) => (
              <option key={a.id} value={a.id}>{a.name}</option>
            ))}
          </Select>
        </div>
      )}
      {allianceId ? (
        <AllianceIdentificationPanel allianceId={allianceId} allianceName={alliance?.name ?? ''} />
      ) : (
        <p style={{ color: colors.muted }}>Elige una alianza para ver su formulario y su lista.</p>
      )}
    </AdminGate>
  );
}
