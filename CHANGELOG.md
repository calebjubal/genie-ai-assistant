# Changelog

What changed in Twiggy Genie and why, newest first. The layout follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

There are no version numbers yet, so each section is one stage of the build. Codes such as M3 or G1 are the goals listed in the [README](README.md), and codes such as `bc070dc` are commits. Each commit message also says how the change was checked.

## Voice, and a second reading of everything: 2026-12-27

Everything below is on the live sites.

### Added
- **Voice ordering (bonus).** Press "Talk" and speak, also in Hinglish. Genie answers with a natural voice and listens again: Gemini 4 Live thinks, uses the tools and speaks in one model. Code makes sure that the order summary is said in full, and that "added" was really added. Without that model, the written Genie answers and the browser reads. A spoken yes has the same rules as a typed one, and is withdrawn if anything after it was not understood. The peanut allergy is now also found in the spellings speech recognition uses, such as "mungfali".
- **How to connect Claude Desktop (M3).** The README has the settings to copy. Claude Desktop placed an order on the live server with them.
- **Genie tells how the order is doing (bonus voice, G3).** While you talk with it, it says when the restaurant accepts, when the food is prepared, when a rider comes, when it is on its way, almost there, and at your location.
- **"Would you like to order anything else?" (M4).** Genie asks after every order, typed or spoken. If the model forgets, the page asks.
- **LiveKit hears you (bonus voice).** You can now interrupt Genie, and add something while it thinks. A small voice agent in `voice-agent/` runs on LiveKit Cloud. It hears and speaks, and cannot order. Gemini Live still gives the answers, because it starts to speak after 2 to 3 seconds. If LiveKit is away, or its free minutes are used up, the page hears by itself as before, in the middle of a conversation too. When the line comes back, so does LiveKit.

### Changed
- **Code that reads from top to bottom.** The agent's loop, the checks on spoken answers, the search and the chat page were long functions or files. They are now short, named steps. Nothing changed for users: the instructions for the model are the same letter by letter, and old and new code agreed on 400,000 test phrases about what counts as a yes.
- **One layout for all TypeScript and CSS.** Prettier makes it and every push checks it. The compiler now reports unused code as well.
- **Documents that match the code.** Every document was read against the code once more. Two tests that ARCHITECTURE.md named did not exist and were replaced by the real ones, and the eval results are easier to read.
- **A spoken conversation ends only with "Stop".** The microphone went off after 45 seconds without speech, even while somebody was typing, and also in another tab, after one failed recording and with a new chat. Now it waits and goes on. Nothing is recorded while somebody fills in a form or another tab is in front. When the sign-up form opens, Genie says so and keeps listening.
- **One message box for the home page and the chat (M4).** The words are on top, and below them where the food goes, which model answers, and one round button: "Talk" while the box is empty, "Send" once there is something in it. The cart, the rider, the microphone and the five seconds before an order lie in the same card.
- **Menus of our own.** The city and the model are chosen from a list in Twiggy's style, with a leaf beside the chosen line. The model has a readable name, and its menu moved from the sidebar to the message box. Firefox still opens its own list.
- **A visitor is anonymous, with default settings (M1).** Any food, no allergies, no budget. Press "Anonymous" to see and change them without an account.
- **Genie's steps grow on a branch (G1).** They use the brown branch, the leaves and the buds of the order tracker: a leaf is a finished step, a bud is one that runs, waits or was refused.
- **Restaurants keep their opening hours (M2, M5).** Only `is_open` counted before, so Claude Desktop could order at 1:21 in the morning from a kitchen that closes at 23:00. Search, menus, suggestions, the cart, the preview and the order now all follow `open_hours`, in India time. Restaurants with `is_open: false` stay closed at every hour. An empty search says when the first restaurant opens. The live site runs with `OPENING_HOURS=false` until judging is over, so that it can be tested at any hour.

### Removed
- **"Record intact" at the top of the chat.** It said that nobody had changed the audit log, which means nothing to somebody who is hungry. The log itself is still written and checked, and `GET /api/audit` shows it.

### Fixed
- **An allergy that was misheard is asked about (M5).** "Moongphali se allergy hai" was written down as "Police se allergy hai", and Genie gave medical advice. The API now reports an allergy without a food, and Genie can then only ask which food.
- **"Please" after an offer is acted on, and never answered with a false "added" (M4, M5).** After two suggestions, "Please." counted as a message that says nothing, so Genie had no tools and still said a dish was in the cart. It now keeps its tools after an offer. The check on such claims also covers turns without tools and changes that were refused.
- **The end of a sentence is no longer lost (bonus voice, M5).** On the live site the words of a sentence with a small pause can come in two parts. The second came after the turn was closed, and was thrown away as words without a voice. The agent now waits longer for it, and takes it even if it is late.
- **Hindi letters are read (M5).** "मुझे मूंगफली से एलर्जी है", typed or written by LiveKit, did not reach the code that keeps to an allergy. Now allergies and the diet are found in Hindi letters too, and "jhinga", "doodh" and "gehun" are known words.
- **"Haan, do kar do" is no plain yes (M3).** It means "yes, make it two", but counted as a yes to the order for one. Hindi words that add or change something are now noticed in both scripts.
- **A no comes with a dish that is possible (bonus voice, M4).** Asked for a dessert that nobody sells, the voice sometimes said only no. Code now asks once for one of the dishes the search listed.
- **"I have added it to your cart" after nothing but a search (bonus voice, M4).** The cart was empty. Code noticed such a sentence only if no tool had been called at all. Now a search does not count.
- **The name of a restaurant no longer answers a wish for a dish (M2, M4).** Nobody in Bengaluru sells biryani, but "biryani" found Rasmalai, because "Biryani Express 31" sells it. The same happened with "dosa" in Delhi and "chaat" in Pune. If the words are a dish in another city, the search now says that no restaurant here has it. "Biryani Express" still finds that restaurant.
- **No more advice to pay more for something nobody sells (M4).** "Dessert under 150" in Hyderabad made Genie suggest a bigger budget, although no restaurant there has a dessert. An empty search now says "at any price", and names a dish with its price that does suit the person.
- **One misheard word no longer hides a dish (M2, M4, M5).** "Gulab jam unto my cart" made Genie say that no restaurant in Bengaluru has Gulab Jamun. The search now names the word that no menu has, reads wrong spellings such as "dosha" and "biriyani", and lists the closest dishes. It never drops a word in silence, because in "vegan gulab jamun" that word is the wish. A different dish is offered, not put in the cart.
- **The sign-up form stays while it is filled in (M1, bonus voice).** Somebody who spoke and then clicked straight into the form lost it, with everything typed so far, because the sentence was sent and the form is hidden while Genie answers. The sentence now waits, and goes along when the account is ready or after a click outside the form.
- **Noise is no order any more (bonus voice, M5).** Two noisy seconds were written down as "Paneer tikka, idli, biryani, gulab jamun", which is the end of the hint that Whisper gets. Genie searched for it.
- **No old news about a cancelled order (bonus voice, G3).** "The restaurant has accepted your order" could still be waiting for its turn, and was said after the cancellation.
- **Spaces in what Genie says (bonus voice).** Google sometimes sends the written words in pieces without the space between them, such as "272 rupeesin total". They are put back, so the check for a false "added" sees whole words as well (M5).
- **An allergy told in the chat shows at the top (M5).** The cart and every search kept to it already, but the header listed only the profile.
- **Genie no longer waits for a model that has no quota left (M4).** Google allows 20 free requests a day for `gemini-3.8-flash`, and the live site used them up. Genie asked again every five minutes, and one message waited ten seconds for nothing. It now rests a model for as long as the provider says, and the two lite models that passed the evals answer first.
- **An empty search speaks for Twiggy only (M2, M3).** It said "No restaurant in Bengaluru offers this", and Claude Desktop passed that on about chicken biryani. It is now "No restaurant on Twiggy in Bengaluru has this on its menu", and every assistant is told to say it that way.
- **Assistants know that an order is accepted by itself (M3).** Claude Desktop told the user to check whether the restaurant accepts.
- **The home page offers only what the city has (M4).** "Biryani for two" was the first button in Bengaluru, where no restaurant on Twiggy sells any, and samosas and burgers are sold in no city.
- **Assistants no longer mistake the printed hours for a rule (M3).** The dataset decides with `is_open`, but the tools sent the hours along without a word about them. The server now explains both.

## Genie goes live: 2026-12-27

Everything below is on the live sites, with the database at migration `0005`.

### Added
- **Order first, sign up when it matters (M1, M4).** The home page takes your first message. Choose dishes and fill a cart without an account. When you order, Genie opens the sign-up form in the chat, filled in with what you wrote. The password goes into the form only, never to a model. Then comes a new summary, and your yes. Logging in there works too, and brings the cart and the chat along. Needs migration `0005`.
- **A home page that is a chat.** Genie speaks first, with ideas that fit the hour and a big message box that knows your city. Behind it and behind every chat lies a wallpaper of 25 food doodles of our own.
- **Sign-up in three short pages, on `/login` (M1).** Name, email and password, then food, then the address. The account is created after the last one. "Log in" is at the top right of the home page.
- **An address asked the way delivery apps ask it (M1).** First the spot: your current location, a search, or a map that moves under a fixed pin. Then the flat, the street and a landmark, each in its own field. The pin also picks the city. Signing up asks for the same. Your browser is asked for your location only after a click, and typing alone is enough. Needs migration `0004`.
- **A sidebar for every screen.** On a laptop it shows New chat, Cart, Orders, the assistants, the model, Profile and Log out, with labels. On a tablet it is a narrow rail, and on a phone a bar at the bottom. It replaces the "Menu" button, which hid the profile and the logout. The numbers on it are the dishes in the cart and the minutes until the food arrives.
- **Orders, with "Order again".** Earlier orders are listed, and one press puts the same dishes in the cart. Each is checked again, and one that is refused says why. It asks before it replaces a cart from another restaurant.
- **Your usual from each restaurant (G2).** "My usual from Dosa Co 25" now adds what you order most there. Before, Genie knew only one usual overall and guessed. A new chat offers it as the first button, once you have ordered the same thing twice.
- **Suggestions by hour and weather (bonus), as the MCP tool `get_suggestions`.** With a cart, it finds what goes with it in the same restaurant. Without one, it offers first ideas. The cart panel shows them with an "Add" button, and Genie mentions at most one side. The dataset has no drinks, so none are suggested.
- **Time to finish (M4).** Messages written close together become one, and Genie can be written to while it answers. After a yes there are five seconds to say "wait". Typing holds the order back.
- **A question before a cart is lost (M4).** A dish from another restaurant now brings two buttons: start a new cart, or keep this one. Code makes sure that the user was asked.
- **Tool names in the chat (G1).** Every step names its MCP tool, and a preview or an order shows the start of its id.
- A test that counts orders at every step and finds exactly one, after the confirmed yes (M3).
- **A simulated rider on a map (G3).** "Rider assigned" is now a step between "Being prepared" and "Out for delivery". The rider goes to the restaurant, picks up the food and brings it. The API still has the five statuses of the brief. A dotted curve links the restaurant and the home until pickup. Then the road appears, and its dark part shrinks as the rider gets closer. The rider and both pins are our own drawings. The map is a sketch, or a Google street map with live traffic when a key is set. If Google refuses the key, the sketch takes over; this was tried with a wrong key. A real Demo Key works too.
- **A pin for your home (M1).** With a Google key, the profile can find your typed address and lets you mark your home there. Delivery times use the pin. Moving the pin after a preview voids that preview.
- **Evals (M6).** `npm run eval` plays the 40 sample intents and 12 longer conversations against Genie, with a real model and the real tools. It counts success, broken rules, tool calls, time and cost. Code decides whether a conversation passed, not another model. The results are in the [README](README.md#eval-results).
- **Automatic checks.** A GitHub workflow runs tests, types, lint and the build on every push. The API tests are left out, because they need the dataset, which is not in this repository.
- **Shorter documents with one subject each:** [AGENT.md](AGENT.md), [SAFETY.md](SAFETY.md) and [JUDGES.md](JUDGES.md). ARCHITECTURE.md had grown too long to find anything in.
- This changelog.

### Changed
- **The sidebar is a strip of pictures.** It opens to words under the mouse or for the keyboard, over the chat, so nothing moves. Tablets and phones keep their words, because a finger cannot hover. The button that made it narrow is gone.
- Genie's answers are bubbles, so they stay easy to read on the wallpaper.
- No diet is chosen in advance when you sign up. Before, skipping it made you vegetarian.
- **The map follows the rider and comes closer (G3).** On the way home it keeps the rider and your home in view, and zooms in once every 200 metres. The bar above it says when the food arrives and how far away it is. In the last 500 metres your home gets a ring, and a line says that the rider is almost there. A tap opens a big map that can be moved. The streets now have the colours of the page, without shops and bus stops. `NEXT_PUBLIC_GOOGLE_MAP_ID` is gone: a key is enough.
- **Clover green, bark brown and a growing twig.** Clover green replaces blue, on the same warm off-white as before, with brown as the third colour. A twig is now the motif of the whole page: the rider's road, the steps Genie takes, the logo, and the order tracker, a brown branch that grows a leaf for every stage reached. Every text and outline was measured again for contrast.
- **A layout for every screen.** On phones and tablets a button switches between the chat and the cart with the map. Before, both were below the whole conversation. The newest message stays in view while an answer grows, when the phone is turned and when its keyboard opens. The header stays compact on small phones, and a phone on its side leaves room for the conversation.
- Only the open question says "needs you". Earlier ones are settled.
- **Dishes as cards.** Dishes that Genie names appear with price, time, rating, spice level and the veg mark, and a button to choose one. The numbers come from the tools, not from the model.
- **The cart can be edited by hand**, and ordered from a bar above the message box. A summary made before a change says so and offers a new one.
- **A window to connect Claude, Cursor and others**, with a token and settings ready to copy.
- A "Try again" button when no model answers. It never repeats steps that already ran.
- Easier to see and use: stronger outlines, larger fold-out lines on a phone, and a marked main area for screen readers. The line under an answer is now a plain sentence.
- The profile opens in a window over the page, which also works on a phone.
- **A clearer page.** The header is one row, and the model, profile and logout are in a menu. Finished tool steps fold into one line. Food on its way comes first, and past orders and old summaries are short. The sign-in page explains how Genie works.
- The dataset now lives in one git-ignored `data` folder, so a new dataset file cannot be committed by accident. `eeeedba`

### Fixed
- **The profile kept an address from another city (M1).** Changing Chennai to Pune left the street in Chennai, and an order would have shown it. The diets now have the names from the brief, saving gives an answer, and the profile says that an allergy outside the dataset can only be judged by a dish's name.

Found by an audit of the whole code, each with a test that failed before the fix:
- **An allergy of two words blocked nothing (M5).** "Cashew nuts" or "dairy products", in the profile, in a token or from an assistant, was stored as an unknown name, and the dish could be ordered. Phrases are now read word by word. Names that were saved wrongly work again without a change to the database.
- **An allergy said to Genie was forgotten after an order (M5).** It now lasts as long as the chat, also when the cart is emptied. A new chat with an empty cart starts fresh. For outside assistants it still ends with the order, and the tool now tells them to pass it again.
- **Search phrases that meant something else (M2).** "Under ₹1,000" was read as ₹1, "not spicy" as spicy, "within 2 hours" as ₹2, and "cheap dosa" found nothing. "Jain" in a search now holds for vegetarians too.
- **A dish could still be added twice (M4).** The guard against it was lifted when the API's answer got lost, or when another change was refused. Genie now looks at the cart first.
- **A question counted as permission to replace the cart (M4).** "How long would that take?" is no yes. It takes a yes, the new restaurant's name or clear words.
- **The minutes left stood still in the chat and in the phone's bar (G3).** The server now sends every minute, without asking the database.
- A step said "14 places found" when it was 14 dishes (G1).
- A button pressed while a very long message was waiting lost that message. It now follows in the next one.
- The order list took three queries per order and now takes the same few for any number. The page no longer downloads the whole audit log to show that it is intact.

Found while using it:
- "Something nice" gets one question again (M4). With the new tool at hand, models offered dishes without asking. Code now decides this case.
- Tool calls made at the same moment run in order. A suggestion had looked at the cart before the dish was in it.
- An allergy mentioned late no longer adds the same dish a second time.
- **An old order summary repeated as if it were new (M4).** A backup model answered "Order this" with a summary from earlier in the chat, for another dish. Nothing could be ordered from it, but it was wrong. The button now always runs the real check first, in code.
- "Make it two" was argued with when two dishes cost more than the usual budget (M4). A lighter model had used that budget as a limit for the whole order. It is a preference, and the instructions now say so.
- The GitHub workflow never got as far as the tests. Its download step was too old for the SHA-256 commit ids of this repository.
- The minutes left on an order now count down during the ride, not only when the status changes.
- A space before or after a dish id is ignored. A real model sent one, and the dish was reported as unknown.
- **Three habits the first eval run showed (M4).** When a request cannot be met, Genie now names one or two dishes with their prices. It shows the order right after adding a dish instead of asking whether to. It replies in the language of the latest message.

## Genie, the web agent: 2026-12-22

Worked locally with real models. Deployed on 2026-12-27.

### Added
- **The agent (M4, G2).** It uses the same MCP tools as any outside assistant. It can order only after a plain yes to the preview it just showed. Code enforces this, because a prompt can be talked out of a rule. `ff46103`
- **Switching between models.** If a provider fails or its quota runs out, the next one continues the same step, so nothing is added twice. `ff46103`
- **Saved conversations (M1, M5).** They come from the database, not the browser, because Genie decides from them whether it may order. An allergy mentioned in a message is noted before any model reads it. `c7e41b5`
- **The pages (M1, G1, G3):** login, chat, a trace of every tool call, cart and live order tracking. `ed04061`
- **Tests with a scripted model that misbehaves (M5).** A real model usually behaves, so it would rarely test the rules. `5bc9ad1`

### Fixed
Found in real conversations with Gemini:
- The same dish could be added twice in one message. Code now prevents it. `46ebf51`
- Genie lowered the quantity to fit a price limit. The quantity is now the user's to choose. `46ebf51`
- A repeated "yes" was not accepted after every model had been down. `46ebf51`
- "Order from Sweet Corner 85" found nothing, because "sweet" was read as "dessert". A full restaurant name now picks that restaurant. `a42501e`

## MCP server: 2026-12-22

Live at `/mcp`.

### Added
- **Nine typed tools (M3, M5):** the eight required ones and `update_cart_item`. Every rule stays in the Commerce API. An allergy it does not recognise is refused instead of silently ignored. `bc070dc`
- **Tool types exported from the API (M3).** A second copy written by hand would drift, so a test fails when the exported file is out of date. `cf09518`
- **Live checks (M1, M3, M5).** `npm run test:live` tests a running Twiggy with a real MCP client and a fresh user for each check, knowing only its address. `49d7b7e`

## Commerce API as its own service: 2026-12-22

Live, with interactive documentation.

### Added
- **A FastAPI service with its own Postgres database (M1, M2).** The Commerce API is one of three pieces and has to stand on its own. `df24981`
- **REST endpoints with a documentation page (M1, M2, G3).** A reader can follow an order, and try to break it, without installing anything. `46035e8`

### Changed
- **Every rule moved from TypeScript to Python (M1, M2, M3, M5).** The piece that owns the data should own the rules. 982 recorded answers of the old version were compared with the new one. `59bd97b`
- The Next.js app became a client that forwards `/api` to the service. `006fdf0`

### Fixed
- "Allergic to peanuts, and milk" lost the milk allergy. `59bd97b`

### Removed
- The TypeScript copy of the rules. Two copies of a safety rule would drift apart. `006fdf0`

## First Commerce API, inside Next.js: 2026-12-22

Replaced by the service above. Its design was kept.

### Added
- **Database tables (M1, M2, M3).** The database itself allows only one order for each confirmation. `2d487d2`
- **Guardrails in one place (M5).** Search, cart, preview and order use the same functions. `bdf061b`
- **Accounts and tokens (M1).** Tokens are stored only as hashes and always expire. An assistant's token cannot change the profile, or it could switch off its own guardrails. `37a80dd`, `890434a`
- **Search that explains itself (M2, M5).** An empty result says why and offers safe alternatives. Raw restaurant descriptions are never returned, because eight of them contain hidden instructions. `3a7edfa`
- **Ordering with a confirmation id (M2, M3, M5).** The id proves that this user saw this cart at this price. Totals above ₹2,000 need a second one. `e27e0d4`

## Design: 2026-12-22

### Added
- Architecture, data model and trade-offs, written before any code, because the hidden tests call the MCP server directly. `d091cbe`
- A README with setup, test logins, feature status and an AI usage log, and a settings template without keys. `05a6daf`, `9f07b3a`

### Changed
- Moved to Next.js on Vercel. Nothing runs there between requests, so an order's status is worked out when someone asks for it. `b763253`

## AI usage log

AI tools are used throughout this project. Each piece of work gets a row, including what the AI got wrong.

| Date | Tool | Used for | Human decisions | Corrections |
|---|---|---|---|---|
| 2026-12-22 | Claude Code (Claude Opus 5.6) | Analysed the dataset for traps and unanswerable intents. Proposed the build plan | Set the brief and asked for a plan before code | The first dessert count was wrong because the search pattern "ice" also matched "Rice". It was found and rerun |
| 2026-12-22 | Claude Code (Claude Opus 5.6) | Compared stack options against current documentation. Wrote ARCHITECTURE.md, the README and `.env.example` | Chose the documents and their contents, asked for reasons to be recorded in code and commits, and kept the dataset untouched | The first plan had two extra cart tools, now reduced to one. A polling simulator was dropped after checking the database's free-tier limits |
| 2026-12-22 | Claude Code (Claude Opus 5.6) | Compared FastAPI, Hono and Next.js options and updated the documents | Chose Next.js, the Vercel AI SDK, Vercel hosting and Neon, and asked for a switchable LLM provider | The first design assumed a server that never stops. The simulator, rate limits and status stream were redesigned for Vercel |
| 2026-12-22 | Claude Code (Claude Opus 5.6) | Studied four winning hackathon projects, then wrote the commerce core and its tests | Chose the four projects, and copyhold for the interface. Asked for the core to be built first | Tests exposed two bugs in the generated code: the audit check reported every trail as edited, and the word "constructor" crashed allergen lookup. The first check of the tests was also void, because parallel runs shared a cache. It was redone with a control run |
| 2026-12-22 | Claude Code (Claude Opus 5.6) | Moved the commerce core from Next.js to a separate FastAPI service with its own documentation | Asked for a separate FastAPI server and two deployments, so that each piece can be shown on its own. Kept the dataset out of git | The new version was compared with the old one on 982 recorded answers, with no differences. Porting exposed a bug in the old one: "allergic to peanuts, and milk" lost the milk allergy. Clicking through the docs page showed that its example refused every order; examples are now tested |
| 2026-12-22 | Claude Code (Claude Opus 5.6) | Deployed the API and the web app to Vercel, and built the MCP server | Chose the official TypeScript SDK for MCP, and approved the database and both deployments | Used the SDK alone, without the Vercel adapter that was planned. Breaking six protections one by one showed that one was not tested for every tool; the test now covers all three |
| 2026-12-22 | Claude Code (Claude Opus 5.6) | Built Genie: the agent loop, saved conversations, login, chat, cart and tracking | Asked for the copyhold look, a switchable provider, and one confirmation in code | An existing security test stopped a shortcut that would have let login tokens work as assistant tokens. Trying the page in a browser found a crash that no test had seen |
| 2026-12-22 | Claude Code (Claude Opus 5.6) | Tried Genie in real conversations with Gemini and fixed what went wrong | Supplied the Gemini key | A real model added the same dish twice, and cut "make it two" back to one to stay under a price limit. "Sweet Corner 85" was never found, because the search read "sweet" as "dessert". Repeated adds are now stopped in code, and a test looks up all 120 restaurants by name |
| 2026-12-22 | Claude Code (Claude Opus 5.6) | Built the evals and their judge, ran them on three models, and split the documents by subject | Named the repositories to learn from, and moved the dataset into one folder | The first run failed three intents: twice no concrete alternative was named, and one Hinglish message was answered in English. The instructions were corrected. Because they were tuned on these same intents, new requests may do slightly worse |
| 2026-12-22 | Claude Code (Claude Opus 5.6) | Added the simulated rider, the map and the home pin | Asked for live tracking with real traffic, and for the rider to be a visible step between preparing and delivery | The first version hid the rider inside "Being prepared" and had no step of its own. A real model had also sent a dish id with a space in front, which was refused as unknown; the space is now ignored |
| 2026-12-25 | Claude Code (Claude Opus 5.6) | Reworked the pages for phones, tablets and wide screens | Asked for a better design in several rounds, with our own drawings | On a phone, the cart had been left below the whole conversation. Trying an order there showed a backup model repeating an old summary; code now makes it check the cart first |
| 2026-12-25 | Claude Code (Claude Opus 5.6) | Added suggestions by hour and weather, a question before a cart is replaced, a pause before messages and orders, and tool names in the chat | Asked for each of these, for the suggestions to be an MCP tool, and for sides that the store really sells | The model called three tools at once, so the suggestion looked at a cart that was still empty; calls now run in order. With the new tool at hand, models stopped asking about "something nice". Two wordings did not help, so code now decides when to ask |
| 2026-12-26 | Claude Code (Claude Opus 5.6) | Restyled Genie in clover green around a growing twig, and redrew the logo | Chose clover green and the twig, and kept the earlier warm off-white as the second colour | The first version also turned the background green, which was changed back. The words in the menu had become invisible, white on white, and were found by opening every window once |
| 2026-12-26 | Claude Code (Claude Opus 5.6) | Compared the tracking pages of Swiggy, Zomato, Zepto, Blinkit and EatSure, then made the map follow the rider and zoom in, and drew the order tracker as a branch | Asked for the zoom, then for steps instead of a constant movement, named the five apps, and chose the brown branch and brown as the third colour | The map stopped following by itself, because the code mistook its own zoom for the user's. Watching a real ride showed it. The first version with steps took so long for each one that the map still never rested; a log of its movements showed that. Little is published about how these apps zoom, so the rules are ours |
| 2026-12-26 | Claude Code (Claude Opus 5.6) | Checked G1 to G3 against the brief and gave every restaurant its own "usual" | Asked whether all three were complete, with the wording of the brief | Genie knew one usual overall. Asked for the usual from another restaurant, it looked for the wrong dish there and offered a dearer one. The new eval passed that at first by luck, so it now compares the exact dish |
| 2026-12-26 | Claude Code (Claude Opus 5.6) | Audited the whole code for bugs and duplicates, then fixed what it found | Asked for the audit, and then for the fixes | "Cashew nuts" as an allergy blocked nothing, although every test passed: they only used single words. Nine bugs were first shown to fail and then fixed, each with a test |
| 2026-12-26 | Claude Code (Claude Opus 5.6) | Compared navigation in food apps and usability studies, then built the sidebar, the phone's bar and "Order again" | Asked for a sidebar with profile and logout, and the best design for laptops, tablets and phones | The selected row was invisible at first, because a style for the phone's sheet was stronger than intended. Looking at the page showed it, not a test |
| 2026-12-27 | Claude Code (Claude Opus 5.6) | Fixed the profile, then compared how delivery apps ask for an address and rebuilt that part | Asked for the profile to match M1, and for the address to work as in other apps | Scrolling past the map moved the pin by a kilometre, because the wheel zooms towards the mouse. Every test passed. It showed only when a saved position was compared with the one given |
| 2026-12-27 | Claude Code (Claude Opus 5.6) | Split sign-up into three pages on `/login`, and let visitors order through the chat | Asked for the pages, for the login button on the home page, and for Genie to collect the details in the chat when somebody orders without an account | The message typed on the home page got lost, because a second, empty chat replaced the first. Every test passed; trying it in a browser showed it. The progress bar of the sign-up pages also shared a style name with Genie's folded steps |
| 2026-12-27 | Claude Code (Claude Opus 5.6) | Made the home page the beginning of a chat, drew the food wallpaper, and turned the sidebar into a strip that opens on hover | Asked for a real chat assistant on the first page, food doodles as in WhatsApp, and a sidebar of pictures only | The first wallpaper stood in visible rows, so it was drawn again, closer and less regular. Genie also claimed to search 120 restaurants, which is the number for all six cities together |
| 2026-12-27 | Claude Code (Claude Opus 5.6) | Updated the live database, deployed the API and then the web app, and tried both as a visitor | Asked for the deployment, and entered the LLM keys in Vercel in person | The first upload failed, because it started from the wrong folder. Genie answered only after a second deployment, since a new key is not read by a version that is already running |
| 2026-12-27 | Claude Code (Claude Opus 5.6) and Claude Desktop | Tested the live MCP server, first with a script and then from Claude Desktop | Ran the conversation in Claude Desktop, and gave the "yes" in person | The first setup command changed a settings file that the app no longer reads. Claude Desktop reported an order at 01:21 from a restaurant with the hours 10:00 to 23:00. The order is right by the rule of the dataset, but nothing told the assistant so |
| 2026-12-27 | Claude Code (Claude Opus 5.6) | Corrected what assistants say about empty searches and new orders, and the ideas on the home page | Found both sentences while testing in Claude Desktop, and gave the right wording | The AI had invented the ideas on the home page without looking at the dataset. Biryani was offered where nobody sells it, and samosas and burgers are sold nowhere. A test now compares them with the dataset |
| 2026-12-27 | Claude Code (Claude Opus 5.6) | Restaurants take orders only within their own opening hours | Asked whether the brief wants orders at all times, and decided the rule: open restaurants keep their printed hours, and closed ones never take orders | It does not. The AI had let the printed hours count for nothing and told assistants so. Its first version of the fix was one break for all restaurants from 2 to 10 in the morning, which would still have sold food from closed kitchens after 23:00 |
| 2026-12-27 | Claude Code (Claude Opus 5.6) | Tested models answer first, and a model without quota is left alone until it resets | Asked why the first model did not answer on the live site | The AI had put the newest model first, although it has 20 free requests a day and no eval results, and had made Genie ask it again every five minutes. The live logs showed both |
| 2026-12-27 | Claude Code (Claude Opus 5.6) | Voice ordering, with speech in and speech out | Asked for it as the last bonus | The first filter dropped only the unclear part of a recording, so "yes, but no onions" could have become a plain "yes". Now one unclear part rejects all of it. The first spoken summary took 45 seconds, and is now shorter |
| 2026-12-27 | Claude Code (Claude Opus 5.6) | A natural voice: Gemini 4 Live thinks and speaks | Asked for a more human voice, and for a voice framework that also runs the LLM | In 2 of 4 tries the voice model said "added" without adding anything. A reminder next to the message fixed the tries that followed, and code now checks it. Its "thinking" mode never came back from "let me add that", so it is off |
| 2026-12-27 | Claude Code (Claude Opus 5.6) | Compared the message boxes of ChatGPT, Claude, Gemini and food apps, then built one box and one kind of menu for the whole site, and an anonymous profile for visitors | Asked to remove "record intact", for an anonymous profile with default settings, and for better menus and a better chat box | The new menus shared a style name with the map's pin, and were 240 pixels high in the first picture. On a phone the "Talk" button was cut off |
| 2026-12-27 | Claude Code (Claude Opus 5.6) | A spoken conversation that lasts until "Stop", spoken order updates, and "anything else?" after an order | Found that the voice stopped when a form appeared or after typing, and asked for the updates and the question | The first version of the voice counted only speech as a sign of life, so it switched off while somebody was typing. On the live site, spaces were missing between spoken words, and the AI measured how Google sends them before it chose the fix |
| 2026-12-27 | Claude Code (Claude Opus 5.6) | A search that forgives a misheard or misspelled word | Asked for the fix after a test of the live site showed the problem | The first instruction to Genie went too far: it put Kadai Paneer in the cart for "panner tikka" and said nothing. It now offers a different dish and waits. 16 sample intents were run again on two models, and all passed |
| 2026-12-27 | Claude Code (Claude Opus 5.6) | A restaurant's name no longer answers a wish for a dish, and an empty search names one that fits | Asked for the fix after the live check showed "biryani" finding desserts | Sample intent 34 (a dessert nobody in the city sells) failed on both models although no rule was broken: Genie offered "something else" and named nothing. The search now says it in its own sentence. The first model then passed 3 of 3, the backup model 1 of 5 |
| 2026-12-27 | Claude Code (Claude Opus 5.6) | LiveKit hears, with interruptions, and all 40 sample intents spoken in Chrome | Asked for LiveKit, and for every sample intent to be tried with it | The first version let LiveKit say the answers too, which took 4 to 23 seconds, so Gemini Live speaks again. LiveKit's default way to interrupt lost words. "Moongphali se allergy" was once heard as "police se allergy", and Genie gave medical advice: it now has to ask which food. An allergy in Hindi letters was not found by the API at all until the last spoken test |
| 2026-12-27 | Claude Code (Claude Opus 5.6) | Fixed two faults of the voice on the live site, then read all code and all documents once more | Asked for everything to be crystal clear before the submission | The end of a spoken sentence was lost, and Genie said "added" after "Please." with an empty cart. The code had functions of 90 lines without a description, and ARCHITECTURE.md named two tests that did not exist. Both had been written by the AI |
