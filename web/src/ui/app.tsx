"use client";
/** Puts the page together: who is logged in, the chat, and the panels that follow what the tools did. */
import { useCallback, useEffect, useState } from "react";
import { rupees } from "@/genie/trace";
import type { Cart, GenieMessage, Order, Profile } from "@/genie/types";
import { ProfileDialog, Welcome } from "./account";
import { Chat } from "./chat";
import { ConnectDialog } from "./connect";
import { usualOrders, type Usual } from "@/genie/usual";
import { AssistantsPanel, CartPanel, isActive, OrderPanel, useLiveOrder } from "./panels";
import { messageOf, request, RequestError } from "./request";

type SavedMessage = Pick<GenieMessage, "id" | "role" | "parts"> & { model: string | null };
type Talk = { id: string; saved: GenieMessage[] };
type Model = { provider: string; label: string };
const newTalk = (): Talk => ({ id: crypto.randomUUID(), saved: [] });

export function App() {
  const [profile, setProfile] = useState<Profile | null | "loading">("loading");
  const [problem, setProblem] = useState<string | null>(null);
  const loadProfile = useCallback(async () => {
    try {
      setProfile(await request<Profile>("/api/profile"));
      setProblem(null);
    } catch (error) {
      if (error instanceof RequestError && error.status === 401) setProfile(null);
      else setProblem(messageOf(error));
    }
  }, []);
  useEffect(() => void loadProfile(), [loadProfile]);

  if (problem) return <main className="notice"><p className="problem" role="alert">{problem}</p><button onClick={loadProfile}>Try again</button></main>;
  if (profile === "loading") return <main className="notice"><p className="quiet" role="status">Loading…</p></main>;
  if (!profile) return <Welcome onDone={loadProfile} />;
  return <Table profile={profile} reloadProfile={loadProfile} />;
}

function Table({ profile, reloadProfile }: { profile: Profile; reloadProfile: () => Promise<void> }) {
  const [talk, setTalk] = useState<Talk | null>(null);
  const [cart, setCart] = useState<Cart | null>(null);
  const [orderId, setOrderId] = useState<string | null>(null);
  const [habit, setHabit] = useState<Usual | undefined>();
  const [intact, setIntact] = useState<boolean | null>(null);
  const [models, setModels] = useState<Model[] | null>(null);
  const [provider, setProvider] = useState<string>();
  const [editing, setEditing] = useState(false);
  const [connecting, setConnecting] = useState(false);
  // Only matters on a small screen, where the cart and the map take the place of the chat. Wide screens show both.
  const [aside, setAside] = useState(false);
  const order = useLiveOrder(orderId);

  const refresh = useCallback(() => {
    // Each part may fail on its own. The next tool call or a return to this window tries again.
    void request<Cart>("/api/cart").then(setCart, console.warn);
    void request<Order[]>("/api/orders").then((orders) => { setOrderId(orders[0]?.order_id ?? null); setHabit(usualOrders(orders)[0]); }, console.warn);
    // The API checks the whole record. Its entries are not shown here, so they stay there.
    void request<{ intact: boolean }>("/api/audit?newest=0").then((audit) => setIntact(audit.intact), console.warn);
  }, []);

  useEffect(() => {
    refresh();
    // An outside assistant may have changed the cart while this window was in the background.
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);
  useEffect(() => {
    void request<{ models: Model[] }>("/genie").then((answer) => setModels(answer.models), console.warn);
    request<{ conversation_id: string | null; messages: SavedMessage[] }>("/api/chat").then(
      ({ conversation_id: id, messages }) =>
        setTalk(id ? { id, saved: messages.map(({ model, ...message }) => ({ ...message, metadata: model ? { model } : undefined })) } : newTalk()),
      () => setTalk(newTalk()),
    );
  }, []);

  const startOver = () => { setTalk(newTalk()); setAside(false); };
  const inCart = cart?.items.reduce((sum, item) => sum + item.quantity, 0) ?? 0;
  return (
    <div className={aside ? "page show-aside" : "page"}>
      <header>
        <h1><img src="/map/lamp.svg" alt="" />Twiggy Genie</h1>
        <ul className="rules" aria-label="What Genie keeps to">
          <li>{profile.city}</li>
          <li>{profile.diet}</li>
          {profile.allergens.map((allergen) => <li key={allergen}>no {allergen.replaceAll("_", " ")}</li>)}
          {profile.budget && <li>{rupees(profile.budget)} budget</li>}
          {intact !== null && <li className={intact ? "ok" : "refused"} title="Every action is written to a log that shows if it was changed later">{intact ? "✓ record intact" : "✕ record changed"}</li>}
        </ul>
        <div className="buttons">
          <button className="new-chat" onClick={startOver}>New chat</button>
          <button className="to-aside" aria-controls="aside" aria-expanded={aside} onClick={() => setAside(!aside)}>{aside ? "Chat" : <>Cart{inCart > 0 && <b className="count">{inCart}</b>}</>}</button>
          <button popoverTarget="menu">Menu</button>
        </div>
        {/* A native popover: Escape and a click outside close it, with no code of ours. The entries only
            hide it: opening a dialog already closes it, and a toggle would open it again on top. */}
        <div id="menu" popover="auto">
          {models && models.length > 1 && (
            <label className="field"><span>Model that answers</span>
              <select value={provider ?? models[0]!.provider} onChange={(event) => setProvider(event.target.value)}>
                {models.map((model) => <option key={model.provider} value={model.provider}>{model.label}</option>)}
              </select>
            </label>
          )}
          <button className="new-chat-entry" popoverTarget="menu" popoverTargetAction="hide" onClick={startOver}>New chat</button>
          <button popoverTarget="menu" popoverTargetAction="hide" onClick={() => setEditing(true)}>Edit profile</button>
          <button popoverTarget="menu" popoverTargetAction="hide" onClick={() => setConnecting(true)}>Connect an assistant</button>
          <button popoverTarget="menu" popoverTargetAction="hide" onClick={() => request("/api/auth/logout", "POST").finally(reloadProfile)}>Log out</button>
        </div>
      </header>
      {editing && <ProfileDialog profile={profile} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); void reloadProfile(); refresh(); }} />}
      {connecting && <ConnectDialog onClose={() => setConnecting(false)} />}
      {talk ? <Chat key={talk.id} conversationId={talk.id} saved={talk.saved} provider={provider} order={order} cart={cart} name={profile.name} usual={habit && habit.times_ordered > 1 ? habit.restaurant : undefined} onToolResult={refresh} onSend={() => setAside(false)} onTrack={() => setAside(true)} /> : <section className="chat" aria-busy />}
      <aside id="aside" aria-label="Cart and orders">
        {models?.length === 0 && <p className="problem" role="alert">Genie has no LLM key yet. Add one to web/.env and restart.</p>}
        {/* Food on its way comes first. Afterwards the next cart matters more. */}
        {order && isActive(order) && <OrderPanel key={order.order_id} order={order} />}
        <CartPanel cart={cart} onChanged={refresh} />
        {order && !isActive(order) && <OrderPanel key={order.order_id} order={order} />}
        <AssistantsPanel onConnect={() => setConnecting(true)} />
      </aside>
    </div>
  );
}
