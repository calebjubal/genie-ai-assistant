/** Delivery time: prep time plus straight-line distance at a fixed speed. */
const EARTH_KM = 6371;
/** Why 25 km/h: a fair city average for a scooter. See ARCHITECTURE.md, "Trade-offs". */
const SPEED_KMH = 25;

interface Point { lat: number; lng: number }

export function distanceKm(a: Point, b: Point): number {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.sqrt(h));
}

/** Rounded up, so a promise of 30 minutes is never really 30.4. */
export const travelMinutes = (from: Point, to: Point) => Math.ceil((distanceKm(from, to) / SPEED_KMH) * 60);

/** Dishes cook at the same time, so an order waits only for the slowest one. */
export const orderEta = (prepMinutes: readonly number[], travel: number) => Math.max(0, ...prepMinutes) + travel;
