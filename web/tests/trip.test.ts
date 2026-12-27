import { describe, expect, it } from "vitest";
import type { Trip } from "@/genie/types";
import { ahead, arc, minutesLeft, riderAt, viewAt } from "@/ui/trip";

const at = (seconds: number) => new Date(Date.UTC(2026, 11, 22, 12, 0, seconds)).toISOString();
const [start, shop, home] = [
  { lat: 13, lng: 77 },
  { lat: 13.01, lng: 77 },
  { lat: 13.05, lng: 77 },
];
const trip: Trip = {
  rider_starts: start,
  restaurant: shop,
  home,
  assigned_at: at(10),
  picks_up_at: at(24),
  delivers_at: at(44),
  travel_minutes: 5,
  now: at(0),
};
const look = (seconds: number) => {
  const { stage, share } = riderAt(trip, Date.parse(at(seconds)));
  return [stage, share];
};

describe("the simulated rider", () => {
  it("is assigned, fetches the food, and then brings it", () => {
    expect([look(5), look(17), look(24), look(34), look(60)]).toEqual([
      ["none", 0],
      ["fetching", 0.5],
      ["bringing", 0],
      ["bringing", 0.5],
      ["arrived", 1],
    ]);
  });
  it("moves at an even speed, however the bends are spaced", () => {
    const path = [start, { lat: 13.001, lng: 77 }, { lat: 13.002, lng: 77 }, { lat: 13.1, lng: 77 }];
    expect(ahead(path, 0.5)[0]!.lat).toBeCloseTo(13.05, 6);
    expect([ahead(path, 0), ahead(path, 1)[0], ahead(path, 7)[0]]).toEqual([path, path[3], path[3]]);
  });
  it("counts the minutes down during the ride", () => {
    expect([0, 24, 34, 43, 60].map((second) => minutesLeft(trip, Date.parse(at(second))))).toEqual([11, 5, 3, 1, 0]);
  });
  it("copes with a path that does not move", () => expect(ahead([shop, shop], 0.5)).toEqual([shop]));
});

describe("what the map draws", () => {
  const road = [shop, { lat: 13.02, lng: 77.03 }, home];
  const view = (seconds: number, way: typeof road | null = road) => viewAt(trip, way, Date.parse(at(seconds)));

  it("shows only dotted curves until the food is picked up, even when the road is known", () => {
    expect([view(5).dotted.length, view(17).dotted.length, view(24).dotted.length]).toEqual([1, 2, 0]);
    expect([view(5).rider, view(5).way, view(17).way, view(17).left]).toEqual([null, [], [], []]);
  });
  it("then draws the road, and the dark part shrinks from the rider's end to nothing", () => {
    const moments = [24, 30, 36, 42].map((second) => view(second));
    for (const { way, left, rider } of moments) expect([way, left[0], left.at(-1)]).toEqual([road, rider, home]);
    const lengths = moments.map(({ left }) =>
      left.slice(1).reduce((sum, p, i) => sum + Math.hypot(p.lat - left[i]!.lat, p.lng - left[i]!.lng), 0),
    );
    expect(lengths).toEqual([...lengths].sort((a, b) => b - a));
    expect(new Set(lengths).size).toBe(4);
    expect(view(44).left[0]).toEqual(home);
  });
  it("turns the scooter towards the way it rides", () =>
    expect([view(26).facesEast, view(40).facesEast]).toEqual([true, false]));
  it("follows the curve when there is no road", () => expect(view(24, null).way).toEqual(arc(shop, home)));
  it("bends a curve, and still starts and ends in the right places", () => {
    const [west, east] = [
      { lat: 13, lng: 77 },
      { lat: 13, lng: 77.1 },
    ];
    for (const curve of [arc(west, east), arc(east, west)]) expect(curve[20]!.lat).toBeGreaterThan(13.01);
    expect([arc(west, east)[0], arc(west, east).at(-1)]).toEqual([west, east]);
  });
});
