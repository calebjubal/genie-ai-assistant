"use client";
/** Everything beside the chat: the cart, live tracking (G3) and connected assistants. */
import { useEffect, useState } from "react";
import { rupees, STATUS_WORDS } from "@/genie/trace";
import type { Cart, Order } from "@/genie/types";
import { messageOf, request } from "./request";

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
  const reached = new Map(order.history.map((change) => [change.status, change.at]));
  const steps = order.status === "CANCELLED" ? [...STEPS.filter((step) => reached.has(step)), "CANCELLED" as const] : STEPS;
  return (
    <section className="card" aria-label="Latest order">
      <h2>Your order<small>{order.restaurant.name}</small></h2>
      <p>{statusOf(order)}</p>
      <ol className="timeline">
        {steps.map((step) => (
          <li key={step} className={step === order.status ? "now" : reached.has(step) ? "past" : ""} aria-current={step === order.status ? "step" : undefined}>
            <span>{STATUS_WORDS[step]}</span>{reached.has(step) && <time className="figure">{clock(reached.get(step)!)}</time>}
          </li>
        ))}
      </ol>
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
