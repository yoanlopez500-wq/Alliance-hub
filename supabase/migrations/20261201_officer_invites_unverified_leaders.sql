-- ============================================================
-- AllianceHub — invites de officer/co_leader para lideres sin verificar
-- Fecha: 2026-12-01. Decision de Yoan (30 nov 2026, 20:57 EST).
--
-- Que paso: la migracion de lideres del 30 nov (20261130) decia que solo
-- un lider VERIFICADO podia generar codigos de invitacion. La migracion
-- de MarcZX10 (#64, 202612010100) volvio a crear la politica
-- admin_invites_officer_leader, que deja a cualquier lider ACTIVO de su
-- propia alianza gestionar invites de rol 'officer', sin pedir verificacion.
--
-- Decision de Yoan: que los lideres sin verificar SI puedan poner
-- colideres, sin problema. La esencia es que no afecten a los que si
-- estan verificados, ni fuera de su alianza ni a otros. Si son lideres
-- legitimos ya se sabra despues.
--
-- Que hace esta migracion: amplia esa politica para que cubra tambien el
-- rol 'co_leader' (el codigo con el que un miembro se hace colider), no
-- solo 'officer'. Sigue acotada a la PROPIA alianza del lider
-- (au.alliance_id = admin_invites.alliance_id) y a los roles officer /
-- co_leader: nunca toca invites de lider ni de otras alianzas.
--
-- Que NO cambia (los permisos blindados siguen igual):
-- - Expulsar, transferir liderazgo, editar/importar resultados
--   certificados, strikes, reglas, anuncios oficiales, generar codigos
--   de lider y borrar la alianza siguen pidiendo verificacion
--   (is_verified_leader / is_verified_alliance_actor, que exigen que la
--   alianza tenga un lider verificado). Un colider nombrado por un lider
--   sin verificar NO pasa esos controles: en una alianza sin verificar
--   sigue bloqueado de todo lo sensible.
-- - Las politicas admin_invites_staff_all, admin_invites_select_own_verified
--   y admin_invites_insert_verified no se tocan.
-- - Nombrar colideres sin codigo (AdminOfficersPage -> alliance_officers)
--   ya funcionaba para lideres sin verificar y no se toca.
--
-- Si en el futuro se decide volver a pedir verificacion, hay que cambiar
-- esta politica y la de insert_verified juntas: las dos se pisan en
-- admin_invites, asi que solo una debe mandar.
-- ============================================================

DROP POLICY IF EXISTS admin_invites_officer_leader ON public.admin_invites;

CREATE POLICY admin_invites_officer_leader ON public.admin_invites
  FOR ALL TO authenticated
  USING (
    role IN ('officer', 'co_leader') AND EXISTS (
      SELECT 1 FROM public.admin_users au
      WHERE au.id = auth.uid()
        AND au.status = 'active'
        AND au.role = 'alliance_leader'
        AND au.alliance_id = admin_invites.alliance_id
    )
  )
  WITH CHECK (
    role IN ('officer', 'co_leader') AND EXISTS (
      SELECT 1 FROM public.admin_users au
      WHERE au.id = auth.uid()
        AND au.status = 'active'
        AND au.role = 'alliance_leader'
        AND au.alliance_id = admin_invites.alliance_id
    )
  );

-- Comentario en la politica, para que quede por escrito en la BD.
COMMENT ON POLICY admin_invites_officer_leader ON public.admin_invites IS
  'Decision Yoan 2026-12-01: lider activo de la propia alianza gestiona invites officer/co_leader sin pedir verificacion. Acotado a su alliance_id; lo sensible sigue pidiendo verificacion (is_verified_leader / is_verified_alliance_actor).';
