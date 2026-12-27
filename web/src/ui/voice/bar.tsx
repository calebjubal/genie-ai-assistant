/** Shows what the microphone is doing right now, and turns it off (bonus: voice). */
import type { useVoice } from "./use-voice";

type Voice = ReturnType<typeof useVoice>;

export const Microphone = () => (
  <svg className="icon" viewBox="0 0 24 24" aria-hidden>
    <path d="M12 3.500a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0v-5a3 3 0 0 0-3-3zM5.500 11.500a6.500 6.500 0 0 0 13 0M12 18v3M8.500 21h7" />
  </svg>
);

type Props = {
  voice: Voice;
  busy: boolean;
  /** What Genie says of itself right now, for the eyes. */
  line: string;
  /** Somebody is filling in personal details, so nothing is recorded. */
  form: boolean;
  /** Listens again before the form is finished. */
  onListen?: () => void;
};

export function VoiceBar({ voice, busy, line, form, onListen }: Props) {
  if (!voice.on)
    return voice.problem ? (
      <p className="note" role="alert">
        {voice.problem}
      </p>
    ) : null;
  const [state, words] =
    voice.talking && !voice.hearing
      ? ["talking", line || "Genie is speaking"]
      : voice.hearing
        ? ["hearing", "I hear you"]
        : busy
          ? ["still", "Genie is thinking"]
          : form
            ? ["still", "I wait while you fill in the form"]
            : voice.writing
              ? ["still", "Writing it down"]
              : ["open", voice.problem || "Listening"];
  return (
    <div className="voice" data-state={state}>
      <span className="twigs" aria-hidden>
        {[0, 1, 2, 3, 4].map((i) => (
          <i key={i} />
        ))}
      </span>
      <p>
        <b>{words}</b>
        <small>
          {voice.inRoom
            ? "LiveKit listens, Google Gemini writes it down and answers."
            : "Groq writes down what you say, Google Gemini answers."}{" "}
          Twiggy keeps only the text.
        </small>
      </p>
      {voice.talking && <button onClick={voice.skip}>Skip</button>}
      {form && !voice.talking && !busy && onListen && <button onClick={onListen}>Keep talking</button>}
      <button aria-label="Stop voice" onClick={() => voice.stop()}>
        Stop
      </button>
    </div>
  );
}
