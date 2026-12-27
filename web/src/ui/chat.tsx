"use client";
/** The conversation (M4), with every tool call shown as it happens (G1). */
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Sound } from "@/genie/live";
import { keepCart, openCartChoice, ORDER_CART, placedIn, shownConfirmation, startNewCart } from "@/genie/consent";
import { namedDishes } from "@/genie/dishes";
import { openSignUp, SIGNED_UP } from "@/genie/signup";
import { answerAloud, openOrder, orderAloud, saysAll } from "@/genie/spoken";
import { rupees, STATUS_WORDS } from "@/genie/trace";
import { textOf, toolCalls, type Cart, type GenieMessage, type Order, type Preview } from "@/genie/types";
import { LogIn, SignUp, type Start } from "./account";
import { Dishes, Facts, PreviewCard, Trace } from "./answer";
import { Composer } from "./composer";
import { CartBar, Countdown, OnItsWay } from "./dock";
import { FirstWords, Ideas, ideasAt } from "./greeting";
import { bundle, decide, type Written } from "./outbox";
import { isActive, timeLeft } from "./panels";
import { Sprig } from "./scene";
import { LINES } from "./voice/aloud";
import { VoiceBar } from "./voice/bar";
import { useNews } from "./voice/stages";
import { useVoice } from "./voice/use-voice";

/** What the button sends. consent.ts accepts it as a yes, like the same words typed by hand. */
const YES = "Yes, place the order.";

function errorText(error: Error): string {
  try {
    return JSON.parse(error.message).error.message;
  } catch {
    return error.message.length < 200 ? error.message : "Genie did not answer. Try again in a moment.";
  }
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

type WelcomeProps = {
  name: string | null;
  city: string;
  usual?: string;
  isVisitor: boolean;
  onChoose: (text: string) => void;
};

/** Before the first message: what to expect, and ideas that fit the hour. */
function Welcome({ name, city, usual, isVisitor, onChoose }: WelcomeProps) {
  const ideas = ideasAt(new Date().getHours(), city);
  return (
    <div className="empty">
      <h2>What do you feel like eating{name && `, ${name}`}?</h2>
      <FirstWords>
        {isVisitor
          ? "Look around and fill a cart. I ask for your details only when you order, right here in the chat."
          : "I keep to your diet and allergies, and order only after your yes."}
      </FirstWords>
      <Ideas
        ideas={usual ? [["cutlery", `Order my usual from ${usual}`], ...ideas.slice(0, 3)] : ideas.slice(0, 4)}
        onChoose={onChoose}
      />
    </div>
  );
}

/**
 * True from the first click into the sign-up form until one somewhere else.
 * Why not as long as the form is there: it opens in the middle of a conversation, and going deaf then felt like the
 * end of it.
 */
function useInForm(open: boolean) {
  const [inForm, setInForm] = useState(false);
  useEffect(() => {
    if (!open) return setInForm(false);
    const moved = ({ target }: Event) => setInForm(!!document.querySelector(".sign-up")?.contains(target as Node));
    document.addEventListener("focusin", moved);
    document.addEventListener("pointerdown", moved);
    return () => {
      document.removeEventListener("focusin", moved);
      document.removeEventListener("pointerdown", moved);
    };
  }, [open]);
  return [inForm, setInForm] as const;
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
  // --- The conversation ----------------------------------------------------------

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
  const busy = status === "submitted" || status === "streaming";
  const latest = messages.at(-1);
  /** The summary that a yes would order now. */
  const open = busy ? null : shownConfirmation(messages);
  const joining = visitor && !busy ? openSignUp(messages) : null;
  /** The newest answer that was said, or need not be. */
  const read = useRef<string>(undefined);
  /** This answer came with its own sound, so it is not read out again. */
  const voiced = useRef(false);
  /** What was typed or said and is not sent yet. */
  const [written, setWritten] = useState<Written[]>([]);
  const [draft, setDraft] = useState("");
  const box = useRef<HTMLDivElement>(null);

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

  // --- Listening -----------------------------------------------------------------

  const typedAt = useRef(0);
  const answeredAt = useRef(0);
  useEffect(() => {
    if (!busy) answeredAt.current = Date.now();
  }, [busy]);
  const [inForm, setInForm] = useInForm(!!joining);
  const filling = covered || inForm;
  const voice = useVoice({
    busy,
    // Not while an address or a password is being filled in: people read those out to themselves.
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

  // --- Sending -------------------------------------------------------------------

  /** For the countdown on the page. */
  const [now, setNow] = useState(0);
  /** A line of the page's own, under the messages. */
  const [note, setNote] = useState("");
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
  // --- Speaking ------------------------------------------------------------------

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
  // Never while a summary is open: an "okay" to the news would be a yes to that order.
  const free = voice.on && !busy && !unfinished && !voice.talking && written.length === 0 && open === null;
  const line = useNews(voice, orders, free);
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

  // --- The page ------------------------------------------------------------------

  /** What the empty message box suggests. */
  function hint(): string {
    if (joining) return "Fill in the form above, or ask something else";
    if (busy) return "Write on. Genie reads it next";
    if (ordering) return "Changed your mind? Write it here";
    if (open) return "Say yes, or what to change";
    return voice.on ? "Or write it here" : "Spicy dosa under ₹300";
  }

  // Also between two tool calls, when nothing else on the page moves.
  const waiting = busy && (latest?.role !== "assistant" || !textOf(latest));
  const choice = busy ? null : openCartChoice(messages);
  return (
    <main className="chat" aria-label="Chat with Genie">
      <div ref={box} className="messages" role="log" aria-live="polite" aria-busy={busy}>
        <div className="talk">
          {messages.length === 0 && written.length === 0 && (
            <Welcome name={name} city={city} usual={usual} isVisitor={!!visitor} onChoose={send} />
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
          placeholder={hint()}
          above={
            <>
              {order && isActive(order) && <OnItsWay order={order} onTrack={onTrack} />}
              {/* An open summary has its own button. */}
              {!busy && !open && !joining && !!cart?.items.length && (
                <CartBar cart={cart} onOrder={() => send(ORDER_CART)} />
              )}
              {ordering && (
                <Countdown
                  until={ordering.until}
                  now={now}
                  spoken={voice.on}
                  onWait={() => setWritten([])}
                  onOrder={() => {
                    post(written.map((piece) => piece.text).join("\n"));
                    setWritten([]);
                  }}
                />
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
