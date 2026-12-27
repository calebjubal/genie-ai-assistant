"use client";
/** What a visitor sees: the home page, and the login page with the sign-up in it (M1). */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { Profile } from "@/genie/types";
import { LogIn, SignUp } from "./account";
import type { Opening } from "./chat";
import { CITIES, CITY_CHOICES } from "./address";
import { Composer } from "./composer";
import { FirstWords, greetingAt, Ideas, ideasAt } from "./greeting";
import { Picker } from "./picker";
import { messageOf, request } from "./request";
import { Scene } from "./scene";
import { Icon } from "./sidebar";

const Brand = () => (
  <h1>
    <img src="/map/lamp.svg" alt="" />
    Twiggy Genie
  </h1>
);

const Pitch = () => (
  <>
    <p className="promise">Say what you feel like eating.</p>
    <Scene />
    <ol className="how">
      <li>
        <b>You ask</b> in your own words, like “spicy dosa under ₹300”.
      </li>
      <li>
        <b>Genie checks</b> every dish against your diet and allergies.
      </li>
      <li>
        <b>You say yes</b> to the items and the total. Only then is it ordered.
      </li>
    </ol>
  </>
);

/** The home page for someone who is not logged in. They can start at once, and sign up when they order. */
export function Landing({ onStart }: { onStart: (city: string, opening: Opening) => Promise<void> }) {
  const [city, setCity] = useState(CITIES[0]!);
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  async function start(text: string, voice = false) {
    if ((!text.trim() && !voice) || busy) return;
    setBusy(true);
    setProblem("");
    try {
      await onStart(city, { text: text.trim(), voice });
    } catch (error) {
      setProblem(messageOf(error));
      setBusy(false);
    }
  }
  const hour = new Date().getHours();
  return (
    <div className="landing">
      <header>
        <Brand />
        <Link href="/login" className="button">
          Log in
        </Link>
      </header>
      <main>
        <h2>Say what you feel like eating.</h2>
        <FirstWords>
          {greetingAt(hour)}! I&apos;m Genie. Name a dish, a taste or a budget. I look through the restaurants in your
          city, keep out what you can&apos;t eat, and order only after your yes.
        </FirstWords>
        <Ideas ideas={ideasAt(hour, city)} busy={busy} onChoose={(text) => void start(text)} />
        <Composer
          big
          draft={draft}
          onDraft={setDraft}
          onSend={() => void start(draft)}
          onTalk={() => void start("", true)}
          disabled={busy}
          placeholder="Spicy dosa under ₹300, no peanuts"
          tools={
            <Picker
              quiet
              label="Deliver in"
              icon={<Icon name="place" />}
              choices={CITY_CHOICES}
              value={city}
              onChoose={setCity}
              disabled={busy}
            />
          }
        />
        {problem && (
          <p className="problem" role="alert">
            {problem}
          </p>
        )}
        <p className="later">
          No account needed until you order. <Link href="/login?new">Create one now</Link>
        </p>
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
    request<Profile>("/api/profile").then(
      (profile) => {
        if (!profile.is_guest) router.replace("/");
      },
      () => {},
    );
  }, [router]);
  return (
    <main className={isNew ? "welcome new" : "welcome"}>
      <section>
        <Link href="/" className="brand">
          <Brand />
        </Link>
        <Pitch />
      </section>
      {isNew ? (
        <SignUp onDone={goHome} onLogIn={() => setIsNew(false)} />
      ) : (
        <LogIn onDone={goHome} onSignUp={() => setIsNew(true)} />
      )}
    </main>
  );
}
