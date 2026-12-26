/// <reference types="google.maps" />
"use client";
/**
 * The map in the order panel (G3): the restaurant, the home, and a simulated rider.
 *
 * With a Google key it is a street map with a road route and live traffic. Without a
 * key, or when Google refuses, it is a sketch. Tracking never depends on Google.
 *
 * Why traffic is shown beside our ETA and not inside it: the ETA is prep time plus
 * distance (M2), the tests check it, and Google's terms do not allow its travel times
 * to be stored with an order.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { Point, Trip } from "@/genie/types";
import { request } from "./request";
import { riderAt, viewAt, type View } from "./trip";

const KEY = process.env.NEXT_PUBLIC_GOOGLE_MAPS_KEY;
const MAP_ID = process.env.NEXT_PUBLIC_GOOGLE_MAP_ID || "DEMO_MAP_ID";
export const hasMapKey = Boolean(KEY);
const [INK, PALE] = ["#0a4d2c", "#a3bfab"];

let loading: Promise<void> | undefined;
const refused = new Set<() => void>();
/** Loads Google's script once. A wrong key is only reported later, through a global function. */
function loadGoogle(): Promise<void> {
  return (loading ??= new Promise((resolve, reject) => {
    Object.assign(window, { gm_authFailure: () => refused.forEach((tell) => tell()), twiggyMapReady: resolve });
    const script = document.createElement("script");
    script.src = `https://maps.googleapis.com/maps/api/js?${new URLSearchParams({ key: KEY!, v: "weekly", loading: "async", callback: "twiggyMapReady" })}`;
    script.onerror = () => { loading = undefined; reject(new Error("Google Maps did not load")); };
    document.head.append(script);
  }));
}

/** Our own drawings, in `public/map`. The pins point at their place, and the rider stands on theirs. */
function picture(name: "rider" | "restaurant" | "home") {
  const image = document.createElement("img");
  image.src = `/map/${name}.svg`;
  image.alt = "";
  image.className = `on-map ${name}`;
  return image;
}

/** The trip and the server's time, for the map and for the "Rider assigned" step beside it. */
export function useTrip(orderId: string): { trip: Trip; now: number } | null {
  const [trip, setTrip] = useState<Trip | null>(null);
  const [now, setNow] = useState(0);
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    let gone = false;
    request<Trip>(`/api/orders/${encodeURIComponent(orderId)}/trip`).then((found) => {
      if (gone) return;
      const ahead = Date.parse(found.now) - Date.now();
      const tick = () => {
        setNow(Date.now() + ahead);
        if (Date.now() + ahead > Date.parse(found.delivers_at)) clearInterval(timer);
      };
      setTrip(found);
      timer = setInterval(tick, 200);
      tick();
    }, console.warn);
    return () => { gone = true; clearInterval(timer); };
  }, [orderId]);
  return useMemo(() => trip && { trip, now }, [trip, now]);
}

export function TripMap({ trip, now }: { trip: Trip; now: number }) {
  const [failed, setFailed] = useState(!KEY);
  const [road, setRoad] = useState<Point[] | null>(null);
  const [traffic, setTraffic] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const draw = useRef<((view: View) => void) | null>(null);
  const over = now > Date.parse(trip.delivers_at);
  const position = riderAt(trip, now);
  const view = useMemo(() => viewAt(trip, road, now), [trip, road, now]);

  // A delivered order needs no route, so looking at old orders costs nothing.
  const wanted = !failed && !over;
  useEffect(() => {
    if (!wanted || !box.current) return;
    let gone = false;
    const giveUp = () => { if (!gone) { setFailed(true); setTraffic(null); setRoad(null); } };
    refused.add(giveUp);
    void (async () => {
      await loadGoogle();
      const [{ Map: GoogleMap, Polyline }, { AdvancedMarkerElement }, { Route }, { LatLngBounds, SymbolPath }] = await Promise.all([
        google.maps.importLibrary("maps") as Promise<google.maps.MapsLibrary>,
        google.maps.importLibrary("marker") as Promise<google.maps.MarkerLibrary>,
        google.maps.importLibrary("routes") as Promise<google.maps.RoutesLibrary>,
        google.maps.importLibrary("core") as Promise<google.maps.CoreLibrary>,
      ]);
      if (gone || !box.current) return;
      const map = new GoogleMap(box.current, { mapId: MAP_ID, disableDefaultUI: true, zoomControl: true, isFractionalZoomEnabled: true, center: trip.restaurant, zoom: 14 });
      new AdvancedMarkerElement({ map, position: trip.restaurant, content: picture("restaurant") });
      new AdvancedMarkerElement({ map, position: trip.home, content: picture("home") });
      const scooter = picture("rider");
      const rider = new AdvancedMarkerElement({ map, content: scooter, zIndex: 1 });
      const dot = { path: SymbolPath.CIRCLE, scale: 2.4, fillColor: INK, fillOpacity: 1, strokeOpacity: 0 };
      const curves = [0, 1].map(() => new Polyline({ map, strokeOpacity: 0, icons: [{ icon: dot, offset: "0", repeat: "11px" }] }));
      const way = new Polyline({ map, strokeColor: PALE, strokeWeight: 6, zIndex: 1 });
      const left = new Polyline({ map, strokeColor: INK, strokeWeight: 6, zIndex: 2 });
      let framed = "";
      draw.current = (next) => {
        curves.forEach((curve, i) => curve.setPath(next.dotted[i] ?? []));
        way.setPath(next.way);
        left.setPath(next.left);
        rider.position = next.rider;
        scooter.classList.toggle("west", !next.facesEast);
        // Frames the map once per part of the trip. In between, the user's own zoom stays.
        const part = `${next.dotted.length} ${next.way.length}`;
        if (part === framed) return;
        framed = part;
        const bounds = new LatLngBounds();
        for (const point of [...next.way, ...next.dotted.flat()]) bounds.extend(point);
        map.fitBounds(bounds, { top: 48, bottom: 28, left: 32, right: 56 });
      };
      setRoad(null);
      // "DRIVING", because two-wheeler routes cost more.
      const route = await Route.computeRoutes({
        origin: trip.restaurant, destination: trip.home,
        travelMode: "DRIVING", routingPreference: "TRAFFIC_AWARE", fields: ["path", "durationMillis"],
      }).then(({ routes }) => routes?.[0], (error: unknown) => { console.warn("No road route:", error); return undefined; });
      if (gone) return;
      // Some places in the dataset lie off any road. The rider then follows the curve.
      if (route?.path?.length) setRoad(route.path.map(({ lat, lng }) => ({ lat, lng })));
      if (route?.durationMillis) setTraffic(Math.ceil(route.durationMillis / 60_000));
    })().catch((error) => { console.warn(error); giveUp(); });
    return () => { gone = true; refused.delete(giveUp); draw.current = null; };
  }, [wanted, trip]);

  useEffect(() => draw.current?.(view), [view]);

  if (over) return null;
  return (
    <>
      <div className="map" ref={failed ? undefined : box} key={failed ? "sketch" : "google"} role="img" aria-label={position.words}>
        {failed && <Sketch trip={trip} view={view} />}
      </div>
      <p className="live" role="status">{position.words}</p>
      <p className="quiet">
        {traffic !== null
          ? `Restaurant to home: ${traffic} min in traffic right now. Our estimate without traffic is ${trip.travel_minutes} min.`
          : `Restaurant to home: about ${trip.travel_minutes} min, without traffic.`} The rider is simulated.
      </p>
    </>
  );
}

/** The same trip without a street map. No route from Google is drawn here: its terms allow that only on a Google map. */
function Sketch({ trip, view }: { trip: Trip; view: View }) {
  const [width, height, edge] = [320, 220, 40];
  const squeeze = Math.cos((trip.restaurant.lat * Math.PI) / 180);
  const frame = useMemo(() => {
    const points = [trip.rider_starts, ...viewAt(trip, null, 0).dotted[0]!];
    const [xs, ys] = [points.map((p) => p.lng * squeeze), points.map((p) => -p.lat)];
    const [left, top] = [Math.min(...xs), Math.min(...ys)];
    return { left, top, wide: Math.max(...xs) - left || 1e-6, high: Math.max(...ys) - top || 1e-6 };
  }, [trip, squeeze]);
  const scale = Math.min((width - 2 * edge) / frame.wide, (height - 1.6 * edge) / frame.high);
  const place = (p: Point) => ({ x: (width - frame.wide * scale) / 2 + (p.lng * squeeze - frame.left) * scale, y: (height - frame.high * scale) / 2 + edge * 0.3 + (-p.lat - frame.top) * scale });
  const line = (path: Point[]) => path.map(place).map(({ x, y }) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const [shop, home, rider] = [place(trip.restaurant), place(trip.home), view.rider && place(view.rider)];
  return (
    <svg viewBox={`0 0 ${width} ${height}`} fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {view.dotted.map((path, i) => <polyline key={i} points={line(path)} stroke={INK} strokeWidth="4" strokeDasharray="0 9" />)}
      <polyline points={line(view.way)} stroke={PALE} strokeWidth="5" />
      <polyline points={line(view.left)} stroke={INK} strokeWidth="5" />
      <image href="/map/restaurant.svg" x={shop.x - 16} y={shop.y - 38} width="32" height="40" />
      <image href="/map/home.svg" x={home.x - 16} y={home.y - 38} width="32" height="40" />
      {rider && <image href="/map/rider.svg" x="-20" y="-22" width="40" height="40" transform={`translate(${rider.x} ${rider.y}) scale(${view.facesEast ? 1 : -1} 1)`} />}
    </svg>
  );
}

/** Lets the user put their home on the map (M1). Only this page can: no assistant's tool changes a profile. */
export function PinMap({ home, pinned, onPick }: { home: Point; pinned: boolean; onPick: (point: Point) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const map = useRef<google.maps.Map | null>(null);
  const [found, setFound] = useState("");
  const pick = useRef(onPick);
  pick.current = onPick;
  useEffect(() => {
    let gone = false;
    const giveUp = () => setFailed(true);
    refused.add(giveUp);
    void (async () => {
      await loadGoogle();
      const [{ Map: GoogleMap }, { AdvancedMarkerElement }] = await Promise.all([
        google.maps.importLibrary("maps") as Promise<google.maps.MapsLibrary>,
        google.maps.importLibrary("marker") as Promise<google.maps.MarkerLibrary>,
      ]);
      if (gone || !box.current) return;
      const shown = new GoogleMap(box.current, { mapId: MAP_ID, disableDefaultUI: true, zoomControl: true, center: home, zoom: pinned ? 15 : 12 });
      map.current = shown;
      const marker = new AdvancedMarkerElement({ map: shown, position: home, content: picture("home") });
      shown.addListener("click", ({ latLng }: google.maps.MapMouseEvent) => {
        if (!latLng) return;
        marker.position = latLng;
        pick.current(latLng.toJSON());
      });
    })().catch((error) => { console.warn(error); giveUp(); });
    return () => { gone = true; refused.delete(giveUp); };
  }, [home, pinned]);
  /**
   * Moves the map to the typed address. The user still places the pin: an address search
   * is often a street off, and Google's terms do not allow its result to be kept.
   */
  const findAddress = async (form: HTMLFormElement | null) => {
    const typed = new FormData(form ?? undefined);
    try {
      // Place search and not the Geocoder, which refuses Google's free Demo Key.
      const { Place } = (await google.maps.importLibrary("places")) as google.maps.PlacesLibrary;
      const { places } = await Place.searchByText({ textQuery: `${typed.get("address")}, ${typed.get("city")}, India`, fields: ["location"], maxResultCount: 1 });
      const spot = places[0]?.location;
      if (!spot) return setFound("That address was not found. Find it on the map by hand.");
      map.current?.setCenter(spot);
      map.current?.setZoom(16);
      setFound("Now click your building.");
    } catch (error) {
      console.warn(error);
      setFound("The address search is not available. Find your home on the map by hand.");
    }
  };
  if (failed) return null;
  return (
    <div className="field">
      <span>Home on the map</span>
      <div className="map" ref={box} />
      <p><button type="button" onClick={(event) => void findAddress(event.currentTarget.form)}>Find my address</button> <span role="status">{found}</span></p>
      <small className="quiet">{pinned ? "Click to move it." : "This is the city centre. Click where you live for a better delivery time."} Google receives the address you search for, and this position to work out routes.</small>
    </div>
  );
}
