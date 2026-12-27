import { describe, expect, it } from "vitest";
import type { Trip } from "@/genie/types";
import { aim, CLOSEST, during, fit, GLIDE_MS, inView, onScreen, STEP } from "@/ui/camera";
import { away, distanceWords, lengthOf, viewAt } from "@/ui/trip";

const at = (seconds: number) => new Date(Date.UTC(2026, 11, 26, 12, 0, seconds)).toISOString();
const [shop, home] = [
  { lat: 12.9, lng: 77.55 },
  { lat: 12.97, lng: 77.6 },
];
const trip: Trip = {
  rider_starts: { lat: 12.89, lng: 77.54 },
  restaurant: shop,
  home,
  assigned_at: at(10),
  picks_up_at: at(20),
  delivers_at: at(120),
  travel_minutes: 10,
  now: at(0),
};
const road = [shop, { lat: 12.92, lng: 77.62 }, home];
const box = { width: 265, height: 300 };
const moment = (seconds: number) => Date.parse(at(seconds));
const riderIn = (seconds: number) => viewAt(trip, road, moment(seconds)).rider!;
const cameraOf = (seconds: number) => fit(inView(trip, road, moment(seconds)), box);

describe("the map that follows the rider", () => {
  it("zooms in once every 200 metres of road and rests in between", () => {
    const zooms = Array.from({ length: 2000 }, (_, i) => cameraOf(20 + i / 20).zoom);
    expect(zooms).toEqual([...zooms].sort((a, b) => a - b));
    const steps = Math.ceil(lengthOf(road) / STEP);
    expect(STEP).toBe(200);
    // Fewer, because the closest look is reached a little before the last step.
    expect(new Set(zooms).size).toBeLessThanOrEqual(steps);
    expect(new Set(zooms).size).toBeGreaterThan(steps - 4);
    expect(zooms.at(-1)).toBe(CLOSEST);
  });
  it("keeps the rider and the home in view at every moment, with room for the drawings", () => {
    for (let second = 10; second < 120; second += 0.5) {
      for (const point of [riderIn(second), home]) {
        const { x, y } = onScreen(point, cameraOf(second), box);
        expect([x >= 37.9, x <= box.width - 37.9, y >= 57.9, y <= box.height - 25.9], `second ${second}`).toEqual([
          true,
          true,
          true,
          true,
        ]);
      }
    }
  });
  it("shows the restaurant and the home, and rests, until the food is picked up", () => {
    expect(inView(trip, road, moment(0))).toEqual(expect.arrayContaining([shop, home]));
    expect([5, 12, 19].map(cameraOf)).toEqual([cameraOf(0), cameraOf(0), cameraOf(0)]);
    expect(inView(trip, road, moment(60))).not.toContainEqual(shop);
  });
  it("zooms for less than a second, and then rests until the next step", () => {
    const [far, close] = [cameraOf(60), cameraOf(110)];
    const glide = aim(aim(null, far, 0), close, 1000);
    expect(during(aim(null, far, 0), 0)).toEqual(far);
    expect([during(glide, 1000), during(glide, 1000 + GLIDE_MS), during(glide, 9000)]).toEqual([far, close, close]);
    expect(during(glide, 1450).zoom).toBeCloseTo((far.zoom + close.zoom) / 2, 6);
    expect(aim(glide, { ...close }, 1450)).toBe(glide);
    expect(aim(glide, far, 1450).from).toEqual(during(glide, 1450));
  });
  it("copes with a home next to the restaurant", () => expect(fit([home, home], box).zoom).toBe(CLOSEST));
});

it("says how far away the rider is", () => {
  expect([20, 480, 940, 960, 2345].map(distanceWords)).toEqual(["50 m", "500 m", "950 m", "1.0 km", "2.3 km"]);
  expect(away(shop, home)).toBeGreaterThan(9000);
});
