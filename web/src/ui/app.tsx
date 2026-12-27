"use client";
/** Puts the page together: who is logged in, the chat, and the panels that follow what the tools did. */
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { rupees } from "@/genie/trace";
import type { Cart, GenieMessage, Order, Profile } from "@/genie/types";
import { AnonymousDialog, dietWords, ProfileDialog } from "./account";
import { CITY_CHOICES } from "./address";
import { Chat, type Opening } from "./chat";
import { ConnectDialog } from "./connect";
import { modelChoices, type Model } from "./models";
import { usualOrders } from "@/genie/usual";
import { CartPanel, isActive, OrderPanel, PastOrders, useLiveOrder } from "./panels";
import { Picker } from "./picker";
import { messageOf, request, RequestError } from "./request";
import { Icon, Sidebar, useMedia, useShape, type View } from "./sidebar";
import { Landing } from "./welcome";

type SavedMessage = Pick<GenieMessage, "id" | "role" | "parts"> & { model: string | null };
type Talk = { id: string; saved: GenieMessage[] };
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
  // What somebody typed on the home page, or that they want to talk. The chat asks for it when it opens, and only once.
  const typed = useRef<Opening | null>(null);
  const first = useCallback(() => {
    const opening = typed.current;
    typed.current = null;
    return opening;
  }, []);
  async function visit(city: string, opening: Opening) {
    await request("/api/auth/guest", "POST", { city });
    typed.current = opening;
    await loadProfile();
  }

  if (problem)
    return (
      <main className="notice">
        <p className="problem" role="alert">
          {problem}
        </p>
        <button onClick={loadProfile}>Try again</button>
      </main>
    );
  if (profile === "loading")
    return (
      <main className="notice">
        <p className="quiet" role="status">
          Loading…
        </p>
      </main>
    );
  if (!profile) return <Landing onStart={visit} />;
  return <Table profile={profile} reloadProfile={loadProfile} first={first} />;
}

function Table({
  profile,
  reloadProfile,
  first,
}: {
  profile: Profile;
  reloadProfile: () => Promise<void>;
  first: () => Opening | null;
}) {
  const [talk, setTalk] = useState<Talk | null>(null);
  const [cart, setCart] = useState<Cart | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [models, setModels] = useState<Model[] | null>(null);
  const [provider, setProvider] = useState<string>();
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => setSaved(false), 5000);
    return () => clearTimeout(timer);
  }, [saved]);
  const [connecting, setConnecting] = useState(false);
  const [view, setView] = useState<View>("chat");
  const shape = useShape();
  // The same width as in the style sheet, where the cart and the map take the place of the chat.
  const narrow = useMedia("(max-width: 860px)");
  const orderId = orders[0]?.order_id ?? null;
  const habit = usualOrders(orders)[0];
  const order = useLiveOrder(orderId);

  const refresh = useCallback(() => {
    // Each part may fail on its own. The next tool call or a return to this window tries again.
    void request<Cart>("/api/cart").then(setCart, console.warn);
    void request<Order[]>("/api/orders").then(setOrders, console.warn);
  }, []);

  useEffect(() => {
    refresh();
    // An outside assistant may have changed the cart while this window was in the background.
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);
  useEffect(() => {
    void request<{ models: Model[] }>("/genie").then((answer) => setModels(answer.models), console.warn);
    // Only the newest load counts. A second empty chat would replace the first one, and lose what is being said in it.
    let current = true;
    request<{ conversation_id: string | null; messages: SavedMessage[] }>("/api/chat").then(
      ({ conversation_id: id, messages }) =>
        current &&
        setTalk(
          id
            ? {
                id,
                saved: messages.map(({ model, ...message }) => ({
                  ...message,
                  metadata: model ? { model } : undefined,
                })),
              }
            : newTalk(),
        ),
      () => current && setTalk(newTalk()),
    );
    return () => {
      current = false;
    };
  }, []);

  // Nobody has asked a visitor for a diet, and the API then excludes nothing. That is not "Non-veg".
  const diet = profile.is_guest && profile.diet === "nonveg" ? undefined : profile.diet;
  // An allergy told in the chat counts at once, and the cart knows it. "Default settings" beside it would be wrong
  // (M5).
  const avoids = cart?.avoiding_allergens ?? profile.allergens;
  // What a visitor says about their diet is saved from the chat, so it has to be read again.
  const onToolResult = () => {
    refresh();
    if (profile.is_guest) void reloadProfile();
  };
  const onAccount = async () => {
    await reloadProfile();
    refresh();
  };
  // On a wide screen the chat stays, and "chat" and "cart" look the same.
  // Somebody who is talking goes on talking in the new chat. Only "Stop" ends that.
  const talking = useRef(false);
  const onVoice = useCallback((on: boolean) => {
    talking.current = on;
  }, []);
  const carried = useRef(false);
  const opening = useCallback(() => {
    const goesOn = carried.current;
    carried.current = false;
    return first() ?? (goesOn ? { text: "", voice: true } : null);
  }, [first]);
  const startOver = () => {
    carried.current = talking.current;
    setTalk(newTalk());
    setView("chat");
  };
  const inCart = cart?.items.reduce((sum, item) => sum + item.quantity, 0) ?? 0;
  const onWay = order && isActive(order) ? order : null;
  const Settings = profile.is_guest ? AnonymousDialog : ProfileDialog;
  // What an answer depends on, beside the words it answers: where the food goes, and which model reads them.
  const tools = (
    <>
      {profile.is_guest ? (
        <Picker
          quiet
          label="Deliver in"
          icon={<Icon name="place" />}
          choices={CITY_CHOICES}
          value={profile.city}
          onChoose={(city) => void request("/api/profile", "PATCH", { city }).then(onAccount, console.warn)}
        />
      ) : (
        <button
          type="button"
          className="place"
          title={`Deliver to ${profile.address}`}
          onClick={() => setEditing(true)}
        >
          <Icon name="place" />
          <span>
            <span className="unseen">Deliver to </span>
            {profile.address}
          </span>
        </button>
      )}
      {models && models.length > 1 && (
        <Picker
          quiet
          label="Model that answers"
          icon={<Icon name="model" />}
          choices={modelChoices(models)}
          value={provider ?? models[0]!.provider}
          onChoose={setProvider}
        />
      )}
    </>
  );
  return (
    <div className="page" data-shape={shape} data-view={view}>
      <header>
        <h1>
          <img src="/map/lamp.svg" alt="" />
          <span>Twiggy Genie</span>
        </h1>
        <button className="new-chat" onClick={startOver}>
          <Icon name="new" />
          <span>New chat</span>
        </button>
      </header>
      <Sidebar
        shape={shape}
        narrow={narrow}
        view={view}
        onView={setView}
        inCart={inCart}
        arriving={onWay && onWay.minutes_remaining > 0 ? onWay.minutes_remaining : null}
        profile={profile}
        onProfile={() => setEditing(true)}
        onConnect={() => setConnecting(true)}
        onLogOut={() => void request("/api/auth/logout", "POST").finally(reloadProfile)}
      />
      <ul className={profile.is_guest ? "rules visitor" : "rules"} aria-label="What Genie keeps to">
        {profile.is_guest ? (
          <li className="me">
            <button onClick={() => setEditing(true)}>
              <Icon name="profile" />
              Anonymous
            </button>
          </li>
        ) : (
          <li>{profile.city}</li>
        )}
        {profile.is_guest && !diet && !avoids.length && !profile.budget && (
          <li className="defaults">Default settings</li>
        )}
        {diet && <li>{dietWords(diet)}</li>}
        {avoids.map((allergen) => (
          <li key={allergen}>no {allergen.replaceAll("_", " ")}</li>
        ))}
        {profile.budget && <li>{rupees(profile.budget)} budget</li>}
        {profile.is_guest && (
          <li className="log-in">
            <Link href="/login" className="button">
              Log in
            </Link>
          </li>
        )}
      </ul>
      {editing && (
        <Settings
          profile={profile.is_guest ? { ...profile, allergens: avoids } : profile}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            setSaved(true);
            void onAccount();
          }}
        />
      )}
      {/* Always there, because a screen reader only notices a change inside it. */}
      <p className="saved" role="status">
        {saved && <span>✓ Saved. Genie keeps to it from now on.</span>}
      </p>
      {connecting && <ConnectDialog onClose={() => setConnecting(false)} />}
      {talk ? (
        <Chat
          key={talk.id}
          conversationId={talk.id}
          saved={talk.saved}
          provider={provider}
          order={order}
          orders={orders}
          covered={editing || connecting}
          onVoice={onVoice}
          cart={cart}
          tools={tools}
          name={profile.is_guest ? null : profile.name}
          city={profile.city}
          visitor={profile.is_guest ? { city: profile.city, diet } : undefined}
          first={opening}
          onAccount={onAccount}
          usual={habit && habit.times_ordered > 1 ? habit.restaurant : undefined}
          onToolResult={onToolResult}
          onSend={() => setView("chat")}
          onTrack={() => setView("orders")}
        />
      ) : (
        <section className="chat" aria-busy />
      )}
      <aside key={view === "orders" ? "orders" : "cart"} aria-label={view === "orders" ? "Orders" : "Cart"}>
        {models?.length === 0 && (
          <p className="problem" role="alert">
            Genie has no LLM key yet. Add one to web/.env and restart.
          </p>
        )}
        {view === "orders" ? (
          <>
            {order && <OrderPanel key={order.order_id} order={order} />}
            <PastOrders
              orders={orders.filter((past) => past.order_id !== orderId)}
              cart={cart}
              first={!order}
              onAdded={(all) => {
                refresh();
                if (all) setView("cart");
              }}
            />
          </>
        ) : (
          <>
            {/* Food on its way comes first. On a small screen it has a place of its own. */}
            {onWay && !narrow && <OrderPanel key={onWay.order_id} order={onWay} />}
            <CartPanel cart={cart} onChanged={refresh} />
          </>
        )}
      </aside>
    </div>
  );
}
