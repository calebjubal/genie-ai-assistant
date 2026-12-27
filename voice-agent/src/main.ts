/**
 * Genie's ears and voice on LiveKit (bonus: voice).
 *
 * LiveKit carries the sound, decides when somebody has finished, and lets them speak in between.
 * Genie itself stays where it is, in the web app: this agent sends the words there and says what comes back.
 *
 * Start it here with "npm run dev". LiveKit Cloud runs it with "npm start" (see Dockerfile).
 */
import { fileURLToPath } from "node:url";
import { cli, defineAgent, inference, ServerOptions, voice, type JobContext, type JobProcess } from "@livekit/agents";
import { RoomEvent } from "@livekit/rtc-node";
import { Ears, type Turn } from "./ears.ts";
import { readFromPage, TOPIC, type FromAgent } from "./protocol.ts";

/**
 * Why Gemini hears: we gave eight recordings to seven models. It was the only one that wrote most Hinglish in Latin
 * letters and "moong phali se allergy" as that. Deepgram made "moong police" of it, which hides an allergy (M5).
 */
const HEARS = "google/gemini-3.5-transcribe-live";
/** The same voice as in the recorded sentences of the page, so Genie does not change its voice in between. */
const SPEAKS = { model: "google/gemini-3.8-flash-lite-tts", voice: "Aoede" } as const;

/** Words that a speech model does not expect. Mostly what people order, and what they are allergic to. */
const VOCABULARY = [
  "Genie",
  "Twiggy",
  "masala dosa",
  "idli",
  "medu vada",
  "sambar",
  "biryani",
  "paneer tikka",
  "kadai paneer",
  "dal makhani",
  "rogan josh",
  "gulab jamun",
  "rasmalai",
  "chaat",
  "pani puri",
  "dabeli",
  "kathi roll",
  "chettinad chicken",
  "peanut chikki",
  "Jain",
  "moongphali",
  "kaju",
  "badam",
  "doodh",
  "anda",
  "jhinga",
];

/** The free plan has 1,000 minutes a month. A tab that was forgotten must not use them up. */
const LONGEST_MS = 30 * 60_000;

/** Two names, so that a laptop never answers the visitors of the live site. */
const NAME = process.env.LIVEKIT_AGENT_NAME || (process.argv[2] === "dev" ? "genie-voice-dev" : "genie-voice");

/** At the usual level, the library writes down what people say. On the live site nobody needs to read that. */
const LOGS = process.argv[2] === "dev" ? "debug" : "error";

class Genie extends voice.Agent {
  readonly onTurn: (transcript: string) => void;
  constructor(onTurn: (transcript: string) => void) {
    super({ instructions: "You only hear and speak. Genie in the web app answers." });
    this.onTurn = onTurn;
  }
  override async onUserTurnCompleted(...[, message]: Parameters<voice.Agent["onUserTurnCompleted"]>): Promise<void> {
    this.onTurn(message.textContent ?? "");
    // There is no model here that could answer.
    throw new voice.StopResponse();
  }
}

export default defineAgent({
  prewarm: async (process: JobProcess) => {
    process.userData.vad = new inference.VAD({ model: "silero" });
  },
  entry: async (job: JobContext) => {
    await job.connect();
    const user = await job.waitForParticipant();
    const { room } = job;
    const tell = (message: FromAgent) =>
      room.localParticipant
        ?.publishData(new TextEncoder().encode(JSON.stringify(message)), {
          reliable: true,
          topic: TOPIC,
          destination_identities: [user.identity],
        })
        .catch((error: unknown) =>
          console.warn("The page did not get a message:", error instanceof Error ? error.message : error),
        );

    const ears = new Ears();
    const pass = (turn: Turn) => {
      if (turn.kind === "heard") void tell({ is: "heard", text: turn.text });
      if (turn.kind === "unclear") void tell({ is: "unclear" });
    };

    const session = new voice.AgentSession({
      vad: job.proc.userData.vad as inference.VAD,
      stt: new inference.STT({
        model: HEARS,
        modelOptions: { language_codes: ["en", "hi"], custom_vocabulary: VOCABULARY },
      }),
      tts: new inference.TTS({ ...SPEAKS, language: "en" }),
      transcriptionTimeout: 5_000,
      userAwayTimeout: null,
      turnHandling: {
        turnDetection: new inference.TurnDetector(),
        // Somebody who thinks aloud ("a dosa and… two idlis") needs a moment. Two turns would be two answers.
        // Not shorter than the 1.3 seconds the words need: after a small pause, the second half comes on its own.
        endpointing: { minDelay: 1_300, maxDelay: 3_000 },
        // Why not "adaptive", the default: it holds back what is said over Genie until it is sure. In our test
        // "Add one masala dosa to my cart" came out as "To my card". A lost "no peanuts" would be worse (M5).
        interruption: { mode: "vad", minDuration: 400, resumeFalseInterruption: true },
        preemptiveGeneration: { enabled: false },
      },
    });

    const { AgentSessionEventTypes: On } = voice;
    session.on(On.UserStateChanged, ({ newState }) => {
      if (newState === "speaking") ears.speaking();
      else ears.silent();
      void tell({ is: "hearing", on: newState === "speaking" });
    });
    session.on(On.UserTranscriptionTimeout, () => pass(ears.lost()));
    // The page then goes on with its own ears and voice, so a used up quota is no dead end.
    session.on(On.Close, () => job.shutdown("The session is over."));

    room.on(RoomEvent.DataReceived, (data, from, _kind, topic) => {
      if (topic !== TOPIC || from?.identity !== user.identity) return;
      const message = readFromPage(data);
      if (message?.do === "hush") session.interrupt({ force: true });
      if (message?.do !== "say") return;
      const { id, text, firm } = message;
      let failed = false;
      const wentWrong = ({ error }: voice.ErrorEvent) => {
        failed ||= error.type === "tts_error";
      };
      session.on(On.Error, wentWrong);
      const speech = session.say(text, { allowInterruptions: !firm, addToChatCtx: false });
      speech.addDoneCallback(() => {
        session.off(On.Error, wentWrong);
        void tell({ is: "said", id, cut: speech.interrupted, failed });
      });
    });

    // Nothing is recorded: neither the sound nor the words (see SAFETY.md).
    await session.start({
      agent: new Genie((transcript) => pass(ears.finished(transcript))),
      room,
      record: false,
      inputOptions: { participantIdentity: user.identity, textEnabled: false },
      outputOptions: { transcriptionEnabled: false },
    });
    await tell({ is: "ready" });
    const timer = setTimeout(() => job.shutdown("Long enough."), LONGEST_MS);
    job.addShutdownCallback(async () => clearTimeout(timer));
  },
});

cli.runApp(new ServerOptions({ agent: fileURLToPath(import.meta.url), agentName: NAME, logLevel: LOGS }));
