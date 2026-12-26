import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, test } from "vitest";
import type { Profile } from "@/genie/types";
import { addressIn, dietWords, ProfileFields } from "@/ui/account";

const saved = { name: "Asha", diet: "nonveg", allergens: ["peanut", "sesame"], city: "Chennai", address: "12 Mount Road", budget: 500 } as Profile;

describe("the profile (M1)", () => {
  it.each([["changed", saved], ["signed up with", undefined]])("can be %s with address, diet, allergies and a default budget", (_, profile) => {
    const html = renderToStaticMarkup(createElement(ProfileFields, { profile }));
    for (const words of ["Address", "Diet", "Veg", "Non-veg", "Jain", "Allergies", "Default budget"]) expect(html).toContain(words);
  });

  it("shows what is saved, also an allergy that is not in the list", () => {
    const html = renderToStaticMarkup(createElement(ProfileFields, { profile: saved }));
    expect(html).toMatch(/<input[^>]*checked=""[^>]*value="nonveg"/);
    expect(html).toMatch(/<input[^>]*checked=""[^>]*value="peanut"/);
    for (const value of ["sesame", "12 Mount Road", "500"]) expect(html).toContain(`value="${value}"`);
  });

  it("never names a diet by its code", () => expect(["veg", "nonveg", "jain", "eggetarian"].map(dietWords)).toEqual(["Veg", "Non-veg", "Jain", "Eggetarian"]));

  test.each([
    ["another city drops the saved address", "Pune", "12 Mount Road", ""],
    ["another city keeps what was typed for it", "Pune", "5 FC Road", "5 FC Road"],
    ["the same city brings it back", "Chennai", "", "12 Mount Road"],
    ["the same city keeps a new address", "Chennai", "3 Beach Road", "3 Beach Road"],
  ])("%s", (_, city, typed, result) => expect(addressIn(city, typed, saved)).toBe(result));

  it("leaves the address alone while signing up", () => expect(addressIn("Pune", "5 FC Road")).toBe("5 FC Road"));
});
