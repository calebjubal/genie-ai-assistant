# The agent

How Genie works inside: the loop, the tools, the models and the limits. Its place in the whole system is in [ARCHITECTURE.md](ARCHITECTURE.md), and the rules it cannot break are in [SAFETY.md](SAFETY.md). Serves M4, G1 and G2.

## One turn

1. The API saves the message, limits how often a user can write, and notes any allergy in it.
2. Genie reads the profile, cart and past orders, and works out in code whether the message is a plain "yes" to the preview shown just before.
3. The model calls tools through a real MCP client, up to ten steps. It gets what any outside assistant gets.
4. The answer and its tool calls are saved before the stream ends, so a quick "yes" always finds its preview.

| File in `web/src/genie/` | Its one job |
|---|---|
| `door.ts` | Who may talk to Genie, on every route: one of our own pages, with a session |
| `agent.ts` | The loop: tools, steps, and what is refused before it reaches a tool |
| `signup.ts` | What a visitor wrote about themselves, and when the sign-up form opens |
| `consent.ts` | Whether this message is a "yes", and to which order |
| `prompt.ts` | What the model is told. No safety rule depends on it |
| `usual.ts` | "My usual", worked out from past orders |
| `live.ts` | One spoken turn: the model that thinks and speaks, and the checks on what it said |
| `hear.ts` | A recording written down by Whisper, when LiveKit is not there |
| `spoken.ts` | The words for the ear, above all the order summary |
| `models.ts` | Which model answers, and what happens when it cannot |
| `trace.ts` | The readable line for each tool call |
| `dishes.ts` | The dish cards under an answer: only dishes it names, with the numbers of the tools |
| `types.ts` | The shapes shared with the page |

## Ask or act

Genie asks one question when either is true:

1. The message refers to something that does not exist, such as "make it two" with an empty cart.
2. It gives nothing to search on: no dish, cuisine, taste, meal or price ("something nice").

Otherwise it acts and states its assumption. The model makes this choice, from the rule above and the real cart. Three clear cases are decided in code. The model then gets no tools for that message, so it can only ask:

| Case | Why in code |
|---|---|
| The cart is empty and the message holds only words such as "something", "nice" and "hungry" | Models told so in words searched for "nice food" instead |
| "Yes" to "Would you like to order anything else?" | It names no dish either |
| An allergy without a food in it, such as a misheard word | Guessing the food could hide a real allergy. See [SAFETY.md](SAFETY.md#a-spoken-yes) |

"Please" right after Genie has named dishes is not vague. It means one of them, so the tools stay.

It asks at most once per request: code notices when its last message was only a question, and tells it to act this time. If the answer is still vague, it proposes something and lets the user correct it.

**Another restaurant's cart.** An order comes from one restaurant. If the user picks a dish from another one, Genie asks whether to start a new cart, and the page shows both answers as buttons. Code removes `replace_cart` from the model's call until the user was asked and agreed, with a yes or by naming the new restaurant, or asked for a new cart in their own words. A question or a "hmm" is not an answer, so the cart stays.

**Sides.** With the first summary, Genie may mention one side from `get_suggestions`, as an offer and not as a second question. It never adds one by itself.

One request needs no choice. When a button on the page asks for the order summary, code makes `preview_order` the first step. A model once answered from an old summary in the chat instead.

## Tools

Genie has the ten MCP tools and, for a visitor, `start_sign_up`. That one only shows a form and calls nothing. It has no database access, no web access and no private way around a rule.

| Tool | Effect | What it cannot do |
|---|---|---|
| `search_restaurants`, `get_menu`, `get_suggestions`, `view_cart`, `track_order` | Reads | Show an unsafe dish as orderable, or return a restaurant's raw description |
| `add_to_cart`, `update_cart_item` | Changes the cart, can be undone | Add a dish that breaks diet, allergens, city or opening. Genie may add a dish only once per message, and replace another restaurant's cart only after the user agreed |
| `preview_order` | Issues a confirmation id | Order anything |
| `place_order` | Final | Run without a "yes" to the preview the user saw. The model is not even offered it otherwise |
| `cancel_order` | Final | Cancel once the restaurant is preparing the order |

**A visitor who orders.** The API refuses the preview with `ACCOUNT_NEEDED`. Genie then calls `start_sign_up` with what the visitor wrote about themselves, and the page shows the form under the answer. Three things are decided in code:

- The form opens on the refusal alone, so a model that forgets the tool blocks nobody.
- Only words the visitor really wrote are filled in, because a model may invent an email.
- After signing up or logging in, a new summary is the first step. The order still needs a yes.

`start_sign_up` is not an MCP tool. An outside assistant gets nothing that touches an account.

Calls that a model makes at the same moment run one after another. Otherwise a preview could look at the cart before the dish is in it.

## Models

The model is replaceable, so a provider running out of quota does not stop the demo.

| Way to switch | Used for |
|---|---|
| `LLM_PROVIDER` | The default |
| The model's menu in the message box | Comparing models by hand |
| `npm run eval -- --provider groq` | Comparing models on the same intents |
| `LLM_FALLBACKS` | Automatic switch when a provider fails |

Automatic switching follows three rules:

1. **It switches on provider failures only:** any error from the provider, such as a full quota, no first word within 10 seconds while a backup is waiting, or two malformed tool calls in a row.
2. **It never switches because a tool said no.** "This dish contains peanuts" is a correct answer, not a failure to retry with another model.
3. **It continues, it does not restart.** The next model receives the tool results so far, so nothing is added to the cart twice.

One provider can list several models, because a new model is often overloaded while its neighbours are not. A model that failed rests for five minutes, or for as long as its provider asks: Google says "try again in 11 hours" when the daily quota is used up. Otherwise every step of every message would wait for it first.

The chat shows which model answered. Automatic switching is off during evals, so each result belongs to one model.

## Limits

| Limit | Value | Why |
|---|---|---|
| Steps per message | 10, and the last must be an answer | A model that loops still ends with a sentence |
| Messages | 20 a minute for each user, and five new visitors a minute from one address | One user cannot use up the model quota |
| Spoken messages | 10 a minute for each user, up to 20 seconds each | The speech service takes few recordings a day |
| Waiting for the first word | 10 seconds with a backup, 30 without | A stuck provider should cost seconds, not the conversation |
| History | The last 20 messages | Enough for "swap the paneer", without paying for old ones |

## Voice

Voice is a second way in and out of the same agent. Nothing about ordering is decided here.

1. The page and a small voice agent (`voice-agent/`) meet in a room on LiveKit. LiveKit carries the sound, decides when somebody has finished, and lets them interrupt. The agent has Gemini 3.5 Transcribe write the words down and sends them to the page. It has no login, no tools and no language model, so nothing said to it can order anything.
2. Until the agent is there, and whenever it fails, the page hears by itself: it finds where somebody speaks and sends only that to `/genie/voice`, where Groq's Whisper writes it down (`web/src/ui/voice/ear.ts`, `web/src/genie/hear.ts`). Nobody has to press anything for the change.
3. The words go into the outbox like typed ones, and from there to Genie. Genie is told that its answer will be heard, so it names two dishes at most.
4. Gemini 4 Live thinks, calls the tools and speaks, all in one model, through the realtime connection of the AI SDK (`web/src/genie/live.ts`). The page plays the sound while it arrives. If somebody speaks meanwhile, it stops in the middle of the word, and goes on there if it was only a noise.
5. If that model does not answer, the written Genie takes over with the same tools, and the voice agent reads, in the same voice. Without LiveKit the browser reads (`web/src/ui/voice/aloud.ts`). Once a tool has run there is no takeover, because starting over could add a dish twice.

`prepareTurn` in `agent.ts` builds the tools, the limits and the instructions for both models. So the voice has no second way to an order.

The voice model is less careful than the written one, so after each answer code compares its words with what the tools really did:

| What it did in our tests | What the code does |
|---|---|
| Said "I've added it" without calling a tool, in 2 of 4 tries | Sends it back once to do it. A reminder next to every message made this rare |
| Said "I have added it to your cart" after nothing but a search | Tells it that the cart did not change, and has it done |
| Said the same when it had no tools and could only ask | Tells it that nothing was added, and has it ask |
| Said only that something is not to be had | Asks once for one or two dishes that the search listed |
| Said only a part of the order summary | Asks once for the exact words. If a part is still missing, the page reads the whole summary |

The same check covers a change that the API refused: the user then hears the refusal and its reason, and not "added".

Why another model writes down what you say, although Gemini Live could listen by itself: whether `place_order` is offered at all depends on your words, so they have to be known before the model starts.

Why the connection is on the server and not in the browser: the tools and the check for a yes are there. A page could leave them out.

Why LiveKit only hears, and Gemini Live still answers: we first let LiveKit say the finished text. The first word then came after 4 to 14 seconds, and in one case 23. Gemini Live speaks while it thinks, after 2 to 3 seconds.

Why Gemini writes the words down on LiveKit: we gave the same eight recordings to seven speech models. It was the only one that wrote most of the Hinglish in Latin letters. The API finds allergies in Hindi letters too, but the names of dishes are matched in Latin ones. Deepgram made "moong police" of "moongphali", which is peanut.

Why "vad" and not LiveKit's own "adaptive" way to interrupt: that one holds words back until it is sure. "Add one masala dosa to my cart", said over Genie, arrived as "To my card, please".

What keeps a misheard word from ordering is in [SAFETY.md](SAFETY.md#a-spoken-yes).

## Memory

Conversations are stored through the Commerce API, in the same database, and the browser sends only its new message. Two reasons: one service owns every table, and Genie decides whether it may order from what it really showed before, so a browser must not be able to supply that history. Assistants connected from outside cannot read these conversations.

"My usual" is worked out in code from past orders. The model does not guess it.
