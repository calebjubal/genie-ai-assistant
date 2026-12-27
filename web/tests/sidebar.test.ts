import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, test, vi } from "vitest";
import type { Order, Profile } from "@/genie/types";
import { orderAgain } from "@/ui/panels";
import { Sidebar, type Shape, type View } from "@/ui/sidebar";

const nothing = () => {};
const profile = { name: "Asha", city: "Bengaluru", address: "12 MG Road" } as Profile;
const draw = (shape: Shape, narrow: boolean, view: View = "chat") =>
  renderToStaticMarkup(
    createElement(Sidebar, {
      shape,
      narrow,
      view,
      inCart: 2,
      arriving: 12,
      profile,
      onView: nothing,
      onProfile: nothing,
      onConnect: nothing,
      onLogOut: nothing,
    }),
  );
const chosen = (html: string) =>
  [...html.matchAll(/aria-current="true"[^>]*>.*?<span>(\w+)/g)].map((match) => match[1]);

describe("the sidebar", () => {
  test.each([
    ["peek", false],
    ["rail", false],
    ["rail", true],
    ["bar", true],
  ] as const)("as %s (narrow: %s) has every place, the profile and the way out, in words", (shape, narrow) => {
    const html = draw(shape, narrow).replace(/<[^>]+>/g, "|");
    for (const words of ["Cart", "Orders", "Profile", "Log out"]) expect(html).toContain(words);
    expect(html).toMatch(/\|(Connect an assistant|Assistants)\|/);
    expect(html.includes("|Chat|")).toBe(narrow);
  });

  it("marks one place, and on a wide screen the panel that is really shown", () => {
    expect(chosen(draw("bar", true, "chat"))).toEqual(["Chat"]);
    expect(chosen(draw("peek", false, "chat"))).toEqual(["Cart"]);
    expect(chosen(draw("peek", false, "orders"))).toEqual(["Orders"]);
  });
});

describe("ordering again", () => {
  afterEach(() => void vi.unstubAllGlobals());
  const order = {
    items: [
      { dish_id: "D1", name: "Dosa", quantity: 2 },
      { dish_id: "D2", name: "Chikki", quantity: 1 },
    ],
  } as Order;

  it("adds every dish, and says which one the API refused and why", async () => {
    const sent: unknown[] = [];
    vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      sent.push([init.method, path, body]);
      return body.dish_id === "D2"
        ? Response.json({ error: { message: "Chikki contains peanut, which you avoid." } }, { status: 409 })
        : Response.json({});
    });
    expect(await orderAgain(order)).toEqual(["Chikki: Chikki contains peanut, which you avoid."]);
    // The cart is never emptied first: if every dish is refused, the old one must still be there.
    expect(sent).toEqual([
      ["POST", "/api/cart/items", { dish_id: "D1", quantity: 2, replace_cart: true }],
      ["POST", "/api/cart/items", { dish_id: "D2", quantity: 1, replace_cart: true }],
    ]);
  });
});
