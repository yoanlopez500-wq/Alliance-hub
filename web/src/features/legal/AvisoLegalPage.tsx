import { colors, styles } from '../../theme';
import Reveal from '../../components/Reveal';

const SECTIONS: { title: string; body: React.ReactNode }[] = [
  {
    title: '1. Qué es AllianceHub y aceptación',
    body: (
      <>
        <p><strong>En resumen:</strong> AllianceHub es una herramienta comunitaria hecha por jugadores; al usarla aceptas estas condiciones.</p>
        <p>AllianceHub es un proyecto independiente, voluntario y sin ánimo de lucro, creado y mantenido por miembros de la comunidad hispana de Supremacy 1914 para organizar alianzas, eventos, inscripciones, rankings y arbitraje entre jugadores.</p>
        <p>El acceso al sitio, el registro como jugador o administrador y la participación en cualquier evento organizado a través de AllianceHub implican la aceptación de este aviso, del reglamento general y, cuando exista, del reglamento particular del evento. Si no estás de acuerdo, no utilices la plataforma ni te inscribas en sus eventos.</p>
        <p>Al registrarte declaras que cumples la edad mínima exigida por la legislación que te aplica y por las plataformas que uses para acceder. AllianceHub no solicita documentos de identidad ni pruebas de edad; confía en la buena fe de cada usuario. Si se detecta un acceso que incumpla este punto, podrá suspenderse y eliminarse los datos asociados.</p>
      </>
    ),
  },
  {
    title: '2. Sin afiliación con el juego ni sus empresas',
    body: (
      <>
        <p><strong>En resumen:</strong> AllianceHub no es oficial y nadie del juego lo respalda.</p>
        <p>AllianceHub <strong>no forma parte de, no pertenece a y no está afiliado, asociado, patrocinado, avalado ni respaldado por Bytro Labs GmbH, Twin Harbour Interactive, Stillfront Group AB</strong> ni por ninguna de sus filiales, marcas o socios.</p>
        <p>Nada de lo publicado en AllianceHub debe interpretarse como aprobado, producido o firmado en colaboración con esas empresas, salvo declaración expresa y por escrito en contrario. Esas empresas tampoco son responsables de los contenidos, eventos, decisiones, sanciones, premios o conductas que ocurran en AllianceHub o en las comunidades que lo usan.</p>
        <p>Las menciones a Supremacy 1914 y a otros juegos son únicamente referenciales, para identificar el juego al que sirve esta comunidad.</p>
      </>
    ),
  },
  {
    title: '3. Servicio «tal cual», sin garantías',
    body: (
      <>
        <p><strong>En resumen:</strong> es una herramienta voluntaria: puede fallar, cambiar o dejar de estar disponible.</p>
        <p>AllianceHub se ofrece «tal cual» y según disponibilidad, mantenido de forma voluntaria por miembros de la comunidad. No se garantiza que el sitio esté siempre disponible, libre de errores o interrupciones, ni que la información mostrada (rankings, estadísticas, inscripciones, resultados o calendarios) sea exacta, completa o esté actualizada en todo momento.</p>
        <p>En la máxima medida permitida por la legislación aplicable, AllianceHub y las personas que lo mantienen no serán responsables de daños directos o indirectos derivados del uso, mal uso o imposibilidad de uso de la plataforma, incluidos pérdida de partidas, de cuentas, de datos, interrupciones del servicio o perjuicios reputacionales.</p>
        <p>Las decisiones dentro del juego son responsabilidad de cada jugador. AllianceHub no puede recuperar cuentas, partidas, recursos ni compras realizadas en el juego o en tiendas de terceros.</p>
      </>
    ),
  },
  {
    title: '4. Cuentas, identidad y seguridad',
    body: (
      <>
        <p><strong>En resumen:</strong> tu identidad en AllianceHub es tu responsabilidad; nunca te pediremos la contraseña del juego.</p>
        <p>El acceso de jugador se realiza con el identificador y el nombre que cada persona declara; el acceso de administración, con correo y contraseña propios de AllianceHub. Cada usuario es responsable de la veracidad de los datos que aporta y de la actividad realizada con su identidad o su cuenta.</p>
        <p>AllianceHub <strong>nunca solicita la contraseña de tu cuenta del juego</strong> ni credenciales de ninguna otra plataforma. Si alguien te las pide en nombre de AllianceHub, no las entregues y avísanos.</p>
        <p>Está prohibido suplantar a otro jugador, usar identidades ajenas, crear cuentas para eludir sanciones o acceder a zonas de administración sin autorización. AllianceHub podrá suspender o eliminar cuentas e inscripciones que incumplan estas condiciones.</p>
      </>
    ),
  },
  {
    title: '5. Datos personales y privacidad',
    body: (
      <>
        <p><strong>En resumen:</strong> recogemos lo mínimo para que la comunidad funcione y no vendemos datos.</p>
        <p>AllianceHub trata los datos que cada usuario aporta voluntariamente (por ejemplo, nombre de jugador, identificador, alianza, inscripciones y, en el caso de administradores, correo de acceso) con la única finalidad de operar la plataforma, organizar eventos y aplicar su reglamento. No vendemos datos personales ni los cedemos con fines comerciales.</p>
        <p>Algunos datos de contacto de miembros de alianzas pueden ser visibles para el personal autorizado de su propia alianza según los permisos de cada herramienta; los números de teléfono, cuando existen, no se muestran completos a otros usuarios.</p>
        <p>AllianceHub y sus aplicaciones asociadas usan <strong>Google Analytics</strong> para contar visitas y pantallas utilizadas, con el fin de mejorarlas. Analytics permanece <strong>desactivado hasta que aceptas</strong> en el banner de privacidad; tu elección se guarda en una cookie del dominio alliancehub.app y puedes cambiarla desde el enlace «Privacidad y Analytics» del pie de página. No se recogen nombres, correos ni teléfonos mediante Analytics. Los datos los procesa Google según su propia política de privacidad.</p>
        <p>Puedes solicitar acceso, corrección o eliminación de tus datos escribiendo al correo de contacto de la sección 11. La eliminación puede limitarse cuando exista una obligación de conservar registros de sanciones, apelaciones o inscripciones ya realizadas.</p>
      </>
    ),
  },
  {
    title: '6. Eventos, inscripciones y resultados',
    body: (
      <>
        <p><strong>En resumen:</strong> cada evento declara sus reglas antes de inscribirte; inscribirte es aceptarlas.</p>
        <p>Los eventos, torneos y partidas organizados a través de AllianceHub se rigen por el reglamento general y por las reglas particulares que cada evento publique antes de abrir inscripciones. Esas reglas particulares pueden regular aspectos que el reglamento general no regula.</p>
        <p>La inscripción es personal e intransferible salvo que el evento permita sustituciones. La organización podrá cerrar inscripciones, reprogramar, modificar el formato o cancelar un evento por causas justificadas (falta de inscritos, problemas técnicos o de la sala, entre otras), avisándolo por los canales habituales de la comunidad.</p>
        <p>Los resultados, rankings y estadísticas publicados se basan en la información aportada por la comunidad y por los organizadores. Si detectas un error, puedes pedir su revisión; la corrección no está garantizada cuando la evidencia sea insuficiente o contradictoria.</p>
        <p>Los premios, cuando un evento los anuncie, dependen exclusivamente de quien los ofrece. AllianceHub no garantiza su entrega ni responde por compromisos asumidos por terceros.</p>
      </>
    ),
  },
  {
    title: '7. Conducta, sanciones y apelaciones',
    body: (
      <>
        <p><strong>En resumen:</strong> sanciones proporcionales, con evidencia y derecho a apelar.</p>
        <p>El uso de AllianceHub debe ser lícito y respetuoso. Están prohibidos, entre otros, el acoso, la discriminación, las amenazas, la difamación, la publicación de datos personales de terceros sin su consentimiento, la suplantación de identidad y cualquier conducta que el reglamento general o el de un evento tipifique como infracción.</p>
        <p>La administración podrá aplicar medidas proporcionales a la gravedad y reincidencia de la conducta, desde advertencias y retirada de contenido hasta restricciones temporales, anulación de resultados, expulsión de un evento o suspensión de la cuenta, valorando el contexto y las evidencias disponibles.</p>
        <p>Toda sanción puede apelarse por el canal indicado en la propia sanción o en el reglamento aplicable. La apelación será revisada por personas distintas de quien sancionó cuando sea razonablemente posible. Presentar una apelación no suspende automáticamente la sanción, salvo que se indique lo contrario.</p>
        <p>AllianceHub no sustituye a los sistemas oficiales del juego: las sanciones dentro de AllianceHub afectan solo a esta plataforma y a sus eventos, y las decisiones de las empresas del juego sobre cuentas o partidas quedan fuera de nuestro control.</p>
      </>
    ),
  },
  {
    title: '8. Propiedad intelectual y contenido de la comunidad',
    body: (
      <>
        <p><strong>En resumen:</strong> lo del juego es de sus dueños; lo original de AllianceHub, de su comunidad.</p>
        <p><strong>Supremacy 1914</strong> y todos los nombres, logotipos, marcas y contenidos del juego pertenecen a sus respectivos titulares. Su mención en este sitio es meramente referencial.</p>
        <p>El código, el diseño, los reglamentos, los rankings y el resto del contenido original de AllianceHub pertenecen a las personas y a la comunidad que los mantienen. No está permitido copiarlos, reutilizarlos o redistribuirlos con fines comerciales o para hacerse pasar por AllianceHub sin autorización expresa.</p>
        <p>Al publicar contenido en AllianceHub (nombres, descripciones, imágenes de alianza o de evento, mensajes o evidencias), declaras que tienes derecho a hacerlo y concedes a AllianceHub una licencia gratuita y no exclusiva para mostrarlo dentro de la plataforma y en la promoción de sus eventos. Eres responsable del contenido que publicas; AllianceHub podrá retirarlo si infringe derechos de terceros o estas condiciones.</p>
        <p>Si consideras que algún contenido infringe tus derechos, escríbenos al correo de contacto indicando el contenido y el motivo, y lo revisaremos.</p>
      </>
    ),
  },
  {
    title: '9. Enlaces y servicios de terceros',
    body: (
      <>
        <p><strong>En resumen:</strong> al salir de AllianceHub, mandan las condiciones del sitio al que llegas.</p>
        <p>AllianceHub puede contener enlaces al juego, a redes sociales, a grupos de mensajería y a otros servicios de terceros. Esos servicios tienen sus propias condiciones y políticas de privacidad, que AllianceHub no controla ni respalda.</p>
        <p>AllianceHub no se hace responsable del contenido, la disponibilidad, las compras ni las conductas que ocurran en servicios de terceros, aunque se acceda a ellos desde un enlace publicado aquí o en un evento organizado con esta plataforma.</p>
      </>
    ),
  },
  {
    title: '10. Cambios en estas condiciones',
    body: (
      <>
        <p><strong>En resumen:</strong> podemos actualizar este aviso; la versión vigente es la publicada aquí.</p>
        <p>AllianceHub podrá actualizar este aviso, el reglamento general y las reglas de sus eventos para reflejar cambios en la plataforma o en la comunidad. La versión vigente será siempre la publicada en esta página, con su fecha de actualización.</p>
        <p>Los cambios no se aplicarán retroactivamente a sanciones ya firmes. Cuando un cambio afecte de forma importante a inscripciones abiertas, se avisará por los canales habituales de la comunidad. Seguir usando AllianceHub tras un cambio implica aceptarlo.</p>
      </>
    ),
  },
  {
    title: '11. Contacto',
    body: (
      <p>Para dudas sobre estas condiciones, tus datos, contenido que consideres infractor o cualquier observación sobre el proyecto —incluidas las de representantes de las empresas del juego— escríbenos a <a href="mailto:contacto@alliancehub.app" style={{ color: colors.accent }}>contacto@alliancehub.app</a>.</p>
    ),
  },
];

/** AvisoLegalPage — términos, disclaimer y privacidad de AllianceHub. */
export default function AvisoLegalPage() {
  return (
    <div style={{ maxWidth: 760, margin: '0 auto', padding: '32px 16px' }}>
      <Reveal>
        <h1 style={{ fontSize: 28, fontWeight: 800, color: colors.text }}>⚖️ Aviso legal, términos y privacidad</h1>
        <p style={{ fontSize: 13, color: colors.muted }}>Última actualización: 19 de diciembre de 2026</p>
        <p style={{ fontSize: 14, color: colors.muted, lineHeight: 1.7 }}>
          AllianceHub es una herramienta comunitaria independiente, sin afiliación con Bytro Labs, Twin Harbour Interactive ni Stillfront Group.
          Este documento resume las condiciones de uso de la plataforma; no constituye asesoría legal.
        </p>
      </Reveal>
      {SECTIONS.map((s, i) => (
        <Reveal key={s.title} delay={i * 60}>
          <section style={{ ...styles.card, marginTop: 16 }}>
            <h2 style={{ fontSize: 18, fontWeight: 700, color: colors.accent, margin: '0 0 10px' }}>{s.title}</h2>
            <div style={{ fontSize: 14, color: colors.muted, lineHeight: 1.7 }}>
              {s.body}
            </div>
          </section>
        </Reveal>
      ))}
    </div>
  );
}
