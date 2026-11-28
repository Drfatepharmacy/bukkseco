import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";

type LatLng = { lat: number; lng: number };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { ...corsHeaders, "Content-Type": "application/json" },
});
const validPoint = (value: unknown): value is LatLng => {
  if (!value || typeof value !== "object") return false;
  const point = value as Record<string, unknown>;
  return typeof point.lat === "number" && Number.isFinite(point.lat) && point.lat >= -90 && point.lat <= 90
    && typeof point.lng === "number" && Number.isFinite(point.lng) && point.lng >= -180 && point.lng <= 180;
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const authHeader = req.headers.get("Authorization");
  const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : "";
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!token || !supabaseUrl || !anonKey) return json({ error: "Unauthorized" }, 401);

  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader ?? "" } },
  });
  const { data: claimsData, error: claimsError } = await userClient.auth.getClaims(token);
  if (claimsError || !claimsData?.claims?.sub) return json({ error: "Unauthorized" }, 401);

  const lovableKey = Deno.env.get("LOVABLE_API_KEY");
  const mapsConnectionKey = Deno.env.get("GOOGLE_MAPS_API_KEY");
  if (!lovableKey || !mapsConnectionKey) return json({ error: "Maps directions are not configured" }, 503);

  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await req.json();
    if (!parsed || typeof parsed !== "object") return json({ error: "Invalid request" }, 400);
    body = parsed as Record<string, unknown>;
  } catch {
    return json({ error: "Invalid request" }, 400);
  }

  const { origin, destination, mode } = body;
  if (!validPoint(origin) || !validPoint(destination) || (mode !== undefined && !["walk", "drive", "two_wheeler"].includes(String(mode)))) {
    return json({ error: "Invalid route details" }, 400);
  }

  const travelMode = mode === "walk" ? "WALK" : mode === "drive" ? "DRIVE" : "TWO_WHEELER";
  const gatewayUrl = "https://connector-gateway.lovable.dev/google_maps";
  try {
    const response = await fetch(`${gatewayUrl}/routes/directions/v2:computeRoutes`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${lovableKey}`,
        "X-Connection-Api-Key": mapsConnectionKey,
        "Content-Type": "application/json",
        "X-Goog-FieldMask": "routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline",
      },
      body: JSON.stringify({
        origin: { location: { latLng: { latitude: origin.lat, longitude: origin.lng } } },
        destination: { location: { latLng: { latitude: destination.lat, longitude: destination.lng } } },
        travelMode,
        polylineQuality: "HIGH_QUALITY",
      }),
    });

    if (!response.ok) {
      const details = await response.text();
      console.error(`Google Maps Routes request failed [${response.status}]: ${details}`);
      let message = "Google Maps directions could not be loaded";
      if (response.status === 403) {
        try {
          const errorJson = JSON.parse(details);
          const reason = errorJson?.error?.details?.find((item: { reason?: string }) => item.reason)?.reason;
          if (reason === "API_KEY_HTTP_REFERRER_BLOCKED") message = "The Google Maps server key must use server-side application restrictions.";
          else if (reason === "API_KEY_SERVICE_BLOCKED") message = "The Google Maps server key must allow the Routes API.";
          else message = "Google Maps denied this route request. Check the linked Maps connection.";
        } catch {
          message = "Google Maps denied this route request. Check the linked Maps connection.";
        }
      }
      return json({ error: message, status: response.status, details }, response.status);
    }

    const result = await response.json();
    const route = result?.routes?.[0];
    const polyline = route?.polyline?.encodedPolyline;
    const durationMatch = typeof route?.duration === "string" ? route.duration.match(/^(\d+(?:\.\d+)?)s$/) : null;
    const duration = durationMatch ? Number(durationMatch[1]) : Number.NaN;
    const distance = route?.distanceMeters === undefined ? 0 : Number(route.distanceMeters);
    if (typeof polyline !== "string" || polyline.length === 0 || !Number.isFinite(duration) || duration < 0 || !Number.isFinite(distance) || distance < 0) {
      return json({ error: "Google Maps returned an incomplete route" }, 502);
    }

    return json({ polyline, duration, distance });
  } catch (error) {
    console.error("maps-route request failed", error);
    return json({ error: "Google Maps directions are temporarily unavailable" }, 502);
  }
});