/**
 * What one turn of the user comes to: words, something unclear, or nothing (bonus: voice).
 *
 * Why its own file: a yes to an order hangs on it, and it can be tested without a microphone.
 */
export type Turn = { kind: "heard"; text: string } | { kind: "unclear" } | { kind: "nothing" };

const LONGEST = 1_000;

export class Ears {
  /** Whether a voice was heard since the last turn. */
  private voice = false;

  speaking() {
    this.voice = true;
  }

  /** The words of a finished turn. */
  finished(transcript: string): Turn {
    const voice = this.voice;
    this.voice = false;
    const text = transcript.trim().slice(0, LONGEST);
    // Words without a voice are what a model makes of a fan or a kettle.
    if (!voice) return { kind: "nothing" };
    return /[\p{L}\p{N}]/u.test(text) ? { kind: "heard", text } : { kind: "unclear" };
  }

  /** A voice, and no words for it after a while. */
  lost(): Turn {
    const voice = this.voice;
    this.voice = false;
    return voice ? { kind: "unclear" } : { kind: "nothing" };
  }
}
