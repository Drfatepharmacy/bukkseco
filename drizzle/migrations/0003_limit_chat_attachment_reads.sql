DROP POLICY IF EXISTS "Authenticated can view chat attachments" ON storage.objects;
CREATE POLICY "Conversation members can view chat attachments" ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'chat-attachments'
    AND (
      owner_id = (select auth.uid())::text
      OR EXISTS (
        SELECT 1
        FROM public.chat_messages cm
        JOIN public.chat_participants cp ON cp.room_id = cm.room_id
        WHERE position('/chat-attachments/' || name IN cm.media_url) > 0
          AND cp.user_id = (select auth.uid())
      )
    )
  );