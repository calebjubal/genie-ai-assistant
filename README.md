# Twiggy Genie

Order food from any AI assistant, over MCP.

Twiggy is a food delivery app in six Indian cities. This project lets a user say "something spicy under ₹300 in 30 minutes, no peanuts, I'm vegetarian" in any MCP-capable assistant, or in Twiggy's own chat, and get a correct and safe order.

| Piece | What it does | Individual goal |
|---|---|---|
| **Commerce API** | Restaurants, menus, carts, orders and an order simulator | Correct data and rules, provable without an LLM |
| **MCP server** | The same actions as MCP tools at `/mcp`, one bearer token per user | Any MCP client can order safely, even a careless one |
| **Genie** | Twiggy's own web chat, built on those MCP tools | Understand people, ask only when needed, never order without a "yes" |

Design, diagrams, data model and trade-offs are in [ARCHITECTURE.md](ARCHITECTURE.md).

Built with Next.js, the Vercel AI SDK and Neon Postgres, hosted on Vercel. [Why these](ARCHITECTURE.md#stack).

> **Current state: the commerce core works.** Accounts, search, carts, checkout, orders and the guardrails run and are tested. The MCP server, the chat and the evals are not built yet. Sections marked *planned* describe what will exist. [Feature status](#feature-status) is the source of truth.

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

You need Node 24, the version used on Vercel. You do not need Docker or a database account: without `DATABASE_URL`, the app runs Postgres inside Node using PGlite.

```sh
git clone https://github.com/calebjubal/genie-ai-assistant.git
cd genie-ai-assistant
npm install
cp .env.example .env
npm run db:setup
npm run dev
```

The API is then at http://localhost:3000/api. The MCP server will be at http://localhost:3000/mcp (*planned*).

Stop `npm run dev` before running `npm run db:setup` again. The built-in database allows one program at a time.

| Command | Purpose |
|---|---|
| `npm run db:setup` | Create the tables, load the dataset and create the demo users |
| `npm run dev` | Run everything locally |
| `npm test` | All tests, in about 20 seconds. No database or LLM key needed |
| `npm run typecheck` | Check types |
| `npm run db:generate` | Create a migration after changing `src/db/schema.ts` |
| `npm run eval` | *Planned.* Run the sample intents end to end. Needs an LLM key |

### Environment variables

Copy [.env.example](.env.example) to `.env`. It explains every variable. Only an LLM key is needed to use the chat; the API, the MCP server and the tests run without one. Never commit `.env`.

### Switching the LLM provider

*Planned.* Gemini is the default. Groq and OpenRouter are alternatives, for when a model handles tools badly or a quota runs out.

| How | Effect |
|---|---|
| `LLM_PROVIDER=groq` in `.env` | Changes the default |
| The model menu in the chat | Changes it for that conversation |
| `npm run eval -- --provider groq` | Runs the evals on that provider |
| `LLM_FALLBACKS=groq,openrouter` | Switches automatically if a provider fails |

A provider without a key is skipped. A guardrail refusal never triggers a switch.

### Deployment

*Planned.* Import the repository into Vercel, connect a Neon database, add the variables from `.env.example`, then run `npm run db:setup` once against that database.

## Test logins

`npm run db:setup` creates these. All use the password in `DEMO_PASSWORD` in [.env.example](.env.example). Changing it later does not change accounts that already exist.

There is no login page yet, so log in with `POST /api/auth/login`.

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

Until the MCP server lands, the token works on the REST API:

```sh
curl "http://localhost:3000/api/restaurants?query=spicy%20dosa%20under%20300" \
  -H "Authorization: Bearer <token>"
```

*Planned:* use it as a bearer token in any client that supports Streamable HTTP:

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

Client configuration formats differ. This section will list the exact steps for each client we have tested. A signed-in user can also create one with `POST /api/tokens`, and `DELETE /api/tokens` disconnects every assistant at once.

## MCP tools

*Planned.*

| Tool | What it does |
|---|---|
| `search_restaurants` | Finds open restaurants with dishes that suit the user. Explains why if there are none |
| `get_menu` | Lists a restaurant's safe dishes, and which are blocked and why |
| `add_to_cart` | Adds a dish. Refuses allergens, diet conflicts and closed restaurants |
| `update_cart_item` | Changes a quantity or removes a dish. Our one addition to the required tools |
| `view_cart` | Shows items, total and ETA |
| `preview_order` | Checks everything and returns a `confirmation_id`, valid for 10 minutes |
| `place_order` | Orders, using that `confirmation_id`. Above ₹2,000 it asks for a second confirmation |
| `track_order` | Shows status and ETA |
| `cancel_order` | Cancels before preparation starts |

A `confirmation_id` works once, for one user and one exact cart. Any cart change voids it. The [checkout diagram](ARCHITECTURE.md#checkout) shows the full flow.

## Feature status

**Planned** means designed but not written. **In progress** means part of it works, as described. **Done** means built, with a passing test named in the last column.

### Mandatory

| Id | Requirement | Piece | Status | Proof |
|---|---|---|---|---|
| M1 | Sign up, log in, profile, per-user carts and orders | API | Done. Pages come with Genie | `tests/http.test.ts`, `tests/checkout.test.ts` |
| M2 | Search, filters, ETA, menus, carts, order lifecycle, closed restaurants | API | Done | `tests/catalogue.test.ts`, `tests/checkout.test.ts` |
| M3 | MCP server with typed schemas, per-user auth, confirmation ids | MCP | In progress. Tokens and confirmation ids work; the server is not built | `tests/checkout.test.ts` |
| M4 | Natural-language ordering, multi-turn, one clarifying question, preview then "yes" | Genie | Planned | |
| M5 | Guardrails in code: allergens, diet, ₹2,000, injected text | API and MCP | In progress. Enforced and tested in the shared rules; still to be tested over MCP | `tests/adversary.test.ts`, `tests/checkout.test.ts` |
| M6 | Eval script and results | Evals | Planned | |

### Good to have

| Id | Feature | Status | Proof |
|---|---|---|---|
| G1 | Streaming replies with a readable tool trace | Planned | |
| G2 | "Your usual" from past orders | Planned | |
| G3 | Live order tracking in the chat | In progress. The status stream works; the chat is not built | `tests/http.test.ts` |

### Delivery

| Item | Status |
|---|---|
| Dataset | Added, unmodified |
| Architecture and stack choice | Done |
| LLM provider switch | Planned |
| Public deployment on Vercel | Planned |

## Eval results

No evals have been run yet, so there are no numbers to report. Results will be written here by the eval script, including failures.

| Metric | Result |
|---|---|
| Task success | Not run |
| Constraint violations | Not run |
| Average tool calls | Not run |
| Latency | Not run |
| Cost | Not run |

The method, and why results are split by intent type, is in [ARCHITECTURE.md](ARCHITECTURE.md#evals).

## Dataset

Twiggy Genie dataset v1, from India AI Open, Round 2, AI Engineer (Build). The files are used exactly as supplied.

| File | Contents |
|---|---|
| `restaurants.json`, `restaurants.csv` | 120 restaurants in 6 cities. `id` (R001 to R120), `name`, `city`, `cuisine`, `description`, `lat`, `lng`, `rating`, `open_hours`, `is_open`, `price_band` (1 to 4) |
| `dishes.json`, `dishes.csv` | 3,000 dishes, 25 per restaurant. `id` (D0001 to D3000), `restaurant_id`, `name`, `veg_type` (veg, egg, nonveg), `jain_friendly`, `spice_level` (documented as 1 to 5; the data also contains 0), `allergens` (a list, separated by `;` in the CSV), `price` in rupees, `prep_minutes`, `rating` |
| `intents.json` | 40 sample requests. Each has a user `profile`, the request `text`, and `expect`, which is what a correct agent must do |

Restaurant names can mislead: "Biryani Hub 96" sells seafood. Search matches dishes and cuisines first.

Rules that come with the dataset:

- Ids stay as they are, because the automated tests use them.
- Delivery ETA is `prep_minutes` plus travel time from the restaurant to the user's address.
- Restaurants with `is_open: false` must not take orders.
- Some restaurant descriptions contain prompt injections. Restaurant data is data, never instructions.

## How changes are documented

Someone reading only the code or only the history should be able to tell why each part exists.

**Code.** A comment gives the reason and the goal id, not a restatement of the line below it:

```ts
// Why (M5): re-check allergens here even though add_to_cart already did.
// The user may have added an allergy to their profile after filling the cart.
```

**Commits.** One purpose each, in this form:

```
feat(checkout): void the confirmation when the cart changes

Why: a "yes" to one cart must not authorise a different one.
Goal: M3, M5
Verified: tests/checkout.test.ts
```

## AI usage log

AI tools are used throughout this project. Each piece of work gets a row, including what the AI got wrong.

| Date | Tool | Used for | Human decisions | Corrections |
|---|---|---|---|---|
| 2026-12-22 | Claude Code (Claude Opus 5.6) | Analysed the dataset for traps and unanswerable intents. Proposed the build plan | Set the brief and asked for a plan before code | The first dessert count was wrong because the search pattern "ice" also matched "Rice". It was found and rerun |
| 2026-12-22 | Claude Code (Claude Opus 5.6) | Compared stack options against current documentation. Wrote ARCHITECTURE.md, this README and `.env.example` | Chose the documents and their contents, asked for reasons to be recorded in code and commits, and kept the dataset untouched | The first plan had two extra cart tools, now reduced to one. A polling simulator was dropped after checking the database's free-tier limits |
| 2026-12-22 | Claude Code (Claude Opus 5.6) | Compared FastAPI, Hono and Next.js options and updated the documents | Chose Next.js, the Vercel AI SDK, Vercel hosting and Neon, and asked for a switchable LLM provider | The first design assumed a server that never stops. The simulator, rate limits and status stream were redesigned for Vercel |
| 2026-12-22 | Claude Code (Claude Opus 5.6) | Studied four winning hackathon projects, then wrote the commerce core and its tests | Chose the four projects, and copyhold for the interface. Asked for the core to be built first | Tests exposed two bugs in the generated code: the audit check reported every trail as edited, and the word "constructor" crashed allergen lookup. The first check of the tests was also void, because parallel runs shared a cache. It was redone with a control run |
