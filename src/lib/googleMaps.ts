import { supabase } from "@/integrations/supabase/client";

/**
 * Loads the referrer-restricted browser key injected by the linked Maps connection.
 * Routes requests are sent through the authenticated maps-route function instead.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type GMaps = any;

let loader: Promise<GMaps> | null = null;

const injectScript = (key: string, channel: string) =>
  new Promise<GMaps>((resolve, reject) => {
    const w = window as unknown as { google?: { maps?: GMaps } };
    if (w.google?.maps) return resolve(w.google.maps);

    const callbackName = "__bukksGoogleMapsReady";
    const callbackTarget = window as unknown as Record<string, unknown>;
    callbackTarget[callbackName] = () => {
      const maps = (window as unknown as { google?: { maps?: GMaps } }).google?.maps;
      delete callbackTarget[callbackName];
      maps ? resolve(maps) : reject(new Error("Google Maps failed to initialise"));
    };

    const script = document.createElement("script");
    script.dataset.bukksGoogleMaps = "true";
    const params = new URLSearchParams({
      key,
      libraries: "geometry",
      v: "weekly",
      loading: "async",
      callback: callbackName,
      channel,
    });
    script.src = `https://maps.googleapis.com/maps/api/js?${params.toString()}`;
    script.async = true;
    script.onerror = () => {
      delete callbackTarget[callbackName];
      reject(new Error("Google Maps script failed to load"));
    };
    document.head.appendChild(script);
  });

export const loadGoogleMaps = (): Promise<GMaps> => {
  if (loader) return loader;
  loader = (async () => {
    const key = import.meta.env["VITE_LOVABLE_CONNECTOR_GOOGLE_MAPS_BROWSER_KEY"];
    const channel = import.meta.env["VITE_LOVABLE_CONNECTOR_GOOGLE_MAPS_TRACKING_ID"];
    if (!key || !channel) throw new Error("Google Maps is not configured");
    return injectScript(key, channel);
  })();
  loader = loader.catch((e) => {
    loader = null;
    throw e;
  });
  return loader;
};

export interface RouteResult {
  /** Encoded polyline for the route. */
  polyline: string;
  /** Seconds. */
  duration: number;
  /** Metres. */
  distance: number;
}

/** Routes API call, executed server-side with a server-restricted key. */
export const getRoute = async (
  origin: { lat: number; lng: number },
  destination: { lat: number; lng: number }
): Promise<RouteResult | null> => {
  const { data, error } = await supabase.functions.invoke("maps-route", {
    body: { origin, destination },
  });
  if (error || !data?.polyline) return null;
  return data as RouteResult;
};

/** Resolve a Google Maps marker color from Bukks' semantic design tokens. */
export const getBukksMapColor = (token: string): string => {
  if (typeof window === "undefined") return "";
  const value = getComputedStyle(document.documentElement)
    .getPropertyValue(`--${token}`)
    .trim()
    .match(/^(-?\d+(?:\.\d+)?)\s+([\d.]+)%\s+([\d.]+)%$/);
  if (!value) return "";

  const hue = ((Number(value[1]) % 360) + 360) % 360;
  const saturation = Number(value[2]) / 100;
  const lightness = Number(value[3]) / 100;
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const section = hue / 60;
  const second = chroma * (1 - Math.abs((section % 2) - 1));
  const offset = lightness - chroma / 2;
  const rgb = section < 1 ? [chroma, second, 0]
    : section < 2 ? [second, chroma, 0]
    : section < 3 ? [0, chroma, second]
    : section < 4 ? [0, second, chroma]
    : section < 5 ? [second, 0, chroma]
    : [chroma, 0, second];

  return `#${rgb.map((channel) => Math.round((channel + offset) * 255).toString(16).padStart(2, "0")).join("")}`;
};

export const BUKKS_CAMPUS_CENTER = { lat: 6.4, lng: 5.61 };

/** Dark Bukks map styling (used with the classic styled-map API). */
export const BUKKS_MAP_STYLE = [
  { elementType: "geometry", stylers: [{ color: "#0b0d18" }] },
  { elementType: "labels.text.stroke", stylers: [{ color: "#0b0d18" }] },
  { elementType: "labels.text.fill", stylers: [{ color: "#8b8fa3" }] },
  { featureType: "road", elementType: "geometry", stylers: [{ color: "#1b1f30" }] },
  { featureType: "road", elementType: "labels.text.fill", stylers: [{ color: "#9aa0b5" }] },
  { featureType: "water", elementType: "geometry", stylers: [{ color: "#0a1a2a" }] },
  { featureType: "poi", elementType: "labels", stylers: [{ visibility: "off" }] },
  { featureType: "transit", stylers: [{ visibility: "off" }] },
];
