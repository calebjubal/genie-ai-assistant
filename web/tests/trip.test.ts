import { describe, expect, it } from "vitest";
import type { Trip } from "@/genie/types";
import { along, riderAt } from "@/ui/trip";

const at = (seconds: number) => new Date(Date.UTC(2026, 11, 22, 12, 0, seconds)).toISOString();
const [start, shop, home] = [{ lat: 13, lng: 77 }, { lat: 13.01, lng: 77 }, { lat: 13.05, lng: 77 }];
const trip: Trip = { rider_starts: start, restaurant: shop, home, assigned_at: at(10), picks_up_at: at(24), delivers_at: at(44), travel_minutes: 5, now: at(0) };
const look = (seconds: number) => { const { stage, share } = riderAt(trip, Date.parse(at(seconds))); return [stage, share]; };

describe("the simulated rider", () => {
  it("is assigned, fetches the food, and then brings it", () => {
    expect([look(5), look(17), look(24), look(34), look(60)]).toEqual([["none", 0], ["fetching", 0.5], ["bringing", 0], ["bringing", 0.5], ["arrived", 1]]);
  });
  it("moves at an even speed, however the bends are spaced", () => {
    const path = [start, { lat: 13.001, lng: 77 }, { lat: 13.002, lng: 77 }, { lat: 13.1, lng: 77 }];
    expect(along(path, 0.5).lat).toBeCloseTo(13.05, 6);
    expect([along(path, 0), along(path, 1), along(path, 7)]).toEqual([start, path[3], path[3]]);
  });
  it("copes with a path that does not move", () => expect(along([shop, shop], 0.5)).toEqual(shop));
});
