"use client";
/** The conversation (M4), with every tool call shown as it happens (G1). */
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ORDER_CART, shownConfirmation } from "@/genie/consent";
import { namedDishes } from "@/genie/dishes";
import { describe, rupees } from "@/genie/trace";
import { textOf, toolCalls, type Cart, type Dish, type GenieMessage, type Order, type Preview, type ToolCall } from "@/genie/types";
import { isActive, statusOf } from "./panels";
import { Scene } from "./scene";

const IDEAS = ["Something spicy under ₹300", "Order my usual", "A light dinner that arrives fast", "Where is my order?"];
const MARKS = { working: "…", done: "✓", refused: "✕", "needs you": "!" };
/** What the button sends. consent.ts accepts it as a yes, like the same words typed by hand. */
const YES = "Yes, place the order.";
const sameItems = (a: Cart, b: Cart) => JSON.stringify(a.items.map((item) => [item.dish_id, item.quantity]).sort()) === JSON.stringify(b.items.map((item) => [item.dish_id, item.quantity]).sort());

function errorText(error: Error): string {
  try {
    return JSON.parse(error.message).error.message;
  } catch {
    return error.message.length < 200 ? error.message : "Genie did not answer. Try again in a moment.";
  }
}

function TraceLine({ call, past }: { call: ToolCall; past: boolean }) {
  const { verdict: then, text } = describe(call);
  // A question from an earlier answer is settled. Only the open one may ask for attention.
  const verdict = past && then === "needs you" ? "done" : then;
  return (
    <li className={verdict.replace(" ", "-")}>
      <details>
        <summary><i aria-hidden>{MARKS[verdict]}</i><span>{text}</span>{verdict !== "done" && verdict !== "working" && <b>{verdict}</b>}</summary>
        <pre>{call.tool}({JSON.stringify(call.input, null, 1)}){"\n→ "}{JSON.stringify(call.output, null, 1)}</pre>
      </details>
    </li>
  );
}

/**
 * What Genie did (G1). Open while it works. Afterwards more than two steps fold into the
 * last one, so the answer stays in view. A refusal is counted there and never hidden.
 */
function Trace({ calls, working, past }: { calls: ToolCall[]; working: boolean; past: boolean }) {
  const list = <ul className="trace">{calls.map((call) => <TraceLine key={call.id} call={call} past={past} />)}</ul>;
  if (working || calls.length < 3) return list;
  const steps = calls.map(describe);
  const last = steps.at(-1)!;
  const refused = steps.filter(({ verdict }) => verdict === "refused").length;
  return (
    <details className="steps">
      <summary><span>{last.text}</span><small>{calls.length} steps{refused > 0 && <b className="refused">, {refused} refused</b>}</small></summary>
      {list}
    </details>
  );
}

/** India's own marks for food: a green dot, a yellow one for egg, and a red-brown triangle for meat. */
function FoodMark({ type }: { type: string }) {
  const [colour, words] = type === "veg" ? ["#1c6e3e", "Vegetarian"] : type === "egg" ? ["#a86f00", "Contains egg"] : ["#8f2d16", "Not vegetarian"];
  return (
    <svg className="food-mark" viewBox="0 0 16 16" role="img" aria-label={words}>
      <rect x="1" y="1" width="14" height="14" rx="2" fill="none" stroke={colour} strokeWidth="1.6" />
      {type === "veg" || type === "egg" ? <circle cx="8" cy="8" r="3.6" fill={colour} /> : <path d="M8 4 L12.4 11.6 H3.6 Z" fill={colour} />}
    </svg>
  );
}

/** Choosing sends a normal message. The tools then check the dish like any other request. */
function Dishes({ dishes, onChoose }: { dishes: Dish[]; onChoose?: (text: string) => void }) {
  return (
    <ul className="dishes">
      {dishes.map((dish) => (
        <li key={dish.dish_id}>
          <FoodMark type={dish.veg_type} />
          <div>
            <b>{dish.name}</b>
            <p>{dish.restaurant.name}</p>
            <p className="about">
              <span>{dish.eta_minutes} min</span>
              <span>★ {dish.rating}</span>
              <span className="spice" role="img" aria-label={`Spice ${dish.spice_level} of 5`}>{[1, 2, 3, 4, 5].map((level) => <i key={level} className={level <= dish.spice_level ? "on" : ""} />)}</span>
            </p>
          </div>
          <b className="figure">{rupees(dish.price)}</b>
          {onChoose && <button aria-label={`Choose ${dish.name} from ${dish.restaurant.name}`} onClick={() => onChoose(`${dish.name} from ${dish.restaurant.name}, please`)}>Choose</button>}
        </li>
      ))}
    </ul>
  );
}

function PreviewCard({ preview, cart, onYes, onCheck }: { preview: Preview; cart: Cart | null; onYes?: () => void; onCheck: () => void }) {
  // An old summary must not look like something still to decide.
  if (!onYes) return <p className="closed">{preview.restaurant?.name}, {rupees(preview.total)}<small>no longer open</small></p>;
  // The API would refuse the order (CART_CHANGED). Better to say so before the click.
  if (cart && !sameItems(preview, cart)) {
    if (cart.items.length === 0) return <p className="closed">Your cart is empty now, so this summary is closed.</p>;
    return <div className="preview"><p>Your cart changed after this summary.</p><button className="primary" onClick={onCheck}>Show the new summary</button></div>;
  }
  return (
    <div className="preview">
      <h3>{preview.restaurant?.name}</h3>
      <ul className="items">{preview.items.map((item) => <li key={item.dish_id}><span>{item.quantity} × {item.name}</span><b className="figure">{rupees(item.line_total ?? 0)}</b></li>)}</ul>
      <p className="total"><span>Total<small>about {preview.eta_minutes} min</small></span><b className="figure">{rupees(preview.total)}</b></p>
      <p>To {preview.delivery_address}</p>
      {preview.warnings.map((warning) => <p key={warning} className="note">{warning}</p>)}
      <button className="primary" onClick={onYes}>Yes, place the order</button>
    </div>
  );
}

function Facts({ message }: { message: GenieMessage }) {
  const { model, switched, seconds } = message.metadata ?? {};
  if (!model) return null;
  return <p className="facts">Answered by {model.split("/").at(-1)}{seconds ? ` in ${Math.max(1, Math.round(seconds))} s` : ""}{switched && ", because the first model did not answer"}</p>;
}

type Props = { conversationId: string; saved: GenieMessage[]; provider?: string; order: Order | null; cart: Cart | null; name: string; onToolResult: () => void; onSend: () => void; onTrack: () => void };

export function Chat({ conversationId, saved, provider, order, cart, name, onToolResult, onSend, onTrack }: Props) {
  const [draft, setDraft] = useState("");
  const chosen = useRef(provider);
  chosen.current = provider;
  const transport = useMemo(
    () => new DefaultChatTransport<GenieMessage>({
      api: "/genie",
      // Only the new message is sent. The server reads the rest from the database.
      prepareSendMessagesRequest: ({ id, messages }) => ({ body: { conversation_id: id, text: textOf(messages.at(-1)!), provider: chosen.current } }),
    }),
    [],
  );
  const { messages, sendMessage, status, error, clearError } = useChat<GenieMessage>({ id: conversationId, messages: saved, transport });
  const busy = status === "submitted" || status === "streaming";
  const box = useRef<HTMLDivElement>(null);

  const results = messages.flatMap(toolCalls).filter((call) => call.output).length;
  const seen = useRef(results);
  useEffect(() => {
    if (seen.current === results) return;
    seen.current = results;
    onToolResult();
  }, [results, onToolResult]);
  useEffect(() => {
    // Zero is the very end here, see ".talk" in the style sheet. From there the browser follows a growing answer.
    if (box.current) box.current.scrollTop = 0;
  }, [messages.length, error]);

  function send(text: string) {
    if (!text.trim() || busy) return;
    clearError();
    void sendMessage({ text: text.trim() });
    setDraft("");
    onSend();
  }
  /**
   * Says it again after a failure. If some steps already ran, repeating "add a dosa" could add
   * a second one, so then Genie is asked to go on from what it did.
   */
  function retry() {
    const said = messages.findLast((message) => message.role === "user");
    const last = messages.at(-1);
    if (said) send(last?.role === "assistant" && toolCalls(last).length > 0 ? "Please go on." : textOf(said));
  }
  function onKeyDown(event: KeyboardEvent) {
    // isComposing: Enter also picks a word on Hindi and other keyboards.
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    send(draft);
  }

  // Also between two tool calls, when nothing else on the page moves.
  const latest = messages.at(-1);
  const waiting = busy && (latest?.role !== "assistant" || !textOf(latest));
  const open = busy ? null : shownConfirmation(messages);
  return (
    <main className="chat" aria-label="Chat with Genie">
      <div ref={box} className="messages" role="log" aria-live="polite" aria-busy={busy}><div className="talk">
        {messages.length === 0 && (
          <div className="empty">
            <Scene />
            <h2>What do you feel like eating, {name}?</h2>
            <p className="quiet">Genie keeps to your diet and allergies, and orders only after your yes.</p>
            <div className="ideas">{IDEAS.map((idea) => <button key={idea} onClick={() => send(idea)}>{idea}</button>)}</div>
          </div>
        )}
        {messages.map((message, index) => {
          const calls = toolCalls(message);
          const preview = calls.findLast((call) => call.tool === "preview_order" && call.output && !call.output.error)?.output as unknown as Preview | undefined;
          const last = index === messages.length - 1;
          // Cards wait for the whole answer. Until then a new summary cannot be accepted, and would look closed.
          const writing = busy && last;
          const dishes = message.role === "assistant" && !writing ? namedDishes(messages.slice(0, index + 1)) : [];
          const again = calls.find((call) => call.output?.confirmation_id === open && call.tool === "place_order");
          return (
            <article key={message.id} className={message.role} aria-label={message.role === "user" ? "You" : "Genie"}>
              {calls.length > 0 && <Trace calls={calls} working={writing} past={!last} />}
              {textOf(message) && <p className="text">{textOf(message)}</p>}
              {dishes.length > 0 && <Dishes dishes={dishes} onChoose={last ? send : undefined} />}
              {preview && !writing && <PreviewCard preview={preview} cart={cart} onCheck={() => send(ORDER_CART)} onYes={open === preview.confirmation_id ? () => send(YES) : undefined} />}
              {again && open && <button className="primary" onClick={() => send(YES)}>Yes, order for {rupees(again.output!.total as number)}</button>}
              {/* Pushed by the server, so the status changes here without asking Genie (G3). */}
              {order && calls.some((call) => (call.output?.order as Order | undefined)?.order_id === order.order_id) && <p className="live" role="status">{statusOf(order)}</p>}
              {/* Under every answer it was noise. */}
              {last && <Facts message={message} />}
            </article>
          );
        })}
        {waiting && <p className="thinking" role="status"><img src="/map/lamp.svg" alt="" />Genie is thinking…</p>}
        {error && <div className="problem" role="alert"><p>{errorText(error)}</p><button onClick={retry}>Try again</button></div>}
      </div></div>
      <div className="dock">
        {/* On a small screen the map is in the other view. This says how the order is doing and leads there. */}
        {order && isActive(order) && <button className="on-way" onClick={onTrack}><img src="/map/rider.svg" alt="" /><span>{statusOf(order)}</span><b>See map</b></button>}
        {/* A cart filled by hand or by another assistant can be ordered from here too. An open summary has its own button. */}
        {!busy && !open && !!cart?.items.length && (
          <div className="cart-bar"><span>In your cart: {cart.items.reduce((sum, item) => sum + item.quantity, 0)} from {cart.restaurant?.name}</span><b className="figure">{rupees(cart.total)}</b><button className="primary" onClick={() => send(ORDER_CART)}>Order this</button></div>
        )}
        <form className="composer" onSubmit={(event) => { event.preventDefault(); send(draft); }}>
          <textarea aria-label="Message to Genie" rows={1} maxLength={1000} value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={onKeyDown} placeholder="Spicy dosa under ₹300" />
          <button className="primary" disabled={busy || !draft.trim()}>Send</button>
        </form>
      </div>
    </main>
  );
}
