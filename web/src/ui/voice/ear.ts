/**
 * Hears when somebody speaks, and cuts out just that (bonus: voice).
 *
 * Why here and not on the server: Whisper writes words for silence, and is sure of them. In our test
 * two silent seconds became a line of Turkish subtitles. So a recording without a voice never leaves the page.
 */
const RATE = 16_000;
/** Quieter than this is never speech, however quiet the room. */
const QUIETEST = 0.012;
/** Speech is this much louder than the room. */
const ABOVE_ROOM = 3.5;
/** A key press or a cup on the table is shorter. A short "yes" is longer. */
const VOICE_MS = 160;
/** A pause this long ends a sentence. Shorter, and people are cut off while they think. */
export const PAUSE_MS = 900;
const LONGEST_MS = 20_000;
/** Kept from before the first loud moment, because words begin softly. */
const LEAD_MS = 300;

export type Heard = {
  speaking: boolean;
  level: number;
  /** The finished sentence, once it is over. */
  said?: Float32Array;
};

const loudness = (piece: Float32Array) =>
  Math.sqrt(piece.reduce((sum, sample) => sum + sample * sample, 0) / piece.length);

export class Ear {
  private pieces: Float32Array[] = [];
  private room = 0.004;
  private quietest = 1;
  private started = false;
  private voice = 0;
  private quiet = 0;
  private length = 0;
  constructor(private readonly rate: number) {}

  /**
   * Forgets a sentence that has begun, for example because Genie starts to answer. What it knows about the room stays.
   */
  reset() {
    this.pieces = [];
    this.started = false;
    this.voice = this.quiet = this.length = 0;
    this.quietest = 1;
  }

  hear(piece: Float32Array): Heard {
    const level = loudness(piece);
    const ms = (piece.length / this.rate) * 1000;
    const needed = Math.max(QUIETEST, this.room * ABOVE_ROOM);
    this.pieces.push(piece.slice());
    this.length += ms;
    if (!this.started) {
      if (level < needed) {
        // The room is learned slowly, and only while nobody speaks.
        this.room += (level - this.room) * 0.05;
        while (this.length - ms > LEAD_MS) {
          this.pieces.shift();
          this.length -= ms;
        }
        return { speaking: false, level };
      }
      this.started = true;
    }
    // Once somebody speaks, a softer syllable still belongs to it.
    const loud = level >= needed * 0.6;
    if (loud) this.voice += ms;
    this.quiet = loud ? 0 : this.quiet + ms;
    this.quietest = Math.min(this.quietest, level);

    const speaking = this.voice >= VOICE_MS;
    if (!speaking && this.quiet > 300) {
      this.reset();
      return { speaking: false, level };
    }
    const tooLong = this.length >= LONGEST_MS;
    if (this.quiet < PAUSE_MS && !tooLong) return { speaking, level };
    const said = join(this.pieces);
    // A fan that was switched on would sound like endless speech. From now on it is part of the room.
    if (tooLong) this.room = Math.max(this.room, this.quietest);
    this.reset();
    return { speaking: false, level, said };
  }
}

function join(pieces: Float32Array[]): Float32Array {
  const all = new Float32Array(pieces.reduce((sum, piece) => sum + piece.length, 0));
  let at = 0;
  for (const piece of pieces) {
    all.set(piece, at);
    at += piece.length;
  }
  return all;
}

/**
 * A WAV file with 16,000 samples a second, which is what Whisper works with. Every browser can make it, unlike WebM.
 */
export function wav(sound: Float32Array, rate: number): ArrayBuffer {
  const step = rate / RATE;
  const count = Math.floor(sound.length / step);
  const file = new DataView(new ArrayBuffer(44 + count * 2));
  const text = (at: number, value: string) =>
    [...value].forEach((letter, i) => file.setUint8(at + i, letter.charCodeAt(0)));
  text(0, "RIFF");
  file.setUint32(4, 36 + count * 2, true);
  text(8, "WAVEfmt ");
  file.setUint32(16, 16, true);
  file.setUint16(20, 1, true); // Plain samples
  file.setUint16(22, 1, true); // One channel
  file.setUint32(24, RATE, true);
  file.setUint32(28, RATE * 2, true);
  file.setUint16(32, 2, true);
  file.setUint16(34, 16, true);
  text(36, "data");
  file.setUint32(40, count * 2, true);
  for (let i = 0; i < count; i++) {
    // The average of the samples in between. Taking only one of them would add a hiss.
    const from = Math.floor(i * step);
    const to = Math.max(from + 1, Math.floor((i + 1) * step));
    let sum = 0;
    for (let j = from; j < to; j++) sum += sound[j]!;
    file.setInt16(44 + i * 2, Math.max(-1, Math.min(1, sum / (to - from))) * 0x7fff, true);
  }
  return file.buffer as ArrayBuffer;
}
