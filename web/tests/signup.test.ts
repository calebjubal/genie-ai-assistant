/** Visitors: what code guarantees when somebody signs up in the middle of a chat (M1, M4, M5). */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, test } from "vitest";
import { isPlainYes } from "@/genie/consent";
import { instructionsFor } from "@/genie/prompt";
import { openSignUp, SIGN_UP, SIGNED_UP, startSignUp, written } from "@/genie/signup";
import { describe as line } from "@/genie/trace";
import type { Cart, GenieMessage, Profile } from "@/genie/types";
import { SignUp } from "@/ui/account";
import { Sidebar } from "@/ui/sidebar";

const said = "Order it. I'm Asha Rao, asha@example.com, I eat only veg. 4B Lotus Heights, 12 Mount Road";
const genie = (...calls: [string, object][]): GenieMessage => ({
  id: "g",
  role: "assistant",
  parts: calls.map(([toolName, output], i) => ({
    type: "dynamic-tool" as const,
    toolName,
    toolCallId: `c${i}`,
    state: "output-available" as const,
    input: {},
    output,
  })),
});
const user: GenieMessage = { id: "u", role: "user", parts: [{ type: "text", text: "yes" }] };
const refused = { error: { code: "ACCOUNT_NEEDED", message: "An order needs an account." } };

describe("what goes into the form", () => {
  it("is what the visitor wrote", () => {
    const all = {
      name: "Asha Rao",
      email: "asha@example.com",
      diet: "veg" as const,
      flat: "4B, Lotus Heights",
      area: "12 Mount Road",
    };
    expect(written(all, said)).toEqual(all);
  });
  it("is never what a model made up", () => {
    expect(
      written(
        { name: "Priya", email: "asha@gmail.com", diet: "nonveg", flat: "4", area: "MG Road", landmark: " " },
        said,
      ),
    ).toEqual({});
    expect(written({ name: "Asha" }, "x".repeat(10))).toEqual({});
  });
  it("tells the model what is missing, and always the password", () => {
    expect(startSignUp({ name: "Asha Rao" }, said).still_missing).toEqual([
      "email",
      "diet",
      "door number",
      "street",
      "password",
    ]);
  });
});

describe("the form under Genie's answer", () => {
  it("opens on the API's refusal alone, so a forgetful model blocks nobody", () =>
    expect(openSignUp([user, genie(["preview_order", refused])])).toEqual({}));
  it("knows what was written earlier in the chat", () => {
    const chat = [
      genie([SIGN_UP, { known: { name: "Asha", area: "Old Road" } }]),
      user,
      genie([SIGN_UP, { known: { area: "New Road" } }]),
    ];
    expect(openSignUp(chat)).toEqual({ name: "Asha", area: "New Road" });
  });
  it("closes when the talk goes on", () => {
    expect(openSignUp([genie(["preview_order", refused]), user])).toBeNull();
    expect(openSignUp([genie(["preview_order", refused]), user, genie(["view_cart", {}])])).toBeNull();
  });

  it("is filled in, except for the password, and assumes no diet", () => {
    const html = renderToStaticMarkup(
      createElement(SignUp, {
        start: {
          name: "Asha",
          email: "asha@example.com",
          city: "Pune",
          flat: "4B",
          area: "FC Road",
          allergens: ["peanut"],
        },
        onDone: () => {},
        onLogIn: () => {},
      }),
    );
    for (const value of ["Asha", "asha@example.com", "4B", "FC Road"]) expect(html).toContain(`value="${value}"`);
    expect(html).toMatch(/<option value="Pune" selected="">/);
    expect(html).toMatch(/<input[^>]*checked=""[^>]*value="peanut"/);
    expect(html.match(/<input[^>]*name="password"[^>]*>/)![0]).not.toContain("value=");
    for (const [radio] of html.matchAll(/<input[^>]*type="radio"[^>]*>/g)) {
      expect(radio).toContain("required");
      expect(radio).not.toContain("checked");
    }
  });
});

test("the message after signing up is no yes to an order", () => expect(isPlainYes(SIGNED_UP)).toBe(false));

test("the trace says that the order waits, not that something was refused", () => {
  expect(line({ id: "1", tool: "preview_order", input: {}, output: refused })).toMatchObject({ verdict: "needs you" });
  expect(line({ id: "1", tool: SIGN_UP, input: {}, output: { known: { name: "Asha", email: "a@b.c" } } }).text).toBe(
    "Opened the sign-up form with your name, email",
  );
});

test("Genie knows that a visitor's diet is unknown, and only then", () => {
  const cart = { restaurant: null, items: [], total: 0, avoiding_allergens: [] } as unknown as Cart;
  const told = (profile: Partial<Profile>) =>
    instructionsFor({
      profile: { allergens: [], city: "Pune", budget: null, ...profile } as Profile,
      cart,
      orders: [],
      mayPlace: false,
      alreadyAsked: false,
      mustAsk: false,
    });
  expect(told({ is_guest: true, diet: "nonveg" })).toContain('"diet":"not known yet"');
  expect(told({ is_guest: true, diet: "jain" })).toContain('"diet":"jain"');
  const account = told({ is_guest: false, diet: "nonveg" });
  expect(account).toContain('"diet":"nonveg"');
  expect(account).not.toContain("visitor");
});

test.each(["peek", "rail", "bar"] as const)(
  "a visitor's sidebar (%s) is anonymous, with nothing to log out of",
  (shape) => {
    const nothing = () => {};
    const html = renderToStaticMarkup(
      createElement(Sidebar, {
        shape,
        narrow: shape === "bar",
        view: "chat",
        inCart: 1,
        arriving: null,
        profile: { is_guest: true, name: "Guest", city: "Pune" } as Profile,
        onView: nothing,
        onProfile: nothing,
        onConnect: nothing,
        onLogOut: nothing,
      }),
    );
    for (const word of ["Profile", "Log out", "ssistant"]) expect(html).not.toContain(word);
    for (const word of ["Cart", "Orders", "Anonymous"]) expect(html).toContain(word);
  },
);
