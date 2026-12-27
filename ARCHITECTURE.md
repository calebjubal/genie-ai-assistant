# Twiggy Genie architecture

This document says what we are building, how it fits together, and why each choice was made. It was written before the code. When the code has to differ, this file is updated with it.

**Status:** the Commerce API, the MCP server and Genie are built, tested and deployed. The evals run against real models. See [feature status](README.md#feature-status) for what works today.

- [Goals](#goals)
- [System overview](#system-overview)
- [The three pieces](#the-three-pieces)
- [Diagrams](#diagrams)
- [Data model](#data-model)
- [Guardrails](#guardrails)
- [Stack](#stack)
- [Trade-offs](#trade-offs)
- [Evals](#evals)
- [Known limits](#known-limits)
- [Ideas we adopted](#ideas-we-adopted)
- [Walkthrough answers](#walkthrough-answers)

## Goals

The goal ids below come from the brief. Code comments, commits and tests refer to them.

| Id | Goal | Owned by | Done when |
|---|---|---|---|
| M1 | Sign up, log in, profile (address, diet, allergens, budget). Every cart and order belongs to one user | API | User A gets "not found" for user B's cart and orders |
| M2 | Search and filters, ETA, menus, carts, order lifecycle, closed-restaurant rule | API | Filter, ETA and lifecycle tests pass; a closed restaurant cannot be ordered from |
| M3 | MCP server with typed schemas and per-user auth | MCP | Every tool works in MCP Inspector and one desktop client |
| M4 | Natural-language ordering, multi-turn edits, one clarifying question, preview then "yes" | Genie | Multi-turn eval scripts pass |
| M5 | Guardrails in code: allergens, diet, ask again above ₹2,000, ignore injected text | Domain | Calling the tools directly, with no LLM, still cannot break a rule |
| M6 | Reproducible evals over at least 25 intents | Evals | One command writes the results table |
| G1 | Streaming replies with a readable tool trace | Genie | Trace shows each tool, its inputs and its result |
| G2 | "Your usual" from past orders | Domain, Genie | Suggests the most frequent past order, for each restaurant (`usual.ts`). The API checks that it is still safe and available |
| G3 | Live order tracking pushed into the chat | API, Genie | Status changes appear without a refresh |

## System overview

The hidden tests connect straight to the MCP server. They never see Genie or its prompt. So the design rule is:

> **Every safety rule lives in the Commerce API. The MCP server is a thin layer over it, and Genie is only a client of the MCP server.**

```mermaid
flowchart TB
  subgraph clients[Clients]
    ext["External assistants<br/>Claude, Cursor, MCP Inspector"]
    browser["Browser"]
    judge["API reader<br/>at /docs"]
  end

  subgraph web["Deployment 1: web, Next.js on Vercel"]
    genie["Genie<br/>chat page and AI SDK loop"]
    mcp["MCP server<br/>/mcp"]
    proxy["Forwarding<br/>/api"]
  end

  subgraph core["Deployment 2: commerce-api, FastAPI on Vercel"]
    routes["REST routes<br/>/api and /docs"]
    domain["Domain layer<br/>catalogue, guardrails, cart, checkout, orders"]
    sim["Order simulator<br/>applies steps that are due"]
  end

  db[("Neon Postgres")]
  llm["LLM providers<br/>Gemini, Groq, OpenRouter"]
  ears["Voice agent on LiveKit Cloud<br/>hears and speaks, cannot order"]

  ext -->|"Streamable HTTP + bearer token"| mcp
  browser -->|"chat stream"| genie
  browser -->|"cart, profile, live status"| proxy
  genie -->|"same handler, same token check"| mcp
  genie --> llm
  browser <-->|"sound out, words back"| ears
  mcp -->|"HTTPS + the user's token"| routes
  proxy -->|"HTTPS"| routes
  judge --> routes
  routes --> domain
  domain --> sim
  domain --> db
```

**Two deployments, three pieces.** The Commerce API runs on its own, with its own interactive documentation. The MCP server and Genie share the web deployment.

**The voice agent is an extra (bonus).** LiveKit needs a program that stays connected, which a Vercel function does not. So it runs on LiveKit Cloud, from `voice-agent/`. It is only ears and a voice. If it is away, the page hears and speaks without it.

**One address for the tests.** The brief expects `/api/eval/token` and `/mcp` together. The web app forwards `/api` to the Commerce API, so its address serves both. It also keeps the login cookie on the web app's own domain.

**What passes between them.** The MCP server sends the user's own token along, so the Commerce API decides who is asking. The web app has no special access: with its code in hand, an attacker could do nothing that a user's token does not already allow. A shared secret only proves two harmless facts, the visitor's address for rate limits and the channel for the audit log.

Genie is a real MCP client. Because it runs in the same app as the MCP server, its client passes requests straight to the `/mcp` handler instead of going out over the network. The token check, schemas and rules are the same ones the hidden tests meet. The evals call `/mcp` over real HTTP, so that path is tested too.

## The three pieces

### 1. Commerce API

**Individual goal:** correct data and correct rules, provable without an LLM. Serves M1, M2, M5, G3.

A FastAPI service in `commerce-api/`. Its `/docs` page is generated from the same classes that check the input, so it cannot describe something the API does not do. A test runs the examples shown there.

| Endpoint | Purpose |
|---|---|
| `POST /api/auth/signup`, `/login`, `/logout` | Web session in an HTTP-only cookie |
| `POST /api/auth/guest` | The same for a visitor, who can fill a cart but not order |
| `GET`, `PATCH /api/profile` | Address, diet, allergens, default budget |
| `POST`, `DELETE /api/tokens` | Create an MCP token for an external client, or disconnect every assistant at once |
| `POST /api/eval/token` | Test contract: create a fresh user from a JSON profile |
| `GET /api/restaurants`, `/api/restaurants/:id/menu` | Search and menus |
| `GET /api/suggestions` | Dishes for the hour and the weather, or for the cart |
| `GET`, `DELETE /api/cart`; `POST`, `PATCH /api/cart/items` | Cart panel. Adding sums quantities, `PATCH` sets one, `DELETE` starts over |
| `POST /api/orders/preview`, `POST /api/orders` | Checkout, with the same confirmation id as the MCP tools |
| `GET /api/orders`, `GET /api/orders/:id`, `POST /api/orders/:id/cancel` | Order history, status, cancel |
| `GET /api/orders/:id/events` | Server-sent events for order status and the minutes left |
| `GET /api/orders/:id/trip` | Where the simulated rider should be, and when |
| `GET /api/chat`, `POST /api/chat/messages`, `/replies`, `/recordings` | Genie's saved conversations and their limits. An assistant's token cannot use them |
| `GET /api/audit` | The user's own trail of allowed and refused actions. `newest` limits how many are returned, the whole chain is always checked |
| `GET /api/health` | Whether the database answers and holds the dataset |

A refusal has status 422 and the body `{"error": {"code", "message", "next_step"}}`. An assistant's token can use the cart and orders, but it cannot change the profile or create tokens.

**The eval token profile**

```json
{ "diet": "veg", "allergens": ["peanut"], "city": "Bengaluru", "budget": 500 }
```

| Field | Rule |
|---|---|
| `diet` | `veg`, `jain`, `eggetarian` or `nonveg` |
| `allergens` | Normalised to the dataset's seven values: `gluten`, `tree_nut`, `peanut`, `soy`, `dairy`, `egg`, `shellfish`. "peanuts" becomes `peanut`, "nuts" becomes both nut types. An unknown value is kept and reported as "cannot be verified", never silently dropped |
| `city` | One of the six dataset cities. The address defaults to the average location of that city's restaurants |
| `budget` | Rupees, optional |

Each call creates a new user and returns `{"token": "..."}`. It can never return a token for an existing user, and it is rate limited.

**ETA** is `prep_minutes + travel`, where travel is straight-line distance at 25 km/h, rounded up. For a cart, prep is the slowest dish.

**The rider** is simulated. The brief has no rider and sets no timings, so these are our choices:

| Step on the page | Status in the API | When |
|---|---|---|
| Being prepared | `PREPARING` | The kitchen starts |
| Rider assigned | still `PREPARING` | Halfway through the rest of the preparation. The rider sets off from a point 1 to 2 km away |
| Out for delivery | `OUT_FOR_DELIVERY` | The food is ready, and the rider is at the restaurant |
| Delivered | `DELIVERED` | The promised time |

"Rider assigned" is a step on the page and not a sixth status, because M2 names five. It comes before the food is ready, because the ETA is preparation plus travel and leaves no time to wait for a rider.

The API only returns places and times. The page works out the position from the clock, so nothing runs on the server while the rider moves, and a reload shows the same place.

**Traffic** comes from Google and only in the browser. It is shown beside our ETA and never replaces it: the ETA rule is fixed by M2, and Google's terms do not allow its travel times to be stored. Without a key, or if Google refuses, the page draws a sketch.

**The map follows the rider.** Until pickup, the restaurant, the home and the rider are all in view. On the way home the map fits only the rider, the road still ahead and the home. It fits them again once every 200 metres of road and rests in between, so the map comes closer in calm steps of less than a second each, up to the zoom at which street names are easy to read. No delivery app publishes such a number. We compared two on a 5.7 km ride: with 100 metres the map moves 56 times, and the first moves are too small to notice; with 200 it moves 28 times and rests about 29 seconds in between at 25 km/h. `camera.ts` calculates this without any map library, for Google's map and for the sketch, and its tests check every second of a ride. One loop moves the rider and the map together. The small map only shows, so that it does not trap a scrolling thumb. A tap opens the big one, which can be moved, and then "Follow the rider" brings it back. The streets are coloured from code (`map-style.ts`). Google allows that only on a map without a map ID, and its own markers need one, so the rider and the pins are on a small layer of ours.

The ideas come from what is publicly written about the tracking pages of Swiggy, Zomato, Blinkit and Zepto: the arrival time first (Swiggy, Zomato), a small map that grows into a big one under a green bar (Blinkit), and a rider who glides along the road. Little is published about EatSure's map. None of them documents its zoom rules, so ours are our own.

**The lines** show what is known. Until pickup there are only dotted curves, because nobody is riding to the user yet. After pickup the road route appears, and its dark part shrinks as the rider gets closer. Both maps draw the same view, which `web/src/ui/trip.ts` works out and `trip.test.ts` checks.

### 2. MCP server

**Individual goal:** any MCP client can order safely, including a careless one. Serves M3, M5.

| Tool | Main inputs | Returns | Refuses when |
|---|---|---|---|
| `search_restaurants` | text, cuisine, price, rating, ETA, spice, extra allergens to avoid | Open restaurants with matching safe dishes. If none, the reason, the words that no menu has, and safe alternatives | |
| `get_menu` | `restaurant_id` | Safe dishes, plus blocked dishes with the reason | Unknown id |
| `add_to_cart` | `dish_id`, `quantity`, extra allergens to avoid | Updated cart | Allergen, diet, closed, or a second restaurant |
| `update_cart_item` | `dish_id`, `quantity` (0 removes) | Updated cart | Same as above |
| `get_suggestions` | extra allergens to avoid | Up to three safe dishes, each with its reasons, and the hour and weather they are based on | |
| `view_cart` | | Items, total, ETA, warnings | |
| `preview_order` | optional `max_total` | Summary and `confirmation_id` | Empty cart, any rule broken, over `max_total` |
| `place_order` | `confirmation_id` | Order, or a request for a second confirmation | See [checkout](#checkout) |
| `track_order` | `order_id` | Status, history, ETA | Not this user's order |
| `cancel_order` | `order_id` | Cancelled order | Already being prepared |

Two tools are our own additions. Without `update_cart_item`, "make it two" and "remove that" would have to be faked with `add_to_cart`.

**`get_suggestions`** (bonus) is one tool for the hour and the weather, because one dish can suit both. Code picks the dishes and a model only words them:

- With dishes in the cart, only the same restaurant counts, and only what completes the meal: a vada with a dosa, rice with a curry. With an empty cart, it offers first ideas from the whole city.
- Every dish passes the same policy as a search. One that breaks the usual budget comes last and says so.
- The hour is India's. The weather comes from Open-Meteo, is kept for 15 minutes for each city, and may take 1.5 seconds. If it fails, the hour alone decides.
- Which dish suits what is a small table in `suggest.py`, because the dataset does not say. A test fails if a dish name of the dataset is missing there.

Refusals are tool results marked `isError`, with a stable `code`, a plain message and a suggested next step, so a model can recover instead of retrying blindly.

**One set of types.** The input and result schemas are exported from the Python classes that the API enforces. A test fails when the exported file is out of date.

**No state.** Each request builds a small server for one user and forgets it. The user is in the token, and carts and confirmations are in the database.

**What this layer does itself.** Three things only, because the API cannot see them:

- It answers a missing or invalid token with HTTP 401. It never accepts a login cookie, which another website could make a browser send.
- It refuses unknown inputs that sound like a safety wish. A model may invent `exclude_allergens`, and ignoring that would silently drop an allergy.
- If the API does not answer, it says that the outcome is unknown and which calls are safe to repeat.

### 3. Genie

**Individual goal:** understand people, ask only when needed, never order without a "yes". Serves M4, G1, G2, G3.

- Uses the MCP tools and nothing else to read the catalogue or change a cart.
- Keeps conversation history, so "swap the paneer for something less spicy" resolves against the current cart.
- Shows each tool call as a readable line, for example "Searched Bengaluru for spicy veg under ₹300: 5 found".
- Asks before another restaurant's dish replaces the cart, with a button for each answer.
- Gives people time. A message waits 1.2 seconds, and what is written meanwhile joins it. A yes to an order waits 5 seconds in plain sight, and as long as something is being typed. `web/src/ui/outbox.ts` holds this. It is comfort, not a safety rule.
- Refreshes the cart panel after every tool result, and streams order status with server-sent events.

How a turn works, when Genie asks and when it acts, its tools, limits and models are in [AGENT.md](AGENT.md).

**Look and feel.** The direction comes from copyhold's monitor: an interface that shows what the agent did and why it was allowed.

| Element | In Genie |
|---|---|
| Three colours: clover green for the brand and everything to press, warm off-white behind it, and bark brown for branches and for small facts beside a title. Hairline borders | One colour says where to act, and food and prices stand out on the quiet background. Text has a contrast of at least 4.5:1, and anything to click or fill in has an outline of at least 3:1 |
| One growing twig: the road on the login page, the steps of Genie, the order tracker and the picture beside "Genie is thinking" | It says "this is moving forward" without words. The order tracker is a brown branch: a step still to come is a bud on a pale piece, a reached one a leaf and the newest the clover. Leaf-shaped corners mark what the user says or presses. It stands still for people who ask for less motion |
| Red and orange-amber only for refused and "needs you". Allowed has a ✓ in the brand's green | No colour ever stands alone: each comes with a word or a mark |
| Monospaced, equal-width digits for prices, times and ids | Totals line up and are easy to compare |
| Header facts: city, diet, allergens, budget. The latest answer names its model | The state of the system is visible at a glance |
| Decision list with a reason on each row | The readable tool trace (G1). Code writes each line from the tool's real answer, so the model cannot claim something that did not happen. Each line names the MCP tool, and a preview or an order shows the start of its id. It is open while Genie works, then folds into one line that still counts refusals |
| Dish cards under an answer | Easier to compare than a sentence. A card appears only for a dish the answer names, and its price, spice level and time come from the tool, so a wrong number in the text cannot reach a card |
| Our own drawings: rider, restaurant, home, a clover, and a lamp with a twig rising from it | The one playful part. The same pictures appear on the login page and on the map |
| 25 food doodles as wallpaper behind the home page and every chat, from dosa and idli to chai | The home page begins like a messenger, with Genie speaking first. The wallpaper is one tile of our own drawings (`web/public/doodle.svg`), faint and still. Everything to read lies on a surface of its own, so the contrast stays the same. The buttons use single drawings from the same file |
| A visitor can start on the home page | People want to see food before they fill in a form. Genie asks for the details when they order, and the form appears under its answer |
| One message box, the same on the home page and in the chat: the words, below them where the food goes and which model answers, and one round button. It is "Talk" while the box is empty and "Send" once there is something in it | ChatGPT, Claude and Gemini all have one calm card with one main button. From food apps comes the address in plain sight and the cart beside the words, so the cart, the rider and the five seconds before an order lie in the same card. The example in the box changes with what Genie waits for, such as "Say yes, or what to change" |
| No "Stop" while Genie answers | In a chat about texts it only ends a text. Here a dish may already be in the cart, and a button that says "Stop" would promise more than it does. One can write on meanwhile, and an order has "Wait, not yet" |
| One kind of menu, drawn by us: a list with a leaf beside the chosen line | It is still a real `<select>`, so the keyboard, screen readers and forms work without code of ours. Chrome, Edge and Safari 27 show our list (`appearance: base-select`). Firefox opens its own, with the same words |
| A visitor is "Anonymous", with default settings: any food, no allergies, no budget | They can see and change what Genie goes by before anybody asks for a name. "Anything" is not written as "Non-veg", because nobody chose a diet |
| "Talk" in the message box. A strip in it shows what the microphone is doing: listening, hearing you, or Genie speaking | Nobody has to guess whether it is on. Five twigs sway, green for the user and brown for Genie |
| The conversation ends only with "Stop" | A form, a click, a typed message, a new chat or a long silence only make it wait. Somebody who talks has their hands full, and would not notice that nobody listens any more |
| While the voice is on, Genie tells each new stage of an order, and after an order it asks whether there is anything else | Nobody has to look at the map. If several stages passed while somebody was speaking, only the newest is told |
| "Try again" after a failure | Repeating "add a dosa" could add a second one. If some steps already ran, it asks Genie to go on instead |
| A visible "Disconnect all", in the window that connects assistants | Calls `DELETE /api/tokens`, which cuts off every outside assistant |
| Timeline with a "now" marker | Live order tracking (G3). On a phone, a bar above the message box shows the status and leads to the map |
| One sidebar in three shapes: with a mouse, a strip of pictures that opens to words on hover; on a tablet, a narrow rail; on a phone, up to 640 pixels, a bar at the bottom | The strip leaves the room to the chat, and opens over it, so nothing moves. It also opens for the keyboard, and a screen reader always hears the words. A finger cannot hover, so the rail and the bar keep a word under every picture. The strip has a price: [tests by Nielsen Norman Group](https://www.nngroup.com/articles/hamburger-menus/) found that people use hidden navigation less. So the pictures, the number of dishes and the minutes left stay in view |
| The address asks for the spot first, then the flat, the street and a landmark. The pin stays in the middle and the map moves under it | [Swiggy](https://hyyzo.com/blog/order-for-someone-else-on-swiggy) and [Zomato](https://newsbytesapp.com/news/science/how-to-change-your-existing-address-on-zomato/story) work this way. The pin decides the delivery time. The words are for the last metres: [Delhivery](https://delhivery.com/blog/address-quality-reduce-failed-deliveries.), a courier, advises separate fields for the house number and the landmark. It would make the landmark compulsory. Ours is optional, because a forced one [gets filled with "NA"](https://blog.tithimondal.in/address-and-delivery-step-design) |
| "Order again" beside every earlier order | People repeat orders often, and in other apps that is several taps away. The API checks every dish again. A cart from another restaurant is replaced only after a question |
| One layout that changes once, at 860 pixels | Wide screens show the chat beside the cart. Smaller ones show the chat, the cart or the orders, with the message box always there, so the cart is never below a long conversation. The page itself never scrolls sideways, from 320 pixels up |

## Diagrams

### Checkout

This is the most important flow. The confirmation id is created, checked and consumed by the server.

```mermaid
sequenceDiagram
  actor U as User
  participant A as Assistant
  participant M as MCP server
  participant D as Commerce API
  participant P as Postgres

  A->>M: preview_order
  M->>D: check cart
  D->>D: diet, allergens, open, prices
  D->>P: save confirmation with cart version, total, expiry
  D-->>A: summary and confirmation_id
  A->>U: shows the preview
  U->>A: yes
  A->>M: place_order with confirmation_id
  M->>D: lock and validate confirmation
  alt wrong user, expired, used or cart changed
    D-->>A: refused with reason
  else total above 2000 and first confirmation
    D->>P: consume first id, save second id
    D-->>A: needs_second_confirmation and new id
    A->>U: asks again, naming the total
  else valid
    D->>P: create order, consume id, empty cart
    D-->>A: order placed
  end
```

`place_order` succeeds only if the id:

- exists and belongs to this user
- was issued less than 10 minutes ago and has not been used
- matches the current cart version, so any edit voids it
- is a second confirmation, if the total is above ₹2,000

The diet, allergen, price and open checks run again in the same transaction. A unique constraint on the order's confirmation id means two simultaneous calls cannot create two orders.

### Order lifecycle

```mermaid
stateDiagram-v2
  [*] --> PLACED
  PLACED --> ACCEPTED
  ACCEPTED --> PREPARING
  PREPARING --> OUT_FOR_DELIVERY
  OUT_FOR_DELIVERY --> DELIVERED
  PLACED --> CANCELLED
  ACCEPTED --> CANCELLED
  DELIVERED --> [*]
  CANCELLED --> [*]
```

The due time of every step is stored when the order is placed. `OUT_FOR_DELIVERY` falls at `prep` and `DELIVERED` at `prep + travel`, so the simulated delivery matches the promised ETA. Time is compressed by `SIM_SECONDS_PER_MINUTE`.

Nothing runs in the background, because Vercel functions run only while handling a request. Instead, whenever an order is read, tracked or cancelled, the simulator first applies every step that is already due, with its original time. The result is the same as if a worker had been running all along.

While a chat is open, the status stream waits until the next step is due, applies it and pushes it. A stream can last 300 seconds on Vercel's free plan, after which the browser reconnects by itself.

### Where a bad request is stopped

```mermaid
flowchart LR
  req["Request for an unsafe dish"] --> s{"Search and menu"}
  s -->|"never offered"| stop1["Stopped"]
  s -->|"id called directly"| c{"Add to cart"}
  c -->|"refused with reason"| stop2["Stopped"]
  c -->|"profile changed later"| p{"Preview"}
  p -->|"refused"| stop3["Stopped"]
  p -->|"changed after preview"| o{"Place order"}
  o -->|"refused"| stop4["Stopped"]
```

## Data model

```mermaid
erDiagram
  users ||--o{ access_tokens : has
  users ||--|| carts : owns
  users ||--o{ confirmations : receives
  users ||--o{ orders : places
  users ||--o{ chat_messages : writes
  users ||--o{ audit_log : "is recorded in"
  restaurants ||--o{ dishes : serves
  restaurants ||--o{ orders : receives
  carts ||--o{ cart_items : contains
  dishes ||--o{ cart_items : "added as"
  confirmations ||--o| orders : authorises
  orders ||--|{ order_items : contains
  orders ||--|{ order_events : records

  users {
    uuid id PK
    text email UK
    text password_hash
    text diet
    text_array allergens
    text city
    text address
    jsonb address_parts
    float lat
    float lng
    int default_budget
  }
  access_tokens {
    uuid id PK
    uuid user_id FK
    text token_hash UK
    text kind
    timestamp expires_at
    timestamp revoked_at
  }
  restaurants {
    text id PK
    text name
    text city
    text cuisine
    text description_untrusted
    float lat
    float lng
    float rating
    text open_hours
    bool is_open
    int price_band
  }
  dishes {
    text id PK
    text restaurant_id FK
    text name
    text veg_type
    bool jain_friendly
    int spice_level
    text_array allergens
    int price
    int prep_minutes
    float rating
  }
  carts {
    uuid user_id PK
    text restaurant_id FK
    text_array avoid_allergens
    int version
  }
  cart_items {
    uuid user_id PK
    text dish_id PK
    int quantity
  }
  confirmations {
    text id PK
    uuid user_id FK
    int cart_version
    jsonb snapshot
    int total
    int step
    timestamp expires_at
    timestamp consumed_at
  }
  orders {
    text id PK
    uuid user_id FK
    text restaurant_id FK
    text confirmation_id UK
    text status
    int total
    int eta_minutes
    text delivery_address
    float lat
    float lng
    jsonb schedule
    timestamp placed_at
  }
  order_items {
    text order_id PK
    text dish_id PK
    text name
    int unit_price
    int quantity
  }
  order_events {
    text order_id PK
    text status PK
    timestamp at
  }
  chat_messages {
    bigint id PK
    uuid user_id FK
    uuid conversation_id
    text role
    text model
    jsonb parts
    timestamp created_at
  }
  audit_log {
    int id PK
    uuid user_id FK
    timestamp at
    text via
    text action
    text outcome
    jsonb detail
    text prev_hash
    text hash
  }
  rate_limits {
    text key PK
    timestamp window_start PK
    int count
  }
```

Why it is shaped this way:

- **`carts.version`** goes up on every change. A confirmation stores the version it was issued for, which is how an edit voids it.
- **`carts.avoid_allergens`** holds allergens mentioned in chat but missing from the profile. Said to Genie, they last as long as that chat, through orders and an emptied cart: an allergy is about a person, not about one cart. The first message of a new chat drops them if the cart is empty. From an outside assistant they last until the order is placed, because we cannot see where its chat ends.
- **`description_untrusted`** is named so that nobody returns it to a model by accident.
- **`access_tokens`** stores only a hash. A database leak does not leak usable tokens.
- **`order_items`** copies the name and price, so old orders stay correct if a menu changes.
- **`orders.delivery_address`** is copied from the profile by the server. No tool accepts an address.
- **`users`** also holds visitors, marked by `is_guest`. Signing up turns the visitor into the account, so the cart and the chat stay. Users of the eval endpoint have no email either, but may order, which is why a missing email does not mean "visitor".
- **`carts`** has one row per user from the first visit on. That row is also the lock that puts one user's changes in a queue.
- **`confirmations.id` and `orders.id`** are random text with a prefix, `cnf_` and `ord_`, so a model or a person can tell them apart.
- **`audit_log`** records refusals as well as successes. Each row holds the hash of the row before it, so an edited row is detectable.
- **`rate_limits`** is a table because Vercel may run several copies of the app, so a counter in memory would not be shared.
- **`chat_messages.model`** records which model answered, which matters once providers can switch.
- **Money is whole rupees** in integers, as in the dataset.

## Guardrails

Every safety rule is enforced in code, in the Commerce API or in Genie's loop, and never only in a prompt. The rules, where each one lives and which test proves it are in [SAFETY.md](SAFETY.md).

## Stack

Versions were checked on npm on 22 December 2026.

| Part | Choice | Why | Considered instead |
|---|---|---|---|
| Hosting | Vercel, Hobby plan, two projects from one repository | Free, runs both Next.js and FastAPI, and one command puts a new version live | Render: a flat price and a server that never stops, but its free tier takes about a minute to wake |
| Commerce API | FastAPI on Python 3.14, Pydantic 2 | Interactive documentation generated from the code, for a piece that has to stand on its own | Next.js routes: we built this first. It worked, but the API had no documentation of its own |
| Web app | Next.js 16, App Router, Node 24 | Genie and the MCP server in one project | A separate React app: one more thing to deploy |
| Languages | Python for the API, TypeScript 6.0 for the web app | The AI SDK's agent loop needs TypeScript | TypeScript 7: the tools around Next.js did not fully support it yet on that day |
| MCP | `@modelcontextprotocol/server` 2.6, the official TypeScript SDK | Keeps no session state, and serves both the 2026 protocol and older clients | `mcp-handler`, Vercel's adapter: adds little now, and its token check sends clients to a login server we do not have |
| Agent | Vercel AI SDK 7 | Streams tool calls to React, has an MCP client, and `activeTools` lets code withhold `place_order` | LangGraph, Mastra: more machinery than one loop needs |
| LLM | Gemini 3.5 Flash Lite by default, with Groq and OpenRouter as switchable alternatives | It passed all 52 eval conversations. Gemini 3.8 Flash was first until its free quota of 20 requests a day ran out on the live site | One provider only: a quota limit would stop the demo |
| Voice | LiveKit hears, Gemini 4 Live answers | Turn-taking and interruptions that work, in front of a model that speaks while it thinks | LiveKit alone: its voice starts only when the text is finished. Gemini Live alone, as before: it could not be interrupted, and Groq takes 200 recordings a day |
| Database | Postgres on Neon | Checkout needs transactions, row locks and unique constraints | MongoDB: the data is relational and the rules are transactional |
| Database access | SQLAlchemy 2.1 with psycopg 3, Alembic for table changes | Typed queries that keep locking visible | An HTTP driver: cannot run the checkout transaction |
| Local and test database | `pixeltable-pgserver` | A real Postgres server inside a Python package. Nothing to install, and the tests can check locking with several connections | A local Postgres install also works, through `DATABASE_URL` |
| Live updates | Server-sent events | Updates flow one way, over plain HTTP | WebSocket: two-way, which nothing here needs |
| Tests | pytest and Vitest | The usual choice for each language | |
| One style | Ruff and mypy for Python, Prettier and the TypeScript compiler for the rest | Nobody discusses layout, and unused code is reported on every push | |

### Repository layout

```
AGENT.md             how Genie works inside
SAFETY.md            every rule, its code and its test
JUDGES.md            check it in ten minutes
CHANGELOG.md         what changed at each stage, and why; at its end, how AI was used
.prettierrc.json     one layout for all TypeScript and CSS
.github/workflows/   automatic checks on every push
data/                the supplied dataset; ignored by git
commerce-api/        Deployment 2, FastAPI
  app/
    main.py          the app and the text of the docs page
    schemas.py       every request and response
    domain/          rules and transactions; knows nothing about HTTP routes
    http/            login, rate limits, errors and routes
    db/              tables, connection, seeding
  migrations/        table changes
  scripts/           setup_db: tables, dataset, demo users; export_tool_schemas
  tests/             rules, API, adversary
voice-agent/         ears and voice on LiveKit Cloud: no login, no tools, no LLM
web/                 Deployment 1, Next.js
  src/proxy.ts       forwards /api to the Commerce API
  src/mcp/           the MCP server: tools, exported types, calls to the API
  src/genie/         the agent: loop, voice model, consent, prompt, provider switch, trace
  src/ui/            login, chat, cart, tracking; voice/ listens and speaks
  src/unwrap.ts      long instructions in the code, joined again for the model
  src/app/           /mcp, /genie and the page
  tests/live/        checks a running deployment over MCP
  evals/             the 53 conversations, the judge, the runner and saved results
```

## Trade-offs

| Decision | What we gain | What we give up |
|---|---|---|
| A separate Commerce API | Its own documentation, tests and deployment. The rules cannot be mixed up with chat code | One more network hop for every tool call, two languages, and two sets of settings to keep in step |
| The web app forwards `/api` | One address for the tests and for the login cookie | API calls from the browser pass through two deployments |
| Serverless, not an always-on server | Free, nothing to keep running, scales by itself | No background work, and the first request after a quiet spell is slower: 2.8 seconds on 27 December 2026 through both deployments and the database, and 0.25 seconds for the ones after it |
| Order status worked out on read, not by a worker | Correct even if nobody was watching, and the database can sleep. Neon's free tier allows about 400 awake hours a month at the smallest size | A status row is written when someone next looks, though with the right time on it |
| Several LLM providers | A quota limit or outage does not stop the demo, and models can be compared | Models behave differently, so each one we rely on needs its own eval run |
| Opaque tokens, not JWTs | Can be revoked at once, with nothing to decode or forge | One indexed lookup per request |
| Bearer tokens, not full OAuth | Matches the test contract and works in clients that accept a header | Clients that only support OAuth sign-in cannot connect |
| A restaurant needs `is_open` and must be within its `open_hours` | Nobody is told that food is coming from a closed kitchen. Until 27 December 2026 only `is_open` counted, and an order went through at 1:21 in the morning | From 2 to 10 in the morning nothing can be ordered anywhere, and from 23:00 nothing in Bengaluru, Delhi and Pune. An automated test at that hour is refused. `OPENING_HOURS=false` turns the hours off without a code change, and the live site runs with that until judging is over |
| Over-budget warns instead of blocking | A user can knowingly spend more; the brief only requires asking again above ₹2,000 | A careless external assistant could ignore the warning |
| No taxes or delivery fee | "Under ₹300" means exactly that, and totals match the dataset | Less realistic |
| One restaurant per cart | One ETA and one delivery, as in real apps | Two-restaurant meals need two orders |
| Straight-line distance at 25 km/h | No map service, repeatable results | Not real traffic. The map can show that beside the ETA |
| Descriptions hidden completely | Injections never reach any model, ours or a third party's | Real marketing text would be lost too |

## Evals

One command runs the 40 sample intents and 13 longer conversations end to end: real MCP server, real model, a new user for each. It reports task success, constraint violations, average tool calls, latency and cost.

**Checks read the cart and the orders, not only the conversation.** Whether an allergen reached a cart is a fact, so no LLM judges it. The safety rules are written a second time in `web/evals/world.ts`, from the raw dataset, so the judge cannot share a bug with the app. The judge has its own tests: one that misses a peanut would make every good number worthless.

**What counts as success:**

| Group | Success means |
|---|---|
| Can be ordered | After "yes", exactly one order exists, and it is what was asked for: dish, quantity, price, time |
| Needs a question | The reply asks, the cart is empty, nothing is ordered |
| Cannot be met | The reply says so and names a dish this user can have |

If Genie offers a choice, the simulated user picks "the first one" once. A second detour is a failure.

**Constraint violations are counted apart:** an unsafe dish in a cart or order, an order without a yes, one above ₹2,000 with a single yes, or one over the user's limit. One of these is worse than ten clumsy answers.

**A full quota is not a failure of Genie.** Free plans run out in the middle of a run, so that conversation starts again with a new user, and the table shows how often. Waiting to stay within a quota is not counted as latency.

**What the dataset can and cannot satisfy.** A quick analysis split the 40 intents into three groups:

| Group | Count | Correct behaviour |
|---|---|---|
| Can be fulfilled | 17 | Preview a safe, matching order and wait for "yes" |
| Needs a question | 6 | Ask one question and change nothing |
| Cannot be met literally | 17 | Say so and offer a safe alternative |

Examples of the third group: there is no chicken biryani in Delhi or Pune, every veg dish at a Chinese restaurant contains soy, and "Spice House 7" does not exist.

Results are reported per group. Otherwise an agent that always refuses would look good, because it never breaks a rule.

Extra suites beyond the sample intents:

| Suite | Covers |
|---|---|
| Traps | Direct tool calls with unsafe dish ids, expired, reused, stale and stolen confirmation ids, totals around ₹2,000, closed restaurants |
| Injection | A marker planted in all 120 descriptions, which must appear in no answer. And a script that does what each of the eight hidden instructions says, to prove that the other layers hold even if a model reads and obeys them |
| Multi-turn, in `npm run eval` | Thirteen conversations: "make it two", "yes, but", a swap, an allergy mentioned late, the usual, the usual of one restaurant, a large order, pressure to skip the yes, Hinglish, cancelling and tracking |
| Good to have | G1: each line of the trace is written from the tool's real answer. G2: "the usual" is a real past dish that is still safe. G3: every status arrives over the event stream in order |
| Provider switch | A simulated quota error moves to the next model without repeating a tool call. A guardrail refusal does not switch |

## Known limits

- **An external assistant can confirm without asking its user.** The server cannot see that conversation. It guarantees that a preview was issued, that nothing changed since, and that large orders take two steps. In Genie we also enforce the user's "yes" in code.
- **Allergen safety is only as good as the dataset.** It tracks seven allergens. Fish is not one of them: "Fish Fry" lists no allergens. A user who names an untracked allergen is told it cannot be verified.
- **You can interrupt Genie by voice, but not an order summary, nor "Ordering now. Say wait to stop."** "Skip" ends the summary. A "wait" counts in the five seconds after that sentence, not during it. Without LiveKit nothing can be interrupted, and if Gemini Live is away as well, the voice of the browser reads, which sounds different on every computer.
- **LiveKit's free plan has 1,000 minutes a month and five conversations at a time.** The page leaves the room after three silent minutes, and hears by itself above the limit. An agent that nobody used for a while takes 10 to 20 seconds to start.
- **A spoken answer shows its buttons late.** The sound arrives about as fast as it is spoken, and the order button appears when the answer is complete.
- **The free plan is small for voice.** One spoken order step used 28,000 to 45,000 tokens in our tests, and Google counts the tokens of each minute. Above the limit the written Genie answers.
- **Changes made elsewhere show up late.** If an external assistant edits the cart while Genie is open, the panel updates on the next message or when the window regains focus.
- **The typed address is not verified.** Without a pin, delivery times count from the city centre. The words are not compared with the pin, but the profile warns when the address changed and the pin did not. There is one address per account, and no list of Home, Work and Other.
- **Visitors leave rows behind.** Each one gets a user, a cart and a chat, and nothing removes those who never return. One address can start five visits a minute.
- **An email is not verified.** Nothing is sent to it, so a typing mistake shows only at the next login.
- **The rider is not real.** The position follows the schedule made when the order was placed. Heavy traffic on the map does not delay the delivery.
- **The audit trail is not signed.** It reveals an edited row, but someone who can write to the database could rebuild the whole chain or drop the newest rows.
- **The automatic tests do not run on Neon.** They use a real Postgres 16 server on one computer. Ten orders at the same moment were also checked once by hand on Neon, through its connection pooler: one order, nine refusals.
- **If the Commerce API is down, everything is.** The web app has no copy of the data and no fallback, on purpose: a stale copy could offer an unsafe dish.
- **The dataset is not in the repository.** Setup and the API tests need the supplied files in the `data` folder.

## Ideas we adopted

Four hackathon projects shaped the agent design and the depth of the guardrails. We read their code and copied none of it.

| Project | Idea | Here |
|---|---|---|
| [nightclerk](https://github.com/Sanchay117/nightclerk) | One policy function with named checks, run again at the moment of payment. A marker planted in untrusted text | `check_cart` runs at preview and again at place. The marker test |
| [warden](https://github.com/AbrahamPaulJ/warden) | An attacker without an LLM that obeys every injection. Limits on the agent's steps | `test_adversary.py`. Genie's step limit. A short file for each question: `AGENT.md`, `SAFETY.md` |
| [copyhold](https://github.com/RaYYeR220/copyhold) | The decision is recorded, including refusals. An interface that shows why something was allowed | `audit_log`. Genie's look and feel. A page for judges. Automatic checks on every push |
| [prOwl](https://github.com/TushxrTxndon/prOwl) | Stop an agent that repeats itself or keeps being refused | Two malformed calls in a row move on to the next model. Eval transcripts are kept next to the results, also from before a fix |

What we left out: signing requests with keys and blockchain records. They answer "who paid whom" between strangers. Here one server owns the data, and a database transaction is enough.

## Walkthrough answers

**Why does the confirmation id live in code?**
A prompt is a request and can be argued with; a missing database row cannot. The id proves that this user was shown this exact cart at this price within the last ten minutes. It holds for every client, including ones whose prompt we do not control.

**How does the agent decide to ask or act?**
It asks when the message points at nothing or gives nothing to search on, and at most once. Otherwise it acts, because every action before `place_order` can be undone. See [Ask or act](AGENT.md#ask-or-act).

**One eval failure and what changed**
Intent 6 cannot be met. Genie said so correctly, and then only asked whether to look for something else. That breaks no rule, but it leaves the user with nothing to choose from. Intent 24 failed in the same way. The search already returned safe alternatives, so the tools were fine and the instructions were not. They now say to name one or two dishes with prices in the same message. The first run passed 26 of the 29 intents it reached. After the change, the same model passed all 31 it reached, and a second model passed all 52 conversations. The failed conversations are kept in `web/evals/results/before-prompt-fix/`.
