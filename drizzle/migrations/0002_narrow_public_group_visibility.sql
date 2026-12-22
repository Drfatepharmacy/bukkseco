DROP POLICY IF EXISTS "Anyone can view participants" ON public.group_buy_participants;
CREATE POLICY "Users view own group buy participation" ON public.group_buy_participants
  FOR SELECT TO authenticated
  USING ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "Anyone can view active group buys" ON public.group_buys;
CREATE POLICY "Anyone can view active group buys" ON public.group_buys
  FOR SELECT TO anon, authenticated
  USING (status = 'active'::public.group_buy_status);

DROP POLICY IF EXISTS "Anyone can read settings" ON public.system_settings;