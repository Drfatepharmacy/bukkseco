import { useCallback, useEffect, useRef, useState } from "react";
import { Bike, Clock3, Flag, LocateFixed, MapPin, Navigation, Package, RefreshCw, Store } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { useGeolocation, getDistanceMeters } from "@/hooks/useGeolocation";
import { useSoundNotification } from "@/hooks/useSoundNotification";
import { pointCoords } from "@/config/campus";
import { supabase } from "@/integrations/supabase/client";
import { BUKKS_CAMPUS_CENTER, BUKKS_MAP_STYLE, getBukksMapColor, getRoute, loadGoogleMaps } from "@/lib/googleMaps";

/* eslint-disable @typescript-eslint/no-explicit-any */

type Job = {
  id: string;
  order_number: string;
  status: string;
  rider_id: string | null;
  delivery_address: string | null;
  delivery_fee: number | null;
  prep_minutes: number | null;
  created_at: string;
  vendor_name: string | null;
  pickup_lat: number | null;
  pickup_lng: number | null;
  pickup_landmark: string | null;
  items: { q: number; name: string }[];
};
type LatLng = { lat: number; lng: number };

const naira = (value: number) => `₦${Math.round(value).toLocaleString("en-NG")}`;
const pickupOf = (job: Job): LatLng | null =>
  job.pickup_lat != null && job.pickup_lng != null
    ? { lat: job.pickup_lat, lng: job.pickup_lng }
    : null;

const RiderRun = () => {
  const { user } = useAuth();
  const { playSound } = useSoundNotification();
  const [online, setOnline] = useState(false);
  const { position, error: geoError } = useGeolocation(online);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [eta, setEta] = useState<{ min: number; km: number } | null>(null);
  const [routeUnavailable, setRouteUnavailable] = useState(false);
  const [mapError, setMapError] = useState<string | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const known = useRef<Set<string> | null>(null);
  const lastLocationWrite = useRef<{ position: LatLng; at: number } | null>(null);
  const lastRouteRequest = useRef<{ key: string; origin: LatLng; at: number } | null>(null);
  const lastFitKey = useRef<string | null>(null);
  const mapEl = useRef<HTMLDivElement>(null);
  const g = useRef<any>(null);
  const map = useRef<any>(null);
  const marks = useRef<{ me?: any; pick?: any; drop?: any; line?: any }>({});

  const active = jobs.find((job) => job.rider_id === user?.id) ?? null;
  const open = jobs.filter((job) => !job.rider_id);
  const me: LatLng | null = position ? { lat: position.latitude, lng: position.longitude } : null;
  const leg = active?.status === "rider_assigned" ? "pickup" : "dropoff";
  const pickup = active ? pickupOf(active) : null;
  const dropoff = active ? pointCoords(active.delivery_address) : null;
  const target = active ? (leg === "pickup" ? pickup : dropoff) : null;

  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc("get_rider_jobs" as never);
    if (error) {
      setLoadError(true);
      setLoading(false);
      return;
    }
    setLoadError(false);
    const list = (data as unknown as Job[]) ?? [];
    const ids = new Set(list.filter((job) => !job.rider_id).map((job) => job.id));
    const previous = known.current;
    if (previous && [...ids].some((id) => !previous.has(id))) {
      playSound("delivery");
      toast.success("New pickup available");
    }
    known.current = ids;
    setJobs(list);
    setLoading(false);
  }, [playSound]);

  useEffect(() => {
    if (!user) return;
    void load();
    const channel = supabase.channel(`rider-run-${user.id}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "orders" }, () => void load())
      .subscribe();
    const poll = window.setInterval(() => void load(), 30000);
    return () => {
      void supabase.removeChannel(channel);
      window.clearInterval(poll);
    };
  }, [user, load]);

  // Riders choose when to share; an active order is visible only to its buyer while sharing is on.
  useEffect(() => {
    if (!user) return;
    if (!online) {
      lastLocationWrite.current = null;
      void supabase.from("rider_locations").update({
        is_available: false,
        is_location_sharing: false,
        updated_at: new Date().toISOString(),
      }).eq("user_id", user.id);
      return;
    }
    if (!me) return;

    const now = Date.now();
    const previous = lastLocationWrite.current;
    if (previous && getDistanceMeters(previous.position.lat, previous.position.lng, me.lat, me.lng) < 25 && now - previous.at < 15000) return;
    lastLocationWrite.current = { position: me, at: now };
    void supabase.from("rider_locations").upsert({
      user_id: user.id,
      latitude: me.lat,
      longitude: me.lng,
      is_available: !active,
      is_location_sharing: true,
      updated_at: new Date().toISOString(),
    }, { onConflict: "user_id" }).then(({ error }) => {
      if (error) {
        lastLocationWrite.current = null;
        toast.error("Your location could not be shared. Check your connection.");
      }
    });
  }, [user, online, me?.lat, me?.lng, active?.id]);

  useEffect(() => {
    let cancelled = false;
    loadGoogleMaps().then((maps) => {
      if (cancelled || !mapEl.current) return;
      g.current = maps;
      map.current = new maps.Map(mapEl.current, {
        center: BUKKS_CAMPUS_CENTER,
        zoom: 15,
        disableDefaultUI: true,
        zoomControl: true,
        gestureHandling: "greedy",
        clickableIcons: false,
        styles: BUKKS_MAP_STYLE,
      });
      setMapReady(true);
    }).catch(() => {
      if (!cancelled) setMapError("The campus map is unavailable. Your pickup list and delivery actions still work.");
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const maps = g.current;
    if (!mapReady || !maps || !map.current) return;
    const icon = (token: string, scale: number) => ({
      path: maps.SymbolPath.CIRCLE,
      scale,
      fillColor: getBukksMapColor(token),
      fillOpacity: 1,
      strokeColor: getBukksMapColor("background"),
      strokeWeight: 3,
    });
    const place = (key: "me" | "pick" | "drop", pos: LatLng | null, token: string, title: string) => {
      if (!pos) {
        marks.current[key]?.setMap(null);
        marks.current[key] = undefined;
        return;
      }
      if (!marks.current[key]) {
        marks.current[key] = new maps.Marker({ map: map.current, title, icon: icon(token, key === "me" ? 7 : 9) });
      }
      marks.current[key].setPosition(pos);
    };

    place("me", me, "primary", "Rider location");
    place("pick", active?.status === "rider_assigned" ? pickup : null, "secondary", "Vendor pickup");
    place("drop", active?.status === "out_for_delivery" ? dropoff : null, "success", "Order drop-off");

    const tripKey = active ? `${active.id}:${active.status}` : "available";
    if (lastFitKey.current !== tripKey) {
      const bounds = new maps.LatLngBounds();
      const points: (LatLng | null)[] = active ? [me, pickup, dropoff] : [me];
      points.forEach((point) => point && bounds.extend(point));
      if (!bounds.isEmpty()) {
        map.current.fitBounds(bounds, 56);
        lastFitKey.current = tripKey;
      }
    }
  }, [mapReady, active?.id, active?.status, me?.lat, me?.lng, pickup?.lat, pickup?.lng, dropoff?.lat, dropoff?.lng]);

  useEffect(() => {
    const maps = g.current;
    if (!mapReady || !maps || !map.current || !active || !me || !target) {
      marks.current.line?.setMap(null);
      setEta(null);
      if (active && !target) setRouteUnavailable(true);
      else setRouteUnavailable(false);
      return;
    }

    const key = `${active.id}:${active.status}:${target.lat.toFixed(5)}:${target.lng.toFixed(5)}`;
    const now = Date.now();
    const previous = lastRouteRequest.current;
    if (previous && previous.key === key && getDistanceMeters(previous.origin.lat, previous.origin.lng, me.lat, me.lng) < 250 && now - previous.at < 45000) return;
    lastRouteRequest.current = { key, origin: me, at: now };
    setRouteUnavailable(false);
    void getRoute(me, target).then((route) => {
      if (!route || lastRouteRequest.current?.key !== key) {
        if (!route) setRouteUnavailable(true);
        return;
      }
      const path = maps.geometry?.encoding?.decodePath(route.polyline);
      if (!path) {
        setRouteUnavailable(true);
        return;
      }
      marks.current.line?.setMap(null);
      marks.current.line = new maps.Polyline({
        map: map.current,
        path,
        strokeColor: getBukksMapColor("primary"),
        strokeWeight: 5,
        strokeOpacity: 0.9,
      });
      setEta({ min: Math.max(1, Math.ceil(route.duration / 60)), km: route.distance / 1000 });
    }).catch(() => setRouteUnavailable(true));
  }, [mapReady, active?.id, active?.status, me?.lat, me?.lng, target?.lat, target?.lng]);

  const claim = async (job: Job) => {
    setBusy(true);
    const { data, error } = await supabase.rpc("rider_claim_order" as never, { _order_id: job.id } as never);
    setBusy(false);
    if (error) return toast.error(error.message.includes("current") ? "Finish your current delivery first" : "Could not take this pickup");
    if (!data) return toast.error("Another rider took this pickup");
    playSound("order");
    toast.success(`Heading to ${job.vendor_name ?? "vendor"}`);
    void load();
  };

  const advance = async () => {
    if (!active) return;
    setBusy(true);
    const { data, error } = await supabase.rpc("rider_advance_order" as never, { _order_id: active.id } as never);
    setBusy(false);
    if (error) return toast.error("Could not update this delivery. Try again.");
    playSound("delivery");
    toast.success(data === "delivered" ? "Delivered. Nice run!" : "Pickup confirmed — head to drop-off");
    void load();
  };

  const navTo = (point: LatLng | null, fallback: string | null) => {
    if (!point && !fallback) return;
    const destination = point ? `${point.lat},${point.lng}` : fallback;
    const url = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(destination ?? "")}&travelmode=driving`;
    window.open(url, "_blank", "noopener,noreferrer");
  };

  const targetLabel = active
    ? leg === "pickup"
      ? [active.vendor_name, active.pickup_landmark].filter(Boolean).join(" — ")
      : active.delivery_address
    : null;

  return (
    <div className="space-y-4 pb-2">
      <div className="relative -mx-4 overflow-hidden border-y border-border" style={{ height: active ? "48dvh" : "34dvh", minHeight: "220px" }}>
        <div ref={mapEl} aria-label="Live campus delivery map" className="h-full w-full bg-muted" />
        {mapError && (
          <div className="absolute inset-0 flex items-center justify-center bg-background px-6 text-center text-sm text-muted-foreground">
            <div className="max-w-xs"><MapPin className="mx-auto mb-2 h-6 w-6 text-primary" />{mapError}</div>
          </div>
        )}
        {!mapError && active && (
          <div className="absolute left-3 top-3 max-w-[calc(100%-1.5rem)] border border-border bg-background/95 px-3 py-2">
            <p className="text-[11px] font-semibold uppercase text-primary">{leg === "pickup" ? "Leg 1 · Vendor pickup" : "Leg 2 · Customer drop-off"}</p>
            <p className="truncate font-display text-sm font-bold text-foreground">{leg === "pickup" ? active.vendor_name ?? "Vendor" : active.delivery_address ?? "Drop-off"}</p>
            {eta && <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground"><Clock3 className="h-3 w-3" />{eta.min} min · {eta.km.toFixed(1)} km</p>}
          </div>
        )}
        {!mapError && !active && (
          <div className="absolute left-3 top-3 border border-border bg-background/95 px-3 py-2">
            <p className="text-[11px] font-semibold uppercase text-primary">UNIBEN · DELIVERY RUNS</p>
            <p className="font-display text-sm font-bold text-foreground">{open.length} ready {open.length === 1 ? "pickup" : "pickups"}</p>
          </div>
        )}
      </div>

      <div className="flex items-center justify-between gap-3 border-b border-border pb-3">
        <div className="min-w-0">
          <p className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${online ? "bg-success" : "bg-muted-foreground"}`} />
            {online ? "Online · location sharing on" : "Offline · location sharing off"}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">Buyers see your location only during their active delivery.</p>
        </div>
        <Button className="h-11 shrink-0" variant={online ? "outline" : "default"} onClick={() => setOnline((value) => !value)}>
          <LocateFixed className="mr-2 h-4 w-4" />{online ? "Go offline" : "Go online"}
        </Button>
      </div>

      {geoError && online && <p role="status" className="text-sm text-destructive">Location permission is needed to share your live position. You can still update the order by hand.</p>}
      {active && !online && <p className="text-sm text-muted-foreground">Turn on location sharing to show your live position for this delivery.</p>}
      {active && routeUnavailable && (
        <p className="text-sm text-muted-foreground">A mapped route is unavailable for this leg. Directions can still open using the saved pickup or drop-off details.</p>
      )}

      {loading ? (
        <div className="flex justify-center py-10"><RefreshCw className="h-6 w-6 animate-spin text-primary" /></div>
      ) : active ? (
        <section className="space-y-4 rounded-xl border border-primary bg-card p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-semibold uppercase text-primary">{leg === "pickup" ? "Next stop · collect order" : "Next stop · deliver order"}</p>
              <p className="mt-1 font-display text-xl font-bold text-foreground">{active.order_number}</p>
            </div>
            <p className="shrink-0 font-display font-bold text-success">{naira(Number(active.delivery_fee ?? 0))}</p>
          </div>

          <ol className="space-y-3 border-l border-border pl-4">
            <li className={`relative ${leg === "dropoff" ? "opacity-55" : ""}`}>
              <span className="absolute -left-[1.32rem] top-1 h-3 w-3 rounded-full border-2 border-background bg-secondary" />
              <p className="flex items-center gap-2 text-sm font-semibold text-foreground"><Store className="h-4 w-4 text-secondary" />{active.vendor_name ?? "Vendor"}</p>
              <p className="mt-1 text-xs text-muted-foreground">{active.pickup_landmark ?? "Vendor pickup pin not set"}</p>
            </li>
            <li className="relative">
              <span className="absolute -left-[1.32rem] top-1 h-3 w-3 rounded-full border-2 border-background bg-success" />
              <p className="flex items-center gap-2 text-sm font-semibold text-foreground"><Flag className="h-4 w-4 text-success" />{active.delivery_address ?? "Customer drop-off"}</p>
              <p className="mt-1 text-xs text-muted-foreground">{active.items.map((item) => `${item.q}× ${item.name}`).join(" · ")}</p>
            </li>
          </ol>

          <div className="grid grid-cols-2 gap-2">
            <Button variant="outline" className="h-12" onClick={() => navTo(target, targetLabel)}>
              <Navigation className="mr-2 h-4 w-4" />Directions
            </Button>
            <Button className="h-12" disabled={busy} onClick={() => void advance()}>
              {leg === "pickup" ? <><Package className="mr-2 h-4 w-4" />Picked up</> : <><Flag className="mr-2 h-4 w-4" />Delivered</>}
            </Button>
          </div>
        </section>
      ) : (
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-lg font-bold text-foreground">Ready for pickup</h2>
              <p className="text-xs text-muted-foreground">Paid orders marked ready by the kitchen.</p>
            </div>
            <Button aria-label="Refresh available pickups" variant="outline" size="icon" className="h-11 w-11" onClick={() => void load()}>
              <RefreshCw className="h-4 w-4" />
            </Button>
          </div>
          {loadError && (
            <div role="alert" className="border border-destructive/40 p-4 text-sm text-muted-foreground">
              Pickups could not be refreshed. Check your connection and try again.
            </div>
          )}
          {!loadError && open.length === 0 && (
            <div className="border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
              <Bike className="mx-auto mb-2 h-8 w-8 text-primary" />
              No paid orders are waiting for pickup.
            </div>
          )}
          {open.map((job) => (
            <article key={job.id} className="space-y-3 rounded-xl border border-border bg-card p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate font-display font-bold text-foreground">{job.vendor_name ?? "Vendor"}</p>
                  <p className="text-xs text-muted-foreground">{job.order_number} · {job.items.reduce((sum, item) => sum + item.q, 0)} items</p>
                </div>
                <p className="shrink-0 font-display font-bold text-success">{naira(Number(job.delivery_fee ?? 0))}</p>
              </div>
              <div className="grid gap-2 border-y border-border py-3 text-sm">
                <p className="flex items-start gap-2 text-foreground"><Store className="mt-0.5 h-4 w-4 shrink-0 text-secondary" /><span>{job.pickup_landmark ?? "Vendor pickup pin not set"}</span></p>
                <p className="flex items-start gap-2 text-foreground"><MapPin className="mt-0.5 h-4 w-4 shrink-0 text-success" /><span>{job.delivery_address ?? "Campus drop-off details unavailable"}</span></p>
              </div>
              <p className="text-xs text-muted-foreground">{job.items.map((item) => `${item.q}× ${item.name}`).join(" · ")}</p>
              <Button className="h-12 w-full" disabled={busy} onClick={() => void claim(job)}>Take this pickup</Button>
            </article>
          ))}
        </section>
      )}
    </div>
  );
};

export default RiderRun;