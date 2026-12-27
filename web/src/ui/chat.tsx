"use client";
/** The conversation (M4), with every tool call shown as it happens (G1). */
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { keepCart, openCartChoice, ORDER_CART, placedIn, shownConfirmation, startNewCart } from "@/genie/consent";
import { namedDishes } from "@/genie/dishes";
import { openSignUp, SIGNED_UP } from "@/genie/signup";
import { describe, rupees, STATUS_WORDS } from "@/genie/trace";
import {
  textOf,
  toolCalls,
  type Cart,
  type Dish,
  type GenieMessage,
  type Order,
  type Preview,
  type ToolCall,
} from "@/genie/types";
import { LogIn, SignUp, type Start } from "./account";
import { Composer } from "./composer";
import { FirstWords, Ideas, ideasAt } from "./greeting";
import { modelName } from "./models";
import { bundle, decide, type Written } from "./outbox";
import { isActive, statusOf, timeLeft } from "./panels";
import { Sprig } from "./scene";
import type { Sound } from "@/genie/live";
import { answerAloud, openOrder, orderAloud, saysAll } from "@/genie/spoken";
import { LINES } from "./voice/aloud";
import { VoiceBar } from "./voice/bar";
import { stillTrue, underWay, updateAloud, useStages, type Update } from "./voice/stages";
import { useVoice } from "./voice/use-voice";

const MARKS = { working: "…", done: "✓", refused: "✕", "needs you": "!" };
/** What the button sends. consent.ts accepts it as a yes, like the same words typed by hand. */
const YES = "Yes, place the order.";
const sameItems = (a: Cart, b: Cart) =>
  JSON.stringify(a.items.map((item) => [item.dish_id, item.quantity]).sort()) ===
  JSON.stringify(b.items.map((item) => [item.dish_id, item.quantity]).sort());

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
        <summary>
          <i aria-hidden>{MARKS[verdict]}</i>
          <span>
            {text} <code>{call.tool}</code>
          </span>
          {verdict !== "done" && verdict !== "working" && <b>{verdict}</b>}
        </summary>
        <pre>
          {call.tool}({JSON.stringify(call.input, null, 1)}){"\n→ "}
          {JSON.stringify(call.output, null, 1)}
        </pre>
      </details>
    </li>
  );
}

/**
 * What Genie did (G1). Open while it works. Afterwards more than two steps fold into the
 * last one, so the answer stays in view. A refusal is counted there and never hidden.
 */
function Trace({ calls, working, past }: { calls: ToolCall[]; working: boolean; past: boolean }) {
  const list = (
    <ul className="trace">
      {calls.map((call) => (
        <TraceLine key={call.id} call={call} past={past} />
      ))}
    </ul>
  );
  if (working || calls.length < 3) return list;
  const steps = calls.map(describe);
  const last = steps.at(-1)!;
  const refused = steps.filter(({ verdict }) => verdict === "refused").length;
  return (
    <details className="steps">
      <summary>
        <span>{last.text}</span>
        <small>
          {calls.length} steps{refused > 0 && <b className="refused">, {refused} refused</b>}
        </small>
        <code>{calls.map((call) => call.tool).join(" → ")}</code>
      </summary>
      {list}
    </details>
  );
}

/** India's own marks for food: a green dot, a yellow one for egg, and a red-brown triangle for meat. */
function FoodMark({ type }: { type: string }) {
  const [colour, words] =
    type === "veg"
      ? ["#1c6e3e", "Vegetarian"]
      : type === "egg"
        ? ["#a86f00", "Contains egg"]
        : ["#8f2d16", "Not vegetarian"];
  return (
    <svg className="food-mark" viewBox="0 0 16 16" role="img" aria-label={words}>
      <rect x="1" y="1" width="14" height="14" rx="2" fill="none" stroke={colour} strokeWidth="1.6" />
      {type === "veg" || type === "egg" ? (
        <circle cx="8" cy="8" r="3.6" fill={colour} />
      ) : (
        <path d="M8 4 L12.4 11.6 H3.6 Z" fill={colour} />
      )}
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
              <span className="spice" role="img" aria-label={`Spice ${dish.spice_level} of 5`}>
                {[1, 2, 3, 4, 5].map((level) => (
                  <i key={level} className={level <= dish.spice_level ? "on" : ""} />
                ))}
              </span>
            </p>
          </div>
          <b className="figure">{rupees(dish.price)}</b>
          {onChoose && (
            <button
              aria-label={`Choose ${dish.name} from ${dish.restaurant.name}`}
              onClick={() => onChoose(`${dish.name} from ${dish.restaurant.name}, please`)}
            >
              Choose
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

function PreviewCard({
  preview,
  cart,
  held,
  onYes,
  onCheck,
}: {
  preview: Preview;
  cart: Cart | null;
  held: boolean;
  onYes?: () => void;
  onCheck: () => void;
}) {
  // An old summary must not look like something still to decide.
  if (!onYes)
    return (
      <p className="closed">
        {preview.restaurant?.name}, {rupees(preview.total)}
        <small>no longer open</small>
      </p>
    );
  // The API would refuse the order (CART_CHANGED). Better to say so before the click.
  if (cart && !sameItems(preview, cart)) {
    if (cart.items.length === 0) return <p className="closed">Your cart is empty now, so this summary is closed.</p>;
    return (
      <div className="preview">
        <p>Your cart changed after this summary.</p>
        <button className="primary" onClick={onCheck}>
          Show the new summary
        </button>
      </div>
    );
  }
  return (
    <div className="preview">
      <h3>{preview.restaurant?.name}</h3>
      <ul className="items">
        {preview.items.map((item) => (
          <li key={item.dish_id}>
            <span>
              {item.quantity} × {item.name}
            </span>
            <b className="figure">{rupees(item.line_total ?? 0)}</b>
          </li>
        ))}
      </ul>
      <p className="total">
        <span>
          Total<small>about {preview.eta_minutes} min</small>
        </span>
        <b className="figure">{rupees(preview.total)}</b>
      </p>
      <p>To {preview.delivery_address}</p>
      {preview.warnings.map((warning) => (
        <p key={warning} className="note">
          {warning}
        </p>
      ))}
      <button className="primary" disabled={held} onClick={onYes}>
        Yes, place the order
      </button>
    </div>
  );
}

function Facts({ message }: { message: GenieMessage }) {
  const { model, switched, seconds } = message.metadata ?? {};
  if (!model) return null;
  return (
    <p className="facts">
      Answered by {modelName(model)}
      {seconds ? ` in ${Math.max(1, Math.round(seconds))} s` : ""}
      {switched && ", because the first model did not answer"}
    </p>
  );
}

/** The visitor's details, asked for where they already are (M1). Under Genie's answer, because it belongs to it. */
function Account({ start, onDone }: { start: Start; onDone: (cartKept: boolean) => void }) {
  const [known, setKnown] = useState(false);
  return (
    <div className="sign-up">
      {known ? (
        <LogIn onDone={onDone} onSignUp={() => setKnown(false)} />
      ) : (
        <SignUp start={start} onDone={() => onDone(true)} onLogIn={() => setKnown(true)} />
      )}
    </div>
  );
}

/** What somebody typed on the home page, or that they want to talk. */
export type Opening = { text: string; voice: boolean };
type Props = {
  conversationId: string;
  saved: GenieMessage[];
  provider?: string;
  order: Order | null;
  orders: Order[];
  /** A window with a form lies over the page. */
  covered: boolean;
  onVoice: (on: boolean) => void;
  cart: Cart | null;
  /** The menus in the message box. */
  tools: ReactNode;
  /** Null for a visitor. */
  name: string | null;
  city: string;
  usual?: string;
  visitor?: { city: string; diet?: string };
  /** How the chat was started on the home page: typed or spoken. It is given out once. */
  first: () => Opening | null;
  onAccount: () => Promise<void>;
  onToolResult: () => void;
  onSend: () => void;
  onTrack: () => void;
};

export function Chat({
  conversationId,
  saved,
  provider,
  order,
  orders,
  covered,
  onVoice,
  cart,
  tools,
  name,
  city,
  usual,
  visitor,
  first,
  onAccount,
  onToolResult,
  onSend,
  onTrack,
}: Props) {
  const [draft, setDraft] = useState("");
  const chosen = useRef(provider);
  chosen.current = provider;
  const spoken = useRef(false);
  const transport = useMemo(
    () =>
      new DefaultChatTransport<GenieMessage>({
        api: "/genie",
        // Only the new message is sent. The server reads the rest from the database.
        prepareSendMessagesRequest: ({ id, messages }) => ({
          body: {
            conversation_id: id,
            text: textOf(messages.at(-1)!),
            provider: chosen.current,
            spoken: spoken.current,
          },
        }),
      }),
    [],
  );
  const { messages, sendMessage, status, error, clearError } = useChat<GenieMessage>({
    id: conversationId,
    messages: saved,
    transport,
    onData: (part) => {
      if (part.type !== "data-voice") return;
      voiced.current = true;
      voice.hear((part.data as Sound).sound);
    },
  });
  /** The newest answer that was said, or need not be. */
  const read = useRef<string>(undefined);
  /** This answer came with its own sound, so it is not read out again. */
  const voiced = useRef(false);
  const busy = status === "submitted" || status === "streaming";
  const box = useRef<HTMLDivElement>(null);
  const [written, setWritten] = useState<Written[]>([]);

  const results = messages.flatMap(toolCalls).filter((call) => call.output).length;
  const seen = useRef(results);
  const finished = useRef(messages.length);
  useEffect(() => {
    // Also after an answer without a tool: "I am allergic to peanuts" changes what the page has to show.
    if (seen.current === results && (busy || finished.current === messages.length)) return;
    seen.current = results;
    if (!busy) finished.current = messages.length;
    onToolResult();
  }, [results, busy, messages.length, onToolResult]);
  useEffect(() => {
    // Zero is the very end here, see ".talk" in the style sheet. From there the browser follows a growing answer.
    if (box.current) box.current.scrollTop = 0;
  }, [messages.length, error, written.length]);

  const latest = messages.at(-1);
  const typedAt = useRef(0);
  const [now, setNow] = useState(0);
  const open = busy ? null : shownConfirmation(messages);
  const joining = visitor && !busy ? openSignUp(messages) : null;

  const answeredAt = useRef(0);
  useEffect(() => {
    if (!busy) answeredAt.current = Date.now();
  }, [busy]);
  /**
   * True from the first click into the sign-up form until one somewhere else.
   * Why not as long as the form is there: it opens in the middle of a conversation, and going deaf then felt like the
   * end of it.
   */
  const [inForm, setInForm] = useState(false);
  useEffect(() => {
    if (!joining) return setInForm(false);
    const moved = ({ target }: Event) => setInForm(!!document.querySelector(".sign-up")?.contains(target as Node));
    document.addEventListener("focusin", moved);
    document.addEventListener("pointerdown", moved);
    return () => {
      document.removeEventListener("focusin", moved);
      document.removeEventListener("pointerdown", moved);
    };
  }, [!joining]);
  const filling = covered || inForm;
  const voice = useVoice({
    // Not while an address or a password is being filled in: people read those out to themselves.
    busy,
    filling,
    // Also while the answer still comes: a summary has to be heard to the end before anybody can agree to it.
    firm: !!openOrder(messages),
    answer: latest?.role === "assistant" ? textOf(latest) : "",
    // Said before the answer was there, or before the summary was over, it cannot be meant for it.
    onHeard: ({ text, startedAt }) =>
      write(text, startedAt < answeredAt.current || (open !== null && startedAt < voice.quietSince())),
    onUnclear: () => {
      // It may have been "wait". When in doubt, nothing is ordered.
      if (!ordering) return;
      setWritten([]);
      setNote(LINES.unsure);
      void voice.speak(LINES.unsure);
    },
  });
  spoken.current = voice.on;
  useEffect(() => onVoice(voice.on), [voice.on, onVoice]);
  const announcing = useRef(false);
  /** Somebody speaking is like somebody typing: nothing goes out from under them. */
  const unfinished = voice.hearing || voice.writing || (voice.talking && announcing.current);
  const pending = () => ({
    draft: draft || (unfinished ? "…" : ""),
    typedAt: unfinished ? Date.now() : typedAt.current,
    asked: open !== null,
    now: Date.now(),
  });

  function post(text: string) {
    clearError();
    // They talked over the last answer, or wrote during it. Then it is not said any more.
    read.current = latest?.id;
    voice.next();
    voiced.current = false;
    setNote("");
    void sendMessage({ text });
    onSend();
  }
  const [note, setNote] = useState("");
  /** The visitor has an account now. The cart and this chat are in it, so the order goes on where it stopped. */
  async function goOn(cartKept: boolean) {
    await onAccount();
    if (!cartKept) {
      const kept =
        "You are logged in. Your account already had a cart, and it was kept. If you would rather have the dishes " +
        "from this chat, tell Genie to start a new cart with them.";
      setNote(kept);
      if (voice.on) void voice.speak(kept);
    } else if (cart?.items.length) send(SIGNED_UP);
  }
  /** A button says something complete, so it needs no pause. What was still waiting goes along. */
  function send(text: string) {
    if (busy) return;
    const next = bundle(written, text);
    post(next.text);
    setWritten(next.rest);
  }
  /** Everything typed, and every yes, waits a moment first. See outbox.ts. */
  function write(text: string, early = false) {
    if (!text.trim()) return;
    const at = Date.now();
    setNow(at);
    setWritten((pieces) => [...pieces, { text: text.trim(), at, early: early || busy }]);
  }
  const wantsVoice = useRef(false);
  useEffect(() => {
    // Into the outbox like any other message, because the chat itself is still being set up here.
    const start = first();
    if (start) write(start.text);
    if (start?.voice) wantsVoice.current = true;
    // A moment later, because in development React opens every page twice, and closing it turns the microphone off.
    const timer = setTimeout(() => {
      if (wantsVoice.current) void voice.start();
      wantsVoice.current = false;
    });
    return () => clearTimeout(timer);
    // Only when the chat opens.
  }, []);
  function submit() {
    write(draft);
    setDraft("");
  }
  const decision = busy ? null : decide(written, pending());
  const ordering = decision?.do === "wait" && decision.ordering ? decision : null;
  useEffect(() => {
    // While Genie answers there is no form, so a sentence sent now would take away what is being typed into it.
    if (busy || inForm || written.length === 0) return;
    const check = () => {
      const next = decide(written, pending());
      if (next?.do === "send") {
        setWritten(written.slice(next.count));
        post(next.text);
      } else if (next?.do === "give back") {
        setWritten([]);
        // Somebody who speaks hears the summary now, and answers it then.
        if (!voice.on) setDraft((text) => [next.text, text].filter(Boolean).join("\n"));
      } else setNow(Date.now());
    };
    check();
    const timer = setInterval(check, 200);
    return () => clearInterval(timer);
    // "post" only passes the text on, so a newer copy of it changes nothing.
  }, [busy, inForm, written, draft, open, unfinished]);
  /** After an order Genie asks whether there is anything else. If the model forgot to, the page does. */
  const asksForMore = !busy && latest?.role === "assistant" && placedIn(latest) && !textOf(latest).trim().endsWith("?");
  /** Whoever only listens does not see that a form has opened. */
  const mentionsForm = !joining || /\bform\b/i.test(latest ? textOf(latest) : "");
  useEffect(() => {
    // Older answers are not read when the microphone goes on. A summary that is still open is: a yes would answer it.
    if (!voice.on) read.current = open ? undefined : latest?.id;
    else if (messages.length === 0) void voice.speak(LINES.hello);
    else if (!busy && error) void voice.speak(LINES.again);
    else if (!busy && latest?.role === "assistant" && read.current !== latest.id) {
      read.current = latest.id;
      if (voice.wasSkipped()) return;
      const asked = openOrder(messages);
      // A yes needs the whole summary. If Genie left out a part, the page reads all of it.
      const rest = asked && !saysAll(textOf(latest), orderAloud(asked)) ? orderAloud(asked) : "";
      void voice.speak(voiced.current ? rest : answerAloud(messages)).then(() => {
        const more = asksForMore ? LINES.more : mentionsForm ? "" : LINES.form;
        if (more && !voice.wasSkipped() && read.current === latest.id) void voice.speak(more);
      });
    }
  }, [voice.on, busy, latest?.id, error]);
  const isOrdering = ordering !== null;
  useEffect(() => {
    // Behind a form nobody can say "wait", so a yes does not count any more.
    if (!voice.on || !covered || !isOrdering) return;
    setWritten([]);
    setNote(LINES.unsure);
  }, [covered, isOrdering, voice.on]);
  /** Stages of an order that Genie has not told yet, the newest of each order. */
  const [updates, setUpdates] = useState<Update[]>([]);
  const [line, setLine] = useState("");
  useStages(voice.on, orders, (update) => setUpdates((old) => [...old.filter(({ id }) => id !== update.id), update]));
  // Never while a summary is open: an "okay" to the news would be a yes to that order.
  const free = voice.on && !busy && !unfinished && !voice.talking && written.length === 0 && open === null;
  useEffect(() => {
    if (!voice.on) return void (updates.length && setUpdates([]));
    const next = stillTrue(updates, orders)[0];
    if (!free || !next) return;
    // A moment later, so that somebody who is about to answer can begin.
    const timer = setTimeout(() => {
      const words = updateAloud(next, underWay(orders).length > 1);
      setUpdates((old) => old.filter((update) => update !== next));
      setLine(words);
      void voice.speak(words).then(() => setLine(""));
    }, 1_500);
    return () => clearTimeout(timer);
  }, [free, updates, orders, voice.on]);
  useEffect(() => {
    if (!isOrdering || !voice.on) return;
    // Eyes-free, the countdown has to be heard. It begins again after these words, because only then can "wait" be
    // heard.
    announcing.current = true;
    void voice.speak(LINES.ordering).then(() => {
      announcing.current = false;
      setWritten((pieces) => pieces.map((piece) => ({ ...piece, at: Date.now() })));
    });
  }, [isOrdering, voice.on]);
  /**
   * Says it again after a failure. If some steps already ran, repeating "add a dosa" could add
   * a second one, so then Genie is asked to go on from what it did.
   */
  function retry() {
    const said = messages.findLast((message) => message.role === "user");
    const last = messages.at(-1);
    if (said) send(last?.role === "assistant" && toolCalls(last).length > 0 ? "Please go on." : textOf(said));
  }

  // Also between two tool calls, when nothing else on the page moves.
  const waiting = busy && (latest?.role !== "assistant" || !textOf(latest));
  const choice = busy ? null : openCartChoice(messages);
  return (
    <main className="chat" aria-label="Chat with Genie">
      <div ref={box} className="messages" role="log" aria-live="polite" aria-busy={busy}>
        <div className="talk">
          {messages.length === 0 && written.length === 0 && (
            <div className="empty">
              <h2>What do you feel like eating{name && `, ${name}`}?</h2>
              <FirstWords>
                {visitor
                  ? "Look around and fill a cart. I ask for your details only when you order, right here in the chat."
                  : "I keep to your diet and allergies, and order only after your yes."}
              </FirstWords>
              <Ideas
                ideas={[
                  ...(usual ? [["cutlery", `Order my usual from ${usual}`] as const] : []),
                  ...ideasAt(new Date().getHours(), city).slice(0, usual ? 3 : 4),
                ]}
                onChoose={send}
              />
            </div>
          )}
          {messages.map((message, index) => {
            const calls = toolCalls(message);
            const preview = calls.findLast((call) => call.tool === "preview_order" && call.output && !call.output.error)
              ?.output as unknown as Preview | undefined;
            const last = index === messages.length - 1;
            // Cards wait for the whole answer. Until then a new summary cannot be accepted, and would look closed.
            const writing = busy && last;
            const dishes = message.role === "assistant" && !writing ? namedDishes(messages.slice(0, index + 1)) : [];
            const again = calls.find((call) => call.output?.confirmation_id === open && call.tool === "place_order");
            return (
              <article key={message.id} className={message.role} aria-label={message.role === "user" ? "You" : "Genie"}>
                {calls.length > 0 && <Trace calls={calls} working={writing} past={!last} />}
                {textOf(message) && <p className="text">{textOf(message)}</p>}
                {last && asksForMore && <p className="text">{LINES.more}</p>}
                {dishes.length > 0 && <Dishes dishes={dishes} onChoose={last ? send : undefined} />}
                {preview && !writing && (
                  <PreviewCard
                    preview={preview}
                    cart={cart}
                    onCheck={() => send(ORDER_CART)}
                    onYes={open === preview.confirmation_id ? () => write(YES) : undefined}
                    held={!!ordering}
                  />
                )}
                {again && open && (
                  <button className="primary" disabled={!!ordering} onClick={() => write(YES)}>
                    Yes, order for {rupees(again.output!.total as number)}
                  </button>
                )}
                {last && choice && (
                  <div className="buttons">
                    <button onClick={() => send(startNewCart(choice.to))}>Start a new cart with {choice.to}</button>
                    <button onClick={() => send(keepCart(choice.from))}>Keep my cart from {choice.from}</button>
                  </div>
                )}
                {last && joining && (
                  <Account
                    start={{
                      ...joining,
                      diet: joining.diet ?? (visitor!.diet as Start["diet"]),
                      city: visitor!.city,
                      allergens: cart?.avoiding_allergens,
                    }}
                    onDone={(kept) => void goOn(kept)}
                  />
                )}
                {/* Pushed by the server, so it changes here without asking Genie (G3). Only a new status is read
                    aloud, not every minute. */}
                {order &&
                  calls.some((call) => (call.output?.order as Order | undefined)?.order_id === order.order_id) && (
                    <p className="live">
                      <span role="status">{STATUS_WORDS[order.status]}</span>
                      <span aria-live="off">{timeLeft(order)}</span>
                    </p>
                  )}
                {/* Under every answer it was noise. */}
                {last && <Facts message={message} />}
              </article>
            );
          })}
          {waiting && (
            <p className="thinking" role="status">
              <Sprig />
              Genie is thinking…
            </p>
          )}
          {written.length > 0 && (
            <article className="user waiting" aria-label="You, not sent yet">
              <p className="text">{written.map((piece) => piece.text).join("\n")}</p>
              {!ordering && (
                <small>{busy ? "Genie reads this next" : draft.trim() ? "Waiting for the rest" : "Sending"}</small>
              )}
            </article>
          )}
          {note && !busy && (
            <p className="note" role="status">
              {note}
            </p>
          )}
          {error && (
            <div className="problem" role="alert">
              <p>{errorText(error)}</p>
              <button onClick={retry}>Try again</button>
            </div>
          )}
        </div>
      </div>
      <div className="dock">
        <Composer
          draft={draft}
          onDraft={(text) => {
            typedAt.current = Date.now();
            setDraft(text);
          }}
          onSend={submit}
          onTalk={voice.on ? undefined : () => void voice.start()}
          tools={tools}
          placeholder={
            joining
              ? "Fill in the form above, or ask something else"
              : busy
                ? "Write on. Genie reads it next"
                : ordering
                  ? "Changed your mind? Write it here"
                  : open
                    ? "Say yes, or what to change"
                    : voice.on
                      ? "Or write it here"
                      : "Spicy dosa under ₹300"
          }
          above={
            <>
              {/* On a small screen the map is in the other view. This says how the order is doing and leads there. */}
              {order && isActive(order) && (
                <button className="on-way" onClick={onTrack}>
                  <img src="/map/rider.svg" alt="" />
                  <span>{statusOf(order)}</span>
                  <b>See map</b>
                </button>
              )}
              {/* A cart filled by hand or by another assistant can be ordered from here too. An open summary has its
                  own button. */}
              {!busy && !open && !joining && !!cart?.items.length && (
                <div className="cart-bar">
                  <span>
                    In your cart: {cart.items.reduce((sum, item) => sum + item.quantity, 0)} from{" "}
                    {cart.restaurant?.name}
                  </span>
                  <b className="figure">{rupees(cart.total)}</b>
                  <button className="primary" onClick={() => send(ORDER_CART)}>
                    Order this
                  </button>
                </div>
              )}
              {/* The last moment to change your mind. Nothing has been sent yet. */}
              {ordering && (
                <div className="hold" role="status">
                  <span>
                    {ordering.until === null
                      ? voice.on
                        ? "Nothing is ordered while one of us is speaking."
                        : "Finish writing. Nothing is ordered until you send it."
                      : `Ordering in ${Math.max(1, Math.ceil((ordering.until - Math.max(now, 0)) / 1000))} s`}
                  </span>
                  <button onClick={() => setWritten([])}>Wait, not yet</button>
                  {ordering.until !== null && (
                    <button
                      className="primary"
                      onClick={() => {
                        post(written.map((piece) => piece.text).join("\n"));
                        setWritten([]);
                      }}
                    >
                      Order now
                    </button>
                  )}
                </div>
              )}
              <VoiceBar
                voice={voice}
                busy={busy}
                line={line}
                form={filling}
                onListen={covered ? undefined : () => setInForm(false)}
              />
            </>
          }
        />
      </div>
    </main>
  );
}
