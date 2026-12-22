"use client";
/** Everything beside the chat: the cart, live tracking (G3) and connected assistants. */
import { useEffect, useState } from "react";
import { rupees, STATUS_WORDS } from "@/genie/trace";
import type { Cart, Order } from "@/genie/types";
import { TripMap, useTrip } from "./map";
import { messageOf, request } from "./request";
import { minutesLeft } from "./trip";

export function CartPanel({ cart, onChanged }: { cart: Cart | null; onChanged: () => void }) {
  return (
    <section className="card" aria-label="Cart">
      <h2>Cart{cart?.restaurant && <small>{cart.restaurant.name}</small>}</h2>
      {!cart?.items.length && <p className="quiet">Nothing here yet.</p>}
      {!!cart?.items.length && (
        <>
          <ul className="items">
            {cart.items.map((item) => (
              <li key={item.dish_id}>
                <span>{item.quantity} × {item.name}{item.problem && <em className="refused">{item.problem}</em>}</span>
                <b className="figure">{rupees(item.line_total ?? item.unit_price * item.quantity)}</b>
              </li>
            ))}
          </ul>
          <p className="total"><span>Total{cart.eta_minutes && <small>about {cart.eta_minutes} min</small>}</span><b className="figure">{rupees(cart.total)}</b></p>
        </>
      )}
      {cart?.warnings.map((warning) => <p key={warning} className="note">{warning}</p>)}
      {!!cart?.avoiding_allergens.length && <p className="quiet">Keeping out: {cart.avoiding_allergens.join(", ").replaceAll("_", " ")}</p>}
      {!!cart?.items.length && <button className="link" onClick={() => request("/api/cart", "DELETE").finally(onChanged)}>Empty the cart</button>}
    </section>
  );
}

const STEPS: Order["status"][] = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
export const statusOf = (order: Order) => STATUS_WORDS[order.status] + (order.minutes_remaining > 0 ? `, about ${order.minutes_remaining} min left` : "");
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
      <p>{statusOf(live && order.minutes_remaining > 0 ? { ...order, minutes_remaining: minutesLeft(live.trip, live.now) } : order)}{!isActive(order) && `, ${clock(order.history.at(-1)!.at)}`}</p>
      {live && order.status !== "CANCELLED" && <TripMap trip={live.trip} now={live.now} />}
      {isActive(order) ? timeline : <details><summary>Every step</summary>{timeline}</details>}
      <p className="quiet">{order.items.map((item) => `${item.quantity} × ${item.name}`).join(", ")}. {rupees(order.total)}</p>
    </section>
  );
}

export function AssistantsPanel() {
  const [token, setToken] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const run = (action: () => Promise<string | null>) => action().then(setMessage, (error) => setMessage(messageOf(error)));
  return (
    <details className="card">
      <summary>Other assistants</summary>
      <p>Connect Claude, Cursor or any other MCP client to <code>/mcp</code> on this site, with a token.</p>
      {token && <p className="token"><code>{token}</code><small>Shown only once. Whoever has it can order as you.</small></p>}
      {message && <p role="status">{message}</p>}
      <div className="buttons">
        <button onClick={() => run(async () => { setToken((await request<{ token: string }>("/api/tokens", "POST")).token); return null; })}>Create a token</button>
        <button className="danger" onClick={() => run(async () => {
          const { revoked } = await request<{ revoked: number }>("/api/tokens", "DELETE");
          setToken(null);
          return revoked ? `Disconnected ${revoked}. You are still logged in.` : "Nothing was connected.";
        })}>Disconnect all</button>
      </div>
    </details>
  );
}
