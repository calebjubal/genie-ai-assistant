"use client";
/**
 * Where to deliver (M1), asked the way Indian delivery apps ask it: first the spot on the map,
 * then the door, the street and a landmark.
 *
 * Why in that order: the pin decides the delivery time and where the rider goes, and it also
 * tells us the city. The words are for the last few metres, which no map knows.
 *
 * The browser asks for the location only after a click. Everything also works without it,
 * without a map key, and by typing alone.
 */
import { useState } from "react";
import { Picker } from "./picker";
import type { AddressParts, Point, Profile } from "@/genie/types";
import { Field } from "./field";
import { hasMapKey, PinPicker, searchPlaces, type Found, type Spot } from "./map";
import { away } from "./trip";

/** The same centres as `CITIES` in the API, which has the last word. A test compares the two. */
export const CENTRES: Record<string, Point> = {
  Bengaluru: { lat: 12.968, lng: 77.587 },
  Mumbai: { lat: 19.059, lng: 72.878 },
  Delhi: { lat: 28.622, lng: 77.215 },
  Hyderabad: { lat: 17.389, lng: 78.48 },
  Chennai: { lat: 13.069, lng: 80.275 },
  Pune: { lat: 18.512, lng: 73.874 },
};
export const CITIES = Object.keys(CENTRES);
export const CITY_CHOICES = CITIES.map((city) => ({ value: city, words: city }));
/** A little less than the API allows, because the two measure distance slightly differently. */
const REACH = 39_500;
/** Laptops often guess from the network and are kilometres off. Such a guess may show an area, but not set a home. */
const EXACT = 300;

/** The city whose restaurants can deliver to this point. */
export const cityAt = (point: Point) => CITIES.find((city) => away(CENTRES[city]!, point) < REACH) ?? null;

type Typed = { flat: string; area: string; landmark: string };
const EMPTY: Typed = { flat: "", area: "", landmark: "" };
/** An older account has only one line. It goes under the street, and the door stays to be filled in. */
export const typedFrom = (saved?: Pick<Profile, "address" | "address_parts">): Typed =>
  saved?.address_parts
    ? { ...saved.address_parts, landmark: saved.address_parts.landmark ?? "" }
    : { ...EMPTY, area: saved?.address ?? "" };
const same = (a: Typed, b: Typed) => a.flat === b.flat && a.area === b.area && a.landmark === b.landmark;

/**
 * An address belongs to its city. A saved one must not go along to another, or an order would be sent to a street that
 * is not there.
 */
export function addressIn(
  city: string,
  typed: Typed,
  saved?: Pick<Profile, "city" | "address" | "address_parts">,
): Typed {
  if (!saved) return typed;
  if (city === saved.city) return same(typed, EMPTY) ? typedFrom(saved) : typed;
  return same(typed, typedFrom(saved)) ? EMPTY : typed;
}

/**
 * What the form sends. Without a door nothing about the address changed, because the form asks for one as soon as it
 * does.
 */
export function readAddress(form: FormData): { city: string; address_parts?: AddressParts; home?: Point } {
  const text = (name: string) => String(form.get(name) ?? "").trim();
  const [flat, area, landmark] = [text("flat"), text("area"), text("landmark")];
  return {
    city: text("city"),
    ...(flat && { address_parts: { flat, area, ...(landmark && { landmark }) } }),
    ...(text("lat") && { home: { lat: Number(text("lat")), lng: Number(text("lng")) } }),
  };
}

/** `profile` is what is saved. `start` is only a first guess for a new account, from what a visitor wrote. */
export function AddressFields({ profile, start }: { profile?: Profile; start?: { city?: string } & Partial<Typed> }) {
  const [city, setCity] = useState(profile?.city ?? start?.city ?? "Bengaluru");
  const [typed, setTyped] = useState(() =>
    start ? { flat: start.flat ?? "", area: start.area ?? "", landmark: start.landmark ?? "" } : typedFrom(profile),
  );
  const [pin, setPin] = useState<Point | null>(null);
  const [spot, setSpot] = useState<Spot | null>(null);
  const [noMap, setNoMap] = useState(!hasMapKey);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [words, setWords] = useState("");
  const [found, setFound] = useState<Found[]>([]);

  const here = city === profile?.city;
  const pinned = here && profile?.home_is_pinned;
  const untouched = here && !profile?.address_parts && same(typed, typedFrom(profile));

  function changeCity(next: string) {
    setCity(next);
    setTyped((old) => addressIn(next, old, profile));
  }
  /** Takes the point under the pin, and the city from it. */
  function take(point: Point): boolean {
    const there = cityAt(point);
    setPin(there ? point : null);
    if (!there)
      setNote(`Twiggy does not deliver there yet. It serves ${CITIES.slice(0, -1).join(", ")} and ${CITIES.at(-1)}.`);
    else {
      if (there !== city) changeCity(there);
      setNote("");
    }
    return there !== null;
  }
  function openMap() {
    setSpot(
      pin
        ? { point: pin, zoom: 17 }
        : pinned
          ? { point: profile!.home, zoom: 16 }
          : { point: CENTRES[city]!, zoom: 12 },
    );
    setNote("");
  }
  function locate() {
    if (!navigator.geolocation) return setNote("This browser cannot share a location.");
    setBusy(true);
    setNote("Looking for you. Your browser may ask first.");
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        setBusy(false);
        const point = { lat: coords.latitude, lng: coords.longitude };
        const metres = Math.round(coords.accuracy);
        if (!take(point)) return;
        if (!noMap) setSpot({ point, zoom: metres < EXACT ? 18 : 14 });
        if (metres < EXACT) {
          const then = noMap ? "Save to keep it." : "Move the map until the pin is on your building.";
          return setNote(`Found you, to about ${metres} metres. ${then}`);
        }
        setPin(null);
        setNote(
          noMap
            ? "Your device only knows the area, so no spot was set. The address below is enough."
            : "Your device only knows the area. Move the map until the pin is on your building.",
        );
      },
      (error) => {
        setBusy(false);
        const denied = error.code === GeolocationPositionError.PERMISSION_DENIED;
        const why = denied ? "Your browser did not share your location." : "Your location was not found.";
        const instead = noMap ? "The address below is enough." : "Use the map, or just type the address below.";
        setNote(`${why} ${instead}`);
      },
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 },
    );
  }
  async function search() {
    if (words.trim().length < 3) return;
    setBusy(true);
    setNote("");
    try {
      const elsewhere = CITIES.some((name) => words.toLowerCase().includes(name.toLowerCase()));
      const places = (await searchPlaces(`${words}, ${elsewhere ? "" : `${city}, `}India`)).filter(({ point }) =>
        cityAt(point),
      );
      setFound(places);
      if (!places.length) setNote("Nothing found. Try a street, a building or a landmark nearby, or move the map.");
    } catch (error) {
      console.warn(error);
      setNote("The search is not available. Move the map to your home instead.");
    } finally {
      setBusy(false);
    }
  }
  function choose({ point }: Found) {
    setFound([]);
    take(point);
    setSpot({ point, zoom: 18 });
    // Only the user's own words. Google's terms do not allow its text to be kept.
    setTyped((old) => (old.area ? old : { ...old, area: words.trim().slice(0, 120) }));
    setNote("Now move the map until the pin is on your building.");
  }
  function closeMap(keep: boolean) {
    if (!keep) setPin(null);
    setSpot(null);
    setFound([]);
    setNote("");
  }
  const part = (name: keyof Typed) => ({
    name,
    value: typed[name],
    onChange: (event: { target: { value: string } }) => setTyped({ ...typed, [name]: event.target.value }),
  });
  const stale = pinned && !pin && !same(typed, typedFrom(profile));
  const state = pin
    ? "✓ Pin set. The rider goes to it."
    : stale
      ? "The pin is still at your old spot. Move it if you have moved."
      : pinned
        ? "✓ Your home is on the map."
        : `No pin yet. Until then, delivery times count from the centre of ${city}.`;

  return (
    <>
      <Field label="City">
        <Picker
          name="city"
          choices={CITY_CHOICES}
          value={city}
          onChoose={(name) => {
            changeCity(name);
            closeMap(false);
          }}
        />
      </Field>
      <div className="locate">
        <button type="button" onClick={locate} disabled={busy}>
          <Target />
          Use my current location
        </button>
        {!noMap && !spot && (
          <button type="button" onClick={openMap}>
            {pin || pinned ? "Move the pin" : "Search or use the map"}
          </button>
        )}
      </div>
      <p className={`spot ${spot || note ? "" : stale ? "note" : pin || pinned ? "set" : "quiet"}`} role="status">
        {note || (spot ? "Move the map until the pin is on your building." : state)}
      </p>
      {spot && !noMap && (
        <div className="picker">
          <div className="search">
            <input
              type="search"
              aria-label="Search for your building, street or area"
              placeholder="Building, street or area"
              maxLength={120}
              value={words}
              onChange={(event) => setWords(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void search();
                }
              }}
            />
            <button type="button" onClick={() => void search()} disabled={busy}>
              Search
            </button>
          </div>
          {found.length > 0 && (
            <ul className="found">
              {found.map((place) => (
                <li key={place.id}>
                  <button type="button" onClick={() => choose(place)}>
                    <b>{place.name}</b>
                    <span className="quiet">{place.address}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <PinPicker
            spot={spot}
            onMove={take}
            onFail={() => {
              setNoMap(true);
              setSpot(null);
              setNote("The map is not available. The address below is enough.");
            }}
          />
          <div className="buttons">
            <button type="button" onClick={() => closeMap(false)}>
              Close the map
            </button>
            <button type="button" className="primary" disabled={!pin} onClick={() => closeMap(true)}>
              Confirm this spot
            </button>
          </div>
          <small className="quiet">The map is Google&apos;s. It sees what you search for and where the pin is.</small>
        </div>
      )}
      <Field label="Flat or house number, floor and building">
        <input
          {...part("flat")}
          required={!untouched}
          maxLength={80}
          autoComplete="address-line1"
          placeholder="4B, 2nd floor, Lotus Heights"
        />
      </Field>
      <Field label="Street and area">
        <input
          {...part("area")}
          required
          minLength={3}
          maxLength={120}
          autoComplete="address-line2"
          placeholder="12 Mount Road, Teynampet"
        />
      </Field>
      <Field label="Landmark (optional)">
        <input {...part("landmark")} maxLength={80} placeholder="Opposite the SBI bank" />
      </Field>
      {pin && (
        <>
          <input type="hidden" name="lat" value={pin.lat} />
          <input type="hidden" name="lng" value={pin.lng} />
        </>
      )}
    </>
  );
}

const Target = () => (
  <svg
    viewBox="0 0 24 24"
    width="18"
    height="18"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    aria-hidden="true"
  >
    <circle cx="12" cy="12" r="6.500" />
    <path d="M12 2v3.500M12 18.500V22M2 12h3.500M18.500 12H22" />
    <circle cx="12" cy="12" r="1.500" fill="currentColor" />
  </svg>
);
