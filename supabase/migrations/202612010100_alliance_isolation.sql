-- Limita cada política a la alianza de la fila exterior.
DROP POLICY IF EXISTS alliance_officers_leader_manage ON public.alliance_officers;
CREATE POLICY alliance_officers_leader_manage ON public.alliance_officers
  FOR ALL TO authenticated
  USING (
    EXISTS (SELECT 1 FROM public.admin_users au
      WHERE au.id = auth.uid() AND au.status = 'active'
        AND au.role = 'alliance_leader'
        AND au.alliance_id = alliance_officers.alliance_id)
    OR public.is_alliance_manager(alliance_officers.alliance_id)
  )
  WITH CHECK (
    EXISTS (SELECT 1 FROM public.admin_users au
      WHERE au.id = auth.uid() AND au.status = 'active'
        AND au.role = 'alliance_leader'
        AND au.alliance_id = alliance_officers.alliance_id)
  );

DROP POLICY IF EXISTS admin_invites_officer_leader ON public.admin_invites;
CREATE POLICY admin_invites_officer_leader ON public.admin_invites
  FOR ALL TO authenticated
  USING (
    role = 'officer' AND EXISTS (SELECT 1 FROM public.admin_users au
      WHERE au.id = auth.uid() AND au.status = 'active'
        AND au.role = 'alliance_leader'
        AND au.alliance_id = admin_invites.alliance_id)
  )
  WITH CHECK (
    role = 'officer' AND EXISTS (SELECT 1 FROM public.admin_users au
      WHERE au.id = auth.uid() AND au.status = 'active'
        AND au.role = 'alliance_leader'
        AND au.alliance_id = admin_invites.alliance_id)
  );
