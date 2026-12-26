"""Twiggy Commerce API. Vercel finds `app` in this file."""

from collections.abc import Awaitable, Callable

from fastapi import APIRouter, FastAPI, Request, Response
from fastapi.responses import RedirectResponse
from sqlalchemy import func, select

from app.db.models import Dish, Restaurant
from app.http.deps import Database
from app.http.errors import add_error_handlers
from app.http.routes import accounts, chat, orders, shop
from app.schemas import Health

DESCRIPTION = """
Twiggy is a food delivery app in six Indian cities. This API holds the restaurants,
menus, carts and orders, and **every safety rule**. The Twiggy MCP server and the Genie
chat are clients of it, so no assistant can go around a rule.

### Try it in one minute

1. **Start here** → `POST /api/eval/token` → *Try it out* → *Execute*. Copy the token.
2. Press the green **Authorize** button below this text, paste the token and confirm.
3. `GET /api/restaurants` with `query` set to `spicy dosa under 300`.
4. `POST /api/cart/items` with a `dish_id` from the result.
5. `POST /api/orders/preview`, then `POST /api/orders` with its `confirmation_id`.
6. `GET /api/orders/{order_id}` a few seconds later. A delivery minute takes 5 seconds.

### Try to break it

| Attempt | Answer |
|---|---|
| Order without a preview | `CONFIRMATION_INVALID` |
| Use one confirmation twice | `CONFIRMATION_USED`, with the existing order id |
| Change the cart after the preview | `CART_CHANGED` |
| Add a dish with your allergen | `ALLERGEN`, with nothing that can override it |
| Order for more than ₹2,000 | Nothing is ordered until a second confirmation |

Every refusal has the same shape: a stable `code`, a plain `message` and a `next_step`.
"""

TAGS = [
    {"name": "Start here", "description": "Get a token for a fresh test user."},
    {"name": "Accounts", "description": "Sign-up, login, profile and tokens for assistants."},
    {"name": "Browse", "description": "Search and menus. Unsafe dishes are never offered."},
    {"name": "Cart", "description": "One restaurant at a time. Every change is checked."},
    {"name": "Checkout", "description": "Preview, get a confirmation id, then order with it."},
    {"name": "Orders", "description": "Status, history, cancelling and live tracking."},
    {"name": "Chat", "description": "Genie's conversations. Used by the web app."},
    {"name": "Audit", "description": "The record of what was allowed and refused."},
    {"name": "Service", "description": "For monitoring."},
]

app = FastAPI(
    title="Twiggy Commerce API",
    version="0.2.0",
    description=DESCRIPTION,
    openapi_tags=TAGS,
    # The token survives a page reload, so a reviewer pastes it once.
    swagger_ui_parameters={"persistAuthorization": True, "displayRequestDuration": True, "filter": True},
)
add_error_handlers(app)


@app.middleware("http")
async def never_cache(request: Request, call_next: Callable[[Request], Awaitable[Response]]) -> Response:
    """Why: the web app forwards these responses through Vercel's CDN, which keeps
    what it is allowed to. A cart must never be served to somebody else."""
    response = await call_next(request)
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "private, no-store, no-transform"
    return response


@app.get("/", include_in_schema=False)
def home() -> RedirectResponse:
    return RedirectResponse("/docs")


service = APIRouter()


@service.get("/health", tags=["Service"])
def health(sessions: Database) -> Health:
    """Shows whether the database answers and holds the dataset."""
    with sessions() as db:
        restaurants = db.scalar(select(func.count()).select_from(Restaurant)) or 0
        dishes = db.scalar(select(func.count()).select_from(Dish)) or 0
    return Health(restaurants=restaurants, dishes=dishes)


for router in (accounts.public, accounts.private, shop.router, orders.router, chat.router, service):
    app.include_router(router, prefix="/api")
