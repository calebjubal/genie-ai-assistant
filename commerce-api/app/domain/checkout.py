"""Preview, confirm, place.

Why the confirmation id lives here and not in a prompt (M3, M5): a prompt can be
argued with, a missing database row cannot. The id proves that this user was shown
this exact cart, at this price, within the last few minutes. That holds for every
client, including assistants whose prompt we do not control.
"""

from datetime import datetime, timedelta
from secrets import token_urlsafe
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import Confirmation, Order, OrderEvent, OrderItem
from app.domain.audit import record
from app.domain.cart import LoadedCart, describe_cart, empty_cart, load_cart
from app.domain.context import Ctx, user_lock
from app.domain.orders import describe_order, make_schedule
from app.domain.policy import HIGH_VALUE_LIMIT, Check, check_cart, rupees
from app.domain.result import Code, Refusal
from app.schemas import OrderPlaced, PreviewInput, PreviewView, SecondConfirmation
from app.settings import get_settings

ACCOUNT_NEEDED = Refusal(
    Code.ACCOUNT_NEEDED,
    "An order needs an account: a name, an email, the diet, any allergies and the address.",
    "The cart is kept. Let the user sign up or log in, then preview the order again.",
)


def _new_id(prefix: str) -> str:
    """Random, so an id cannot be guessed or made up by a model."""
    return f"{prefix}_{token_urlsafe(15)}"


def _check(loaded: LoadedCart, max_total: int | None = None) -> list[Check]:
    dishes = [dish for dish, _ in loaded.lines]
    return check_cart(loaded.eater, loaded.restaurant, dishes, loaded.total, max_total, at=loaded.at)


def _first_failure(checks: list[Check]) -> Refusal | None:
    problems = [problem for check in checks for problem in check.problems]
    if not problems:
        return None
    next_step = "Fix the cart, then preview the order again."
    if problems[0].code == Code.RESTAURANT_CLOSED:
        next_step = "Nothing was ordered, and the cart is kept. Tell the user, or offer a restaurant that is open now."
    return Refusal(
        problems[0].code,
        problems[0].message,
        next_step,
        {"problems": [problem.message for problem in problems]},
    )


def _snapshot(loaded: LoadedCart) -> dict[str, Any]:
    """Everything the user agrees to. If any of it changes, their "yes" no longer counts."""
    return {
        "restaurant_id": loaded.cart.restaurant_id,
        "address": loaded.user.address,
        # Moving the pin moves the delivery, and changes the time that was promised.
        "home": [loaded.user.lat, loaded.user.lng],
        "items": [[dish.id, quantity, dish.price] for dish, quantity in loaded.lines],
        "total": loaded.total,
    }


def _issue(db: Session, ctx: Ctx, loaded: LoadedCart, step: int) -> Confirmation:
    confirmation = Confirmation(
        id=_new_id("cnf"),
        user_id=ctx.user_id,
        cart_version=loaded.cart.version,
        snapshot=_snapshot(loaded),
        total=loaded.total,
        step=step,
        expires_at=ctx.now() + timedelta(minutes=get_settings().confirmation_ttl_minutes),
    )
    db.add(confirmation)
    db.flush()
    return confirmation


def preview_order(ctx: Ctx, options: PreviewInput) -> PreviewView | Refusal:
    with user_lock(ctx) as db:
        result = _preview(db, ctx, options)
        detail: dict[str, Any] = options.model_dump(exclude_none=True)
        if isinstance(result, PreviewView):
            detail |= {
                "total": result.total,
                "checks": result.checks_passed,
                "confirmation_id": result.confirmation_id,
            }
        record(db, ctx, "preview_order", result, detail)
        return result


def _preview(db: Session, ctx: Ctx, options: PreviewInput) -> PreviewView | Refusal:
    """Checks every rule and issues a confirmation id for exactly this cart. Nothing is ordered."""
    loaded = load_cart(db, ctx)
    checks = _check(loaded, options.max_total)
    if failure := _first_failure(checks):
        return failure
    # Why here (M1, M3): without a confirmation nothing can be ordered, so this one check keeps a
    # visitor from ordering through any door. It comes after the others, because a cart with a
    # problem should be mended before somebody fills in a form.
    if loaded.user.is_guest:
        return ACCOUNT_NEEDED
    confirmation = _issue(db, ctx, loaded, step=1)
    needs_second = loaded.total > HIGH_VALUE_LIMIT
    next_step = "Show the user the items, total, address and delivery time. Place the order only after they say yes."
    if needs_second:
        next_step += f" The total is above {rupees(HIGH_VALUE_LIMIT)}, so they will be asked twice."
    return PreviewView(
        **describe_cart(loaded).model_dump(),
        delivery_address=loaded.user.address,
        checks_passed=[check.name for check in checks],
        needs_second_confirmation=needs_second,
        confirmation_id=confirmation.id,
        expires_at=confirmation.expires_at,
        next_step=next_step,
    )


def place_order(ctx: Ctx, confirmation_id: str) -> OrderPlaced | SecondConfirmation | Refusal:
    with user_lock(ctx) as db:
        result = _place(db, ctx, confirmation_id)
        detail: dict[str, Any] = {"confirmation_id": confirmation_id}
        if not isinstance(result, Refusal):
            detail["status"] = result.status
        if isinstance(result, OrderPlaced):
            detail |= {"order_id": result.order.order_id, "total": result.order.total}
        record(db, ctx, "place_order", result, detail)
        return result


def _place(db: Session, ctx: Ctx, confirmation_id: str) -> OrderPlaced | SecondConfirmation | Refusal:
    """Orders only if the id belongs to this user, is unused and not expired, and the cart is still what the preview
    showed. Above the limit, the first yes returns a second id instead of an order.
    """
    again = "Preview the order and show the user the new summary."
    confirmation = db.scalar(
        select(Confirmation).where(Confirmation.id == confirmation_id, Confirmation.user_id == ctx.user_id)
    )
    if confirmation is None:
        return Refusal(Code.CONFIRMATION_INVALID, "This confirmation id is not valid.", again)
    if confirmation.consumed_at:
        existing = db.scalar(select(Order.id).where(Order.confirmation_id == confirmation_id))
        if existing:
            return Refusal(
                Code.CONFIRMATION_USED,
                f"This confirmation was already used for order {existing}.",
                "Do not order again. Track that order instead.",
                {"order_id": existing},
            )
        return Refusal(Code.CONFIRMATION_USED, "This confirmation was already used.", again)
    now = ctx.now()
    if confirmation.expires_at <= now:
        return Refusal(Code.CONFIRMATION_EXPIRED, "This confirmation has expired.", again)

    # Why: the rules run again now, because the profile, prices or opening status
    # may have changed since the preview, and the restaurant may have closed for the night.
    loaded = load_cart(db, ctx)
    changed = Refusal(
        Code.CART_CHANGED, "The order changed after this preview, so the confirmation no longer applies.", again
    )
    if confirmation.cart_version != loaded.cart.version:
        return changed
    if failure := _first_failure(_check(loaded)):
        return failure
    if confirmation.snapshot != _snapshot(loaded):
        return changed

    confirmation.consumed_at = now

    if loaded.total > HIGH_VALUE_LIMIT and confirmation.step == 1:
        second = _issue(db, ctx, loaded, step=2)
        return SecondConfirmation(
            total=loaded.total,
            confirmation_id=second.id,
            expires_at=second.expires_at,
            next_step=f"Nothing has been ordered yet. Tell the user the total is {rupees(loaded.total)} and ask them "
            "to confirm again. Place the order with this new id only after a second yes.",
        )
    return OrderPlaced(order=describe_order(db, _create_order(db, ctx, loaded, confirmation, now), now))


def _create_order(db: Session, ctx: Ctx, loaded: LoadedCart, confirmation: Confirmation, now: datetime) -> Order:
    """Writes the order with its schedule and empties the cart. Called only after every check in _place."""
    assert loaded.restaurant and loaded.eta_minutes is not None  # check_cart refused an empty cart
    prep = max(dish.prep_minutes for dish, _ in loaded.lines)
    order = Order(
        id=_new_id("ord"),
        user_id=loaded.user.id,
        restaurant_id=loaded.restaurant.id,
        confirmation_id=confirmation.id,
        status="PLACED",
        total=loaded.total,
        eta_minutes=loaded.eta_minutes,
        delivery_address=loaded.user.address,
        lat=loaded.user.lat,
        lng=loaded.user.lng,
        schedule=make_schedule(now, prep, loaded.eta_minutes),
        placed_at=now,
    )
    db.add(order)
    # Written before its items and events, which refer to it.
    db.flush()
    db.add_all(
        OrderItem(order_id=order.id, dish_id=dish.id, name=dish.name, unit_price=dish.price, quantity=quantity)
        for dish, quantity in loaded.lines
    )
    db.add(OrderEvent(order_id=order.id, status="PLACED", at=now))
    empty_cart(db, ctx, loaded.cart)
    return order
