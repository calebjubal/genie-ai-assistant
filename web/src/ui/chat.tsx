"use client";
/** The conversation (M4), with every tool call shown as it happens (G1). */
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { shownConfirmation } from "@/genie/consent";
import { describe, rupees } from "@/genie/trace";
import { textOf, toolCalls, type GenieMessage, type Order, type Preview, type ToolCall } from "@/genie/types";
import { isActive, statusOf } from "./panels";
import { Scene } from "./scene";

const IDEAS = ["Something spicy under ₹300", "Order my usual", "A light dinner that arrives fast", "Where is my order?"];
const MARKS = { working: "…", done: "✓", refused: "✕", "needs you": "!" };
/** What the button sends. consent.ts accepts it as a yes, like the same words typed by hand. */
const YES = "Yes, place the order.";

function errorText(error: Error): string {
  try {
    return JSON.parse(error.message).error.message;
  } catch {
    return error.message.length < 200 ? error.message : "Genie did not answer. Try again in a moment.";
  }
}

function TraceLine({ call }: { call: ToolCall }) {
  const { verdict, text } = describe(call);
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
function Trace({ calls, working }: { calls: ToolCall[]; working: boolean }) {
  const list = <ul className="trace">{calls.map((call) => <TraceLine key={call.id} call={call} />)}</ul>;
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

function PreviewCard({ preview, onYes }: { preview: Preview; onYes?: () => void }) {
  // An old summary must not look like something still to decide.
  if (!onYes) return <p className="closed">{preview.restaurant?.name}, {rupees(preview.total)}<small>no longer open</small></p>;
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
  const { model, switched, seconds, toolCalls: used } = message.metadata ?? {};
  if (!model) return null;
  return <p className="facts figure">{[model, switched && "took over", seconds && `${seconds}s`, used ? `${used} tool ${used === 1 ? "call" : "calls"}` : false].filter(Boolean).join(" · ")}</p>;
}

type Props = { conversationId: string; saved: GenieMessage[]; provider?: string; order: Order | null; name: string; onToolResult: () => void };

export function Chat({ conversationId, saved, provider, order, name, onToolResult }: Props) {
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
  const end = useRef<HTMLDivElement>(null);

  const results = messages.flatMap(toolCalls).filter((call) => call.output).length;
  const seen = useRef(results);
  useEffect(() => {
    if (seen.current === results) return;
    seen.current = results;
    onToolResult();
  }, [results, onToolResult]);
  useEffect(() => {
    // On a phone the page itself scrolls, and a reload would otherwise return to an older message.
    history.scrollRestoration = "manual";
  }, []);
  useEffect(() => {
    // In braces: newer browsers return a promise here, and React would take it for a cleanup function.
    end.current?.scrollIntoView({ block: "end" });
  }, [messages, error]);

  function send(text: string) {
    if (!text.trim() || busy) return;
    clearError();
    void sendMessage({ text: text.trim() });
    setDraft("");
  }
  function onKeyDown(event: KeyboardEvent) {
    // isComposing: Enter also picks a word on Hindi and other keyboards.
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    send(draft);
  }

  const open = busy ? null : shownConfirmation(messages);
  return (
    <section className="chat" aria-label="Chat with Genie">
      <div className="messages" role="log" aria-live="polite" aria-busy={busy}>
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
          const again = calls.find((call) => call.output?.confirmation_id === open && call.tool === "place_order");
          return (
            <article key={message.id} className={message.role} aria-label={message.role === "user" ? "You" : "Genie"}>
              {calls.length > 0 && <Trace calls={calls} working={busy && index === messages.length - 1} />}
              {textOf(message) && <p className="text">{textOf(message)}</p>}
              {preview && <PreviewCard preview={preview} onYes={open === preview.confirmation_id ? () => send(YES) : undefined} />}
              {again && open && <button className="primary" onClick={() => send(YES)}>Yes, order for {rupees(again.output!.total as number)}</button>}
              {/* Pushed by the server, so the status changes here without asking Genie (G3). */}
              {order && calls.some((call) => (call.output?.order as Order | undefined)?.order_id === order.order_id) && <p className="live" role="status">{statusOf(order)}</p>}
              <Facts message={message} />
            </article>
          );
        })}
        {status === "submitted" && <p className="quiet" role="status">Genie is thinking…</p>}
        {error && <p className="problem" role="alert">{errorText(error)}</p>}
        <div ref={end} className="end" />
      </div>
      <div className="dock">
        {/* On a phone the map is below the chat. This says how the order is doing and leads there. */}
        {order && isActive(order) && <a className="on-way" href="#order"><img src="/map/rider.svg" alt="" /><span>{statusOf(order)}</span><b>See map</b></a>}
        <form className="composer" onSubmit={(event) => { event.preventDefault(); send(draft); }}>
          <textarea aria-label="Message to Genie" rows={1} maxLength={1000} value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={onKeyDown} placeholder="Spicy dosa under ₹300" />
          <button className="primary" disabled={busy || !draft.trim()}>Send</button>
        </form>
      </div>
    </section>
  );
}
