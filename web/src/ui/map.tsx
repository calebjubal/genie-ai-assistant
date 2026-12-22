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
import { along, riderAt } from "./trip";

const KEY = process.env.NEXT_PUBLIC_GOOGLE_MAPS_KEY;
const MAP_ID = process.env.NEXT_PUBLIC_GOOGLE_MAP_ID || "DEMO_MAP_ID";
export const hasMapKey = Boolean(KEY);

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

function label(text: string, className = "pin") {
  const element = document.createElement("div");
  element.className = className;
  element.textContent = text;
  return element;
}

type Paths = { toRestaurant: Point[]; toHome: Point[] };
const straight = (trip: Trip): Paths => ({ toRestaurant: [trip.rider_starts, trip.restaurant], toHome: [trip.restaurant, trip.home] });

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
  const [paths, setPaths] = useState<Paths>(() => straight(trip));
  const [traffic, setTraffic] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const rider = useRef<google.maps.marker.AdvancedMarkerElement | null>(null);
  const over = now > Date.parse(trip.delivers_at);

  // A delivered order needs no route, so looking at old orders costs nothing.
  const wanted = !failed && !over;
  useEffect(() => {
    if (!wanted || !box.current) return;
    let gone = false;
    const giveUp = () => { if (!gone) { setFailed(true); setTraffic(null); setPaths(straight(trip)); } };
    refused.add(giveUp);
    void (async () => {
      await loadGoogle();
      const [{ Map: GoogleMap, Polyline }, { AdvancedMarkerElement }, { Route }, { LatLngBounds }] = await Promise.all([
        google.maps.importLibrary("maps") as Promise<google.maps.MapsLibrary>,
        google.maps.importLibrary("marker") as Promise<google.maps.MarkerLibrary>,
        google.maps.importLibrary("routes") as Promise<google.maps.RoutesLibrary>,
        google.maps.importLibrary("core") as Promise<google.maps.CoreLibrary>,
      ]);
      if (gone || !box.current) return;
      const map = new GoogleMap(box.current, { mapId: MAP_ID, disableDefaultUI: true, zoomControl: true, center: trip.restaurant, zoom: 13 });
      const bounds = new LatLngBounds();
      for (const point of [trip.rider_starts, trip.restaurant, trip.home]) bounds.extend(point);
      map.fitBounds(bounds, 36);
      new AdvancedMarkerElement({ map, position: trip.restaurant, content: label("Restaurant") });
      new AdvancedMarkerElement({ map, position: trip.home, content: label("Home") });
      rider.current = new AdvancedMarkerElement({ map, content: label("Rider", "pin rider"), zIndex: 1 });
      // One request for the whole trip. "DRIVING", because two-wheeler routes cost more.
      const route = await Route.computeRoutes({
        origin: trip.rider_starts, intermediates: [{ location: trip.restaurant }], destination: trip.home,
        travelMode: "DRIVING", routingPreference: "TRAFFIC_AWARE", fields: ["path", "legs"],
      }).then(({ routes }) => routes?.[0], (error: unknown) => { console.warn("No road route:", error); return undefined; });
      if (gone) return;
      const [first, second] = (route?.legs ?? []).map((leg) => leg.path.map(({ lat, lng }) => ({ lat, lng })));
      // Some places in the dataset lie off any road. The map then shows straight lines.
      const found = first?.length && second?.length ? { toRestaurant: first, toHome: second } : straight(trip);
      setPaths(found);
      const minutes = route?.legs?.[1]?.durationMillis;
      if (minutes) setTraffic(Math.ceil(minutes / 60_000));
      new Polyline({ map, path: found.toRestaurant, strokeColor: "#a99f8c", strokeWeight: 4 });
      new Polyline({ map, path: found.toHome, strokeColor: "#2347c5", strokeWeight: 5 });
    })().catch((error) => { console.warn(error); giveUp(); });
    return () => { gone = true; refused.delete(giveUp); rider.current = null; };
  }, [wanted, trip]);

  const position = riderAt(trip, now);
  const at = position.stage === "none" ? null : along(position.stage === "fetching" ? paths.toRestaurant : paths.toHome, position.share);
  useEffect(() => { if (rider.current) rider.current.position = at; }, [at?.lat, at?.lng, paths]);

  if (over) return null;
  return (
    <>
      <div className="map" ref={failed ? undefined : box} key={failed ? "sketch" : "google"} role="img" aria-label={position.words}>
        {failed && <Sketch trip={trip} rider={at} />}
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

/** The same trip in straight lines. No route from Google is drawn here: its terms allow that only on a Google map. */
function Sketch({ trip, rider }: { trip: Trip; rider: Point | null }) {
  const [width, height, edge] = [320, 220, 34];
  const points = [trip.rider_starts, trip.restaurant, trip.home];
  const squeeze = Math.cos((trip.restaurant.lat * Math.PI) / 180);
  const [xs, ys] = [points.map((p) => p.lng * squeeze), points.map((p) => -p.lat)];
  const [left, top] = [Math.min(...xs), Math.min(...ys)];
  const [wide, high] = [Math.max(...xs) - left || 1e-6, Math.max(...ys) - top || 1e-6];
  const scale = Math.min((width - 2 * edge) / wide, (height - 2 * edge) / high);
  const place = (p: Point) => ({ x: (width - wide * scale) / 2 + (p.lng * squeeze - left) * scale, y: (height - high * scale) / 2 + (-p.lat - top) * scale });
  const [start, shop, home] = points.map(place) as [{ x: number; y: number }, { x: number; y: number }, { x: number; y: number }];
  const dot = rider && place(rider);
  return (
    <svg viewBox={`0 0 ${width} ${height}`} aria-hidden>
      <line x1={start.x} y1={start.y} x2={shop.x} y2={shop.y} stroke="#a99f8c" strokeWidth="3" strokeDasharray="5 5" />
      <line x1={shop.x} y1={shop.y} x2={home.x} y2={home.y} stroke="#2347c5" strokeWidth="3" />
      <circle cx={shop.x} cy={shop.y} r="7" fill="#1d1a16" /><text x={shop.x} y={shop.y - 12} textAnchor="middle">Restaurant</text>
      <circle cx={home.x} cy={home.y} r="7" fill="#1c6e3e" /><text x={home.x} y={home.y - 12} textAnchor="middle">Home</text>
      {dot && <><circle cx={dot.x} cy={dot.y} r="9" fill="#2347c5" stroke="#fff" strokeWidth="2.5" /><text x={dot.x} y={dot.y + 22} textAnchor="middle">Rider</text></>}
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
      const marker = new AdvancedMarkerElement({ map: shown, position: home, content: label("Home") });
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
