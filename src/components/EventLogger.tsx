import { supabase } from "@/integrations/supabase/client";

/**
 * Utility to log events to the event_logs table for audit trail.
 */
export const logEvent = async ({
  eventType,
  targetType,
  targetId,
  metadata = {},
}: {
  eventType: string;
  actorId?: string;
  targetType?: string;
  targetId?: string;
  metadata?: Record<string, any>;
}) => {
  try {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return;

    await supabase.from("event_logs").insert({
      event_type: eventType,
      actor_id: user.id,
      target_type: targetType,
      target_id: targetId,
      metadata: metadata as any,
    });
  } catch (err) {
    console.error("Failed to log event:", err);
  }
};
