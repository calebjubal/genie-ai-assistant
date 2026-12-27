/** Where the simulated rider is at a given moment (G3). Pure functions, so they are tested without a map. */
import type { Point, Trip } from "@/genie/types";

export type Rider = { stage: "none" | "fetching" | "bringing" | "arrived"; share: number; words: string };

/** Everything follows from the clock, so a reload or a second device shows the same position. */
export function riderAt(trip: Trip, now: number): Rider {
  const [assigned, picksUp, delivers] = [
    Date.parse(trip.assigned_at),
    Date.parse(trip.picks_up_at),
    Date.parse(trip.delivers_at),
  ];
  if (now < assigned) return { stage: "none", share: 0, words: "A rider is assigned when the food is nearly ready." };
  if (now < picksUp)
    return {
      stage: "fetching",
      share: (now - assigned) / (picksUp - assigned),
      words: "A rider is assigned and on the way to the restaurant.",
    };
  if (now < delivers)
    return {
      stage: "bringing",
      share: (now - picksUp) / (delivers - picksUp),
      words: "The rider picked up your food and is on the way to you.",
    };
  return { stage: "arrived", share: 1, words: "The rider has arrived." };
}

/** Counts down between status changes. The ride home tells how long one simulated minute lasts. */
export function minutesLeft(trip: Trip, now: number): number {
  const [picksUp, delivers] = [Date.parse(trip.picks_up_at), Date.parse(trip.delivers_at)];
  return Math.max(0, Math.ceil(((delivers - now) / (delivers - picksUp)) * trip.travel_minutes));
}

/** From here on the rider is "almost there". */
export const NEAR = 500;
/** In a straight line and in metres, so it is true with and without a road. */
export const away = (a: Point, b: Point) =>
  Math.hypot(b.lat - a.lat, (b.lng - a.lng) * Math.cos((a.lat * Math.PI) / 180)) * 111_000;

export const distanceWords = (metres: number) =>
  metres < 950 ? `${Math.max(50, Math.round(metres / 50) * 50)} m` : `${(metres / 1000).toFixed(1)} km`;

/**
 * What is left of a path after a share of its length, starting at the exact point reached.
 * By length and not by number of points, so the speed is even however the bends are spaced.
 */
export function ahead(path: Point[], share: number): Point[] {
  const lengths = path.slice(1).map((point, i) => away(path[i]!, point));
  let left = lengths.reduce((a, b) => a + b, 0) * Math.min(1, Math.max(0, share));
  for (const [i, length] of lengths.entries()) {
    if (left <= length && length > 0) {
      const [from, to, part] = [path[i]!, path[i + 1]!, left / length];
      return [
        { lat: from.lat + (to.lat - from.lat) * part, lng: from.lng + (to.lng - from.lng) * part },
        ...path.slice(i + 1),
      ];
    }
    left -= length;
  }
  return path.slice(-1);
}

export const lengthOf = (path: Point[]) => path.slice(1).reduce((sum, point, i) => sum + away(path[i]!, point), 0);

/** A curve between two places. It says "from here to there" without claiming to be a road. */
export function arc(from: Point, to: Point, bend = 0.3): Point[] {
  const squeeze = Math.cos((from.lat * Math.PI) / 180);
  const [north, east] = [to.lat - from.lat, (to.lng - from.lng) * squeeze];
  // Always bends towards the north, so it looks like a throw and not like a sagging rope.
  const side = east < 0 ? -1 : 1;
  const top = {
    lat: (from.lat + to.lat) / 2 + side * east * 2 * bend,
    lng: (from.lng + to.lng) / 2 - (side * north * 2 * bend) / squeeze,
  };
  return Array.from({ length: 41 }, (_, i) => {
    const [a, b, c] = [(1 - i / 40) ** 2, 2 * (1 - i / 40) * (i / 40), (i / 40) ** 2];
    return { lat: a * from.lat + b * top.lat + c * to.lat, lng: a * from.lng + b * top.lng + c * to.lng };
  });
}

/** What the map shows at one moment. Both maps draw exactly this. */
export type View = {
  rider: Point | null;
  facesEast: boolean;
  /** Before pickup: curves that show who goes where. */
  dotted: Point[][];
  /** After pickup: the whole way home, pale, and the part still ahead, dark. */
  way: Point[];
  left: Point[];
};

export function viewAt(trip: Trip, road: Point[] | null, now: number): View {
  const { stage, share } = riderAt(trip, now);
  const promise = arc(trip.restaurant, trip.home);
  if (stage === "none") return { rider: null, facesEast: true, dotted: [promise], way: [], left: [] };
  const path = stage === "fetching" ? arc(trip.rider_starts, trip.restaurant) : (road ?? promise);
  const left = ahead(path, share);
  // Looks a little further along, so one small bend does not turn the scooter around.
  const from = Math.min(share, 0.85);
  const facesEast = ahead(path, from + 0.15)[0]!.lng >= ahead(path, from)[0]!.lng;
  return stage === "fetching"
    ? { rider: left[0]!, facesEast, dotted: [promise, left], way: [], left: [] }
    : { rider: left[0]!, facesEast, dotted: [], way: path, left };
}
