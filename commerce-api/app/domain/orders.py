"""Orders after they are placed, including the simulator that moves them along.

Why there is no background worker: Vercel runs code only while handling a request.
The due time of every step is fixed when the order is placed, and whoever reads
the order first applies the steps that are due, with the time they were due. The
history is the same as if a worker had been running.
"""

from datetime import datetime, timedelta
from math import ceil
from typing import cast

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import Order, OrderEvent, OrderItem, Restaurant
from app.domain.audit import record
from app.domain.context import Ctx, user_lock
from app.domain.result import Code, Refusal
from app.schemas import NextStatus, OrderLine, OrderStatus, OrderView, RestaurantRef, StatusChange
from app.settings import get_settings

STEPS: tuple[OrderStatus, ...] = ("ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED")


def _simulated_minute() -> timedelta:
    return timedelta(seconds=get_settings().sim_seconds_per_minute)


def make_schedule(placed_at: datetime, prep_minutes: int, eta_minutes: int) -> dict[str, str]:
    """Food leaves at `prep` and arrives at `eta`, so the simulation keeps the promise made in the preview."""
    minutes: dict[str, float] = {
        "ACCEPTED": 1,
        "PREPARING": min(5, prep_minutes / 2),
        "OUT_FOR_DELIVERY": prep_minutes,
        "DELIVERED": eta_minutes,
    }
    return {step: (placed_at + at * _simulated_minute()).isoformat() for step, at in minutes.items()}


def _remaining_steps(order: Order) -> tuple[OrderStatus, ...]:
    if order.status in ("DELIVERED", "CANCELLED"):
        return ()
    if order.status == "PLACED":
        return STEPS
    return STEPS[STEPS.index(cast(OrderStatus, order.status)) + 1 :]


def _due_at(order: Order, step: OrderStatus) -> datetime:
    return datetime.fromisoformat(order.schedule[step])


def _apply_due_steps(db: Session, order: Order, now: datetime) -> None:
    for step in _remaining_steps(order):
        if (at := _due_at(order, step)) <= now:
            db.add(OrderEvent(order_id=order.id, status=step, at=at))
            order.status = step


def _lock_order(db: Session, ctx: Ctx, order_id: str) -> Order | None:
    # Why (M1): the user id is part of the lookup. Another user's order is "not
    # found", which also avoids confirming that the id exists.
    query = select(Order).where(Order.id == order_id, Order.user_id == ctx.user_id).with_for_update()
    order = db.scalar(query)
    if order:
        _apply_due_steps(db, order, ctx.now())
    return order


def _not_found(order_id: str) -> Refusal:
    return Refusal(Code.NOT_FOUND, f"You have no order {order_id}.")


def _can_cancel(order: Order) -> bool:
    return order.status in ("PLACED", "ACCEPTED")


def describe_order(db: Session, order: Order, now: datetime) -> OrderView:
    restaurant = db.get_one(Restaurant, order.restaurant_id)
    items = db.scalars(select(OrderItem).where(OrderItem.order_id == order.id).order_by(OrderItem.dish_id))
    events = db.scalars(select(OrderEvent).where(OrderEvent.order_id == order.id).order_by(OrderEvent.at))
    steps = _remaining_steps(order)
    remaining = ceil((_due_at(order, "DELIVERED") - now) / _simulated_minute()) if steps else 0
    return OrderView(
        order_id=order.id,
        status=cast(OrderStatus, order.status),
        restaurant=RestaurantRef(restaurant_id=restaurant.id, name=restaurant.name),
        items=[OrderLine.model_validate(item, from_attributes=True) for item in items],
        total=order.total,
        delivery_address=order.delivery_address,
        placed_at=order.placed_at,
        eta_minutes=order.eta_minutes,
        minutes_remaining=max(0, remaining),
        can_cancel=_can_cancel(order),
        history=[StatusChange.model_validate(event, from_attributes=True) for event in events],
        next_step=NextStatus(status=steps[0], due_at=_due_at(order, steps[0])) if steps else None,
    )


def track_order(ctx: Ctx, order_id: str) -> OrderView | Refusal:
    with ctx.sessions.begin() as db:
        order = _lock_order(db, ctx, order_id)
        return describe_order(db, order, ctx.now()) if order else _not_found(order_id)


def list_orders(ctx: Ctx, limit: int = 20) -> list[OrderView]:
    with ctx.sessions.begin() as db:
        query = select(Order).where(Order.user_id == ctx.user_id).order_by(Order.placed_at.desc()).limit(limit)
        found = db.scalars(query.with_for_update()).all()
        for order in found:
            _apply_due_steps(db, order, ctx.now())
        return [describe_order(db, order, ctx.now()) for order in found]


def cancel_order(ctx: Ctx, order_id: str) -> OrderView | Refusal:
    with user_lock(ctx) as db:
        result = _cancel(db, ctx, order_id)
        record(db, ctx, "cancel_order", result, {"order_id": order_id})
        return result


def _cancel(db: Session, ctx: Ctx, order_id: str) -> OrderView | Refusal:
    # Due steps are applied first, so an order cannot be cancelled on the strength
    # of an old status nobody had looked at.
    order = _lock_order(db, ctx, order_id)
    if order is None:
        return _not_found(order_id)
    if not _can_cancel(order):
        status = order.status.lower().replace("_", " ")
        return Refusal(Code.TOO_LATE_TO_CANCEL, f"This order is {status} and can no longer be cancelled.")
    order.status = "CANCELLED"
    db.add(OrderEvent(order_id=order.id, status="CANCELLED", at=ctx.now()))
    return describe_order(db, order, ctx.now())
