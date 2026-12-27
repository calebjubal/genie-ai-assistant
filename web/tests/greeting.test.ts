import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { saysNothing } from "@/genie/consent";
import { greetingAt, ideasAt, SOLD_IN } from "@/ui/greeting";

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];
/** The dataset is not in the repository, so GitHub skips the one test that needs it. */
const DATA = "../data/restaurants.json";
const tile = readFileSync("public/doodle.svg", "utf8");

describe("how a chat begins", () => {
  it("offers four ideas at every hour in every city, each with a drawing that exists and something to search for", () => {
    for (const [hour, city] of HOURS.flatMap((hour) => CITIES.map((city) => [hour, city] as const))) {
      const ideas = ideasAt(hour, city);
      expect(ideas, `${city} at ${hour}`).toHaveLength(4);
      for (const [doodle, text] of ideas) {
        expect(tile).toContain(`<symbol id="${doodle}"`);
        expect(saysNothing(text), text).toBe(false);
      }
    }
  });
  it("offers no biryani where nobody sells it", () => {
    expect(ideasAt(20, "Bengaluru").map(([, text]) => text)).not.toContain("Biryani for two");
    expect(ideasAt(20, "Hyderabad").map(([, text]) => text)).toContain("Biryani for two");
  });
  it.skipIf(!existsSync(DATA))("knows which cuisines each city really has", () => {
    const places: { city: string; cuisine: string; is_open: boolean }[] = JSON.parse(readFileSync(DATA, "utf8"));
    for (const [cuisine, cities] of Object.entries(SOLD_IN)) {
      expect(
        CITIES.filter((city) =>
          places.some((place) => place.is_open && place.city === city && place.cuisine === cuisine),
        ),
        cuisine,
      ).toEqual(cities);
    }
  });
  it("greets by the clock", () =>
    expect([4, 5, 12, 17].map(greetingAt)).toEqual(["Good evening", "Good morning", "Good afternoon", "Good evening"]));
  it("uses only drawings that are in the tile", () => {
    for (const [, id] of tile.matchAll(/href="#(\w+)"/g)) expect(tile).toContain(`<symbol id="${id}"`);
  });
});
