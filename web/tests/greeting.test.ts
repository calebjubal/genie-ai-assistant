import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { saysNothing } from "@/genie/consent";
import { greetingAt, ideasAt } from "@/ui/greeting";

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const tile = readFileSync("public/doodle.svg", "utf8");

describe("how a chat begins", () => {
  it("offers four ideas at every hour, each with a drawing that exists and something to search for", () => {
    for (const hour of HOURS) {
      const ideas = ideasAt(hour);
      expect(ideas).toHaveLength(4);
      for (const [doodle, text] of ideas) {
        expect(tile).toContain(`<symbol id="${doodle}"`);
        expect(saysNothing(text), text).toBe(false);
      }
    }
  });
  it("greets by the clock", () => expect([4, 5, 12, 17].map(greetingAt)).toEqual(["Good evening", "Good morning", "Good afternoon", "Good evening"]));
  it("uses only drawings that are in the tile", () => {
    for (const [, id] of tile.matchAll(/href="#(\w+)"/g)) expect(tile).toContain(`<symbol id="${id}"`);
  });
});
