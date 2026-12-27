"use client";
/** Everything beside the chat: the cart, live tracking (G3) and past orders. */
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
    request<Suggestions>("/api/suggestions").then(
      (answer) => current && setFound(answer),
      () => current && setFound(null),
    );
    return () => {
      current = false;
    };
  }, [contents]);
  if (!found?.suggestions.length || found.goes_with_cart !== cart.items.length > 0) return null;
  return (
    <div className="extras">
      <h3>
        {found.goes_with_cart ? "Goes well with this" : "Good for right now"}
        <small>{momentWords(found.moment)}</small>
      </h3>
      <ul>
        {found.suggestions.slice(0, 2).map((dish) => (
          <li key={dish.dish_id}>
            <div>
              <b>{dish.name}</b>
              <p>
                {found.goes_with_cart ? dish.because.join(", ") : `${dish.restaurant.name}: ${dish.because.join(", ")}`}
              </p>
            </div>
            <b className="figure">{rupees(dish.price)}</b>
            <button disabled={busy} aria-label={`Add ${dish.name}`} onClick={() => onAdd(dish.dish_id)}>
              Add
            </button>
          </li>
        ))}
      </ul>
      {found.moment.weather && (
        <p className="facts">
          Weather by{" "}
          <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">
            Open-Meteo
          </a>
        </p>
      )}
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
                <span>
                  {item.name}
                  {item.problem && <em className="refused">{item.problem}</em>}
                </span>
                <b className="figure">{rupees(item.line_total ?? item.unit_price * item.quantity)}</b>
                <span className="stepper">
                  <button
                    disabled={busy}
                    aria-label={item.quantity === 1 ? `Remove ${item.name}` : `One ${item.name} less`}
                    onClick={() => setQuantity(item.dish_id, item.quantity - 1)}
                  >
                    −
                  </button>
                  <output className="figure" aria-label={`Number of ${item.name}`}>
                    {item.quantity}
                  </output>
                  <button
                    disabled={busy || item.quantity >= MOST_OF_ONE}
                    aria-label={`One ${item.name} more`}
                    onClick={() => setQuantity(item.dish_id, item.quantity + 1)}
                  >
                    +
                  </button>
                </span>
              </li>
            ))}
          </ul>
          <p className="total">
            <span>Total{cart.eta_minutes && <small>about {cart.eta_minutes} min</small>}</span>
            <b className="figure">{rupees(cart.total)}</b>
          </p>
        </>
      )}
      {cart && <Extras cart={cart} busy={busy} onAdd={(dish_id) => change("POST", "/api/cart/items", { dish_id })} />}
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
      {cart?.warnings.map((warning) => (
        <p key={warning} className="note">
          {warning}
        </p>
      ))}
      {!!cart?.avoiding_allergens.length && (
        <p className="quiet">Keeping out: {cart.avoiding_allergens.join(", ").replaceAll("_", " ")}</p>
      )}
      {!!cart?.items.length && (
        <button className="link" disabled={busy} onClick={() => change("DELETE", "/api/cart")}>
          Empty the cart
        </button>
      )}
    </section>
  );
}

const STEPS: Order["status"][] = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
/** The server sends an update for every minute, so this counts down by itself. */
export const timeLeft = (order: Order) =>
  order.minutes_remaining > 0 ? `, about ${order.minutes_remaining} min left` : "";
export const statusOf = (order: Order) => STATUS_WORDS[order.status] + timeLeft(order);
export const isActive = (order: Order) => order.status !== "DELIVERED" && order.status !== "CANCELLED";
const clock = (at: string) =>
  new Date(at).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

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
  const steps =
    order.status === "CANCELLED" ? [...STEPS.filter((step) => reached.has(step)), "CANCELLED" as const] : STEPS;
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
          <span>{words}</span>
          {at && <time className="figure">{clock(at)}</time>}
        </li>
      ))}
    </ol>
  );
  return (
    <section className="card" aria-label="Latest order">
      <h2>
        {isActive(order) ? "Your order" : "Last order"}
        <small>{order.restaurant.name}</small>
      </h2>
      {/* While the map is there, the bar above it says this. */}
      {!(live && isActive(order)) && (
        <p>
          {statusOf(order)}
          {!isActive(order) && `, ${clock(order.history.at(-1)!.at)}`}
        </p>
      )}
      {live && isActive(order) && (
        <TripMap trip={live.trip} now={live.now} ahead={live.ahead} stage={STATUS_WORDS[order.status]} />
      )}
      {isActive(order) ? (
        timeline
      ) : (
        <details>
          <summary>Every step</summary>
          {timeline}
        </details>
      )}
      <p className="quiet">
        {order.items.map((item) => `${item.quantity} × ${item.name}`).join(", ")}. {rupees(order.total)}
      </p>
    </section>
  );
}

const day = (at: string) => new Date(at).toLocaleDateString("en-IN", { day: "numeric", month: "short" });

/** Puts an old order in the cart. The API checks every dish again (M5), and this returns what it refused. */
export async function orderAgain(order: Order): Promise<string[]> {
  const refused: string[] = [];
  // One after another, because each one changes the same cart. A cart from elsewhere is only emptied
  // once a dish of this order has passed every check.
  for (const { dish_id, name, quantity } of order.items) {
    await request("/api/cart/items", "POST", { dish_id, quantity, replace_cart: true }).catch((error) =>
      refused.push(`${name}: ${messageOf(error)}`),
    );
  }
  return refused;
}

/** Ordering the same again is what people do most, so it is one press and not a search through menus. */
export function PastOrders({
  orders,
  cart,
  first,
  onAdded,
}: {
  orders: Order[];
  cart: Cart | null;
  first: boolean;
  onAdded: (all: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ id: string; refused: string[] } | null>(null);
  const other = (order: Order) =>
    !!cart?.items.length && cart.restaurant?.restaurant_id !== order.restaurant.restaurant_id;
  async function add(order: Order) {
    setBusy(true);
    setAsking(null);
    const refused = await orderAgain(order);
    setBusy(false);
    setProblem(refused.length ? { id: order.order_id, refused } : null);
    onAdded(refused.length === 0);
  }
  if (!orders.length)
    return first ? (
      <section className="card" aria-label="Past orders">
        <h2>Orders</h2>
        <p className="quiet">None yet. Your orders appear here, and you can follow them on a map.</p>
      </section>
    ) : null;
  return (
    <section className="card" aria-label="Earlier orders" aria-busy={busy}>
      <h2>Earlier orders</h2>
      <ul className="past-orders">
        {orders.map((order) => (
          <li key={order.order_id}>
            <p>
              <b>{order.restaurant.name}</b>
              <b className="figure">{rupees(order.total)}</b>
            </p>
            <p className="quiet">{order.items.map((item) => `${item.quantity} × ${item.name}`).join(", ")}</p>
            {asking === order.order_id ? (
              <div className="buttons" role="group" aria-label="Replace your cart?">
                <p>Your cart from {cart?.restaurant?.name} will be replaced.</p>
                <button className="primary" autoFocus onClick={() => add(order)}>
                  Replace it
                </button>
                <button onClick={() => setAsking(null)}>Keep my cart</button>
              </div>
            ) : (
              <p>
                <span className="quiet">
                  {STATUS_WORDS[order.status]}, <time>{day(order.placed_at)}</time>
                </span>
                <button
                  disabled={busy}
                  aria-label={`Order again from ${order.restaurant.name}`}
                  onClick={() => (other(order) ? setAsking(order.order_id) : add(order))}
                >
                  Order again
                </button>
              </p>
            )}
            {problem?.id === order.order_id && (
              <div className="problem" role="alert">
                {problem.refused.map((line) => (
                  <p key={line}>{line}</p>
                ))}
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
