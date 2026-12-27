/**
 * What one turn of the user comes to: words, something unclear, or nothing (bonus: voice).
 *
 * Why its own file: a yes to an order hangs on it, and it can be tested without a microphone.
 */
export type Turn = { kind: "heard"; text: string } | { kind: "unclear" } | { kind: "nothing" };

const LONGEST = 1_000;
/** The end of a sentence may be written down only after the turn is closed. Later than this, it is no end of it. */
const LATE_MS = 5_000;

export class Ears {
  /** Whether a voice was heard since the last turn. */
  private voice = false;
  /** When the last voice fell silent. */
  private silentAt = -Infinity;

  speaking() {
    this.voice = true;
  }

  silent(now = Date.now()) {
    this.silentAt = now;
  }

  /** The words of a finished turn. */
  finished(transcript: string, now = Date.now()): Turn {
    const voice = this.voice;
    this.voice = false;
    const text = transcript.trim().slice(0, LONGEST);
    const words = /[\p{L}\p{N}]/u.test(text);
    if (voice) return words ? { kind: "heard", text } : { kind: "unclear" };
    // Words without a voice are what a model makes of a fan or a kettle. But not right after a voice: on the
    // live site "to my cart, please" came late and was thrown away. It could have been "but no peanuts" (M5).
    return words && now - this.silentAt <= LATE_MS ? { kind: "heard", text } : { kind: "nothing" };
  }

  /** A voice, and no words for it after a while. */
  lost(): Turn {
    const voice = this.voice;
    this.voice = false;
    return voice ? { kind: "unclear" } : { kind: "nothing" };
  }
}
