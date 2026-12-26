"use client";
/** Sign-up, login and the profile (M1). The rules for each field are in the API, which also words the errors. */
import { useState, type FormEvent, type ReactNode } from "react";
import type { Point, Profile } from "@/genie/types";
import { openDialog } from "./dialog";
import { hasMapKey, PinMap } from "./map";
import { messageOf, request } from "./request";
import { Scene } from "./scene";

const DIETS = [["veg", "Veg"], ["nonveg", "Non-veg"], ["jain", "Jain"], ["eggetarian", "Eggetarian"]] as const;
/** The names of the brief (M1), and not the API's codes. */
export const dietWords = (diet: string) => DIETS.find(([value]) => value === diet)?.[1] ?? diet;
const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];
const ALLERGENS = ["peanut", "tree_nut", "dairy", "gluten", "soy", "egg", "shellfish"];

const Field = ({ label, children }: { label: string; children: ReactNode }) => <label className="field"><span>{label}</span>{children}</label>;

/** An address belongs to its city. A saved one must not go along to another, or an order would be sent to a street that is not there. */
export function addressIn(city: string, typed: string, saved?: Pick<Profile, "city" | "address">): string {
  if (!saved) return typed;
  if (city === saved.city) return typed || saved.address;
  return typed === saved.address ? "" : typed;
}

/** The profile of M1: address, diet, allergies and a default budget. Signing up asks for the same. */
export function ProfileFields({ profile, onPick }: { profile?: Profile; onPick?: (point: Point | null) => void }) {
  const other = profile?.allergens.filter((name) => !ALLERGENS.includes(name)).join(", ");
  const [city, setCity] = useState(profile?.city ?? "Bengaluru");
  const [address, setAddress] = useState(profile?.address ?? "");
  const moved = profile !== undefined && city !== profile.city;
  function changeCity(next: string) {
    setCity(next);
    setAddress(addressIn(next, address, profile));
    onPick?.(null); // A pin in the other city would be refused.
  }
  return (
    <div className="profile-fields">
      <section aria-labelledby="fields-food">
        <h3 id="fields-food">You and your food</h3>
        <Field label="Name"><input name="name" required maxLength={80} autoComplete="given-name" defaultValue={profile?.name} /></Field>
        <fieldset>
          <legend>Diet</legend>
          <div className="checks">
            {DIETS.map(([value, words]) => <label key={value}><input type="radio" name="diet" value={value} defaultChecked={value === (profile?.diet ?? "veg")} />{words}</label>)}
          </div>
        </fieldset>
        <fieldset>
          <legend>Allergies</legend>
          <div className="checks">
            {ALLERGENS.map((name) => (
              <label key={name}><input type="checkbox" name="allergens" value={name} defaultChecked={profile?.allergens.includes(name)} />{name.replace("_", " ")}</label>
            ))}
          </div>
          <Field label="Other allergies, separated by commas"><input name="other" maxLength={200} placeholder="sesame, mustard" defaultValue={other} aria-describedby="other-note" /></Field>
          {/* The dataset lists only the seven above. Saying nothing would promise a check that nobody can make. */}
          <small id="other-note" className="quiet">For these, Genie can only go by the name of a dish. Ask the restaurant too.</small>
        </fieldset>
        <Field label="Default budget in ₹ (optional)"><input name="budget" type="number" min={1} inputMode="numeric" placeholder="500" defaultValue={profile?.budget ?? ""} aria-describedby="budget-note" /></Field>
        <small id="budget-note" className="quiet">Searches stay under it unless you ask for more. A bigger order warns you first.</small>
      </section>
      <section aria-labelledby="fields-home">
        <h3 id="fields-home">Where to deliver</h3>
        <Field label="City"><select name="city" value={city} onChange={(event) => changeCity(event.target.value)}>{CITIES.map((name) => <option key={name}>{name}</option>)}</select></Field>
        <Field label="Address"><input name="address" required minLength={3} maxLength={200} autoComplete="street-address" placeholder="House, street and area" value={address} onChange={(event) => setAddress(event.target.value)} /></Field>
        {onPick && moved && <p className="note" role="status">Type your address in {city} and save. After that you can mark your home on the map.</p>}
        {onPick && !moved && hasMapKey && profile && <PinMap home={profile.home} pinned={profile.home_is_pinned} onPick={onPick} />}
      </section>
    </div>
  );
}

function readProfile(form: FormData) {
  const text = (name: string) => String(form.get(name) ?? "").trim();
  const other = text("other").split(",").map((word) => word.trim()).filter(Boolean);
  return {
    name: text("name"), diet: text("diet"), city: text("city"), address: text("address"),
    allergens: [...form.getAll("allergens").map(String), ...other],
    budget: text("budget") ? Number(text("budget")) : null,
  };
}

/** Runs a form, and shows what the API says if it refuses. */
function useForm(run: (form: FormData) => Promise<void>) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await run(new FormData(event.currentTarget));
    } catch (problem) {
      setError(messageOf(problem));
    } finally {
      setBusy(false);
    }
  }
  return { submit, busy, problem: error && <p className="problem" role="alert">{error}</p> };
}

export function Welcome({ onDone }: { onDone: () => void }) {
  const [isNew, setIsNew] = useState(false);
  const { submit, busy, problem } = useForm(async (form) => {
    const login = { email: form.get("email"), password: form.get("password") };
    await request(isNew ? "/api/auth/signup" : "/api/auth/login", "POST", isNew ? { ...login, ...readProfile(form) } : login);
    onDone();
  });
  return (
    <main className={isNew ? "welcome new" : "welcome"}>
      <section>
        <h1><img src="/map/lamp.svg" alt="" />Twiggy Genie</h1>
        <p className="promise">Say what you feel like eating.</p>
        <Scene />
        <ol className="how">
          <li><b>You ask</b> in your own words, like “spicy dosa under ₹300”.</li>
          <li><b>Genie checks</b> every dish against your diet and allergies.</li>
          <li><b>You say yes</b> to the items and the total. Only then is it ordered.</li>
        </ol>
      </section>
      <form onSubmit={submit} className="card">
        <h2>{isNew ? "Create an account" : "Log in"}</h2>
        <Field label="Email"><input name="email" type="email" required autoComplete="email" /></Field>
        <Field label={isNew ? "Password (10 characters or more)" : "Password"}><input name="password" type="password" required minLength={isNew ? 10 : 1} autoComplete={isNew ? "new-password" : "current-password"} /></Field>
        {isNew && <><p className="quiet">Genie and every connected assistant keep to the diet and allergies below. You can change them later.</p><ProfileFields /></>}
        {problem}
        <button className="primary" disabled={busy}>{isNew ? "Create account" : "Log in"}</button>
        <button type="button" className="link" onClick={() => setIsNew(!isNew)}>{isNew ? "I already have an account" : "Create an account"}</button>
      </form>
    </main>
  );
}

/** A window over the page, so the chat stays where it was. */
export function ProfileDialog({ profile, onSaved, onClose }: { profile: Profile; onSaved: () => void; onClose: () => void }) {
  const [pin, setPin] = useState<Point | null>(null);
  const { submit, busy, problem } = useForm(async (form) => {
    await request("/api/profile", "PATCH", { ...readProfile(form), ...(pin && { home: pin }) });
    onSaved();
  });
  return (
    <dialog ref={openDialog} onClose={onClose} aria-labelledby="profile-title" className="profile">
      <form onSubmit={submit}>
        <h2 id="profile-title">Your profile</h2>
        <p className="quiet">{profile.email && <>Logged in as {profile.email}. </>}Genie and every connected assistant keep to this.</p>
        <ProfileFields profile={profile} onPick={setPin} />
        {problem}
        <div className="buttons end-of-form"><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>Save</button></div>
      </form>
    </dialog>
  );
}
