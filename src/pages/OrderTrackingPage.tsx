import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Bike, Check, Clock3, MapPin, RefreshCw, XCircle } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { ORDER_STAGES, pointCoords, stageIndex } from "@/config/campus";
import { BUKKS_CAMPUS_CENTER, BUKKS_MAP_STYLE, getBukksMapColor, getRoute, loadGoogleMaps } from "@/lib/googleMaps";

/* eslint-disable @typescript-eslint/no-explicit-any */

const naira = (n: number) => `₦${Math.round(Number(n) || 0).toLocaleString("en-NG")}`;
const PAY_LABEL: Record<string, string> = {
  paid: "Paid", verifying: "Confirming payment", pending: "Awaiting payment", failed: "Payment failed",
};

type LiveOrderMapProps = {
  order: {
    id: string;
    status: string;
    rider_id: string | null;
    vendor_id: string;
    delivery_address: string | null;
  };
};

const LiveOrderMap = ({ order }: LiveOrderMapProps) => {
  const mapEl = useRef<HTMLDivElement>(null);
  const maps = useRef<any>(null);
  const map = useRef<any>(null);
  const markers = useRef<{ rider?: any; pickup?: any; dropoff?: any; route?: any }>({});
  const lastRoute = useRef<{ origin: { lat: number; lng: number }; key: string; at: number } | null>(null);
  const [ready, setReady] = useState(false);
  const [mapError, setMapError] = useState(false);
  const [riderPosition, setRiderPosition] = useState<{ lat: number; lng: number } | null>(null);
  const [lastSeen, setLastSeen] = useState<string | null>(null);
  const [pickup, setPickup] = useState<{ lat: number; lng: number } | null>(null);
  const [eta, setEta] = useState<{ minutes: number; km: number } | null>(null);
  const active = order.status === "rider_assigned" || order.status === "out_for_delivery";
  const target = order.status === "rider_assigned" ? pickup : pointCoords(order.delivery_address);

  useEffect(() => {
    let cancelled = false;
    loadGoogleMaps().then((api) => {
      if (cancelled || !mapEl.current) return;
      maps.current = api;
      map.current = new api.Map(mapEl.current, {
        center: BUKKS_CAMPUS_CENTER,
        zoom: 15,
        disableDefaultUI: true,
        zoomControl: true,
        clickableIcons: false,
        styles: BUKKS_MAP_STYLE,
      });
      setReady(true);
    }).catch(() => { if (!cancelled) setMapError(true); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!active || !order.rider_id) {
      setRiderPosition(null);
      setLastSeen(null);
      return;
    }
    let mounted = true;
    const loadPosition = async () => {
      const { data } = await supabase.from("rider_locations")
        .select("user_id,latitude,longitude,updated_at,is_location_sharing")
        .eq("user_id", order.rider_id as string)
        .maybeSingle();
      if (!mounted) return;
      if (data?.is_location_sharing) {
        setRiderPosition({ lat: data.latitude, lng: data.longitude });
        setLastSeen(data.updated_at);
      } else {
        setRiderPosition(null);
        setLastSeen(null);
      }
    };
    void loadPosition();
    const channel = supabase.channel(`order-rider-location-${order.id}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "rider_locations", filter: `user_id=eq.${order.rider_id}` }, (payload) => {
        if (payload.eventType === "DELETE") {
          setRiderPosition(null);
          setLastSeen(null);
          return;
        }
        const row = payload.new as { latitude?: number; longitude?: number; updated_at?: string; is_location_sharing?: boolean };
        if (!row.is_location_sharing || row.latitude == null || row.longitude == null) {
          setRiderPosition(null);
          setLastSeen(null);
          return;
        }
        setRiderPosition({ lat: row.latitude, lng: row.longitude });
        setLastSeen(row.updated_at ?? null);
      }).subscribe();
    const refresh = window.setInterval(() => void loadPosition(), 15000);
    return () => {
      mounted = false;
      window.clearInterval(refresh);
      void supabase.removeChannel(channel);
    };
  }, [active, order.id, order.rider_id]);

  useEffect(() => {
    let mounted = true;
    if (!order.vendor_id || order.status !== "rider_assigned") {
      setPickup(null);
      return;
    }
    supabase.from("vendor_profiles").select("pickup_lat,pickup_lng")
      .eq("user_id", order.vendor_id).maybeSingle().then(({ data }) => {
        if (!mounted) return;
        setPickup(data?.pickup_lat != null && data.pickup_lng != null
          ? { lat: data.pickup_lat, lng: data.pickup_lng }
          : null);
      });
    return () => { mounted = false; };
  }, [order.vendor_id, order.status]);

  useEffect(() => {
    const api = maps.current;
    if (!ready || !api || !map.current) return;
    const marker = (name: "rider" | "pickup" | "dropoff", point: { lat: number; lng: number } | null, token: string, label: string) => {
      if (!point) {
        markers.current[name]?.setMap(null);
        markers.current[name] = undefined;
        return;
      }
      if (!markers.current[name]) {
        markers.current[name] = new api.Marker({
          map: map.current,
          title: label,
          icon: {
            path: api.SymbolPath.CIRCLE,
            scale: name === "rider" ? 8 : 9,
            fillColor: getBukksMapColor(token),
            fillOpacity: 1,
            strokeColor: getBukksMapColor("background"),
            strokeWeight: 3,
          },
        });
      }
      markers.current[name].setPosition(point);
    };
    const destination = order.status === "rider_assigned" ? pickup : pointCoords(order.delivery_address);
    marker("rider", riderPosition, "primary", "Rider");
    marker("pickup", order.status === "rider_assigned" ? destination : null, "secondary", "Vendor pickup");
    marker("dropoff", order.status === "out_for_delivery" ? destination : null, "success", "Delivery point");

    const bounds = new api.LatLngBounds();
    [riderPosition, destination].forEach((point) => point && bounds.extend(point));
    if (!bounds.isEmpty()) map.current.fitBounds(bounds, 48);
  }, [ready, riderPosition?.lat, riderPosition?.lng, pickup?.lat, pickup?.lng, order.status, order.delivery_address]);

  useEffect(() => {
    const api = maps.current;
    if (!ready || !api || !map.current || !riderPosition || !target || !active) {
      markers.current.route?.setMap(null);
      setEta(null);
      return;
    }
    const key = `${order.status}:${target.lat.toFixed(5)}:${target.lng.toFixed(5)}`;
    const now = Date.now();
    const previous = lastRoute.current;
    if (previous && previous.key === key && now - previous.at < 45000
      && Math.hypot(previous.origin.lat - riderPosition.lat, previous.origin.lng - riderPosition.lng) < 0.002) return;
    lastRoute.current = { key, origin: riderPosition, at: now };
    void getRoute(riderPosition, target).then((route) => {
      if (!route || lastRoute.current?.key !== key) return;
      const path = api.geometry?.encoding?.decodePath(route.polyline);
      if (!path) return;
      markers.current.route?.setMap(null);
      markers.current.route = new api.Polyline({
        map: map.current,
        path,
        strokeColor: getBukksMapColor("primary"),
        strokeWeight: 5,
        strokeOpacity: 0.9,
      });
      setEta({ minutes: Math.max(1, Math.ceil(route.duration / 60)), km: route.distance / 1000 });
    }).catch(() => setEta(null));
  }, [ready, active, order.status, target?.lat, target?.lng, riderPosition?.lat, riderPosition?.lng]);

  if (!active) return null;
  return (
    <section className="overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
        <div>
          <h2 className="flex items-center gap-2 font-display text-base font-bold text-foreground"><Bike className="h-4 w-4 text-primary" />Live rider</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">{order.status === "rider_assigned" ? "On the way to the vendor" : "On the way to your drop-off"}</p>
        </div>
        {eta && <div className="text-right"><p className="font-display font-bold text-primary">{eta.minutes} min</p><p className="text-xs text-muted-foreground">{eta.km.toFixed(1)} km</p></div>}
      </div>
      <div className="relative h-64 w-full bg-muted">
        <div ref={mapEl} aria-label="Live rider and delivery route map" className="h-full w-full" />
        {mapError && <div className="absolute inset-0 flex items-center justify-center bg-background px-6 text-center text-sm text-muted-foreground">The live map is unavailable right now.</div>}
        {!mapError && !riderPosition && <div className="absolute inset-x-3 bottom-3 border border-border bg-background/95 px-3 py-2 text-xs text-muted-foreground">Your rider has not enabled live location sharing yet.</div>}
        {!mapError && riderPosition && lastSeen && <div className="absolute bottom-3 left-3 flex items-center gap-1.5 border border-border bg-background/95 px-3 py-2 text-xs text-foreground"><Clock3 className="h-3.5 w-3.5 text-primary" />Updated {new Date(lastSeen).toLocaleTimeString()}</div>}
        {!mapError && riderPosition && !target && <div className="absolute bottom-3 right-3 border border-border bg-background/95 px-3 py-2 text-xs text-muted-foreground"><MapPin className="mr-1 inline h-3.5 w-3.5" />{order.status === "rider_assigned" ? "Vendor pickup pin not set" : "Drop-off point not pinned"}</div>}
      </div>
    </section>
  );
};

const OrderTrackingPage = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { user, loading } = useAuth();

  useEffect(() => {
    if (!loading && !user) navigate("/login", { replace: true });
  }, [loading, user, navigate]);

  const { data: order, isLoading } = useQuery({
    queryKey: ["track-order", id],
    enabled: !!id && !!user,
    queryFn: async () => {
      const { data } = await supabase.from("orders").select("*").eq("id", id!).maybeSingle();
      return data;
    },
  });

  const { data: items = [] } = useQuery({
    queryKey: ["track-order-items", id],
    enabled: !!id && !!user,
    queryFn: async () => {
      const { data } = await supabase.from("order_items").select("id,quantity,unit_price,meal_id,meals(name)").eq("order_id", id!);
      return data ?? [];
    },
  });

  useEffect(() => {
    if (!id) return;
    const ch = supabase
      .channel(`order-${id}`)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "orders", filter: `id=eq.${id}` }, (p) => {
        qc.setQueryData(["track-order", id], p.new);
      })
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [id, qc]);

  if (isLoading || loading) {
    return <div className="flex min-h-[100dvh] items-center justify-center bg-background"><RefreshCw className="h-8 w-8 animate-spin text-primary" /></div>;
  }

  const current = stageIndex(order?.status);
  const cancelled = order?.status === "cancelled";

  return (
    <div className="min-h-[100dvh] bg-background">
      <header className="sticky top-0 z-30 border-b border-border bg-background" style={{ paddingTop: "env(safe-area-inset-top)" }}>
        <div className="mx-auto flex h-14 max-w-2xl items-center gap-2 px-2">
          <button aria-label="Back" onClick={() => navigate("/app/orders")} className="flex h-11 w-11 items-center justify-center">
            <ArrowLeft className="h-5 w-5" />
          </button>
          <h1 className="font-display text-lg font-bold text-foreground">Track order</h1>
        </div>
      </header>

      {!order ? (
        <p className="p-6 text-center font-body text-muted-foreground">We couldn't find this order.</p>
      ) : (
        <main className="mx-auto max-w-2xl space-y-5 px-4 py-5" style={{ paddingBottom: "calc(2rem + env(safe-area-inset-bottom))" }}>
          <section className="rounded-2xl border border-border bg-card p-4">
            <p className="font-body text-xs text-muted-foreground">{order.order_number}</p>
            <p className="mt-1 font-display text-2xl font-bold text-foreground">
              {cancelled ? "Cancelled" : ORDER_STAGES[current].label}
            </p>
            <div className="mt-2 flex flex-wrap gap-2 font-body text-xs">
              <span className={`rounded-full px-2.5 py-1 ${order.payment_status === "paid" ? "bg-success/15 text-success" : "bg-muted text-muted-foreground"}`}>
                {PAY_LABEL[order.payment_status || "pending"] ?? order.payment_status}
              </span>
              <span className="flex items-center gap-1 rounded-full bg-muted px-2.5 py-1 text-muted-foreground">
                <MapPin className="h-3 w-3" /> {order.delivery_address}
              </span>
            </div>
          </section>

          <section aria-label="Progress" className="rounded-2xl border border-border bg-card p-4">
            {cancelled ? (
              <p className="flex items-center gap-2 font-body text-sm text-destructive"><XCircle className="h-5 w-5" /> This order was cancelled.</p>
            ) : (
              <ol className="space-y-0">
                {ORDER_STAGES.map((s, i) => {
                  const done = i <= current;
                  return (
                    <li key={s.key} className="flex gap-3">
                      <div className="flex flex-col items-center">
                        <span className={`flex h-7 w-7 items-center justify-center rounded-full ${done ? "bg-primary text-primary-foreground" : "border border-border text-muted-foreground"}`}>
                          {done ? <Check className="h-4 w-4" /> : <span className="text-xs">{i + 1}</span>}
                        </span>
                        {i < ORDER_STAGES.length - 1 && <span className={`w-0.5 flex-1 min-h-6 ${i < current ? "bg-primary" : "bg-border"}`} />}
                      </div>
                      <p className={`pb-5 pt-1 font-body text-sm ${done ? "font-semibold text-foreground" : "text-muted-foreground"}`}>{s.label}</p>
                    </li>
                  );
                })}
              </ol>
            )}
          </section>

          {order.status === "rider_assigned" || order.status === "out_for_delivery" ? <LiveOrderMap order={order} /> : null}

          <section className="rounded-2xl border border-border bg-card p-4">
            <h2 className="mb-2 font-display text-base font-bold text-foreground">Items</h2>
            <ul className="space-y-1.5 font-body text-sm">
              {items.map((it: any) => (
                <li key={it.id} className="flex justify-between">
                  <span className="text-foreground">{it.quantity}× {it.meals?.name ?? "Meal"}</span>
                  <span className="text-muted-foreground">{naira(it.unit_price * it.quantity)}</span>
                </li>
              ))}
              <li className="flex justify-between text-muted-foreground"><span>Delivery</span><span>{naira(order.delivery_fee)}</span></li>
              <li className="flex justify-between border-t border-border pt-2 font-display font-bold"><span className="text-foreground">Total</span><span className="text-primary">{naira(order.total_amount)}</span></li>
            </ul>
          </section>
        </main>
      )}
    </div>
  );
};

export default OrderTrackingPage;
