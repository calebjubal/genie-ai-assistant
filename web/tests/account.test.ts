import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, test } from "vitest";
import type { Profile } from "@/genie/types";
import { addressIn, CENTRES, cityAt, readAddress, typedFrom } from "@/ui/address";
import { dietWords, ProfileFields, SignUp } from "@/ui/account";

const saved = {
  name: "Asha",
  diet: "nonveg",
  allergens: ["peanut", "sesame"],
  city: "Chennai",
  address: "12 Mount Road",
  address_parts: null,
  budget: 500,
} as Profile;

const draw = (profile?: Profile) =>
  renderToStaticMarkup(
    profile
      ? createElement(ProfileFields, { profile })
      : createElement(SignUp, { onDone: () => {}, onLogIn: () => {} }),
  );

describe("the profile (M1)", () => {
  it.each([
    ["changed", saved],
    ["signed up with", undefined],
  ])("can be %s with address, diet, allergies and a default budget", (_, profile) => {
    const html = draw(profile);
    for (const words of ["address", "diet", "veg<", "non-veg", "jain", "allergies", "default budget"])
      expect(html.toLowerCase()).toContain(words);
  });

  it("shows what is saved, also an allergy that is not in the list", () => {
    const html = renderToStaticMarkup(createElement(ProfileFields, { profile: saved }));
    expect(html).toMatch(/<input[^>]*checked=""[^>]*value="nonveg"/);
    expect(html).toMatch(/<input[^>]*checked=""[^>]*value="peanut"/);
    for (const value of ["sesame", "12 Mount Road", "500"]) expect(html).toContain(`value="${value}"`);
  });

  it("never names a diet by its code", () =>
    expect(["veg", "nonveg", "jain", "eggetarian"].map(dietWords)).toEqual(["Veg", "Non-veg", "Jain", "Eggetarian"]));
});

describe("signing up in three pages", () => {
  const pages = draw()
    .split(/(?=<div class="step")/)
    .slice(1);
  const names = (html: string) => [...new Set([...html.matchAll(/ name="(\w+)"/g)].map(([, name]) => name))];

  it("asks for the account, then the food, then the address", () =>
    expect(pages.map(names)).toEqual([
      ["name", "email", "password"],
      ["diet", "allergens", "other", "budget"],
      ["city", "flat", "area", "landmark"],
    ]));
  it("shows only the first page, and keeps the others in the form", () =>
    expect(pages.map((page) => /^<div[^>]* hidden/.test(page))).toEqual([false, true, true]));

  // The API refuses these. Without the same rule here, that would only show after the last page.
  test.each([
    ["name", "   ", false],
    ["name", "Asha", true],
    ["email", "asha@example", false],
    ["email", "asha@example.com", true],
  ])("%s “%s” passes the first page: %s", (name, value, passes) => {
    const pattern = pages[0]!
      .match(new RegExp(`<input[^>]*>`, "g"))!
      .find((input) => input.includes(`name="${name}"`))!
      .match(/pattern="([^"]+)"/)![1]!;
    expect(new RegExp(`^(?:${pattern})$`, "v").test(value)).toBe(passes);
  });
});

const parts = { flat: "4B, Lotus Heights", area: "12 Mount Road", landmark: "Opposite the SBI bank" };
const home = { ...saved, address: "4B, Lotus Heights, 12 Mount Road", address_parts: parts };
const typed = (flat: string, area: string) => ({ flat, area, landmark: "" });

describe("the address, asked as delivery apps do", () => {
  it("asks for the spot, the door, the street and a landmark, also while signing up", () => {
    for (const html of [draw(), draw(home)])
      for (const words of ["Use my current location", "Flat or house number", "Street and area", "Landmark (optional)"])
        expect(html).toContain(words);
  });

  it("asks everyone for a door, except someone who leaves an older address as it is", () => {
    const door = /<input[^>]*name="flat"[^>]*>/;
    expect(draw().match(door)![0]).toContain("required");
    expect(draw(home).match(door)![0]).toContain("required");
    expect(draw(saved).match(door)![0]).not.toContain("required");
  });

  test.each([
    ["another city drops the saved address", "Pune", parts, typed("", "")],
    ["another city keeps what was typed for it", "Pune", typed("5", "FC Road"), typed("5", "FC Road")],
    ["the same city brings it back", "Chennai", typed("", ""), parts],
    ["the same city keeps a new address", "Chennai", typed("3", "Beach Road"), typed("3", "Beach Road")],
  ])("%s", (_, city, now, result) => expect(addressIn(city, now, home)).toEqual(result));

  it("leaves the address alone while signing up", () =>
    expect(addressIn("Pune", typed("5", "FC Road"))).toEqual(typed("5", "FC Road")));
  it("shows an older address of one line under the street", () =>
    expect(typedFrom(saved)).toEqual(typed("", "12 Mount Road")));

  const form = (fields: Record<string, string>) => {
    const data = new FormData();
    for (const [name, value] of Object.entries(fields)) data.set(name, value);
    return readAddress(data);
  };
  it("sends the parts and the pin", () =>
    expect(form({ city: "Pune", flat: " 5 ", area: "FC Road", landmark: "", lat: "18.52", lng: "73.84" })).toEqual({
      city: "Pune",
      address_parts: { flat: "5", area: "FC Road" },
      home: { lat: 18.52, lng: 73.84 },
    }));
  it("does not touch an older address that was left as it is", () =>
    expect(form({ city: "Chennai", flat: "", area: "12 Mount Road", landmark: "" })).toEqual({ city: "Chennai" }));

  it("knows the city of a pin, and when nobody delivers there", () => {
    expect(cityAt({ lat: 18.53, lng: 73.85 })).toBe("Pune");
    expect(cityAt({ lat: 12.93, lng: 77.62 })).toBe("Bengaluru");
    expect(cityAt({ lat: 15.3, lng: 74.1 })).toBeNull();
  });
  it("has the same city centres as the API", () => {
    const api = readFileSync("../commerce-api/app/domain/profile.py", "utf8");
    const listed = [...api.matchAll(/"(\w+)": \((\d+\.\d+), (\d+\.\d+)\)/g)].map(([, city, lat, lng]) => [
      city,
      { lat: Number(lat), lng: Number(lng) },
    ]);
    expect(Object.fromEntries(listed)).toEqual(CENTRES);
  });
});
