"use client";
/**
 * The way around the page. One list in three shapes: a labelled sidebar on a laptop, a narrow rail on a
 * tablet, and a bar under the thumb on a phone. The reasons are in ARCHITECTURE.md, "Look and feel".
 */
import { useEffect, useState, type ReactNode } from "react";
import type { Profile } from "@/genie/types";

export type View = "chat" | "cart" | "orders";
export type Shape = "full" | "rail" | "bar";
export type Model = { provider: string; label: string };

/** Follows a media query. The page is only drawn in the browser, so there is always a window. */
export function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const media = matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [query]);
  return matches;
}

const KEY = "twiggy.sidebar";
/** Which shape fits, and on a wide screen the one this person chose. */
export function useShape(): { shape: Shape; toggle?: () => void } {
  const phone = useMedia("(max-width: 640px)");
  const wide = useMedia("(min-width: 1180px)");
  const [small, setSmall] = useState(() => {
    try { return localStorage.getItem(KEY) === "rail"; } catch { return false; } // Storage can be switched off.
  });
  function toggle() {
    setSmall(!small);
    try { localStorage.setItem(KEY, small ? "full" : "rail"); } catch { /* Then it holds until the page is closed. */ }
  }
  if (phone) return { shape: "bar" };
  return wide ? { shape: small ? "rail" : "full", toggle } : { shape: "rail" };
}

/** Our own line drawings, in the colour of the text beside them. */
const DRAWINGS = {
  new: "M12 5v14M5 12h14",
  chat: "M4 6.500C4 5 5 4 6.500 4h11C19 4 20 5 20 6.500v7c0 1.500-1 2.500-2.500 2.500H11l-4.500 4v-4C5 16 4 15 4 13.500zM8 8.500h8M8 11.700h5",
  cart: "M5 9h14l-1.300 9.200a2 2 0 0 1-2 1.800H8.300a2 2 0 0 1-2-1.800zM8.500 9c0-3 1.500-5 3.500-5s3.500 2 3.500 5M10 12.500v4M14 12.500v4",
  orders: "M6 3.500h12v17l-2-1.500-2 1.500-2-1.500-2 1.500-2-1.500-2 1.500zM9 8h6M9 11.500h6M9 15h3",
  connect: "M9 4v4M15 4v4M7 8h10v3a5 5 0 0 1-10 0zM12 16v4",
  model: "M12 3.500c.8 5 2.700 7 8 8.500-5.300 1.500-7.200 3.500-8 8.500-.8-5-2.700-7-8-8.500 5.300-1.500 7.200-3.500 8-8.500z",
  profile: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.500 20.500c.7-4 3.500-6 7.500-6s6.800 2 7.500 6",
  logout: "M14 4H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h7M10.500 12H20M16.500 8.500 20 12l-3.500 3.500",
  sidebar: "M5 4.500h14a1.500 1.500 0 0 1 1.500 1.500v12a1.500 1.500 0 0 1-1.500 1.500H5A1.500 1.500 0 0 1 3.500 18V6A1.500 1.500 0 0 1 5 4.500zM9.500 4.500v15",
};
export const Icon = ({ name }: { name: keyof typeof DRAWINGS }) => <svg className="icon" viewBox="0 0 24 24" aria-hidden><path d={DRAWINGS[name]} /></svg>;

type Props = {
  shape: Shape;
  /** On a small screen the chat, the cart and the orders take turns. On a wide one the chat is always there. */
  narrow: boolean;
  view: View;
  onView: (view: View) => void;
  inCart: number;
  /** Minutes until the food is there, while an order is on its way. */
  arriving: number | null;
  profile: Profile;
  onProfile: () => void;
  onConnect: () => void;
  onLogOut: () => void;
  models: Model[];
  provider?: string;
  onProvider: (provider: string) => void;
};

export function Sidebar({ shape, narrow, view, onView, inCart, arriving, profile, onProfile, onConnect, onLogOut, models, provider, onProvider }: Props) {
  const place = (to: View, words: string, badge?: ReactNode) => (
    <li><button aria-current={(narrow ? view : view === "orders" ? "orders" : "cart") === to || undefined} onClick={() => onView(to)}><Icon name={to} /><span>{words}</span>{badge}</button></li>
  );
  const picker = (
    <select aria-label="Model that answers" value={provider ?? models[0]?.provider} onChange={(event) => onProvider(event.target.value)}>
      {models.map((model) => <option key={model.provider} value={model.provider}>{model.label}</option>)}
    </select>
  );
  const chosen = models.find((model) => model.provider === provider) ?? models[0];
  const phone = shape === "bar";
  return (
    <nav className="side" aria-label="Main">
      <ul>
        {narrow && place("chat", "Chat")}
        {place("cart", "Cart", inCart > 0 && <b className="count">{inCart}<span className="unseen"> in it</span></b>)}
        {place("orders", "Orders", arriving !== null && <b className="count">{arriving}<span aria-hidden>m</span><span className="unseen"> minutes left</span></b>)}
        {phone && !profile.is_guest && <li><button popoverTarget="account"><Icon name="profile" /><span>Profile</span></button></li>}
      </ul>
      {/* A visitor has no profile, no assistants and nothing to log out of. "Log in" is at the top of the page. */}
      {phone ? !profile.is_guest && (
        // A native popover: Escape and a tap outside close it, with no code of ours. The entries only hide
        // it: opening a dialog already closes it, and a toggle would open it again on top.
        <div id="account" className="sheet" popover="auto" aria-label="Your account">
          <p><b>{profile.name}</b><span className="quiet">{profile.address}</span></p>
          <button popoverTarget="account" popoverTargetAction="hide" onClick={onProfile}><Icon name="profile" />Edit profile</button>
          <button popoverTarget="account" popoverTargetAction="hide" onClick={onConnect}><Icon name="connect" />Connect an assistant</button>
          {models.length > 1 && <label><Icon name="model" /><span>Model</span>{picker}</label>}
          <button popoverTarget="account" popoverTargetAction="hide" onClick={onLogOut}><Icon name="logout" />Log out</button>
        </div>
      ) : (
        <ul className="own">
          {!profile.is_guest && <li><button onClick={onConnect}><Icon name="connect" /><span>{shape === "full" ? "Connect an assistant" : "Assistants"}</span></button></li>}
          {/* The real menu lies unseen over the row, so it works like any other menu. */}
          {models.length > 1 && <li><label title={chosen?.label}><Icon name="model" /><span>Model{shape === "full" && <small>{chosen?.label}</small>}</span>{picker}</label></li>}
          {!profile.is_guest && <li><button onClick={onProfile}><Icon name="profile" /><span>Profile{shape === "full" && <small>{profile.name}, {profile.city}</small>}</span></button></li>}
          {!profile.is_guest && <li><button onClick={onLogOut}><Icon name="logout" /><span>Log out</span></button></li>}
        </ul>
      )}
    </nav>
  );
}
