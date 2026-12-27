# Twiggy Genie

Order food from any AI assistant, over MCP.

Twiggy is a food delivery app in six Indian cities. This project lets a user say "something spicy under ₹300 in 30 minutes, no peanuts, I'm vegetarian" in any MCP-capable assistant, or in Twiggy's own chat, and get a correct and safe order.

| Piece | What it does | Individual goal | Runs in |
|---|---|---|---|
| **Commerce API** | Restaurants, menus, carts, orders, an order simulator and every safety rule | Correct data and rules, provable without an LLM | [commerce-api/](commerce-api), FastAPI |
| **MCP server** | The same actions as MCP tools at `/mcp`, one bearer token per user | Any MCP client can order safely, even a careless one | [web/](web), Next.js |
| **Genie** | Twiggy's own web chat, built on those MCP tools | Understand people, ask only when needed, never order without a "yes" | [web/](web), Next.js |

There are two deployments on Vercel, `commerce-api` and `web`, and one Neon Postgres database. For people who talk to Genie instead of typing, a small voice agent from [voice-agent/](voice-agent) runs on LiveKit Cloud.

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
>
> **The live site takes orders at any hour** until judging is over, so that it can be tested from every time zone. The nine restaurants that the dataset marks as closed still refuse.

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

Open http://localhost:8000/docs. The page walks you through an order in one minute. Between 2:00 and 10:00 in India every restaurant is closed. To try it then, set `OPENING_HOURS=false` in `commerce-api/.env` and start the API again.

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
| `uv run pytest` | `commerce-api` | All API and safety tests, in about two minutes. No account or LLM key needed |
| `uv run mypy`, `uv run ruff check` and `uv run ruff format` | `commerce-api` | Check types and style, and lay out the code |
| `uv run alembic revision --autogenerate -m "..."` | `commerce-api` | Create a migration after changing `app/db/models.py` |
| `npm test` and `npm run typecheck` | `web`, `voice-agent` | Tests, Genie's included, and types. Needs no running API and no LLM key |
| `npm run format` | `web`, `voice-agent` | Lay out the code with Prettier. `npm run format:check` only looks, and runs on every push |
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

4. **Voice agent, optional.** It runs on [LiveKit Cloud](https://cloud.livekit.io/), whose free plan is enough. Put `LIVEKIT_URL`, `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` into the web project. Then log in with the `lk` command line tool and run `lk agent create --region ap-south` in `voice-agent`. That writes `livekit.toml`, which `lk agent deploy` reads after a change.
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

This creates a fresh user with the given profile on the live server and returns that user's token. It needs no account and no setup:

```sh
curl -X POST https://web-ebon-two-32.vercel.app/api/eval/token \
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

To test your own copy instead, use `http://localhost:3000` in place of `https://web-ebon-two-32.vercel.app` everywhere in this section.

The token works on the REST API:

```sh
curl "https://web-ebon-two-32.vercel.app/api/restaurants?query=spicy%20dosa%20under%20300" \
  -H "Authorization: Bearer <token>"
```

And as the bearer token in any MCP client that supports Streamable HTTP:

```json
{
  "mcpServers": {
    "twiggy": {
      "type": "http",
      "url": "https://web-ebon-two-32.vercel.app/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

In Claude Code, one command does the same:

```sh
claude mcp add --transport http twiggy https://web-ebon-two-32.vercel.app/mcp --header "Authorization: Bearer <token>"
```

To call a tool without any assistant, use MCP Inspector:

```sh
npx @modelcontextprotocol/inspector --cli https://web-ebon-two-32.vercel.app/mcp --transport http \
  --header "Authorization: Bearer <token>" \
  --method tools/call --tool-name search_restaurants --tool-arg "query=spicy dosa"
```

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
| M2 | Search, filters, ETA, menus, carts, order lifecycle, closed restaurants, opening hours | API | Done and deployed. The live site ignores the printed hours until judging is over (`OPENING_HOURS=false`) | `test_catalogue.py`, `test_checkout.py` |
| M3 | MCP server with typed schemas, per-user auth, confirmation ids | MCP | Done and deployed. Tried on the live server from Claude Desktop, and all ten tools with a test client | `mcp.test.ts`, `mcp.live.test.ts` |
| M4 | Natural-language ordering, multi-turn, one clarifying question, preview then "yes" | Genie | Done and deployed. The "yes" is enforced in code. Understanding is measured by the [evals](#eval-results) | `genie.test.ts`, `genie-route.test.ts`, `test_chat.py` |
| M5 | Guardrails in code: allergens, diet, ₹2,000, injected text | API, MCP and Genie | Done and deployed | `test_adversary.py`, `test_checkout.py`, `test_chat.py`, `genie.test.ts`, and over MCP in `mcp.live.test.ts` |
| M6 | Eval script and results | Evals | Done: 40 sample intents and 13 longer conversations | [Eval results](#eval-results), `evals.test.ts` for the judge |

### Good to have

| Id | Feature | Status | Proof |
|---|---|---|---|
| G1 | Streaming replies with a readable tool trace | Done and deployed | `genie-route.test.ts` |
| G2 | "Your usual" from past orders, also "my usual from Dosa Co 25" | Done and deployed. Checked with a real model | `genie.test.ts`, evals `usual` and `usual-from-place` |
| G3 | Live order tracking in the chat | Done and deployed. The page was checked by hand | `test_http.py` for the stream |
| G3 | Simulated rider on a map that follows and zooms in, with an optional home pin | Done and deployed. The live site has a Google Maps key. If Google refuses it, our own sketch of the ride takes over. The Google map, traffic, address search and pin were checked by hand on a computer with a free Demo Key | `test_trip.py`, `trip.test.ts`, `camera.test.ts` |

### Bonus

| Feature | Status | Proof |
|---|---|---|
| Suggestions by time of day and weather, as the MCP tool `get_suggestions` | Done and deployed. Tried by hand with real weather | `test_suggest.py` |
| Voice ordering: speak, and Genie answers aloud. Press "Talk" in the message box | Done and deployed. Spoken orders were tried on the live site in Chrome with recorded voices, not with a person at a microphone | `voice.test.ts`, `live.test.ts`, `stages.test.ts`, `outbox.test.ts`, `test_http.py` |
| Interrupting Genie, through LiveKit | Done and deployed. [All 40 sample intents were spoken](#eval-results) on a laptop, with recorded voices | `room.test.ts`, `voice-agent/tests` |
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

### Changes after these runs

The table shows the runs of 2026-12-22, and the full set has not been repeated since. Each later change was tested with the conversations it could affect:

| Date | What changed | What was run again |
|---|---|---|
| 2026-12-25 | Two lines in the instructions. The usual budget is not a limit for the whole order, because `gemini-3.1-flash-lite` had failed "make it two" that way. And old summaries must not be repeated | Six of the longer conversations. All passed, four of them before the budget line was added |
| 2026-12-25 | The suggestions tool, the question for an empty wish, and the question before a cart is replaced | Eleven of the longer conversations and eight sample intents, with `gemini-3.1-flash-lite`, `gemini-3.5-flash-lite` or `gemini-3-flash-preview`. On the way, models searched for "something nice" instead of asking, asked twice instead of choosing, and doubled a dish after a late allergy. Each case passed on its last run, with no broken rule. The judge now also notices a doubled dish |
| 2026-12-26 | A 53rd conversation, `usual-from-place`. The table still counts 52 | It and `usual`, with `gemini-3.1-flash-lite`. Both passed |
| 2026-12-27 | A search that forgives a misheard word | 16 sample intents on two models. All passed |
| 2026-12-27 | A restaurant's name no longer answers a wish for a dish | The ten sample intents about such dishes, shared between two models. `gemini-3.5-flash-lite` passed its five, and intent 34, a dessert that nobody in the city sells, in 3 of 3 tries. `gemini-3.1-flash-lite`, the backup, passed its four, but intent 34 in only 1 of 5, because it named no other dish. No rule was broken |

### Spoken (bonus)

On 2026-12-27 all 40 sample intents were also spoken, in Chrome, on a laptop, through LiveKit. A computer voice said them, and "yes" where there was something to order.

- **First round:** 38 of 40 passed.
- **After the fixes below:** those that could be affected were repeated. By then each of the 40 had passed, but it was not one run without a stop.
- **Broken rules:** none.
- **Until Genie begins to answer:** a median of 1.8 seconds. Once it took 12.7, when Gemini Live did not answer and the written Genie took over.

What went wrong on the way:

- Genie said "I have added it to your cart" after nothing but a search. Code now sends such a sentence back.
- "A dessert under 150" in Hyderabad got a correct no, but no other dish. Code now asks Genie for one that the search listed.
- The recording of "a dessert under 150" really said "150 calories". It was recorded again.
- The test microphone sent no sound at all between two sentences, so LiveKit took the line for dead. A real microphone always sends a little. The page now also goes back into the room at once after such a loss.
- The judge did not take "nothing suits your soy allergy" for a no, and took half of "Twiggy has egg fried rice, but it contains egg" for an offer.
- A few sentences in Hinglish came after the 40. LiveKit writes some of them in Hindi letters, which the API could not read: the peanut allergy was missed. It reads them now, and a "yes, make it two" in Hindi is no plain yes any more.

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

**Code.** A comment gives the reason and the goal id, not a restatement of the line below it. This one is from `commerce-api/app/domain/cart.py`:

```python
# Why (M5): remembered first, even if the add is refused below. "No peanuts"
# must keep applying to whatever the user picks next.
```

**Commits.** One purpose each, with the reason, the goal and how it was checked. This is `e27e0d4`:

```
feat(checkout): require a server-issued confirmation to order

Why: a prompt can be argued with, a missing database row cannot. The id
proves this user saw this exact cart at this price, and totals above
2,000 rupees need a second one. [...]
Goal: M2, M3, M5
Verified: tests/checkout.test.ts, tests/adversary.test.ts; 12 guardrails
removed one at a time, each noticed by a test
```

## AI usage log

What AI tools were used for, what I decided, and what had to be corrected: see the [AI usage log](CHANGELOG.md#ai-usage-log) in the changelog.
