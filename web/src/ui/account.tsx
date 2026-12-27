"use client";
/** Sign-up, login and the profile (M1). The rules for each field are in the API, which also words the errors. */
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { Profile } from "@/genie/types";
import type { Known } from "@/genie/signup";
import { AddressFields, CITY_CHOICES, readAddress } from "./address";
import { openDialog } from "./dialog";
import { Field } from "./field";
import { Picker } from "./picker";
import { messageOf, request, RequestError } from "./request";

const DIETS = [
  ["veg", "Veg"],
  ["nonveg", "Non-veg"],
  ["jain", "Jain"],
  ["eggetarian", "Eggetarian"],
] as const;
/** The names of the brief (M1), and not the API's codes. */
export const dietWords = (diet: string) => DIETS.find(([value]) => value === diet)?.[1] ?? diet;
const ALLERGENS = ["peanut", "tree_nut", "dairy", "gluten", "soy", "egg", "shellfish"];

/** The API trims a name, so one of spaces only would be refused three pages later. */
const NameField = ({ saved }: { saved?: string }) => (
  <Field label="Name">
    <input
      name="name"
      required
      pattern=".*\S.*"
      title="your name"
      maxLength={80}
      autoComplete="given-name"
      defaultValue={saved}
    />
  </Field>
);

/** What Genie keeps to: diet, allergies and a default budget (M1). */
function FoodFields({
  profile,
  anonymous,
}: {
  /** Without a diet the API excludes nothing. That is "Anything", and not a diet somebody chose. */
  anonymous?: boolean;
  profile?: Partial<Pick<Profile, "diet" | "allergens" | "budget">>;
}) {
  const other = profile?.allergens?.filter((name) => !ALLERGENS.includes(name)).join(", ");
  return (
    <>
      <fieldset>
        <legend>Diet</legend>
        {/* Nothing is chosen for a new user. Somebody who skips a wrong guess would get wrong dishes (M5). */}
        <div className="checks">
          {DIETS.map(([value, words]) => (
            <label key={value}>
              <input type="radio" name="diet" value={value} required defaultChecked={value === profile?.diet} />
              {anonymous && value === "nonveg" ? "Anything" : words}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend>Allergies</legend>
        <div className="checks">
          {ALLERGENS.map((name) => (
            <label key={name}>
              <input
                type="checkbox"
                name="allergens"
                value={name}
                defaultChecked={profile?.allergens?.includes(name)}
              />
              {name.replace("_", " ")}
            </label>
          ))}
        </div>
        <Field label="Other allergies, separated by commas">
          <input
            name="other"
            maxLength={200}
            placeholder="sesame, mustard"
            defaultValue={other}
            aria-describedby="other-note"
          />
        </Field>
        {/* The dataset lists only the seven above. Saying nothing would promise a check that nobody can make. */}
        <small id="other-note" className="quiet">
          For these, Genie can only go by the name of a dish. Ask the restaurant too.
        </small>
      </fieldset>
      <Field label="Default budget in ₹ (optional)">
        <input
          name="budget"
          type="number"
          min={1}
          inputMode="numeric"
          placeholder="500"
          defaultValue={profile?.budget ?? ""}
          aria-describedby="budget-note"
        />
      </Field>
      <small id="budget-note" className="quiet">
        Searches stay under it unless you ask for more. A bigger order warns you first.
      </small>
    </>
  );
}

/** The whole profile on one page, to change any part of it. Signing up asks for the same in steps. */
export function ProfileFields({ profile }: { profile: Profile }) {
  return (
    <div className="profile-fields">
      <section aria-labelledby="fields-food">
        <h3 id="fields-food">You and your food</h3>
        <NameField saved={profile.name} />
        <FoodFields profile={profile} />
      </section>
      <section aria-labelledby="fields-home">
        <h3 id="fields-home">Delivery address</h3>
        <AddressFields profile={profile} />
      </section>
    </div>
  );
}

function readProfile(form: FormData) {
  const text = (name: string) => String(form.get(name) ?? "").trim();
  const other = text("other")
    .split(",")
    .map((word) => word.trim())
    .filter(Boolean);
  return {
    name: text("name"),
    diet: text("diet"),
    ...readAddress(form),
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
  return {
    submit,
    busy,
    clear: () => setError(null),
    problem: error && (
      <p className="problem" role="alert">
        {error}
      </p>
    ),
  };
}

const STEPS = ["Account", "Food", "Address"];

/** What a visitor has told Genie already. It is filled in, and they check it. */
export type Start = Known & { city?: string; allergens?: string[] };

/**
 * Signing up in three short pages. The account is created after the last one, in one request.
 *
 * Why not after the first: an account without a diet and allergies would let Genie suggest
 * dishes that nobody has checked for this person (M5).
 */
export function SignUp({ start, onDone, onLogIn }: { start?: Start; onDone: () => void; onLogIn: () => void }) {
  const [step, setStep] = useState(0);
  const title = useRef<HTMLHeadingElement>(null);
  const shown = useRef(step);
  const { submit, busy, clear, problem } = useForm(async (form) => {
    try {
      await request("/api/auth/signup", "POST", {
        email: form.get("email"),
        password: form.get("password"),
        ...readProfile(form),
      });
    } catch (error) {
      // The email is taken, and it is on the first page.
      if (error instanceof RequestError && error.status === 409) setStep(0);
      throw error;
    }
    onDone();
  });
  // A new page starts at its top, also for a screen reader.
  useEffect(() => {
    if (shown.current !== step) title.current?.focus();
    shown.current = step;
  }, [step]);
  function next(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // The browser would check all three pages at once, and cannot point at a field that is hidden.
    const fields = event.currentTarget.querySelectorAll<HTMLInputElement>(
      `[data-step="${step}"] input, [data-step="${step}"] select`,
    );
    const wrong = [...fields].find((field) => !field.checkValidity());
    if (wrong) return void wrong.reportValidity();
    if (step === STEPS.length - 1) return void submit(event);
    clear();
    setStep(step + 1);
  }
  // Every page stays in the form, so going back loses nothing.
  const page = (number: number) => ({ className: "step", "data-step": number, hidden: step !== number });
  return (
    <form onSubmit={next} noValidate className="card">
      <h2 ref={title} tabIndex={-1}>
        Create an account
        <span className="unseen">
          , step {step + 1} of {STEPS.length}: {STEPS[step]}
        </span>
      </h2>
      <ol className="stages" aria-hidden="true">
        {STEPS.map((name, number) => (
          <li key={name} className={number < step ? "done" : number === step ? "now" : ""}>
            <span>{number < step ? "✓" : number + 1}</span>
            {name}
          </li>
        ))}
      </ol>
      {problem}
      <div {...page(0)}>
        <NameField saved={start?.name} />
        <Field label="Email">
          <input
            name="email"
            type="email"
            required
            defaultValue={start?.email}
            maxLength={200}
            pattern="[^@\s]+@[^@\s]+\.[^@\s]+"
            title="an address like asha@example.com"
            autoComplete="email"
          />
        </Field>
        <Field label="Password (10 characters or more)">
          <input
            name="password"
            type="password"
            required
            pattern=".{10,}"
            title="10 characters or more"
            maxLength={200}
            autoComplete="new-password"
          />
        </Field>
        {start && <small className="quiet">This form goes straight to Twiggy. Genie never sees your password.</small>}
      </div>
      <div {...page(1)}>
        <p className="quiet">Genie and every connected assistant keep to this. You can change it later.</p>
        <FoodFields profile={start} />
      </div>
      <div {...page(2)}>
        <AddressFields start={start} />
      </div>
      <div className="turn">
        {step > 0 && (
          <button
            type="button"
            onClick={() => {
              clear();
              setStep(step - 1);
            }}
          >
            Back
          </button>
        )}
        <button className="primary" disabled={busy}>
          {step === STEPS.length - 1 ? "Create account" : "Next"}
        </button>
      </div>
      {step === 0 && (
        <button type="button" className="link" onClick={onLogIn}>
          I already have an account
        </button>
      )}
    </form>
  );
}

export function LogIn({ onDone, onSignUp }: { onDone: (cartKept: boolean) => void; onSignUp: () => void }) {
  const { submit, busy, problem } = useForm(async (form) => {
    const { cart_kept } = await request<{ cart_kept: boolean }>("/api/auth/login", "POST", {
      email: form.get("email"),
      password: form.get("password"),
    });
    onDone(cart_kept);
  });
  return (
    <form onSubmit={submit} className="card">
      <h2>Log in</h2>
      <Field label="Email">
        <input name="email" type="email" required autoComplete="email" />
      </Field>
      <Field label="Password">
        <input name="password" type="password" required autoComplete="current-password" />
      </Field>
      {problem}
      <button className="primary" disabled={busy}>
        Log in
      </button>
      <button type="button" className="link" onClick={onSignUp}>
        Create an account
      </button>
    </form>
  );
}

/** A window over the page, so the chat stays where it was. */
export function ProfileDialog({
  profile,
  onSaved,
  onClose,
}: {
  profile: Profile;
  onSaved: () => void;
  onClose: () => void;
}) {
  const { submit, busy, problem } = useForm(async (form) => {
    await request("/api/profile", "PATCH", readProfile(form));
    onSaved();
  });
  return (
    <dialog ref={openDialog} onClose={onClose} aria-labelledby="profile-title" className="profile">
      <form onSubmit={submit}>
        <h2 id="profile-title">Your profile</h2>
        <p className="quiet">
          {profile.email && <>Logged in as {profile.email}. </>}Genie and every connected assistant keep to this.
        </p>
        <ProfileFields profile={profile} />
        {problem}
        <div className="buttons end-of-form">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={busy}>
            Save
          </button>
        </div>
      </form>
    </dialog>
  );
}

/**
 * What Genie goes by without an account. Nobody has to say who they are, so there is no name and no address
 * here: the settings start at their defaults, last as long as the visit, and can be changed like any others.
 */
export function AnonymousDialog({
  profile,
  onSaved,
  onClose,
}: {
  profile: Profile;
  onSaved: () => void;
  onClose: () => void;
}) {
  const [city, setCity] = useState(profile.city);
  const { submit, busy, problem } = useForm(async (form) => {
    const { diet, allergens, budget } = readProfile(form);
    // Only a new city is sent. The API moves the visitor to the centre of it.
    await request("/api/profile", "PATCH", { diet, allergens, budget, ...(city !== profile.city && { city }) });
    onSaved();
  });
  return (
    <dialog ref={openDialog} onClose={onClose} aria-labelledby="anonymous-title">
      <form onSubmit={submit}>
        <h2 id="anonymous-title">You are anonymous</h2>
        <p className="quiet">
          You start with the default settings: any food, no allergies, no budget. Whatever you change here, Genie keeps
          to for this visit. It asks who you are only when you order.
        </p>
        <Field label="City">
          <Picker choices={CITY_CHOICES} value={city} onChoose={setCity} />
        </Field>
        <FoodFields profile={profile} anonymous />
        {problem}
        <div className="buttons end-of-form">
          <Link href="/login" className="button">
            Log in
          </Link>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={busy}>
            Save
          </button>
        </div>
      </form>
    </dialog>
  );
}
