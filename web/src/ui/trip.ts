/** Where the simulated rider is at a given moment (G3). Pure functions, so they are tested without a map. */
import type { Point, Trip } from "@/genie/types";

export type Rider = { stage: "none" | "fetching" | "bringing" | "arrived"; share: number; words: string };

/** Everything follows from the clock, so a reload or a second device shows the same position. */
export function riderAt(trip: Trip, now: number): Rider {
  const [assigned, picksUp, delivers] = [Date.parse(trip.assigned_at), Date.parse(trip.picks_up_at), Date.parse(trip.delivers_at)];
  if (now < assigned) return { stage: "none", share: 0, words: "A rider is assigned when the food is nearly ready." };
  if (now < picksUp) return { stage: "fetching", share: (now - assigned) / (picksUp - assigned), words: "A rider is assigned and on the way to the restaurant." };
  if (now < delivers) return { stage: "bringing", share: (now - picksUp) / (delivers - picksUp), words: "The rider picked up your food and is on the way to you." };
  return { stage: "arrived", share: 1, words: "The rider has arrived." };
}

const metres = (a: Point, b: Point) => Math.hypot(b.lat - a.lat, (b.lng - a.lng) * Math.cos((a.lat * Math.PI) / 180)) * 111_000;

/** The point at a share of a path's length, so the speed is even however the bends are spaced. */
export function along(path: Point[], share: number): Point {
  const lengths = path.slice(1).map((point, i) => metres(path[i]!, point));
  let left = lengths.reduce((a, b) => a + b, 0) * Math.min(1, Math.max(0, share));
  for (const [i, length] of lengths.entries()) {
    if (left <= length && length > 0) {
      const [from, to, part] = [path[i]!, path[i + 1]!, left / length];
      return { lat: from.lat + (to.lat - from.lat) * part, lng: from.lng + (to.lng - from.lng) * part };
    }
    left -= length;
  }
  return path.at(-1)!;
}
