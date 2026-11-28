ALTER TABLE public.rider_locations
  ADD COLUMN IF NOT EXISTS is_location_sharing boolean NOT NULL DEFAULT false;

CREATE POLICY "Order buyers can view shared rider locations"
  ON public.rider_locations
  FOR SELECT
  TO authenticated
  USING (
    is_location_sharing = true
    AND EXISTS (
      SELECT 1
      FROM public.orders AS o
      WHERE o.rider_id = rider_locations.user_id
        AND o.buyer_id = (SELECT auth.uid())
        AND o.status IN ('rider_assigned', 'out_for_delivery')
    )
  );