DROP POLICY IF EXISTS "Authenticated can insert event logs" ON public.event_logs;
CREATE POLICY "Users insert own event logs" ON public.event_logs
  FOR INSERT TO authenticated
  WITH CHECK ((select auth.uid()) = actor_id);

DROP POLICY IF EXISTS "Authenticated can insert security events" ON public.security_events;
CREATE POLICY "Users insert own security events" ON public.security_events
  FOR INSERT TO authenticated
  WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "Authenticated can create rooms" ON public.chat_rooms;

DROP POLICY IF EXISTS "Authenticated can create assignments" ON public.delivery_assignments;

DROP POLICY IF EXISTS "Authenticated users can upload food images" ON storage.objects;
CREATE POLICY "Users upload own food images" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'food-images'
    AND (storage.foldername(name))[1] = (select auth.uid())::text
  );