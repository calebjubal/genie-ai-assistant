/**
 * Where the map looks (G3). Pure functions, so they are tested without a map, and shared by
 * Google's map and by our sketch.
 *
 * On the way home only the rider, the road still ahead and the home have to be in view. That part
 * gets shorter, so fitting it again brings the map closer. It does so in steps and rests in between:
 * a map that never stops moving is tiring to look at, and never finishes loading its streets.
 */
import type { Point, Trip } from "@/genie/types";
import { ahead, arc, lengthOf, riderAt } from "./trip";

export type Camera = { center: Point; zoom: number };
export type Box = { width: number; height: number };

/** Streets and buildings are readable here. Any closer shows nothing but one roof. */
export const CLOSEST = 17;
/** Room for our drawings, in pixels. They stand above their point, and the rider is the widest. */
const ROOM = { top: 58, right: 38, bottom: 26, left: 38 };

/** The world as a square of 256 pixels at zoom 0, the same way web maps lay it out. */
export function world({ lat, lng }: Point) {
  const sine = Math.sin((lat * Math.PI) / 180);
  return { x: 256 * (0.5 + lng / 360), y: 256 * (0.5 - Math.log((1 + sine) / (1 - sine)) / (4 * Math.PI)) };
}
const fromWorld = (x: number, y: number): Point => ({
  lng: (x / 256 - 0.5) * 360,
  lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 256))) * 180) / Math.PI,
});

/**
 * The rider covers this many metres of road between two zooms. No delivery app publishes its number.
 * At 25 km/h in a city this is one zoom about every 29 seconds. With 100 it is every 14, and far from
 * home such a zoom is too small to notice.
 */
export const STEP = 200;

/**
 * What has to be in view. Before pickup the question is "where is my food", so all places stay in
 * view and the map rests. Afterwards only what is ahead counts, measured in whole steps from home,
 * so that the last zoom always shows the last 200 metres.
 */
export function inView(trip: Trip, road: Point[] | null, now: number, step = STEP): Point[] {
  const { stage, share } = riderAt(trip, now);
  const promise = arc(trip.restaurant, trip.home);
  if (stage === "none" || stage === "fetching") return [...promise, ...arc(trip.rider_starts, trip.restaurant)];
  const path = road ?? promise;
  const length = lengthOf(path);
  const left = Math.max(1, Math.ceil((length * (1 - share)) / step)) * step;
  return [...ahead(path, length ? 1 - left / length : 1), trip.home];
}

/** The closest look that still holds every point, with room for the drawings. */
export function fit(points: Point[], box: Box): Camera {
  const [xs, ys] = [points.map((p) => world(p).x), points.map((p) => world(p).y)];
  const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const [wide, high] = [
    Math.max(40, box.width - ROOM.left - ROOM.right),
    Math.max(40, box.height - ROOM.top - ROOM.bottom),
  ];
  const zoom = Math.min(CLOSEST, Math.log2(Math.min(wide / (right - left || 1e-9), high / (bottom - top || 1e-9))));
  const scale = 2 ** zoom;
  return {
    zoom,
    center: fromWorld(
      (left + right + (ROOM.right - ROOM.left) / scale) / 2,
      (top + bottom + (ROOM.bottom - ROOM.top) / scale) / 2,
    ),
  };
}

/** One zoom takes this long. Then the map rests, also in a demo where 200 metres pass in two seconds. */
export const GLIDE_MS = 900;
export type Glide = { from: Camera; to: Camera; since: number };

/** Keeps the running glide while the goal is the same, and starts a new one from wherever the map is now. */
export function aim(glide: Glide | null, to: Camera, time: number): Glide {
  if (!glide) return { from: to, to, since: time };
  const same =
    glide.to.zoom === to.zoom && glide.to.center.lat === to.center.lat && glide.to.center.lng === to.center.lng;
  return same ? glide : { from: during(glide, time), to, since: time };
}

/** Where the map looks in the middle of a glide. It starts and stops gently. */
export function during({ from, to, since }: Glide, time: number): Camera {
  const passed = Math.min(1, Math.max(0, (time - since) / GLIDE_MS));
  if (passed === 1) return to;
  const part = passed * passed * (3 - 2 * passed);
  const mix = (a: number, b: number) => a + (b - a) * part;
  return {
    zoom: mix(from.zoom, to.zoom),
    center: { lat: mix(from.center.lat, to.center.lat), lng: mix(from.center.lng, to.center.lng) },
  };
}

/** Where a place is on the screen. Only the sketch needs it: Google does this for its own map. */
export function onScreen(point: Point, camera: Camera, box: Box) {
  const [here, middle, scale] = [world(point), world(camera.center), 2 ** camera.zoom];
  return { x: box.width / 2 + (here.x - middle.x) * scale, y: box.height / 2 + (here.y - middle.y) * scale };
}
