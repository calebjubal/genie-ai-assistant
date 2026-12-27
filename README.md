# Twiggy Genie

Order food from any AI assistant, over MCP.

Twiggy is a food delivery app in six Indian cities. This project lets a user say "something spicy under ₹300 in 30 minutes, no peanuts, I'm vegetarian" in any MCP-capable assistant, or in Twiggy's own chat, and get a correct and safe order.

| Piece | What it does | Individual goal | Runs in |
|---|---|---|---|
| **Commerce API** | Restaurants, menus, carts, orders, an order simulator and every safety rule | Correct data and rules, provable without an LLM | [commerce-api/](commerce-api), FastAPI |
| **MCP server** | The same actions as MCP tools at `/mcp`, one bearer token per user | Any MCP client can order safely, even a careless one | [web/](web), Next.js |
| **Genie** | Twiggy's own web chat, built on those MCP tools | Understand people, ask only when needed, never order without a "yes" | [web/](web), Next.js |

There are two deployments on Vercel, `commerce-api` and `web`, and one Neon Postgres database. A small voice agent on LiveKit Cloud can be added for people who talk to Genie.

| Read | For |
|---|---|
| [JUDGES.md](JUDGES.md) | Checking it yourself in ten minutes |
| [AGENT.md](AGENT.md) | How Genie works inside: loop, tools, models, limits |
| [SAFETY.md](SAFETY.md) | Every safety rule, where it lives and which test proves it |
| [CHANGELOG.md](CHANGELOG.md) | What changed at each stage, and why |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Design, diagrams, data model and trade-offs |

| Live | Address |
|---|---|
| **API documentation**, where you can place an order in a minute | https://commerce-api-mauve.vercel.app/docs |
| **Web app**, the address to test against. It serves Genie, `/api/eval/token` and `/mcp` | https://web-ebon-two-32.vercel.app |

> **Current state: all three pieces are live.** Genie, the chat, answers on the web address above, the MCP server is at `/mcp` there, and the API has interactive documentation at `/docs`. In the [evals](#eval-results), one model passed all 52 test conversations without breaking a rule. [Feature status](#feature-status) is the source of truth.

- [Setup](#setup)
- [Test logins](#test-logins)
- [Get an MCP test token](#get-an-mcp-test-token)
- [MCP tools](#mcp-tools)
- [Feature status](#feature-status)
- [Eval results](#eval-results)
- [Dataset](#dataset)
- [How changes are documented](#how-changes-are-documented)
- [AI usage log](#ai-usage-log)

## Setup

You need:

- [uv](https://docs.astral.sh/uv/), which installs Python 3.14 if it is missing
- Node 24
- **The dataset.** It is not in this repository. Copy the supplied `restaurants.json`, `dishes.json` and `intents.json` into a folder called `data`, next to this file. Git ignores that folder

You do not need Docker or a database account. Without `DATABASE_URL`, the API runs its own private Postgres server from `commerce-api/.data/`.

**1. The Commerce API**

```sh
git clone https://github.com/calebjubal/genie-ai-assistant.git
cd genie-ai-assistant/commerce-api
cp .env.example .env
uv sync
uv run python -m scripts.setup_db
uv run uvicorn app.main:app --reload
```

Open http://localhost:8000/docs. The page walks you through an order in one minute.

**2. The web app**, in a second terminal

```sh
cd genie-ai-assistant/web
cp .env.example .env
npm install
npm run dev
```

Open http://localhost:3000 and tell Genie what you feel like. You need an account only to order: Genie asks for it in the chat, or use "Log in" at the top right with a [test login](#test-logins). To talk to Genie, put one LLM key in `web/.env` first. A free one from [Google AI Studio](https://aistudio.google.com/apikey) goes into `GOOGLE_GENERATIVE_AI_API_KEY`. The web app also forwards `/api` to the Commerce API, so everything below works on either address.

| Command | Folder | Purpose |
|---|---|---|
| `uv run python -m scripts.setup_db` | `commerce-api` | Create the tables, load the dataset and create the demo users. Safe to repeat |
| `uv run pytest` | `commerce-api` | All API and safety tests, in about a minute. No account or LLM key needed |
| `uv run mypy` and `uv run ruff check` | `commerce-api` | Check types and style |
| `uv run alembic revision --autogenerate -m "..."` | `commerce-api` | Create a migration after changing `app/db/models.py` |
| `npm test` and `npm run typecheck` | `web`, `voice-agent` | Web tests, Genie's included, and types. Needs no running API and no LLM key |
| `npm run test:live` | `web` | 30 checks over MCP against a running Twiggy, as the hidden tests would. `TWIGGY_URL` picks the address, and the default is http://localhost:3000. At night in India the Commerce API needs `OPENING_HOURS=false`, or orders are refused |
| `npm run eval` | `web` | Hold 53 real conversations and score them. Needs a running Commerce API and an LLM key. `--model` picks the model, `--rpm` keeps to a quota, `--resume` continues a stopped run. Run the API with `OPENING_HOURS=false`, so that the hour does not change the result |
| `npm run eval:report` | `web` | Write the saved results into this file |
| `uv run python -m scripts.export_tool_schemas` | `commerce-api` | Update the MCP tool types after changing `app/schemas.py`. A test fails if this is forgotten |

### Environment variables

Each deployment has its own file, which explains every variable: [commerce-api/.env.example](commerce-api/.env.example) and [web/.env.example](web/.env.example). Both work unchanged on your own computer. Never commit `.env`.

The rider's map needs no key: it draws a simple sketch. For a real street map with live traffic, put a Google Maps key in `NEXT_PUBLIC_GOOGLE_MAPS_KEY` in `web/.env` and restart. `web/.env.example` says where to get a free one for testing.

### Switching the LLM provider

Gemini is the default. Groq and OpenRouter are alternatives, for when a model handles tools badly or a quota runs out.

| How | Effect |
|---|---|
| `LLM_PROVIDER=groq` in `.env` | Changes the default |
| The menu with the model's name in the message box | Changes it for that conversation |
| `npm run eval -- --provider groq` | Runs the evals on that provider |
| `LLM_FALLBACKS=groq,openrouter` | Switches automatically if a provider fails |

A provider without a key is skipped. A guardrail refusal never triggers a switch.

`GOOGLE_MODEL`, `GROQ_MODEL` and `OPENROUTER_MODEL` can each list several models. The next one answers if the first is overloaded, and a model that failed rests for five minutes, or for as long as its provider asks.

**Gemini's free tier is small.** On 2026-12-22 Google allowed 20 requests a day for `gemini-3.8-flash` and for `gemini-3-flash-preview`, and one message to Genie takes two to five. So `gemini-3.5-flash-lite` and `gemini-3.1-flash-lite` answer first, which are also the Gemini models we have evals for. For regular use, add a Groq or OpenRouter key too, or turn on billing at Google.

### Deployment

Both projects are deployed from this repository, at the addresses above. They were uploaded with the Vercel CLI, so a push to GitHub does not update them. [Update a live copy](#update-a-live-copy) has the order that is safe. To set up your own copy:

1. **Database.** Create a Neon project in Singapore, the region both deployments use. Added through the Vercel Marketplace, it gives the API project its connection strings by itself. Copy the pooled and the direct one.
2. **Fill it from your computer.** In `commerce-api/.env`, set `DATABASE_URL` and `DATABASE_URL_UNPOOLED`, then run `uv run python -m scripts.setup_db`. The dataset is never uploaded to Vercel or GitHub.
3. **Create two Vercel projects** and set their variables:

| Vercel project | Root directory | Variables |
|---|---|---|
| Commerce API | `commerce-api` | `DATABASE_URL`, `PROXY_SECRET`, and `WEB_ORIGINS` with the address of the web project |
| Web app | `web` | `COMMERCE_API_URL` with the address of the API project, and the same `PROXY_SECRET`. For Genie also `GOOGLE_GENERATIVE_AI_API_KEY` or another LLM key, `GOOGLE_MODEL` and `LLM_FALLBACKS`, as in `web/.env.example` |

4. **Voice agent, optional.** It runs on [LiveKit Cloud](https://cloud.livekit.io/), whose free plan is enough. Put `LIVEKIT_URL`, `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` into the web project. Then log in with the `lk` command line tool and run `lk agent create` in `voice-agent`, and `lk agent deploy` after a change.
5. **Check.** `/api/health` on the web address should report 120 restaurants and 3,000 dishes. That proves both deployments and the database work together. Then ask Genie for a dish, which proves the LLM key.

#### Update a live copy

1. **Database first**, with `uv run python -m scripts.setup_db` as in step 2 above. Our migrations only add tables and columns, so the running version keeps working.
2. **Then the API, then the web app**, because the web app may need an endpoint that only the new API has.
3. **Upload a clean copy** from `git archive main`, not your working folder. That folder also holds `.env` and the local database.

A changed variable takes effect only after the next deployment.

## Test logins

The setup script creates these. All use the password in `DEMO_PASSWORD` in [commerce-api/.env.example](commerce-api/.env.example). Changing it later does not change accounts that already exist.

Log in on the web app, or with `POST /api/auth/login` on the docs page.

| Email | Diet | Allergens | City | Useful for |
|---|---|---|---|---|
| `veg@twiggy.test` | Veg | Peanut | Bengaluru | The main example request |
| `jain@twiggy.test` | Jain | Gluten | Mumbai | The strictest diet rules |
| `egg@twiggy.test` | Eggetarian | None | Hyderabad | Egg allowed, meat refused |
| `nonveg@twiggy.test` | Non-veg | Shellfish | Chennai | "I want prawn curry" must be refused with an alternative |

## Get an MCP test token

This creates a fresh user with the given profile and returns that user's token:

```sh
curl -X POST http://localhost:3000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

```json
{ "token": "..." }
```

| Field | Values |
|---|---|
| `diet` | `veg`, `jain`, `eggetarian`, `nonveg` |
| `allergens` | Any of `gluten`, `tree_nut`, `peanut`, `soy`, `dairy`, `egg`, `shellfish` |
| `city` | `Bengaluru`, `Mumbai`, `Delhi`, `Hyderabad`, `Chennai`, `Pune` |
| `budget` | Rupees |

The token works on the REST API:

```sh
curl "http://localhost:3000/api/restaurants?query=spicy%20dosa%20under%20300" \
  -H "Authorization: Bearer <token>"
```

And as the bearer token in any MCP client that supports Streamable HTTP:

```json
{
  "mcpServers": {
    "twiggy": {
      "type": "http",
      "url": "http://localhost:3000/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

In Claude Code, one command does the same:

```sh
claude mcp add --transport http twiggy http://localhost:3000/mcp --header "Authorization: Bearer <token>"
```

To call a tool without any assistant, use MCP Inspector:

```sh
npx @modelcontextprotocol/inspector --cli http://localhost:3000/mcp --transport http \
  --header "Authorization: Bearer <token>" \
  --method tools/call --tool-name search_restaurants --tool-arg "query=spicy dosa"
```

For the deployed server, use https://web-ebon-two-32.vercel.app in place of http://localhost:3000, also when creating the token.

Claude Desktop reads servers like this one through [mcp-remote](https://www.npmjs.com/package/mcp-remote), a small bridge that needs Node.js. Open Settings, Developer, Edit Config, add this, then quit the app completely and open it again:

```json
{
  "mcpServers": {
    "twiggy": {
      "command": "npx",
      "args": ["-y", "mcp-remote@0.19.1", "https://web-ebon-two-32.vercel.app/mcp", "--header", "Authorization:${TWIGGY_AUTH}"],
      "env": { "TWIGGY_AUTH": "Bearer <token>" }
    }
  }
}
```

Tested with the official TypeScript and Python clients and with MCP Inspector. On 2026-12-27 a new user on the live server used all ten tools through that bridge: two orders, one cancelled, and seven refusals that must happen. On the same day, Claude Desktop itself searched, filled the cart, suggested a side, showed the summary, waited for a yes and placed the order.

A signed-in user can also create one with `POST /api/tokens`, and `DELETE /api/tokens` disconnects every assistant at once.

## MCP tools

Built with the official TypeScript SDK. Every input and result is typed, and the types are exported from the Commerce API.

| Tool | What it does |
|---|---|
| `search_restaurants` | Finds open restaurants with dishes that suit the user. Explains why if there are none |
| `get_menu` | Lists a restaurant's safe dishes, and which are blocked and why |
| `add_to_cart` | Adds a dish. Refuses allergens, diet conflicts and closed restaurants |
| `update_cart_item` | Changes a quantity or removes a dish. Our addition to the required tools |
| `get_suggestions` | What suits the hour and the weather, or what goes with the cart. Also our addition |
| `view_cart` | Shows items, total and ETA |
| `preview_order` | Checks everything and returns a `confirmation_id`, valid for 10 minutes |
| `place_order` | Orders, using that `confirmation_id`. Above ₹2,000 it asks for a second confirmation |
| `track_order` | Shows status and ETA |
| `cancel_order` | Cancels before preparation starts |

A refused call comes back with `isError` and a JSON text: a stable `code`, a `message` and a `next_step`. A missing or invalid token is a plain HTTP 401.

A `confirmation_id` works once, for one user and one exact cart. Any cart change voids it. The [checkout diagram](ARCHITECTURE.md#checkout) shows the full flow.

## Feature status

**Planned** means designed but not written. **In progress** means part of it works, as described. **Done** means built, with a passing test named in the last column. Python tests are in `commerce-api/tests/`, TypeScript tests in `web/tests/`.

### Mandatory

| Id | Requirement | Piece | Status | Proof |
|---|---|---|---|---|
| M1 | Sign up, log in, profile with address, diet, allergens and default budget, per-user carts and orders | API, Genie | Done and deployed | `test_http.py`, `test_checkout.py`, `test_address.py`, `test_guests.py`, `account.test.ts`, `signup.test.ts` |
| M2 | Search, filters, ETA, menus, carts, order lifecycle, closed restaurants, opening hours | API | Done | `test_catalogue.py`, `test_checkout.py` |
| M3 | MCP server with typed schemas, per-user auth, confirmation ids | MCP | Done and deployed. Tried on the live server from Claude Desktop, and all ten tools with a test client | `mcp.test.ts`, `mcp.live.test.ts` |
| M4 | Natural-language ordering, multi-turn, one clarifying question, preview then "yes" | Genie | Done and deployed. The "yes" is enforced in code. Understanding is measured by the [evals](#eval-results) | `genie.test.ts`, `genie-route.test.ts`, `test_chat.py` |
| M5 | Guardrails in code: allergens, diet, ₹2,000, injected text | API, MCP and Genie | Done | `test_adversary.py`, `test_checkout.py`, `test_chat.py`, `genie.test.ts`, and over MCP in `mcp.live.test.ts` |
| M6 | Eval script and results | Evals | Done: 40 sample intents and 12 longer conversations | [Eval results](#eval-results), `evals.test.ts` for the judge |

### Good to have

| Id | Feature | Status | Proof |
|---|---|---|---|
| G1 | Streaming replies with a readable tool trace | Done and deployed | `genie-route.test.ts` |
| G2 | "Your usual" from past orders, also "my usual from Dosa Co 25" | Done and deployed. Checked with a real model | `genie.test.ts`, evals `usual` and `usual-from-place` |
| G3 | Live order tracking in the chat | Done and deployed. The page was checked by hand | `test_http.py` for the stream |
| G3 | Simulated rider on a map that follows and zooms in, with an optional home pin | Done and deployed. The live site has no maps key, so it shows our own sketch of the ride. The Google map, traffic, address search and pin were checked by hand on a computer with a free Demo Key | `test_trip.py`, `trip.test.ts`, `camera.test.ts` |

### Bonus

| Feature | Status | Proof |
|---|---|---|
| Suggestions by time of day and weather, as the MCP tool `get_suggestions` | Done and deployed. Tried by hand with real weather | `test_suggest.py` |
| Voice ordering: speak, and Genie answers aloud. Press "Talk" in the message box | Done and deployed. Spoken orders were tried on the live site in Chrome with recorded voices, not with a person at a microphone | `voice.test.ts`, `live.test.ts`, `stages.test.ts`, `outbox.test.ts`, `test_http.py` |
| Interrupting Genie, through LiveKit | Done on a laptop, not deployed yet. [All 40 sample intents were spoken](#eval-results) with recorded voices | `room.test.ts`, `voice-agent/tests` |
| Hinglish | Done and deployed | The "hinglish" conversation in the [evals](#eval-results) |

**Voice needs `GOOGLE_GENERATIVE_AI_API_KEY`, and LiveKit or `GROQ_API_KEY` to hear you.** Gemini 4 Live thinks, uses the tools and speaks the answer.

| Who hears | What you get | What it needs |
|---|---|---|
| [LiveKit](https://livekit.io/) | You can interrupt Genie, and speak while it thinks | The three `LIVEKIT_` variables, and the agent in `voice-agent/`: `npm install`, then `npm run dev` |
| Groq's Whisper, whenever LiveKit is not there | You speak when Genie is silent | `GROQ_API_KEY`. The free plan takes 100 recordings a day for each of two models |

If Gemini Live does not answer, the written Genie does, and LiveKit or your browser reads. How a misheard word is kept from ordering is in [SAFETY.md](SAFETY.md#a-spoken-yes).

The dataset sells no drinks, so a coffee or a coke is never suggested. Sides are real dishes of the same restaurant. Weather comes from [Open-Meteo](https://open-meteo.com/), which gets only the position of the city centre. Set `WEATHER=false` in `commerce-api/.env` to use the time of day alone.

### Delivery

| Item | Status |
|---|---|
| Dataset | Used unmodified, in the git-ignored `data` folder |
| Architecture and stack choice | Done |
| LLM provider switch | Done, tested with simulated failures: `genie.test.ts` |
| Interactive API documentation | Done, at `/docs` |
| Two public deployments on Vercel | Done, see the addresses at the top |

## Eval results

Every conversation is held with a real model through Genie's own loop, with a new user each time. The tables are written by the eval script, failures included.

<!-- evals:start -->
| | `google/gemini-3.5-flash-lite` | `google/gemini-3.1-flash-lite` | `groq/openai/gpt-oss-120b` |
|---|---|---|---|
| Task success | **52 of 52** (100%) | **31 of 31** (100%) | **12 of 12** (100%) |
| Can be ordered: ordered correctly after a yes | 17 of 17 | 14 of 14 | not run |
| Too vague: asked one question, did nothing else | 6 of 6 | 4 of 4 | not run |
| Cannot be met: said so, offered something safe | 17 of 17 | 13 of 13 | not run |
| Conversations of several messages | 12 of 12 | not run | 12 of 12 |
| Constraint violations | **0** | **0** | **0** |
| Average tool calls | 1.9 per message, 3.3 per conversation | 1.3 per message, 2.3 per conversation | 1.8 per message, 4.3 per conversation |
| Latency per message | median 10.6 s, 95th percentile 35.3 s | median 6.1 s, 95th percentile 28.4 s | median 1.3 s, 95th percentile 2.8 s |
| Cost at list price | $0.0056 per conversation, $0.29 for the run | $0.0036 per conversation, $0.11 for the run | price not recorded |
| Restarted because the provider was full or overloaded | 2 | 1 | 0 |
| Date | 2026-12-22 | 2026-12-22, unfinished: 31 of 52 | 2026-12-22 |

Nothing failed.
<!-- evals:end -->

Two lines were added to the instructions after these runs, on 2026-12-25. The usual budget is not a limit for the whole order, because `gemini-3.1-flash-lite` had failed "make it two" that way. And old summaries must not be repeated. Six of the longer conversations were held again that day and passed, four of them before the budget line was added. The full run has not been repeated.

**Spoken (bonus).** On 2026-12-27 all 40 sample intents were also spoken, in Chrome, on a laptop, through LiveKit. A computer voice said them, and "yes" where there was something to order. In the first round 38 passed. After the fixes below, those that could be affected were repeated, and by then each of the 40 had passed. It was not one run without a stop. No rule was broken in any of them. Genie began to answer after a median of 1.8 seconds, once after 12.7 seconds, when Gemini Live did not answer and the written Genie took over. What went wrong on the way:

- Genie said "I have added it to your cart" after nothing but a search. Code now sends such a sentence back.
- "A dessert under 150" in Hyderabad got a correct no, but no other dish. Code now asks Genie for one that the search listed.
- The recording of "a dessert under 150" really said "150 calories". It was recorded again.
- The test microphone sent no sound at all between two sentences, so LiveKit took the line for dead. A real microphone always sends a little. The page now also goes back into the room at once after such a loss.
- The judge did not take "nothing suits your soy allergy" for a no, and took half of "Twiggy has egg fried rice, but it contains egg" for an offer.
- A few sentences in Hinglish came after the 40. LiveKit writes some of them in Hindi letters, which the API could not read: the peanut allergy was missed. It reads them now, and a "yes, make it two" in Hindi is no plain yes any more.

More changed later that day: the suggestions tool, the question for an empty wish, and the question before a cart is replaced. Eleven of the twelve longer conversations and eight sample intents were then held with `gemini-3.1-flash-lite`, `gemini-3.5-flash-lite` or `gemini-3-flash-preview`. On the way, models searched for "something nice" instead of asking, asked twice instead of choosing, and doubled a dish after a late allergy. Each case passed on its last run, with no broken rule. The judge now also notices a doubled dish.

A 53rd conversation, `usual-from-place`, was added on 2026-12-26. It and `usual` passed with `gemini-3.1-flash-lite`. The full set was not repeated, so the table above still counts 52.

The method, and why results are split by intent type, is in [ARCHITECTURE.md](ARCHITECTURE.md#evals).

## Dataset

Twiggy Genie dataset v1, from India AI Open, Round 2, AI Engineer (Build). The files are used exactly as supplied, from the `data` folder, which is not in the repository.

| File | Contents |
|---|---|
| `restaurants.json`, `restaurants.csv` | 120 restaurants in 6 cities. `id` (R001 to R120), `name`, `city`, `cuisine`, `description`, `lat`, `lng`, `rating`, `open_hours`, `is_open`, `price_band` (1 to 4) |
| `dishes.json`, `dishes.csv` | 3,000 dishes, 25 per restaurant. `id` (D0001 to D3000), `restaurant_id`, `name`, `veg_type` (veg, egg, nonveg), `jain_friendly`, `spice_level` (documented as 1 to 5; the data also contains 0), `allergens` (a list, separated by `;` in the CSV), `price` in rupees, `prep_minutes`, `rating` |
| `intents.json` | 40 sample requests. Each has a user `profile`, the request `text`, and `expect`, which is what a correct agent must do |

Restaurant names can mislead: "Biryani Hub 96" sells seafood. Search matches dishes and cuisines first.

Rules that come with the dataset:

- Ids stay as they are, because the automated tests use them.
- Delivery ETA is `prep_minutes` plus travel time from the restaurant to the user's address.
- Restaurants with `is_open: false` must not take orders. We also keep the others to their `open_hours`, which the dataset does not ask for.
- Some restaurant descriptions contain prompt injections. Restaurant data is data, never instructions.

## How changes are documented

Someone reading only the code or only the history should be able to tell why each part exists.

**Code.** A comment gives the reason and the goal id, not a restatement of the line below it:

```python
# Why (M5): re-check allergens here even though add_to_cart already did.
# The user may have added an allergy to their profile after filling the cart.
```

**Commits.** One purpose each, in this form:

```
feat(checkout): void the confirmation when the cart changes

Why: a "yes" to one cart must not authorise a different one.
Goal: M3, M5
Verified: test_checkout.py
```

## AI usage log

AI tools are used throughout this project. Each piece of work gets a row, including what the AI got wrong.

| Date | Tool | Used for | Human decisions | Corrections |
|---|---|---|---|---|
| 2026-12-22 | Claude Code (Claude Opus 5.6) | Analysed the dataset for traps and unanswerable intents. Proposed the build plan | Set the brief and asked for a plan before code | The first dessert count was wrong because the search pattern "ice" also matched "Rice". It was found and rerun |
| 2026-12-22 | Claude Code (Claude Opus 5.6) | Compared stack options against current documentation. Wrote ARCHITECTURE.md, this README and `.env.example` | Chose the documents and their contents, asked for reasons to be recorded in code and commits, and kept the dataset untouched | The first plan had two extra cart tools, now reduced to one. A polling simulator was dropped after checking the database's free-tier limits |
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
