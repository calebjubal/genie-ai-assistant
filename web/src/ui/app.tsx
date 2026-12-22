"use client";
/** Puts the page together: who is logged in, the chat, and the panels that follow what the tools did. */
import { useCallback, useEffect, useState } from "react";
import { rupees } from "@/genie/trace";
import type { Cart, GenieMessage, Order, Profile } from "@/genie/types";
import { ProfileForm, Welcome } from "./account";
import { Chat } from "./chat";
import { AssistantsPanel, CartPanel, OrderPanel, useLiveOrder } from "./panels";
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

  if (problem) return <main className="welcome"><p className="problem" role="alert">{problem}</p><button onClick={loadProfile}>Try again</button></main>;
  if (profile === "loading") return <main className="welcome"><p className="quiet" role="status">Loading…</p></main>;
  if (!profile) return <Welcome onDone={loadProfile} />;
  return <Table profile={profile} reloadProfile={loadProfile} />;
}

function Table({ profile, reloadProfile }: { profile: Profile; reloadProfile: () => Promise<void> }) {
  const [talk, setTalk] = useState<Talk | null>(null);
  const [cart, setCart] = useState<Cart | null>(null);
  const [orderId, setOrderId] = useState<string | null>(null);
  const [intact, setIntact] = useState<boolean | null>(null);
  const [models, setModels] = useState<Model[] | null>(null);
  const [provider, setProvider] = useState<string>();
  const [editing, setEditing] = useState(false);
  const order = useLiveOrder(orderId);

  const refresh = useCallback(() => {
    // Each part may fail on its own. The next tool call or a return to this window tries again.
    void request<Cart>("/api/cart").then(setCart, console.warn);
    void request<Order[]>("/api/orders").then((orders) => setOrderId(orders[0]?.order_id ?? null), console.warn);
    void request<{ intact: boolean }>("/api/audit").then((audit) => setIntact(audit.intact), console.warn);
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

  return (
    <div className="page">
      <header>
        <h1>Twiggy Genie</h1>
        <p className="figure">
          {profile.city} · {profile.diet}{profile.allergens.length > 0 && ` · no ${profile.allergens.join(", ").replaceAll("_", " ")}`}{profile.budget && ` · ${rupees(profile.budget)} budget`}
          {intact !== null && <span className={intact ? "ok" : "refused"}> · {intact ? "✓ record intact" : "✕ record changed"}</span>}
        </p>
        <div className="buttons">
          {models && models.length > 1 && (
            <select aria-label="Model" value={provider ?? models[0]!.provider} onChange={(event) => setProvider(event.target.value)}>
              {models.map((model) => <option key={model.provider} value={model.provider}>{model.label}</option>)}
            </select>
          )}
          <button onClick={() => setTalk(newTalk())}>New chat</button>
          <button aria-expanded={editing} onClick={() => setEditing(!editing)}>Profile</button>
          <button onClick={() => request("/api/auth/logout", "POST").finally(reloadProfile)}>Log out</button>
        </div>
      </header>
      {talk ? <Chat key={talk.id} conversationId={talk.id} saved={talk.saved} provider={provider} order={order} onToolResult={refresh} /> : <section className="chat" aria-busy />}
      <aside>
        {models?.length === 0 && <p className="problem" role="alert">Genie has no LLM key yet. Add one to web/.env and restart.</p>}
        {editing && <section className="card" aria-label="Profile"><h2>Profile</h2><ProfileForm profile={profile} onSaved={() => { setEditing(false); void reloadProfile(); refresh(); }} /></section>}
        <CartPanel cart={cart} onChanged={refresh} />
        {order && <OrderPanel key={order.order_id} order={order} />}
        <AssistantsPanel />
      </aside>
    </div>
  );
}
