/// <reference types="google.maps" />
"use client";
/**
 * The map in the order panel (G3): the restaurant, the home, and a simulated rider.
 *
 * With a Google key it is a street map with a road route and live traffic. Without a
 * key, or when Google refuses, it is a sketch. Tracking never depends on Google.
 *
 * The map follows the rider and comes closer by itself (camera.ts), until the user moves it.
 *
 * Why traffic is shown beside our ETA and not inside it: the ETA is prep time plus
 * distance (M2), the tests check it, and Google's terms do not allow its travel times
 * to be stored with an order.
 */
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { Point, Trip } from "@/genie/types";
import { request } from "./request";
import { aim, during, fit, inView, onScreen, type Box, type Camera, type Glide } from "./camera";
import { MAP_STYLE } from "./map-style";
import { away, distanceWords, minutesLeft, NEAR, riderAt, viewAt, type View } from "./trip";

const KEY = process.env.NEXT_PUBLIC_GOOGLE_MAPS_KEY;
export const hasMapKey = Boolean(KEY);
const [INK, PALE, EDGE] = ["#0a4d2c", "#a3bfab", "#fffdf8"];

let loading: Promise<void> | undefined;
const refused = new Set<() => void>();
/** Loads Google's script once. A wrong key is only reported later, through a global function. */
function loadGoogle(): Promise<void> {
  return (loading ??= new Promise((resolve, reject) => {
    Object.assign(window, { gm_authFailure: () => refused.forEach((tell) => tell()), twiggyMapReady: resolve });
    const script = document.createElement("script");
    const options = { key: KEY!, v: "weekly", loading: "async", callback: "twiggyMapReady" };
    script.src = `https://maps.googleapis.com/maps/api/js?${new URLSearchParams(options)}`;
    script.onerror = () => {
      loading = undefined;
      reject(new Error("Google Maps did not load"));
    };
    document.head.append(script);
  }));
}

/**
 * Our own drawings, in `public/map`. The pins point at their place, and the rider stands on theirs.
 *
 * On a layer of our own and not as Google's markers: those need a map ID, and Google does not let
 * a map with an ID be styled from code. This way the map needs a key and nothing else.
 */
function drawingsOn(map: google.maps.Map) {
  const layer = new google.maps.OverlayView();
  const places = new Map<HTMLElement, Point>();
  const place = (element: HTMLElement, point: Point) => {
    const spot = (layer.getProjection() as google.maps.MapCanvasProjection | undefined)?.fromLatLngToDivPixel(point);
    if (spot) element.style.transform = `translate(${spot.x}px, ${spot.y}px)`;
  };
  layer.onAdd = () => layer.getPanes()!.markerLayer.append(...places.keys());
  layer.draw = () => places.forEach((point, element) => place(element, point));
  layer.onRemove = () => places.forEach((_, element) => element.remove());
  layer.setMap(map);
  return (name: "rider" | "restaurant" | "home") => {
    const element = document.createElement("div");
    const image = document.createElement("img");
    image.src = `/map/${name}.svg`;
    image.alt = "";
    element.className = `on-map ${name}`;
    element.append(image);
    const show = (point: Point | null) => {
      element.hidden = !point;
      if (!point) return;
      places.set(element, point);
      if (!element.isConnected) layer.getPanes()?.markerLayer.append(element);
      place(element, point);
    };
    return { element, show };
  };
}

/** The trip and the server's time, for the map and for the "Rider assigned" step beside it. */
export function useTrip(orderId: string): { trip: Trip; now: number; ahead: number } | null {
  const [trip, setTrip] = useState<Trip | null>(null);
  const [ahead, setAhead] = useState(0);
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
      setAhead(ahead);
      timer = setInterval(tick, 200);
      tick();
    }, console.warn);
    return () => {
      gone = true;
      clearInterval(timer);
    };
  }, [orderId]);
  return useMemo(() => trip && { trip, now, ahead }, [trip, now, ahead]);
}

/** How the map is drawn: by Google, or as our sketch. Both get the same picture on every frame. */
type Draw = {
  box: () => Box;
  look: (camera: Camera) => void;
  show: (view: View) => void;
  setBig?: (big: boolean) => void;
};

/** `ahead` is how far the server's clock is ahead of this one. */
export function TripMap({ trip, now, ahead, stage }: { trip: Trip; now: number; ahead: number; stage: string }) {
  const [failed, setFailed] = useState(!KEY);
  const [road, setRoad] = useState<Point[] | null>(null);
  const [traffic, setTraffic] = useState<number | null>(null);
  const [following, setFollowing] = useState(true);
  const [big, setBig] = useState(false);
  const [ready, setReady] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const draw = useRef<Draw | null>(null);
  // Kept when the road arrives, so that the map glides there. Empty after the user moved the map.
  const glide = useRef<Glide | null>(null);
  const over = now > Date.parse(trip.delivers_at);
  const position = riderAt(trip, now);
  const view = viewAt(trip, road, now);
  const metres = position.stage === "bringing" ? away(view.rider!, trip.home) : null;
  const near = metres !== null && metres < NEAR;

  // A delivered order needs no route, so looking at old orders costs nothing.
  const wanted = !failed && !over;
  useEffect(() => {
    if (!wanted || !box.current) return;
    let gone = false;
    const giveUp = () => {
      if (!gone) {
        setFailed(true);
        setTraffic(null);
        setRoad(null);
      }
    };
    refused.add(giveUp);
    void (async () => {
      await loadGoogle();
      const [{ Map: GoogleMap, Polyline }, { Route }, { SymbolPath }] = await Promise.all([
        google.maps.importLibrary("maps") as Promise<google.maps.MapsLibrary>,
        google.maps.importLibrary("routes") as Promise<google.maps.RoutesLibrary>,
        google.maps.importLibrary("core") as Promise<google.maps.CoreLibrary>,
      ]);
      const holder = box.current;
      if (gone || !holder) return;
      const map = new GoogleMap(holder, {
        styles: MAP_STYLE,
        backgroundColor: "#f5efe2",
        disableDefaultUI: true,
        clickableIcons: false,
        isFractionalZoomEnabled: true,
        minZoom: 10,
        maxZoom: 19,
        center: trip.restaurant,
        zoom: 14,
        // The small map only shows. It would trap the thumb that scrolls the page. The big one can be moved.
        gestureHandling: "none",
      });
      const drawing = drawingsOn(map);
      drawing("restaurant").show(trip.restaurant);
      drawing("home").show(trip.home);
      const rider = drawing("rider");
      const dot = { path: SymbolPath.CIRCLE, scale: 2.4, fillColor: INK, fillOpacity: 1, strokeOpacity: 0 };
      const curves = [0, 1].map(
        () =>
          new Polyline({
            map,
            clickable: false,
            strokeOpacity: 0,
            icons: [{ icon: dot, offset: "0", repeat: "11px" }],
          }),
      );
      // A light edge keeps the road apart from the streets below it.
      const [edge, way, left] = [
        [EDGE, 10],
        [PALE, 6],
        [INK, 6],
      ].map(
        ([color, weight], i) =>
          new Polyline({
            map,
            clickable: false,
            strokeColor: color as string,
            strokeWeight: weight as number,
            zIndex: i + 1,
          }),
      ) as [google.maps.Polyline, google.maps.Polyline, google.maps.Polyline];
      // Watching the user's hands, and not the zoom level: Google rounds that, and the map then stopped following by
      // itself.
      let free = false;
      const taken = () => {
        if (free) setFollowing(false);
      };
      map.addListener("dragstart", taken);
      map.addListener("dblclick", taken);
      holder.addEventListener("wheel", taken, { capture: true, passive: true });
      holder.addEventListener(
        "touchmove",
        (event) => {
          if (event.touches.length > 1) taken();
        },
        { capture: true, passive: true },
      );
      holder.addEventListener(
        "click",
        (event) => {
          if (event.target instanceof Element && event.target.closest("button")) taken();
        },
        true,
      );
      let [drawn, looked] = ["", ""];
      draw.current = {
        box: () => ({ width: holder.clientWidth, height: holder.clientHeight }),
        look: (camera) => {
          // A map that is told to move on every frame never finishes loading its streets.
          const next = JSON.stringify([
            camera.zoom.toFixed(3),
            camera.center.lat.toFixed(6),
            camera.center.lng.toFixed(6),
          ]);
          if (next !== looked) {
            looked = next;
            map.moveCamera(camera);
          }
        },
        show: (view) => {
          // The whole way changes once per part of the trip, the rest with every step of the rider.
          const part = `${view.dotted.length} ${view.way.length}`;
          if (part !== drawn) {
            drawn = part;
            edge.setPath(view.way);
            way.setPath(view.way);
            if (!view.dotted.length) curves.forEach((curve) => curve.setPath([]));
          }
          view.dotted.forEach((path, i) => curves[i]!.setPath(path));
          left.setPath(view.left);
          rider.show(view.rider);
          rider.element.classList.toggle("west", !view.facesEast);
        },
        setBig: (big) => {
          free = big;
          map.setOptions({ gestureHandling: big ? "greedy" : "none", zoomControl: big });
        },
      };
      setReady(true);
      setRoad(null);
      // "DRIVING", because two-wheeler routes cost more.
      const route = await Route.computeRoutes({
        origin: trip.restaurant,
        destination: trip.home,
        travelMode: "DRIVING",
        routingPreference: "TRAFFIC_AWARE",
        fields: ["path", "durationMillis"],
      }).then(
        ({ routes }) => routes?.[0],
        (error: unknown) => {
          console.warn("No road route:", error);
          return undefined;
        },
      );
      if (gone) return;
      // Some places in the dataset lie off any road. The rider then follows the curve.
      if (route?.path?.length) setRoad(route.path.map(({ lat, lng }) => ({ lat, lng })));
      if (route?.durationMillis) setTraffic(Math.ceil(route.durationMillis / 60_000));
    })().catch((error) => {
      console.warn(error);
      giveUp();
    });
    return () => {
      gone = true;
      refused.delete(giveUp);
      draw.current = null;
      setReady(false);
    };
  }, [wanted, trip]);

  // The small map always follows. Closing the big one is also the way back to the rider.
  useEffect(() => {
    draw.current?.setBig?.(big);
    if (!big) setFollowing(true);
  }, [big, ready]);

  // One loop moves the rider and the map together. Two would let them drift apart and shake.
  useEffect(() => {
    if (over) return;
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let [frame, last] = [0, 0];
    const step = (time: number) => {
      frame = requestAnimationFrame(step);
      const map = draw.current;
      // People who ask for less motion get a new picture every two seconds, without a glide.
      if (!map || (calm && last && time - last < 2000)) return;
      const view = viewAt(trip, road, Date.now() + ahead);
      if (following) {
        const goal = fit(inView(trip, road, Date.now() + ahead), map.box());
        glide.current = aim(calm ? null : glide.current, goal, time);
        map.look(during(glide.current, time));
      } else glide.current = null;
      map.show(view);
      last = time;
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [trip, road, ahead, following, over, failed]);

  useEffect(() => {
    if (!big) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") setBig(false);
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [big]);

  if (over) return null;
  return (
    <>
      <div className={`track${big ? " big" : ""}${near ? " near" : ""}`}>
        <div className="arriving">
          <div>
            <b>Arriving in {Math.max(1, minutesLeft(trip, now))} min</b>
            <p>{metres === null ? stage : `${distanceWords(metres)} away`}</p>
          </div>
          <button
            aria-label={big ? "Close the big map" : "Bigger map"}
            title={big ? "Close" : "Bigger map"}
            onClick={() => setBig(!big)}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
            >
              <path
                d={
                  big
                    ? "M5 5 L19 19 M19 5 L5 19"
                    : "M14 4 H20 V10 M20 4 L13.500 10.500 M10 20 H4 V14 M4 20 L10.500 13.500"
                }
              />
            </svg>
          </button>
        </div>
        {/* A shortcut for a finger or a mouse. The button above does the same for a keyboard. */}
        <div
          className="map-frame"
          onClick={(event) => {
            if (!big && !(event.target as Element).closest("a")) setBig(true);
          }}
        >
          <div
            className="map"
            ref={failed ? undefined : box}
            key={failed ? "sketch" : "google"}
            role="img"
            aria-label={position.words}
          >
            {failed && <Sketch trip={trip} draw={draw} />}
          </div>
          {!following && (
            <button onClick={() => setFollowing(true)}>{view.rider ? "Follow the rider" : "Show the whole way"}</button>
          )}
        </div>
      </div>
      <p className="live" role="status">
        {near ? "The rider is almost there. Keep your phone close." : position.words}
      </p>
      <p className="quiet">
        Restaurant to home:{" "}
        {traffic !== null
          ? `${traffic} min in traffic right now. Our estimate without traffic is ${trip.travel_minutes} min.`
          : `about ${trip.travel_minutes} min, without traffic.`}{" "}
        The rider is simulated.
      </p>
    </>
  );
}

/**
 * The same trip without a street map. No route from Google is drawn here: its terms allow that only on a Google map.
 */
function Sketch({ trip, draw }: { trip: Trip; draw: RefObject<Draw | null> }) {
  const svg = useRef<SVGSVGElement>(null);
  const [scene, setScene] = useState<{ view: View; camera: Camera; box: Box } | null>(null);
  useEffect(() => {
    let camera: Camera | null = null;
    const box = () => ({ width: svg.current?.clientWidth || 320, height: svg.current?.clientHeight || 220 });
    draw.current = {
      box,
      look: (next) => {
        camera = next;
      },
      show: (view) => camera && setScene({ view, camera, box: box() }),
    };
    return () => {
      draw.current = null;
    };
  }, [draw]);
  if (!scene) return <svg ref={svg} aria-hidden />;
  const { view, camera, box } = scene;
  const place = (point: Point) => onScreen(point, camera, box);
  const line = (path: Point[]) =>
    path
      .map(place)
      .map(({ x, y }) => `${x.toFixed(1)},${y.toFixed(1)}`)
      .join(" ");
  const [shop, home, rider] = [place(trip.restaurant), place(trip.home), view.rider && place(view.rider)];
  // Squared paper fixed to the ground, so that coming closer can be seen without any streets.
  const square = 44 * 2 ** (camera.zoom - Math.floor(camera.zoom));
  return (
    <svg ref={svg} fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <pattern
        id="paper"
        width={square}
        height={square}
        patternUnits="userSpaceOnUse"
        x={home.x % square}
        y={home.y % square}
      >
        <path d={`M${square} 0 H0 V${square}`} stroke="#e2dac9" />
      </pattern>
      <rect width="100%" height="100%" fill="url(#paper)" />
      {view.dotted.map((path, i) => (
        <polyline key={i} points={line(path)} stroke={INK} strokeWidth="4" strokeDasharray="0 9" />
      ))}
      <polyline points={line(view.way)} stroke={PALE} strokeWidth="6" />
      <polyline points={line(view.left)} stroke={INK} strokeWidth="6" />
      <circle className="ring" cx={home.x} cy={home.y} r="22" />
      <image href="/map/restaurant.svg" x={shop.x - 17} y={shop.y - 40} width="34" height="42" />
      <image href="/map/home.svg" x={home.x - 17} y={home.y - 40} width="34" height="42" />
      {rider && (
        <image
          href="/map/rider.svg"
          x="-26"
          y="-46"
          width="52"
          height="52"
          transform={`translate(${rider.x} ${rider.y}) scale(${view.facesEast ? 1 : -1} 1)`}
        />
      )}
    </svg>
  );
}

/** Where the picker's map starts. A new object moves the map there. */
export type Spot = { point: Point; zoom: number };

/**
 * A pin that stays in the middle while the map moves under it, as in the delivery apps.
 *
 * Why not a pin to drag: a finger covers the pin that it drags, and this way the arrow keys work too.
 */
export function PinPicker({
  spot,
  onMove,
  onFail,
}: {
  spot: Spot;
  onMove: (point: Point) => void;
  onFail: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<google.maps.Map | null>(null);
  const placed = useRef(spot);
  const tell = useRef({ onMove, onFail });
  tell.current = { onMove, onFail };
  useEffect(() => {
    let gone = false;
    const giveUp = () => {
      if (!gone) tell.current.onFail();
    };
    refused.add(giveUp);
    void (async () => {
      await loadGoogle();
      const { Map: GoogleMap } = (await google.maps.importLibrary("maps")) as google.maps.MapsLibrary;
      if (gone || !box.current) return;
      // No zooming with the wheel: it zooms towards the mouse, so scrolling past the map moved a home by a kilometre.
      const shown = new GoogleMap(box.current, {
        styles: MAP_STYLE,
        backgroundColor: "#f5efe2",
        disableDefaultUI: true,
        zoomControl: true,
        clickableIcons: false,
        gestureHandling: "greedy",
        scrollwheel: false,
        center: placed.current.point,
        zoom: placed.current.zoom,
      });
      map.current = shown;
      shown.addListener("idle", () => {
        const middle = shown.getCenter()?.toJSON();
        // The first rest, and the one after a search, are ours and not the user's choice.
        if (!middle || away(middle, placed.current.point) < 3) return;
        placed.current = { point: middle, zoom: shown.getZoom() ?? 16 };
        tell.current.onMove(middle);
      });
    })().catch((error) => {
      console.warn(error);
      giveUp();
    });
    return () => {
      gone = true;
      refused.delete(giveUp);
    };
  }, []);
  useEffect(() => {
    placed.current = spot;
    map.current?.setCenter(spot.point);
    map.current?.setZoom(spot.zoom);
  }, [spot]);
  return (
    <div className="map pick">
      <div ref={box} />
      <img src="/map/home.svg" alt="" />
    </div>
  );
}

export type Found = { id: string; name: string; address: string; point: Point };

/** Place search and not the Geocoder, which refuses Google's free Demo Key. */
export async function searchPlaces(words: string): Promise<Found[]> {
  await loadGoogle();
  const { Place } = (await google.maps.importLibrary("places")) as google.maps.PlacesLibrary;
  const { places } = await Place.searchByText({
    textQuery: words,
    fields: ["location", "displayName", "formattedAddress"],
    region: "in",
    maxResultCount: 4,
  });
  return places.flatMap(({ id, displayName, formattedAddress, location }) =>
    location ? [{ id, name: displayName ?? words, address: formattedAddress ?? "", point: location.toJSON() }] : [],
  );
}
