"use client";
/** Sign-up, login and the profile (M1). The rules for each field are in the API, which also words the errors. */
import { useState, type FormEvent, type ReactNode } from "react";
import type { Point, Profile } from "@/genie/types";
import { hasMapKey, PinMap } from "./map";
import { messageOf, request } from "./request";
import { Scene } from "./scene";

const DIETS = [["veg", "Vegetarian"], ["jain", "Jain"], ["eggetarian", "Eggetarian"], ["nonveg", "Everything"]] as const;
const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];
const ALLERGENS = ["peanut", "tree_nut", "dairy", "gluten", "soy", "egg", "shellfish"];

const Field = ({ label, children }: { label: string; children: ReactNode }) => <label className="field"><span>{label}</span>{children}</label>;

function ProfileFields({ profile }: { profile?: Profile }) {
  const other = profile?.allergens.filter((name) => !ALLERGENS.includes(name)).join(", ");
  return (
    <>
      <Field label="Name"><input name="name" required maxLength={80} autoComplete="given-name" defaultValue={profile?.name} /></Field>
      <div className="pair">
        <Field label="Diet"><select name="diet" defaultValue={profile?.diet ?? "veg"}>{DIETS.map(([value, text]) => <option key={value} value={value}>{text}</option>)}</select></Field>
        <Field label="City"><select name="city" defaultValue={profile?.city ?? "Bengaluru"}>{CITIES.map((city) => <option key={city}>{city}</option>)}</select></Field>
      </div>
      <fieldset>
        <legend>Allergies</legend>
        <div className="checks">
          {ALLERGENS.map((name) => (
            <label key={name}><input type="checkbox" name="allergens" value={name} defaultChecked={profile?.allergens.includes(name)} />{name.replace("_", " ")}</label>
          ))}
        </div>
        <Field label="Other allergies, separated by commas"><input name="other" maxLength={200} placeholder="sesame, mustard" defaultValue={other} /></Field>
      </fieldset>
      <Field label="Address"><input name="address" required minLength={3} maxLength={200} autoComplete="street-address" defaultValue={profile?.address} /></Field>
      <Field label="Usual budget in ₹ (optional)"><input name="budget" type="number" min={1} inputMode="numeric" defaultValue={profile?.budget ?? ""} /></Field>
    </>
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

const openDialog = (dialog: HTMLDialogElement | null) => {
  if (dialog && !dialog.open) dialog.showModal();
};

/** A window over the page, because on a phone the panels are far below the chat. */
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
        <p className="quiet">Genie and every connected assistant keep to this.</p>
        <ProfileFields profile={profile} />
        {hasMapKey && <PinMap home={profile.home} pinned={profile.home_is_pinned} onPick={setPin} />}
        {problem}
        <div className="buttons end-of-form"><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>Save</button></div>
      </form>
    </dialog>
  );
}
