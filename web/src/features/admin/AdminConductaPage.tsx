import SectionTabs, { useTabParam } from '../../components/SectionTabs';
import AdminStrikesPage from './AdminStrikesPage';
import AdminSanctionsEnginePage from './AdminSanctionsEnginePage';
import AdminCasesPage from './AdminCasesPage';

const TABS = [
  { id: 'casos', label: '⚖️ Casos y expediente' },
  { id: 'strikes', label: '⚡ Strikes' },
  { id: 'sanciones', label: '📐 Motor' },
];

/**
 * AdminConductaPage — conducta unificada: strikes y sanciones como pestanas
 * de una sola pagina (antes /admin/strikes y /admin/sanciones por separado;
 * esas rutas ahora redirigen aqui).
 */
export default function AdminConductaPage() {
  const [tab, setTab] = useTabParam(TABS.map((t) => t.id));
  return (
    <div>
      <SectionTabs tabs={TABS} active={tab} onChange={setTab} />
      {tab === 'casos' ? <AdminCasesPage /> : tab === 'strikes' ? <AdminStrikesPage /> : <AdminSanctionsEnginePage />}
    </div>
  );
}
