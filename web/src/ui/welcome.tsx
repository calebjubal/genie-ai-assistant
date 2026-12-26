"use client";
/** What a visitor sees: the home page, and the login page with the sign-up in it (M1). */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { Profile } from "@/genie/types";
import { LogIn, SignUp } from "./account";
import { CITIES } from "./address";
import { messageOf, request } from "./request";
import { Scene } from "./scene";

const Brand = () => <h1><img src="/map/lamp.svg" alt="" />Twiggy Genie</h1>;

const Pitch = () => (
  <>
    <p className="promise">Say what you feel like eating.</p>
    <Scene />
    <ol className="how">
      <li><b>You ask</b> in your own words, like “spicy dosa under ₹300”.</li>
      <li><b>Genie checks</b> every dish against your diet and allergies.</li>
      <li><b>You say yes</b> to the items and the total. Only then is it ordered.</li>
    </ol>
  </>
);

const IDEAS = ["Something spicy under ₹300", "Dosa for breakfast", "Biryani for two"];

/** The home page for someone who is not logged in. They can start at once, and sign up when they order. */
export function Landing({ onStart }: { onStart: (city: string, text: string) => Promise<void> }) {
  const [city, setCity] = useState(CITIES[0]!);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  async function start(text: string) {
    if (!text.trim() || busy) return;
    setBusy(true);
    setProblem("");
    try {
      await onStart(city, text.trim());
    } catch (error) {
      setProblem(messageOf(error));
      setBusy(false);
    }
  }
  return (
    <div className="landing">
      <header>
        <Brand />
        <Link href="/login" className="button">Log in</Link>
      </header>
      <main>
        <p className="promise">Say what you feel like eating.</p>
        <Scene />
        <form className="start" onSubmit={(event) => { event.preventDefault(); void start(String(new FormData(event.currentTarget).get("text"))); }}>
          <select aria-label="City" value={city} onChange={(event) => setCity(event.target.value)}>{CITIES.map((name) => <option key={name}>{name}</option>)}</select>
          <input name="text" aria-label="Message to Genie" required maxLength={1000} placeholder="Spicy dosa under ₹300" autoComplete="off" />
          <button className="primary" disabled={busy}>Ask Genie</button>
          {problem && <p className="problem" role="alert">{problem}</p>}
        </form>
        <div className="ideas">{IDEAS.map((idea) => <button key={idea} disabled={busy} onClick={() => void start(idea)}>{idea}</button>)}</div>
        <p className="quiet">No account needed until you order. <Link href="/login?new">Create one now</Link></p>
      </main>
    </div>
  );
}

export function LoginPage({ startNew }: { startNew: boolean }) {
  const router = useRouter();
  const [isNew, setIsNew] = useState(startNew);
  // Not "push": the back button would lead someone who is logged in to a login form.
  const goHome = () => router.replace("/");
  useEffect(() => {
    // Someone who is logged in already has no use for this page. An error only means that they are not.
    request<Profile>("/api/profile").then((profile) => { if (!profile.is_guest) router.replace("/"); }, () => {});
  }, [router]);
  return (
    <main className={isNew ? "welcome new" : "welcome"}>
      <section>
        <Link href="/" className="brand"><Brand /></Link>
        <Pitch />
      </section>
      {isNew ? <SignUp onDone={goHome} onLogIn={() => setIsNew(false)} /> : <LogIn onDone={goHome} onSignUp={() => setIsNew(true)} />}
    </main>
  );
}
