"""Orders after they are placed, including the simulator that moves them along.

Why there is no background worker: Vercel runs code only while handling a request.
The due time of every step is fixed when the order is placed, and whoever reads
the order first applies the steps that are due, with the time they were due. The
history is the same as if a worker had been running.
"""

from collections.abc import Sequence
from datetime import datetime, timedelta
from hashlib import sha256
from math import ceil, cos, pi, radians, sin
from typing import cast

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import Order, OrderEvent, OrderItem, Restaurant, User
from app.domain.audit import record
from app.domain.context import Ctx, user_lock
from app.domain.eta import travel_minutes
from app.domain.result import Code, Refusal
from app.schemas import NextStatus, OrderLine, OrderStatus, OrderView, Point, RestaurantRef, StatusChange, TripView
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
    return describe_orders(db, [order], now)[0]


def describe_orders(db: Session, orders: Sequence[Order], now: datetime) -> list[OrderView]:
    """Three queries, however many orders there are. Genie reads the list for every message."""
    ids = [order.id for order in orders]
    places = db.scalars(select(Restaurant).where(Restaurant.id.in_({order.restaurant_id for order in orders})))
    restaurants = {place.id: place for place in places}
    items: dict[str, list[OrderItem]] = {order_id: [] for order_id in ids}
    for item in db.scalars(select(OrderItem).where(OrderItem.order_id.in_(ids)).order_by(OrderItem.dish_id)):
        items[item.order_id].append(item)
    events: dict[str, list[OrderEvent]] = {order_id: [] for order_id in ids}
    for event in db.scalars(select(OrderEvent).where(OrderEvent.order_id.in_(ids)).order_by(OrderEvent.at)):
        events[event.order_id].append(event)
    return [_view(order, restaurants[order.restaurant_id], items[order.id], events[order.id], now) for order in orders]


def _view(
    order: Order, restaurant: Restaurant, items: list[OrderItem], events: list[OrderEvent], now: datetime
) -> OrderView:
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


def next_minute_at(order: OrderView) -> datetime:
    """When `minutes_remaining` drops by one."""
    return order.placed_at + (order.eta_minutes - order.minutes_remaining + 1) * _simulated_minute()


def count_down(order: OrderView, now: datetime) -> OrderView:
    """The same order with fresh minutes, without asking the database."""
    left = ceil(order.eta_minutes - (now - order.placed_at) / _simulated_minute())
    return order.model_copy(update={"minutes_remaining": max(0, left)})


def track_order(ctx: Ctx, order_id: str) -> OrderView | Refusal:
    with ctx.sessions.begin() as db:
        order = _lock_order(db, ctx, order_id)
        return describe_order(db, order, ctx.now()) if order else _not_found(order_id)


def _rider_start(order_id: str, restaurant: Point) -> Point:
    """One to two kilometres from the restaurant, in a direction taken from the order id."""
    digest = sha256(order_id.encode()).digest()
    direction, km = digest[0] / 256 * 2 * pi, 1 + digest[1] / 256
    degrees = km / 111  # one degree of latitude is about 111 km
    return Point(
        lat=restaurant.lat + degrees * cos(direction),
        lng=restaurant.lng + degrees * sin(direction) / cos(radians(restaurant.lat)),
    )


def get_trip(ctx: Ctx, order_id: str) -> TripView | Refusal:
    """The rider's trip: assigned, to the restaurant, then to the user (G3).

    Why "assigned" is no new status: M2 fixes the five. The page shows it as a step
    between PREPARING and OUT_FOR_DELIVERY. It happens while the kitchen finishes and
    not after, because the ETA (M2) is prep time plus travel and has no room for a wait.
    """
    with ctx.sessions() as db:
        order = db.scalar(select(Order).where(Order.id == order_id, Order.user_id == ctx.user_id))
        if order is None:
            return _not_found(order_id)
        user, place = db.get_one(User, order.user_id), db.get_one(Restaurant, order.restaurant_id)
        # Orders placed before there was a map have no position of their own.
        home = Point(lat=user.lat if order.lat is None else order.lat, lng=user.lng if order.lng is None else order.lng)
        restaurant = Point(lat=place.lat, lng=place.lng)
        kitchen_starts, picks_up = _due_at(order, "PREPARING"), _due_at(order, "OUT_FOR_DELIVERY")
        return TripView(
            restaurant=restaurant,
            home=home,
            rider_starts=_rider_start(order.id, restaurant),
            assigned_at=kitchen_starts + (picks_up - kitchen_starts) / 2,
            picks_up_at=picks_up,
            delivers_at=_due_at(order, "DELIVERED"),
            travel_minutes=travel_minutes(restaurant, home),
            now=ctx.now(),
        )


def list_orders(ctx: Ctx, limit: int = 20) -> list[OrderView]:
    with ctx.sessions.begin() as db:
        query = select(Order).where(Order.user_id == ctx.user_id).order_by(Order.placed_at.desc()).limit(limit)
        found = db.scalars(query.with_for_update()).all()
        for order in found:
            _apply_due_steps(db, order, ctx.now())
        return describe_orders(db, found, ctx.now())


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
