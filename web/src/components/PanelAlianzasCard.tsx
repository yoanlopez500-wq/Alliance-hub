// PanelAlianzasCard.tsx — enlace discreto pero claro al Panel de Alianzas.
//
// División de trabajo (Fase B): AllianceHub es la cara pública y de
// competición; el trabajo interno de líderes (censo, identificaciones,
// página pública) se gestiona en el Panel de Alianzas. Enlace en la misma
// pestaña (sin target=_blank) para que Android abra la PWA instalada.

import { colors, styles } from '../theme';
import { PANEL_ALIANZAS_URL } from '../lib/publicAlliancePage';

export default function PanelAlianzasCard() {
  return (
    <a
      href={PANEL_ALIANZAS_URL}
      style={{
        ...styles.card, textDecoration: 'none', color: colors.text,
        display: 'block', marginTop: 14,
      }}
    >
      <span style={{ fontSize: 14, fontWeight: 700 }}>🦅 Gestionar en Panel de Alianzas</span>
      <span style={{ fontSize: 12, color: colors.muted, display: 'block', marginTop: 2 }}>
        Censo, miembros, oficiales, mi espacio, conducta, competición
        y administración se gestionan allí. AllianceHub queda para la
        competición pública: partidas, rankings y alianzas.
      </span>
    </a>
  );
}
