"""Checkout, order status and live tracking (M2, M3, G3)."""

import asyncio
from collections.abc import AsyncIterable
from time import monotonic
from typing import Annotated

from fastapi import APIRouter, Depends
from fastapi.concurrency import run_in_threadpool
from fastapi.sse import EventSourceResponse, ServerSentEvent

from app.domain.checkout import place_order, preview_order
from app.domain.orders import cancel_order, count_down, get_trip, list_orders, next_minute_at, track_order
from app.domain.result import Refusal
from app.http.deps import CurrentUser
from app.http.errors import ITEM_ERRORS, SIGNED_IN_ERRORS, unwrap
from app.schemas import OrderView, PlaceInput, PlaceResult, PreviewInput, PreviewView, TripView

router = APIRouter(responses=SIGNED_IN_ERRORS)

# Ends a little before Vercel would cut it off at 300 seconds. The browser then reconnects by itself.
STREAM_SECONDS = 280


@router.post("/orders/preview", tags=["Checkout"])
def preview(ctx: CurrentUser, options: PreviewInput | None = None) -> PreviewView:
    """Checks every rule and returns a `confirmation_id`, valid for 10 minutes.

    The id works once, for this user and this exact cart. Any change to the cart,
    the prices or the address voids it.
    """
    return unwrap(preview_order(ctx, options or PreviewInput()))


@router.post("/orders", tags=["Checkout"])
def place(body: PlaceInput, ctx: CurrentUser) -> PlaceResult:
    """Places the order, if the confirmation id is valid and every rule still holds.

    Above ₹2,000 the first call orders nothing. It returns
    `needs_second_confirmation` with a new id, to use after a second yes.
    """
    return unwrap(place_order(ctx, body.confirmation_id))


@router.get("/orders", tags=["Orders"])
def order_history(ctx: CurrentUser) -> list[OrderView]:
    """The 20 most recent orders."""
    return list_orders(ctx)


@router.get("/orders/{order_id}", tags=["Orders"], responses=ITEM_ERRORS)
def track(order_id: str, ctx: CurrentUser) -> OrderView:
    """Status, history and minutes remaining."""
    return unwrap(track_order(ctx, order_id))


@router.get("/orders/{order_id}/trip", tags=["Orders"], responses=ITEM_ERRORS)
def trip(order_id: str, ctx: CurrentUser) -> TripView:
    """Where the simulated rider should be, and when. The map in Genie is drawn from this."""
    return unwrap(get_trip(ctx, order_id))


@router.post("/orders/{order_id}/cancel", tags=["Orders"], responses=ITEM_ERRORS)
def cancel(order_id: str, ctx: CurrentUser) -> OrderView:
    """Possible until the restaurant starts preparing."""
    return unwrap(cancel_order(ctx, order_id))


@router.get("/orders/{order_id}/events", tags=["Orders"], responses=ITEM_ERRORS, response_class=EventSourceResponse)
async def live_status(
    # Loaded first, so someone else's order is a 404 and not an empty stream.
    order: Annotated[OrderView, Depends(track)],
    ctx: CurrentUser,
) -> AsyncIterable[ServerSentEvent]:
    """Server-sent events: one `status` event now, then one for each new status or minute until it is finished."""
    ends_at = monotonic() + STREAM_SECONDS
    yield ServerSentEvent(event="status", data=order)
    while order.next_step and monotonic() < ends_at:
        # Why: sleeps until something changes and does not poll the database. Between two steps
        # only the minutes change, and those follow from the clock.
        due = order.next_step.due_at
        change = min(due, next_minute_at(order)) if order.minutes_remaining else due
        wait = max((change - ctx.now()).total_seconds(), 0) + 0.02
        await asyncio.sleep(min(wait, max(ends_at - monotonic(), 0)))
        now = ctx.now()
        latest = count_down(order, now) if now < due else await run_in_threadpool(track_order, ctx, order.order_id)
        if isinstance(latest, Refusal):
            return
        if (latest.status, latest.minutes_remaining) != (order.status, order.minutes_remaining):
            yield ServerSentEvent(event="status", data=latest)
        order = latest
