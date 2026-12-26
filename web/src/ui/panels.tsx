"use client";
/** Everything beside the chat: the cart, live tracking (G3) and the way to other assistants. */
import { useEffect, useState } from "react";
import { momentWords, rupees, STATUS_WORDS } from "@/genie/trace";
import type { Cart, Order, Suggestions } from "@/genie/types";
import { TripMap, useTrip } from "./map";
import { messageOf, request } from "./request";

// The same limit as MAX_QUANTITY in the API, which has the last word.
const MOST_OF_ONE = 50;

/** What goes with the cart, or a first idea (bonus). Asked again only when the cart is a different one. */
function Extras({ cart, busy, onAdd }: { cart: Cart; busy: boolean; onAdd: (dishId: string) => void }) {
  const [found, setFound] = useState<Suggestions | null>(null);
  const contents = JSON.stringify([cart.items.map((item) => [item.dish_id, item.quantity]), cart.avoiding_allergens]);
  useEffect(() => {
    let current = true;
    // Only an extra: if it fails, the cart is simply shown without it.
    request<Suggestions>("/api/suggestions").then((answer) => current && setFound(answer), () => current && setFound(null));
    return () => { current = false; };
  }, [contents]);
  if (!found?.suggestions.length || found.goes_with_cart !== cart.items.length > 0) return null;
  return (
    <div className="extras">
      <h3>{found.goes_with_cart ? "Goes well with this" : "Good for right now"}<small>{momentWords(found.moment)}</small></h3>
      <ul>
        {found.suggestions.slice(0, 2).map((dish) => (
          <li key={dish.dish_id}>
            <div><b>{dish.name}</b><p>{found.goes_with_cart ? dish.because.join(", ") : `${dish.restaurant.name}: ${dish.because.join(", ")}`}</p></div>
            <b className="figure">{rupees(dish.price)}</b>
            <button disabled={busy} aria-label={`Add ${dish.name}`} onClick={() => onAdd(dish.dish_id)}>Add</button>
          </li>
        ))}
      </ul>
      {found.moment.weather && <p className="facts">Weather by <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">Open-Meteo</a></p>}
    </div>
  );
}

export function CartPanel({ cart, onChanged }: { cart: Cart | null; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /** The API checks every change again, just as it does for an assistant (M5). */
  async function change(method: "POST" | "PATCH" | "DELETE", path: string, body?: unknown) {
    setBusy(true);
    setProblem(null);
    await request(path, method, body).catch((error) => setProblem(messageOf(error)));
    setBusy(false);
    onChanged();
  }
  const setQuantity = (dish_id: string, quantity: number) => change("PATCH", "/api/cart/items", { dish_id, quantity });
  return (
    <section className="card" aria-label="Cart" aria-busy={busy}>
      <h2>Cart{cart?.restaurant && <small>{cart.restaurant.name}</small>}</h2>
      {!cart?.items.length && <p className="quiet">Empty. Ask Genie for something, and it lands here.</p>}
      {!!cart?.items.length && (
        <>
          <ul className="items">
            {cart.items.map((item) => (
              <li key={item.dish_id}>
                <span>{item.name}{item.problem && <em className="refused">{item.problem}</em>}</span>
                <b className="figure">{rupees(item.line_total ?? item.unit_price * item.quantity)}</b>
                <span className="stepper">
                  <button disabled={busy} aria-label={item.quantity === 1 ? `Remove ${item.name}` : `One ${item.name} less`} onClick={() => setQuantity(item.dish_id, item.quantity - 1)}>−</button>
                  <output className="figure" aria-label={`Number of ${item.name}`}>{item.quantity}</output>
                  <button disabled={busy || item.quantity >= MOST_OF_ONE} aria-label={`One ${item.name} more`} onClick={() => setQuantity(item.dish_id, item.quantity + 1)}>+</button>
                </span>
              </li>
            ))}
          </ul>
          <p className="total"><span>Total{cart.eta_minutes && <small>about {cart.eta_minutes} min</small>}</span><b className="figure">{rupees(cart.total)}</b></p>
        </>
      )}
      {cart && <Extras cart={cart} busy={busy} onAdd={(dish_id) => change("POST", "/api/cart/items", { dish_id })} />}
      {problem && <p className="problem" role="alert">{problem}</p>}
      {cart?.warnings.map((warning) => <p key={warning} className="note">{warning}</p>)}
      {!!cart?.avoiding_allergens.length && <p className="quiet">Keeping out: {cart.avoiding_allergens.join(", ").replaceAll("_", " ")}</p>}
      {!!cart?.items.length && <button className="link" disabled={busy} onClick={() => change("DELETE", "/api/cart")}>Empty the cart</button>}
    </section>
  );
}

const STEPS: Order["status"][] = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
/** The server sends an update for every minute, so this counts down by itself. */
export const timeLeft = (order: Order) => (order.minutes_remaining > 0 ? `, about ${order.minutes_remaining} min left` : "");
export const statusOf = (order: Order) => STATUS_WORDS[order.status] + timeLeft(order);
export const isActive = (order: Order) => order.status !== "DELIVERED" && order.status !== "CANCELLED";
const clock = (at: string) => new Date(at).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

/** The server pushes every change. The browser reconnects by itself if the connection drops. */
export function useLiveOrder(orderId: string | null): Order | null {
  const [order, setOrder] = useState<Order | null>(null);
  useEffect(() => {
    if (!orderId) return setOrder(null);
    const events = new EventSource(`/api/orders/${encodeURIComponent(orderId)}/events`);
    events.addEventListener("status", (event) => {
      const latest = JSON.parse((event as MessageEvent<string>).data) as Order;
      setOrder(latest);
      if (latest.status === "DELIVERED" || latest.status === "CANCELLED") events.close();
    });
    return () => events.close();
  }, [orderId]);
  return order;
}

export function OrderPanel({ order }: { order: Order }) {
  const live = useTrip(order.order_id);
  const reached = new Map(order.history.map((change) => [change.status, change.at]));
  const steps = order.status === "CANCELLED" ? [...STEPS.filter((step) => reached.has(step)), "CANCELLED" as const] : STEPS;
  const rows = steps.map((step) => ({ words: STATUS_WORDS[step], at: reached.get(step), now: step === order.status }));
  // The API keeps the five statuses of the brief (M2). A rider is a step of its own only here.
  const before = steps.indexOf("OUT_FOR_DELIVERY");
  if (live && before > 0) {
    const assigned = live.now >= Date.parse(live.trip.assigned_at);
    const now = assigned && order.status === "PREPARING";
    if (now) rows[before - 1]!.now = false;
    rows.splice(before, 0, { words: "Rider assigned", at: assigned ? live.trip.assigned_at : undefined, now });
  }
  const timeline = (
    <ol className="timeline">
      {rows.map(({ words, at, now }) => (
        <li key={words} className={now ? "now" : at ? "past" : ""} aria-current={now ? "step" : undefined}>
          <span>{words}</span>{at && <time className="figure">{clock(at)}</time>}
        </li>
      ))}
    </ol>
  );
  return (
    <section className="card" id="order" aria-label="Latest order">
      <h2>{isActive(order) ? "Your order" : "Last order"}<small>{order.restaurant.name}</small></h2>
      {/* While the map is there, the bar above it says this. */}
      {!(live && isActive(order)) && <p>{statusOf(order)}{!isActive(order) && `, ${clock(order.history.at(-1)!.at)}`}</p>}
      {live && isActive(order) && <TripMap trip={live.trip} now={live.now} ahead={live.ahead} stage={STATUS_WORDS[order.status]} />}
      {isActive(order) ? timeline : <details><summary>Every step</summary>{timeline}</details>}
      <p className="quiet">{order.items.map((item) => `${item.quantity} × ${item.name}`).join(", ")}. {rupees(order.total)}</p>
    </section>
  );
}

export function AssistantsPanel({ onConnect }: { onConnect: () => void }) {
  return (
    <section className="card" aria-label="Other assistants">
      <h2>Order from Claude too</h2>
      <p className="quiet">Your cart and rules work in Claude, Cursor and any other MCP assistant.</p>
      <button onClick={onConnect}>Connect an assistant</button>
    </section>
  );
}
